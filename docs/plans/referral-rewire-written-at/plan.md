# 後台推薦樹：換線實際寫入時點 規劃書

<!-- plans-keep: 第 8 波 S5 跨 session 鷹架（規劃→人審→/tdd-implement）；退場條件＝/tdd-implement 收尾刪除，最遲隨 S5 PR 合併前刪 -->

出處：R6 P2-4（`git show b7e5e85:docs/plans/launch-wave-6/review.md` §1.3、§1.4「未升」理由）；
W7-1、W7-5、W8-6；第 8 波 plan §B S5。行號以本分支（origin/develop，含 S2 #544）現算。

## 0. 一句話

讓後台推薦樹查帳在「推薦人是晚到開通才寫進去」時判「無法判定」而不是標紅「收獎人不符」，
因為 `referred_by_changed_at` 刻意回填成付款時點（W5-52，給自癒用），閘門看不到「實際何時寫入」，
客服可能據紅標把獎金誤補給換線後的新推薦人。

## 1. 使用者需求

- 規格書：§13.2〈付款與三代獎金〉（「推薦人在付款之後才變動…一律無法判定，比 §8.3 自癒更保守」）、
  §8.3（自癒閘門 `referred_by_changed_at ≤ 付款時點`、付款交易內寫推薦人記付款時點）、§5 新約換線（付款成功時換線）。
- 驗收情境（R6 P2-4 原情境）：
  1. U 的新約單 T1 付款、notify 遺失待開通；U 的被推薦人 D 在 T2 付款，第 2 代實發給舊推薦人 O；
     T3 自癒（heal／晚到 notify）把 U 換到 N，`changed_at`＝T1。**審 D 在 T2 的付款 → 三代皆「無法判定」**
     （原因沿用「付款後推薦關係有變動」，見 Q2），不出現「收獎人不符」，節點／詳情不標 `recipient_mismatch`。
  2. 同情境，**審 U 自己 T1 那張新約單** → 照常判定（第 1 代＝N、已發），不因自己那筆的換線變成無法判定。
  3. 首購套用預設推薦人（3a-bis，付款交易內寫入）、正常即時開通的新約換線 → 該筆付款照常判定（回歸）。
  4. D 在 T3 之後的付款 → 照常判定（第 2 代＝N）。
  5. 既有歷史資料：migration 後，若正式站真有過「晚到開通才換線」，其窗口內下游付款改判無法判定；
     其餘判讀不變（回填規則見 §2.3）。
- 不做：R6 P2-5、P2-6、P2-10、W6-16 完整換線事件表（第 9 波候選）；不改 §8.3 自癒閘門與
  `pay_referral_generations`（見 Q3 註）；不改 `process_successful_payment`／`apply_referral_side_effects`
  （寫入點全由觸發器接手，見 §2.1）；不加「僅供參考」提示句（閘門修好後該句多餘，見 Q2）。

## 2. 系統設計

### 2.1 寫入時點：放在觸發器，四條路徑一次收

`profiles.referred_by_user_id` 的寫入點（現算）：

| 路徑 | 位置 | `changed_at` 現值 |
|---|---|---|
| 註冊／補填 | `register_profile`（`20261017000004:62-71`）、INSERT | `now()` |
| 新約換線 0d（線上 notify／return、heal、批次 heal 都經 `process_successful_payment`） | `20261117000001:199-216` | 付款時點 `v_paid_at` |
| 首購預設推薦人 3a-bis | `apply_referral_side_effects`（`20261125000001:229-237`） | `coalesce(p_paid_at, now())` |
| 後台手動補綁 | `supabase/README.md`〈預設推薦人未套用〉第 3 步 SQL | 手動 `set_config` 付款時點 |

四條都經 `trg_profiles_referred_by_changed` → `track_referred_by_change()`（現行定義 `20261113000002:671-689`）。
**唯一改動點＝這支觸發器函式**：推薦人實質變動時另記 `new.referred_by_written_at := now()`（不讀
`uknow.referred_by_changed_at`）。`now()`＝寫入交易開始時點，與同交易 `subscriptions.created_at default now()` 相等——§2.2 的本人豁免靠這個相等。
不碰付款函式 → 不需以 `process_successful_payment` 為基準重定義，與 S2 #544（`20261130000004`）零衝突。

推薦邊（`referral_edges`）不加時間戳：0d 與 profiles 同子交易一起寫；3b 只在 profiles≠edge 時改線，
而現況不一致已由 `referrer_mismatch` 閘門擋（§13.2）。殘留見 §7。

### 2.2 閘門

`admin_referral_evaluate_event`（`20261116000004:56-128`，之後無重定義；簽章不變、`create or replace` 保留 ACL）：
`changed_after` 條件由「付款人、第 1、2 代任一人 `changed_at > p_at`」擴為任一成立：

- 三人任一 `referred_by_changed_at > p_at`（現行，不動）
- 第 1、2 代任一人 `referred_by_written_at > p_at`
- 付款人本人 `referred_by_written_at > coalesce(該事件訂閱的 created_at, p_at)`
  ——本人那筆的換線是**這次付款自己寫的**（0d／3a-bis 與訂閱同交易，兩者相等），不該讓自己無法判定；
  別筆事件（較早付款、推薦王 credit）照樣比付款時點。

`referrer_mismatch` 優先序、其他結果分類不動。原因碼沿用 `changed_after`（Q2）→ Edge／契約／前端不動。
`null` 視為不晚於（與現行 `changed_at` 同；legacy 列見 §2.3）。

### 2.3 資料庫變更與回填（單一 migration，號碼施工時現算，預估 `20261201000001`）

1. `alter table profiles add column if not exists referred_by_written_at timestamptz`＋column comment（語意：
   推薦人欄最近一次實質變動「實際寫入」的時點；查帳閘門用；與 `changed_at` 的差＝晚到開通延遲）。
2. `track_referred_by_change`：基準＝`20261113000002`，唯一差異＝兩處加記 `written_at := now()`。
3. 回填（`backfill_referred_by_written_at()`，service_role、冪等、只填 null）：
   - 有推薦人且 `changed_at` 恰等於本人某張 completed 單的 `completed_at` → 取那張單訂閱的 `created_at`
     （付款交易內寫入的實際時點＝處理該單的交易；晚到開通就會比 `completed_at` 晚）。
   - 其餘有 `changed_at` 的 → `= changed_at`（註冊與 W5-52 前的寫入都是 `now()`，即實際時點）。
   - `changed_at` 為 null（20260807 前的 legacy）→ 維持 null（閘門照舊不擋）。
   - 手動補綁（`changed_at` 被手動設成付款時點）會被歸到第一類、取該單訂閱 created_at——比實際寫入早，
     偏不保守；正式站目前有無此類待主 session 查（§6 資料題）。
4. `admin_referral_evaluate_event`：基準＝`20261116000004`，唯一差異＝§2.2 閘門條件。

### 2.4 新舊 Edge × 新舊 DB

Edge 不改、回應形狀與原因碼集合不變 → 任何組合都相容。migration 在 main push 時套用（不受 production 核准管）：
新增欄位、只改觸發器與一支 stable 函式，無鎖表重寫（加 nullable 欄、回填 UPDATE 僅有推薦人的列；
UPDATE 會觸發觸發器——推薦人未變不會改 `changed_at`，回填寫的欄位觸發器不覆寫，施工時以測試釘住）。

## 3. 架構影響

- 只動 DB：一支觸發器函式、一支查帳函式、一欄、一支回填函式。`api/index.ts`、`admin-referral-tree.ts`、
  `_shared/admin-referral-contract.ts`、`src/components/admin/referral-tree/` 皆不動 → bundle 增量 0
  （Q2 選 B／C 才動前端，屆時量）。
- 效能：閘門每事件多讀三人兩欄與一列 subscriptions（PK／既有 `idx_subscriptions_source_payment_order`），可忽略。
- 安全：回填函式 revoke public／anon／authenticated、grant service_role，照既有模式。

## 4. UI/UX

無畫面變更（Q2＝A）。「無法判定：付款後推薦關係有變動」語意已涵蓋「付款後才寫入」。
`supabase/README.md`〈補發漏發獎金〉第 2 步「無法判定就停下回報」的客服動線不變，正是本修要的結果。

## 5. 階段切分

測試落點：`supabase/functions/api/admin-referral-tree-db.test.ts`（真 DB，CI api-tests 軌）；觸發器／回填可另開
`referral-written-at-db.test.ts`。

| # | 階段 | 測試落點 | 驗證標準 |
|---|---|---|---|
| 1 | 欄位＋觸發器 | 新 db test | INSERT 帶推薦人、換推薦人 → `written_at = now()`；交易內設 `uknow.referred_by_changed_at` 為過去時點時 `changed_at`＝該時點、`written_at`＝now()；推薦人未變的 UPDATE 兩欄都不動 |
| 2 | 回填 | 同上 | 三類列（付款交易內寫入且處理延遲／註冊寫入／legacy null）各得預期值；重跑冪等；回填不改 `changed_at` |
| 3 | 閘門 | `admin-referral-tree-db.test.ts` | §1 情境 1～4 各一案（1：D 的 T2 三代 undeterminable／changed_after、不標 recipient_mismatch；2：U 自己 T1 → paid；3：預設推薦人首購 → paid；4：T3 後 → paid）；推薦王 credit 事件比 claimed_at；既有 changed_after／referrer_mismatch／no_subscription 案全綠 |
| 4 | 文件同步 | `check-spec-drift.py`、`check-migration-versions.py` | 規格書 §13.2（「推薦人在付款之後才變動**或才實際寫入**」）、§8.3 末句補「另記實際寫入時點供查帳」；`supabase/README.md` 推薦樹／補綁段；column comment |

## 6. 開放問題

- [ ] **Q1（業主）語意**：晚到開通窗口內（T1 付款～T3 實際換線）下游 D 的付款，查帳應判？
  A「無法判定」（建議：§13.2 本就比自癒保守；R6 §1.4 也指出依「換線從付款時點起算」這筆可能本該算 N，
  答案不唯一就不該給紅標）／B 判 N 應得（標紅，客服補發 N）／C 判 O 應得（實發即正確）。
- [ ] **Q2（業主）顯示**：A 沿用「付款後推薦關係有變動」（建議：零前端、零契約，新 DB×舊 Edge 無相容風險）／
  B 新原因碼「推薦人在付款後才寫入（晚到開通）」（契約加 literal；**migration 先於 Edge 核准套用，
  舊 Edge 驗契約會拒新值 → 推薦樹查帳在核准前壞掉**，要分兩次晉升）／C 沿用原因碼、只改前端文案為
  「付款後推薦關係有變動或才寫入」（小量前端，lazy chunk）。
- [ ] **Q3（業主，知悉即可）**：§8.3 自癒閘門只看付款人自己的 `changed_at`；本案 D 的第 2 代若當初**發獎失敗**，
  T3 後自癒會依現況補給 N（照「換線從付款時點起算」）。本工項不改（動錢路徑），列第 9 波候選？建議：列候選。
- [ ] **資料題（主 session 代跑唯讀 SQL，正式站與 develop）**：
  ```sql
  -- (a) 付款交易內寫入推薦人、且處理晚於付款超過 5 分鐘（＝晚到開通換線／套預設）的會員數與最大延遲
  select count(*) filter (where s.created_at - po.completed_at > interval '5 minutes') as late,
         count(*) as in_payment_writes, max(s.created_at - po.completed_at) as max_delay
  from profiles p
  join payment_orders po on po.user_id = p.id and po.status = 'completed' and po.completed_at = p.referred_by_changed_at
  join subscriptions s on s.source_payment_order_id = po.id;
  -- (b) 有推薦人但 changed_at 為 null 的 legacy 列數
  select count(*) from profiles where referred_by_user_id is not null and referred_by_changed_at is null;
  -- (c) 手動補綁過的跡象：預設推薦人未套用的告警（不論是否已處理）
  select count(*), count(*) filter (where resolved_at is not null) as resolved
  from system_alerts where source = 'apply_referral_side_effects' and context->>'step' = 'default_referrer';
  ```
  (a) 的 late＝回填後判讀會改變的上游人數；0 則本修只防未來。

## 7. 風險與回滾

- 最壞：閘門過寬讓大量正常付款變「無法判定」（例：本人豁免失效、預設推薦人首購全掉進無法判定）——
  階段 3 情境 2、3 就是防這個；上線後主 session 在正式站抽查 undeterminable 筆數前後差。
- 殘留（記入 PR，不在本工項）：推薦邊單獨改線（3b 補邊、手動 SQL 只改 edge）無時間戳，只靠現況 `referrer_mismatch`；
  手動補綁回填偏不保守（§2.3）。
- 回滾：新 migration `create or replace` 回 `20261116000004` 的 `admin_referral_evaluate_event` 與
  `20261113000002` 的觸發器即可；欄位留著無害。不動錢、不動付款函式，回滾不影響金流。

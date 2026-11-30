# 後台推薦樹：換線實際寫入時點 規劃書（v2.1）

<!-- plans-keep: 第 8 波 S5 跨 session 鷹架（規劃→人審→/tdd-implement）；退場條件＝/tdd-implement 收尾刪除，最遲隨 S5 PR 合併前刪 -->

出處：R6 P2-4（`git show b7e5e85:docs/plans/launch-wave-6/review.md` §1.3、§1.4「未升」理由）；
W7-1、W7-5、W8-6；第 8 波 plan §B S5。行號以本分支（origin/develop，含 S2 #544）現算。
v2 依業主裁決 **W8-12～16**（2026-12-01，主 session 轉達）與 v1 四視角審查（`review.md`）修訂；v2.1 收第 2 輪審查（P0 0、P1 4，皆非結構性）。

## 0. 一句話

讓後台推薦樹查帳在「推薦人是晚到開通才寫進去」時判「無法判定」而不是標紅「收獎人不符」，
並讓畫面明確叫客服「停下回報、勿依現況補發」。原因是 `referred_by_changed_at` 刻意回填成付款時點
（W5-52，給自癒用），閘門看不到實際何時寫入，客服可能據紅標把獎金誤補給換線後的新推薦人。

## 1. 使用者需求

- 規格書：§13.2〈付款與三代獎金〉（「推薦人在付款之後才變動…一律無法判定，比 §8.3 自癒更保守」）、
  §8.3（自癒閘門 `referred_by_changed_at ≤ 付款時點`；付款交易內寫推薦人記付款時點）、§5 新約換線（付款成功時換線）。
- 驗收情境（R6 P2-4 原情境；W8-13：窗口內一律無法判定）：
  1. U 的新約單 T1 付款、notify 遺失待開通；U 推薦的會員 D 在 T2 付款，第 2 代實發給舊推薦人 O；
     T3 自癒（heal／晚到 notify）把 U 換到 N，`changed_at`＝T1。**審 D 在 T2 的付款 → 三代皆「無法判定」**，
     不出現「收獎人不符」，節點／詳情不標 `recipient_mismatch`／`missing_reward`，摘要 `mismatch_count`／`missing_count` 不計入。
  2. 同情境，**審 U 自己 T1 那張新約單** → 照常判定（第 1 代＝N、已發）。
  3. 首購套用預設推薦人：(a) 付款交易內套用、(b) 付款時失敗由 `repair_orphaned_payments` 事後補套、
     (c) README 手動補綁 → 三種的本人那筆付款都照常判定（W8-12 A1）。
  4. D 在 T3 之後的付款 → 照常判定（第 2 代＝N）。
  5. 回填前造的列（`changed_at`＝付款時點、該單訂閱 `created_at` 晚 10 分鐘）→ 回填後審窗口內下游付款，判無法判定；同一回填列的本人那筆付款照常判定。
  6. 無法判定時畫面寫「推薦關係在付款後才寫入或有變動（含晚到開通）」，並在該張付款卡寫一次「請停下回報業主，勿依現況補發」（不論有無 expected、不論幾代無法判定，W8-14）；換線紀錄區註明時間是付款時點。
- 不做：R6 P2-5、P2-6、P2-10、W6-16 完整換線事件表（第 9 波候選）；**不改 §8.3 自癒閘門**與
  `pay_referral_generations`（W8-16，列第 9 波候選，PR 殘留清單明寫）；不改 `process_successful_payment`／
  `apply_referral_side_effects`（寫入點全由觸發器接手）；不新增原因碼（W8-14）。

## 2. 系統設計

### 2.1 寫入時點：放在觸發器，所有路徑一次收

`profiles.referred_by_user_id` 的寫入點（現算；系統 reviewer 另掃 `index.ts` 與 migrations 確認無遺漏）：

| 路徑 | 位置 | 交易 | `changed_at` 現值 |
|---|---|---|---|
| 註冊／補填 | `register_profile`（`20261017000004:62-71`）、INSERT | 獨立 | `now()` |
| 新約換線 0d（線上 notify／return、單筆 heal、批次 heal 都經 `process_successful_payment`） | `20261117000001:199-216` | 付款處理交易 | `v_paid_at`（＝之後寫入的 `completed_at`） |
| 首購預設推薦人 3a-bis，呼叫者一：`process_successful_payment`（`20261117000001:334`） | `apply_referral_side_effects`（`20261125000001:229-237`） | 付款處理交易 | `p_paid_at`＝`v_paid_at` |
| 3a-bis 呼叫者二：`repair_orphaned_payments` 事後補（`20261125000001:566-570`） | 同上 | **事後另一交易** | `p_paid_at`＝該單 `completed_at` |
| 後台手動補綁 | `supabase/README.md`〈預設推薦人未套用〉第 3 步 SQL | **事後另一交易** | 手動 `set_config` 付款 `completed_at` |

全部經 `trg_profiles_referred_by_changed` → `track_referred_by_change()`（現行定義 `20261113000002:671-689`）。
**唯一寫入改動點＝這支觸發器函式**：推薦人實質變動時另記 `new.referred_by_written_at := now()`（不讀
`uknow.referred_by_changed_at`）。`now()`＝寫入交易開始時點；批次 heal 一交易處理多筆時各筆同值——
對「> 被審付款時點」的比較無害（都是未來），column comment 寫「寫入交易開始時點」不寫「處理時刻」。

推薦邊（`referral_edges`）不加時間戳：0d 與 profiles 同子交易一起寫；3b 只在 profiles≠edge 時改線，
現況不一致由 `referrer_mismatch` 擋。殘留見 §7。

### 2.2 閘門（W8-12 A1）

`admin_referral_evaluate_event`（`20261116000004:56-128`，之後無重定義；簽章不變、`create or replace` 保留 ACL）。
`changed_after` 由「三人任一 `changed_at > p_at`」擴為下列任一成立：

| 條件 | 對象 | 說明 |
|---|---|---|
| `referred_by_changed_at > p_at` | 付款人、第 1 代、第 2 代 | 現行，不動 |
| `referred_by_written_at > p_at` | 第 1 代、第 2 代 | 新增：他們的推薦人在被審付款之後才寫入（情境 1） |
| `referred_by_written_at > p_at` **且** `referred_by_changed_at is distinct from p_at` | 付款人本人 | 新增：`changed_at = p_at`＝這筆付款自己寫的（0d、3a-bis 兩個呼叫者、手動補綁都把 changed_at 設成該單 completed_at），不讓自己無法判定（情境 2、3）；不依賴交易邊界 |

- 完整述詞（`pr` 走付款人、第 1、2 代三人；第 1、2 代與付款人同一人時以付款人分支判）：
  `pr.changed_at > p_at or (pr.id = p_user and pr.written_at > p_at and pr.changed_at is distinct from p_at) or (pr.id <> p_user and pr.written_at > p_at)`；測試加 recipients 含 p_user 一案。
- `null` 一律視為不晚於（W8-15：legacy null 照舊不擋）。
- 推薦王 claim 事件：`p_at`＝`claimed_at`，不會等於任何 `changed_at` → 本人無豁免（claim 不寫推薦人，沒有需要豁免的情形）；測試釘住。
- 單一 `exists` 子查詢一次比三人，不需額外查 subscriptions。
- 邊界：3a-bis 若 `p_paid_at` 為 null 會記 `now()`；兩個呼叫者都傳 `completed_at`，現況不發生。

**對既有判讀的影響**（W6-15～19、W6-21，規格書 §13.2；判定順序 `20261116000004:105-112` 不動）：

| 判讀 | 改變？ |
|---|---|
| 照發但不可提領（W6-15） | 不變（只影響非無法判定的列；文案在詳情另一區） |
| 成環停發、不適用（`stop_reason`） | 無法判定優先於兩者（現行即如此）；新條件只會讓更多事件落入無法判定，不改優先序 |
| 已發／缺漏／收獎人不符 | 新進無法判定的事件不再計入 `missing_count`／`mismatch_count` → 節點與詳情的 `missing_reward`／`recipient_mismatch` 紅標可能消失（正是要的結果，情境 1） |
| 結構異常（自我推薦、成環）、點數跨表核對（W6-18） | 不讀此閘門，不變 |
| 換線紀錄「已生效／無法確認」（W6-16、W6-21） | 不讀此閘門，不變（殘留見 §7） |
| 第 N 層／第 N 代、無法接上群組、搜尋（W6-19、W6-21） | 不變 |

### 2.3 資料庫變更與回填（單一 migration，號碼施工時現算，預估 `20261201000001`）

1. `alter table profiles add column if not exists referred_by_written_at timestamptz`＋column comment。
2. `track_referred_by_change`：基準＝`20261113000002`，唯一差異＝INSERT 與變更兩處加記 `written_at := now()`。
3. 回填函式 `backfill_referred_by_written_at()`（security definer、revoke public／anon／authenticated、grant service_role、
   冪等只填 null；**函式本身只做 UPDATE、不碰觸發器**，日後誤呼叫最多推進 updated_at），**migration 末段以獨立語句呼叫一次**
   （沿 `backfill_referral_pair_history` 先例 `20261113000003:100`）：
   - 有推薦人且 `changed_at` 恰等於本人某張 completed 單的 `completed_at` → 取該單訂閱（`subscriptions.source_payment_order_id = po.id`，多筆取法同 `admin_referral_payment_events`：`order by created_at, id limit 1`）的
     `greatest(changed_at, created_at)`（訂閱早於付款時點的異常不讓 written 早於 changed）；查無訂閱 → `changed_at`；同一 completed_at 命中兩張單時取最晚者（測試釘）。
   - 其餘有 `changed_at` → `= changed_at`。
   - `changed_at` 為 null → 維持 null（W8-15）。
   - 已知偏不保守（W8-15 業主接受）：repair 事後補 3a-bis 與手動補綁的列會被歸到第一類、回填成訂閱 created_at（比實際寫入早）。
     正式站資料題：付款交易內寫入 0 列、`default_referrer` 告警 0 則 → 正式站回填全走「＝changed_at」，此偏差不發生。
   - **`updated_at` 不被推進**：回填 UPDATE 會觸發 `trg_profiles_updated`（`20260620000003:23`，無條件 `now()`）。
     migration 內（不在函式內）`alter table public.profiles disable trigger trg_profiles_updated` → `select backfill…()` → `enable trigger`；
     失敗整支 migration rollback，不會留下停用狀態。表 owner 即可執行（migration 角色 postgres），不需超級使用者。
     理由：讓 `updated_at` 保持「會員資料最後一次被使用者／業務異動」的真實語意；`session_replication_role` 需超級使用者且會連帶停掉
     推薦人觸發器，不用。代價：`add column` 取 ACCESS EXCLUSIVE、`disable trigger` 取 SHARE ROW EXCLUSIVE（擋寫不擋讀），同交易持有到 commit；正式站 53 列、毫秒級。
     施工前 grep 結果：app 端（`src/`、`supabase/functions/`）沒有讀 `profiles.updated_at`（唯一的 `updated_at` 讀取是 `task_progress`，`index.ts:4654`），
     所以這是語意保全而非修 bug；測試以同樣的 disable→select→enable 序列釘「不改 updated_at」。develop 套 migration 後主 session 抽查 updated_at 未被推進＝hosted 權限實證。
   - 回填不改推薦人 → `track_referred_by_change` 不覆寫 `changed_at`／`written_at`（`20261113000002:684-686`）。
4. `admin_referral_evaluate_event`：基準＝`20261116000004`，唯一差異＝§2.2 閘門條件。

### 2.4 新舊 Edge × 新舊 DB

Edge 不改、回應形狀與原因碼集合不變 → 任何組合都相容。前端只改字串（§4），與 DB 版本無關。
migration 在 main push 時套用（不受 production 核准管）：加 nullable 欄、`create or replace` 兩支函式、
一支新函式、回填（短暫 ACCESS EXCLUSIVE）。本波已先晉升（W8-11），S5 隨下一次晉升上線。

## 3. 架構影響

- DB：一支觸發器函式、一支查帳函式、一欄、一支回填函式。Edge（`api/index.ts`、`admin-referral-tree.ts`、
  `_shared/admin-referral-contract.ts`）不動。
- 前端：`referralAudit.ts` 一個字串、`PaymentAuditList.tsx` 一行字串＋卡片層一行行動指引、`ReferralAuditSheet.tsx` 換線紀錄一行說明；
  `AdminReferralTree` 由 `MemberManagement.tsx:38` 靜態 import，字串進 admin lazy chunk、entry 應不變（實測確認）；PR 附 entry gzip 與總 JS raw 實測（預算 316.4／316.5 kB、1983.6／1984 kB，W7-12）。
- 安全：回填函式只授權 service_role；新欄位 `authenticated` 改不了（profiles 無 update 權限，`20261017000003`）。

## 4. UI/UX（W8-14＝C）

| 位置 | 現況 | 改為 |
|---|---|---|
| `referralAudit.ts:76` `REASON_TEXT.changed_after` | 付款後推薦關係有變動 | 推薦關係在付款後才寫入或有變動（含晚到開通） |
| `PaymentAuditList.tsx:55-58` 無法判定且有 expected | 依現況鏈為 {N}（僅供參考） | 現況推薦鏈為 {N}，付款當時可能不同（僅供參考） |
| `PaymentCard`（`PaymentAuditList.tsx:67` 起）新增，卡內任一代 undeterminable 時在三代清單前顯示**一次** | — | ⚠ 請停下回報業主，勿依現況補發（AlertTriangle 圖示＋文字、非 muted，沿「狀態一律圖示＋文字」`PaymentAuditList.tsx:18`；「回報業主」同 README〈補發漏發獎金〉第 2 步） |
| 換線紀錄區（`ReferralAuditSheet.tsx:530-532` 既有說明之後） | — | 這裡的時間是付款時點；晚到開通時資料實際寫入較晚 |

- 行動版：純文字列，無新元件。徽章串變長（約 30 字，`referralAudit.ts:86-88`）：實作時確認 Badge 在 360px 能換行，不能就改短標籤「無法判定：付款後才寫入」、把「含晚到開通」移到行動指引；PR 附 360px 截圖。
- `supabase/README.md`〈補發漏發獎金〉第 2 步（`:159-162`）補「含晚到開通（付款後才寫入）」。
- 用語：不出現「下線／上線」。

## 5. 階段切分

測試落點：觸發器與回填 → 新檔 `supabase/functions/api/referral-written-at.test.ts`（不加 `-db`，`.claude/rules/test-naming.md`）；
閘門 → `admin-referral-tree-db.test.ts`（既有 helper `paidChain`）；前端 → `referralAudit.test.ts`、`ReferralAuditSheet.test.tsx`。

| # | 階段 | 測試落點 | 驗證標準 |
|---|---|---|---|
| 1 | 欄位＋觸發器 | `referral-written-at.test.ts` | INSERT 帶推薦人、換推薦人 → `written_at = now()`；交易內設 `uknow.referred_by_changed_at` 為過去時點 → `changed_at`＝該時點、`written_at`＝now()；推薦人未變的 UPDATE 兩欄不動 |
| 2 | 回填 | 同上 | 四類列（付款交易內寫入且處理延遲／查無訂閱／註冊寫入／legacy null）各得預期值；重跑冪等；不改 `changed_at` 與 `updated_at`；回填後觸發器恢復（之後的 UPDATE 照常推進 updated_at） |
| 3 | 閘門 | `admin-referral-tree-db.test.ts` | 先跑既有套件確認全綠；新案明確同設 `changed_at`／`written_at`：情境 1（三代 undeterminable／changed_after、不標 recipient_mismatch、不計 missing）、2、3a／3b／3c（本人 paid）、4、5（回填列）、claim 事件無本人豁免、legacy null 不擋 |
| 4 | 前端文案 | `referralAudit.test.ts`、`ReferralAuditSheet.test.tsx` | 紅燈起點＝先改既有斷言 `referralAudit.test.ts:90`、`ReferralAuditSheet.test.tsx:432`；§4 四處文案；行動指引同卡多代無法判定只出現一次、無 expected 也出現；undeterminable 有 actual＋expected 時實發／現況鏈／指引三者都在；bundle 實測（entry 不變）與 360px 截圖附 PR |
| 5 | 文件同步（人工清單） | `check-spec-drift.py`（只證明不紅）、`check-migration-versions.py` | 規格書 §13.2 `:984`「推薦人在付款之後才變動**或才實際寫入（含晚到開通）**」與畫面寫停下回報、§8.3 末句補「另記實際寫入時點供查帳，自癒不看」；`supabase/README.md` 推薦樹段、〈補發漏發獎金〉第 2 步、〈預設推薦人未套用〉第 3 步 set_config 改用子查詢取 `completed_at`（不手貼）並在第 4 步註明本人那筆應照常判定；column comment |

## 6. 開放問題

全數已裁（W8-12～16）。資料題已回（正式站 53 位：付款交易內寫入 0、legacy null 0、default_referrer 告警 0；
develop 13 位：0／**8**／0）。無待裁項。建議（主 session 定）：晉升前主 session 重跑 (a)(c)，若出現付款交易內寫入或 default_referrer 告警，回報本 session 評估回填偏差。

## 7. 風險與回滾

- 最壞：閘門過寬讓大量正常付款變「無法判定」（例：本人豁免失效、預設推薦人首購全掉進無法判定）——
  階段 3 情境 2、3a～3c 防這個；上線後主 session 在正式站抽查 undeterminable 筆數前後差。
- 殘留（PR 內文明列，不在本工項）：
  - §8.3 自癒閘門不看 `written_at`：晚到換線後 D 的第 2 代若當初發獎失敗，自癒會依現況補給 N（動錢路徑，W8-16 第 9 波候選）。
  - 推薦邊單獨改線（3b 補邊、只改 edge 的手動 SQL）無時間戳，只靠現況 `referrer_mismatch`。
  - 回填對 repair／手動補綁列偏不保守（W8-15，正式站 0 列）。
  - 本人那筆照常判定時，換線紀錄可能同時寫「現有資料無法確認是否生效」（既有行為）。
  - migration 提交前毫秒級窗口內寫入的推薦人列 `written_at` 為 null（舊觸發器）→ 閘門放行；回填在同交易末段，提交後新觸發器接手。
- 回滾：新 migration `create or replace` 回 `20261116000004` 的 `admin_referral_evaluate_event` 與 `20261113000002` 的觸發器，
  **兩者一起回滾**（只回觸發器會讓之後的換線沒有 `written_at`、閘門靜默放行；若只回閘門後再重上，須重跑回填）。
  欄位留著無害；前端文案獨立回滾。不動錢、不動付款函式，回滾不影響金流。

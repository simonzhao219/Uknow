# 推薦獎勵剩餘缺口：首次發獎閘門 規劃書（r3）

<!-- plans-keep: 第 9 波 S9 跨 session 三段式鷹架（規劃→人審→/tdd-implement）；退場條件＝實作 PR 收尾時刪除，決策升級進規格書 §8.3／§13.2 與 supabase/README -->

出處：第 9 波 W9-15 P2-2、W9-16、W9-20、W9-21（`origin/claude/uknow-wave-9-lead:docs/plans/launch-wave-9/plan.md`）；#557 兩輪獨立審查留言；
W9-13／W9-14（閘門規則、「整筆三代不補、交人工」）。r1→r2→r3 的演進與審查處置見 `review.md`；舊版可 `git show 42cdb32:…/plan.md`。
行號以 origin/develop 61879fc 現算。

## 0. 一句話

讓**付款開通當下那一次發獎**也經過 `referral_event_gate`：晚到開通（或 repair 補綁預設推薦人）時，不再把三代獎金照「開通當下」的推薦鏈
發給付款後才換線的上游——首次發獎、§8.3 自癒、§13.2 查帳三者同一規則。

## 1. 使用者需求

**業主裁決**（主 session W9-21 15:02 UTC；本 session 互動選項 15:05、15:16 UTC，兩者不一致處以 15:16 擇定為準）：

| # | 題 | 定案 |
|---|---|---|
| Q1 | 被擋的首次發獎 | 整筆三代不發＋error 告警交人工（與 W9-13 一致） |
| Q2 | 被擋時任務計數／推薦王（3d） | **照做，只擋錢**（15:16 擇本 session 答案） |
| Q3 | U4 清 GUC 防線 | **不做**（15:16 擇 W9-21，維持 W9-13） |
| Q4 | 缺推薦碼被擋 | 維持一起擋（W9-13 Q3 不推翻）＋偵測後寫 error 告警 |
| Q5 | 告警等級 | error（推 LINE） |
| — | 會員端少一筆獎金 | 前端不改；supabase/README 列客服口徑「獎金審核中」（W9-21） |
| — | 流程 | 先重審規劃再施工（15:16）；`/tdd-implement` 由業主在本 session 親打 |

**現況缺口**（讀碼）：
1. **W9-15 P2-2**：發獎唯一入口 `apply_referral_side_effects`（`20261125000001:165`）→ `pay_referral_generations`，由 `process_successful_payment`
   3. 段呼叫。事件時點 `v_paid_at`＝`payuni_paid_at`（AuthDay/AuthTime 或 PayTime，缺時退回建單時點），鏈卻是呼叫當下讀的。開通晚於付款
   （notify 遺失 → `complete_paid_pending_order`，或對帳／結果頁經 `resolveOrderFromPayUni` → `process_successful_payment`）時，付款後換線的上游照拿。
2. **即時 notify 同型窗口**：同一支函式、同一窗口＝`now() − v_paid_at`，平常數秒；PayUni 重送、結果頁晚到時變長。閘門放共用函式一併涵蓋（驗收 E 釘住）。
3. **W9-16**：repair 的閘門（候選查詢 `20261207000001:203`、鎖後重判 `:250`）判在 3a-bis 之前，補綁的預設推薦人 D 的上游換線看不到（每代依 `reward_config`）。

**驗收情境**：
- **A** 晚到開通：付款後第 1 代換推薦人 → 開通、推薦碼照常；三代 0 筆；任務計數照做（`referral_pair_history` 有列）；error 告警一則。
- **B** 正常即時付款三代照發、無被擋告警：B1 付款人註冊帶碼；**B2 首購無推薦人、3a-bis 綁預設推薦人**；**B3 續費者新約 0d 換線**——
  B2／B3 各以「有 PayTime」與「無時點欄位（退回建單時點）」兩種回應跑（本人豁免靠 changed_at 與付款時點精確相等，這是最大回歸風險）。
- **C** W9-16：repair 補綁 D、D 的上游在付款後換過 → 推薦碼、推薦人、推薦邊照補；三代 0 筆；告警一則（來自 apply，不是 repair 候選查詢）。
- **D** 同一被擋事件重跑（固定付款時點再呼叫 apply）→ 告警仍一則。
- **E** 即時路徑：付款數分鐘後才處理、期間上游換線 → 與 A 同結果。
- **F** 獎金已發過的事件、事後上游換線再重跑 → 不寫被擋告警、已發的不動。
- **G** 閘門本身擲錯 → fail-closed：不發、推薦碼與推薦邊保留、告警 reason=`gate_error`。
- **H**（循環 B）被閘門擋在 repair 候選外且缺推薦碼 → repair 後寫 error 告警一則；再跑不重寫；推薦碼仍不補（W9-13 Q3）。

**不做**：不回填、不追討歷史已發獎金；不重建付款當下的鏈；不改 `referral_event_gate` 規則本體；不動 `claim_referral_king_reward`
（claimed_at＝now()，無窗口）；不動 Edge、前端；不做 U4。

## 2. 系統設計

**migration 1 支**（版本號 > `20261208000001`，施工時現算＋`check-migration-versions.py`），重定義三支函式：

1. **`log_referral_reward_gated(p_referee, p_subscription_id, p_reason, p_recipients)`**（新）
   - 已有該事件任一代 `referral_reward` 列 → 不寫（當初發過、之後才換線，不是待判定；部分代當初失敗者已有【獎金未發・請開 Claude 補發】告警）。
   - 去重：`source='apply_referral_side_effects'`、`resolved_at is null`、`kind='reward_gated'`、同 `referee`＋`subscription_id`（`is not distinct from`）。
     同一付款人在 apply 內已持 profiles 鎖，check-then-insert 不會雙寫。人工標處理後若同事件再被擋（不會：repair 候選閘門已擋）——README 註明。
   - message（W6-24 前 60 字）：`【獎金未發・請開 Claude 判定】單號 <20 碼> 三代獎金未發：<原因句>，…下一步…〈補發漏發獎金〉第 2 步…`。
     前綴 19＋「單號 」3＋單號 20＋「 三代獎金未發」7＝49 字，原因句在 60 字外（UI/UX r2 #A1 接受：LINE 預覽看得到行動＋單號＋後果，原因在全文）。
     原因句逐字重用後台 `referralAudit.ts`：`changed_after`／`referrer_mismatch`；`gate_error`＝「閘門判定出錯」。
   - context：`kind`、`referee`、`subscription_id`、`trade_no`、`reason`、`recipients`（判定當下第 1～3 代）。
   - 寫入失敗：外層包例外後**再試一次最精簡的 `log_system_alert`**（只帶前綴＋單號＋referee，不查去重），仍失敗才 raise warning（系統 r2 P2）。
2. **`apply_referral_side_effects`**（基準 `20261125000001`）唯一差異：3b 之後新增 3b-bis 閘門，3c 移入 `if v_gate_reason is null`。
   - 3b-bis：子交易內 `v_recipients := array_agg(referral_award_chain…)`、`v_gate_reason := referral_event_gate(p_user_id, coalesce(p_paid_at, now()), v_recipients)`；
     擲錯 → `gate_error`（fail-closed）。
   - 被擋：`applied` 加 `'reward_gated'`（無讀取者，grep 確認）、呼叫 1；**3a、3a-bis、3b、3d 照做**（Q2）。
   - 本人豁免沿用規則現成的（0d／3a-bis 以付款時點寫 changed_at），不新增例外。
3. **`repair_orphaned_payments`**（基準 `20261207000001`）唯一差異：迴圈**後**（不論有無候選）加缺碼告警段，整段包例外：
   - 條件：該會員有 `completed` 付款、無 `active` 推薦碼。
   - message：`【推薦碼未建立・請開 Claude 補建】單號 <最新一筆已完成單> 會員已付款但沒有推薦碼，自動補建未完成。…〈補建推薦碼〉`；
     context：`kind='referral_code_missing'`、`referee`（與 reward_gated 同鍵名）、`trade_no`。單號在 LINE 上唯一識別會員；不放姓名（外部通道）。
   - **去重（需求 r2 P1-3）**：同會員已有 `kind='referral_code_missing'` 的告警（**不論是否已處理**），且其後沒有新的已完成付款 → 不寫。
     避免業主裁「不補」標處理後，每次載入個人頁重推 LINE。補碼後條件自然不成立。
   - 候選查詢、鎖後重判、迴圈本體不動。同次呼叫若 apply 失敗（已有 repair error 告警）會多一則缺碼告警——可接受，README 註明。

## 3. 架構影響

- 動：上述三支 SQL 函式；不動 `referral_event_gate`／`referral_heal_gate_ok`、`process_successful_payment`、`complete_paid_pending_order`、
  `pay_referral_generations`、`track_referred_by_change`、Edge、前端。
- 效能：每筆付款多 1 次 chain（3 次 PK 查）＋2 個 exists；repair 每次多 2 個以 `user_id` 篩的 exists（有索引）。
- 安全：新函式 security definer、revoke public/anon/authenticated（service_role 依 default privileges 持 EXECUTE）。
- 已知取捨（業主 Q2）：被擋時 3d 照做，`referral_pair_history` 與推薦王 credit 記給**現況**第 1 代。付款人本人在付款後被別的路徑改推薦人時，
  任務計數與推薦王 credit 會記給現況推薦人（不是付款當下那位）；`referrer_mismatch`（第 1、2 代資料不一致）時第 1 代＝付款人自己的推薦人，3d 正確。
  撤銷方法寫進 README〈補計任務進度〉。〔需人工裁決：是否接受推薦王 credit 依現況計——系統 r2 提出，業主 Q2 已選照做，列給主 session 確認〕

## 4. UI/UX

無畫面變更。後台推薦樹對被擋事件本來就判「無法判定」並寫「請停下回報業主，勿依現況補發」。`gate_error` 後台無對應標籤（查帳依現況重判，
可能顯示「缺漏」）——README 註明「有 reward_gated 告警的事件，人工補發前先看告警」。

**會員端客服口徑**（W9-21；UI/UX r2 #D）寫進 README〈補發漏發獎金〉：
- 裁決前：「這筆獎金審核中」；原因（他人推薦關係變動）**僅供內部，不對會員說**。
- 裁補後：「審核完成，獎金已入帳」；裁不補後：「審核完成，這筆付款不符合發放條件」。
- 會員可能看到任務進度有動、點數沒入帳（3d 照做）——同一口徑。前端 `RewardHistory.tsx`／`ReferralStats.tsx` 無「處理中」類顯示（施工時核對並記入 PR）。

## 5. 階段切分

雲端容器跑不了 DB 測試，紅燈以 CI api-tests 為證；合成兩個紅綠循環，同一 PR。

| 循環 | 內容 | 測試落點 | 綠燈條件 |
|---|---|---|---|
| A | 閘門＋被擋告警（§2-1、2-2） | `referral-first-award-gate.test.ts`：驗收 A、B1～B3、C～G；`self-heal-upstream-gate.test.ts` fixture 校正 | **全 api-tests 綠**（含下列 fixture 盤點） |
| B | repair 缺碼告警（§2-3）＋文件 | 同檔驗收 H；改寫 `self-heal-upstream-gate.test.ts`「缺推薦碼＋上游事後換線」案加告警斷言 | 全 api-tests 綠；spec-drift、test-names、document-naming 綠 |

**循環 A 紅燈現況**：`b2aaace2` 已推，CI `710 passed | 5 failed`——A、C、D、E 為斷言紅；G 為測試自身錯（注入的 `create or replace` 沒帶原參數名，
`cannot change name of input parameter "p_user"`）。續作時先 `scripts/tdd-unlock.sh`（check 綠）解鎖、修 G、補 B2／B3，另起紅燈 commit 再推。

**fixture 盤點**（架構 r1 #4、r2 P1）——會因閘門改變發獎結果的形狀＝「付款人以推薦碼註冊（changed_at＝now）＋回溯付款時點且斷言獎金」：
- 要改：`self-heal-upstream-gate.test.ts`「付款人晚寫入且未豁免」（已於 b2aaace2 改，CI 綠）。
- 不受影響（讀碼＋b2aaace2 CI 實證 710 passed）：`referral-king-month-key`（只斷言月份 key；Q2 照做）、`default-referrer:271`、`renewal-referrer-intent:171`
  （本人豁免、新推薦人無推薦人）、`duplicate-payment:191`（無推薦人）、`subscription-period`（不斷言獎金）、`payment-closeout:148/214`（`p_paid_at=now()`）、
  `referral-reward-failure-alert:214`（推薦人先寫、付款後才呼叫、`now()`）、`complete-paid-pending-orders`（無時點欄位，付款時點＝建單＝註冊後）。
- 注意：b2aaace2 CI 是「無閘門」的舊碼；循環 A 綠燈才是閘門上線後的實證。共用 helper：`backdateReferrer` 先留在新測試檔，
  第二支需要時再搬 `test-helpers.ts`。

**文件同步清單**（需求 r2 P1-2，循環 B）：
- 規格書 §8.3：首次發獎同一閘門、被擋只擋三代（3a/3a-bis/3b/3d 照做、記給現況推薦人）、兩則新告警、客服口徑與「推薦人看不到該筆」已知行為；§13.2 L990 一帶補「首次發獎同一閘門」。
- supabase/README：函式表（新函式、apply／repair 說明）、〈補發漏發獎金〉（新前綴、gate_error 先看告警、客服口徑、人工補發依冪等鍵）、
  〈補建推薦碼〉（L335「不推 LINE」改寫、新告警、去重語意、與 apply 失敗告警可能並存）、〈補計任務進度〉（被擋事件 3d 記給現況推薦人時的撤銷）、migration 表。
- 跑 `check-spec-drift.py`、`check-test-names.py`、`check-document-naming.py`。

## 6. 資料題（主 session 代跑，唯讀；正式站在晉升後）

判準：(a) 的即時組（`late=false`）**非 0 即停**、交業主看誤擋原因再決定是否上線；晚到組非 0 屬預期（就是要擋的），列筆數給業主。
(b)／(c) 非 0 列給業主看是否需放寬（例如 fallback 時點加緩衝），不擋開工。

```sql
-- (a) 依新閘門「首次發獎當下」會被擋的事件：窗口 (付款時點, 開通時點] 內鏈上有人寫推薦人（付款人本人以付款時點寫入者豁免）
--     現況鏈與現況時間戳近似：窗口後又換線者會漏算（下界）；未量 referrer_mismatch（見 (c)）。全表 lateral 偏重，請設 statement_timeout。
--     零筆時輸出無列（group by）。
with ev as (
  select po.transaction_id, po.user_id, po.completed_at as paid_at, s.created_at as opened_at,
         (s.created_at > po.completed_at + interval '5 minutes') as late
  from public.payment_orders po join public.subscriptions s on s.source_payment_order_id = po.id
  where po.status = 'completed'
), chain as (
  select ev.*, c.recipient_id from ev cross join lateral public.referral_award_chain(ev.user_id) c
  where c.generation <= 2 and c.recipient_id is not null
)
select late, count(distinct transaction_id) as gated_events from (
  select ev.transaction_id, ev.late from ev join public.profiles pr on pr.id = ev.user_id
   where (pr.referred_by_changed_at > ev.paid_at and pr.referred_by_changed_at <= ev.opened_at)
      or (pr.referred_by_written_at > ev.paid_at and pr.referred_by_written_at <= ev.opened_at
          and pr.referred_by_changed_at is distinct from ev.paid_at)
  union all
  select ch.transaction_id, ch.late from chain ch join public.profiles pr on pr.id = ch.recipient_id
   where greatest(pr.referred_by_changed_at, pr.referred_by_written_at) > ch.paid_at
     and greatest(pr.referred_by_changed_at, pr.referred_by_written_at) <= ch.opened_at
) x group by late;

-- (b) 付款時點退回建單時點的已完成單（payuni_paid_at 走 fallback；上界——非 payuni 路徑完成的歷史單也會被算進）
select count(*) from public.payment_orders
where status = 'completed' and completed_at = created_at;

-- (c) 可能當第 1、2 代的人（有 active 推薦碼）會員資料推薦人與推薦邊不一致（上界：閘門只看鏈上實際出現者）
select count(distinct pr.id) from public.profiles pr
join public.referral_codes rc on rc.user_id = pr.id and rc.status = 'active'
left join public.referral_edges e on e.referee_user_id = pr.id
where pr.referred_by_user_id is distinct from e.referrer_user_id;
```

## 7. 風險與回滾

- **最壞情況**：閘門誤擋正常即時付款 → 三代不發、有 error 告警與後台「無法判定」可追、人工依冪等鍵補（不會重複發）。只會少發，不會多發。
  已知會多擋：付款時點退回建單時點（§6 (b)）、推薦人資料不一致（§6 (c)）、PayUni 秒級時點與 DB 時鐘偏差（上游須在同秒內換線，極罕見）。
- **對正常即時付款的行為改變**：讀碼推論為無；驗收 B1～B3 逐筆釘住。
- **閘門與發獎之間上游換線**（毫秒級 TOCTOU）：同 W9-15 nit-2，記已知限制。
- **回滾**：新 migration 把三支重定義回基準（apply←`20261125000001`、repair←`20261207000001`）並 drop 新函式；無資料搬移、無 schema 變更。

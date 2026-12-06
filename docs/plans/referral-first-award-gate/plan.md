# 推薦獎勵剩餘缺口：首次發獎閘門 規劃書

<!-- plans-keep: 第 9 波 S9 跨 session 三段式鷹架（規劃→人審→/tdd-implement）；退場條件＝實作 PR 收尾時刪除，決策升級進規格書 §8.3／§13.2 與 supabase/README -->

出處：第 9 波 W9-15 P2-2、W9-16、W9-20（`origin/claude/uknow-wave-9-lead:docs/plans/launch-wave-9/plan.md`）；
#557 兩輪獨立審查留言（P2-2、「殘留」段）；W9-13／W9-14（閘門規則與「整筆三代不補、交人工」）。
行號一律以本分支基準（origin/develop 7a30135）現算。

## 0. 一句話

讓**付款開通當下的那一次發獎**（不只事後自癒）也經過 `referral_event_gate`，晚到開通時不再把三代獎金照「開通當下」的推薦鏈發給付款後才換線的上游——自癒、後台查帳、首次發獎三者同一規則。

## 1. 使用者需求

- 規格書：§8.2（每筆付款發三代）、§8.3（自癒閘門＝§13.2 查帳閘門，W9-13）、§13.2（無法判定）。
- 現況缺口（皆為讀碼確認，證據等級＝程式碼路徑；未做 DB 實證，實證放階段 1 紅燈）：
  1. **W9-15 P2-2**：發獎唯一入口是 `apply_referral_side_effects`（`20261125000001:165`）→ `pay_referral_generations`，
     由 `process_successful_payment` 3. 段呼叫（`20261117000001`）。事件時點 `v_paid_at`＝`payuni_paid_at`（PayUni AuthDay/AuthTime），
     但鏈是**呼叫當下**讀的。開通晚於付款時（notify 遺失 → `complete_paid_pending_order` 或對帳／結果頁經 `resolveOrderFromPayUni`
     → `process_successful_payment`），付款後第 1、2 代換線就照新鏈發；後台事後判「無法判定」、自癒也不補，錢卻已發出。
  2. **即時 notify 路徑同型窗口**：同一支函式、同一個窗口＝`now() − v_paid_at`，平常是數秒（notify 延遲）；PayUni 重送 notify、
     結果頁晚到時會變長。兩條路徑沒有結構差異，**閘門放在共用函式就一併涵蓋**，不另分路徑處理。
  3. **W9-16**：`repair_orphaned_payments` 的閘門（候選查詢＋鎖後重判，`20261207000001:194、247`）在 `apply_referral_side_effects`
     之前判；付款人當時沒推薦人 → 收獎人全 null → 只驗本人。之後 3a-bis 補綁預設推薦人 D，D 的上游在付款後換過線也照現況發（最多約 200 點）。
- 驗收情境：
  - A. X 在 t 付款、notify 遺失；第 1 代 R1 在 t 之後換推薦人；X 經 `complete_paid_pending_order` 開通 → 訂閱照建、推薦碼照建，
    **三代獎金 0 筆**，寫一則 error 告警交人工；後台該付款判「無法判定」（與現況一致）。
  - B. 正常即時付款（含首購 3a-bis 套用預設推薦人、續費者新約 0d 換線）→ 三代照發，與現況逐筆相同。
  - C. W9-16：X 首購周邊失敗未綁推薦人；之後 D 的推薦人換線；X 載入個人頁觸發 repair → 補綁 D、建推薦連結，三代 0 筆、告警一則。
  - D. 同一事件被擋後重跑（repair、重送 notify）不重複告警。
- 不做：
  - 不回填、不追討歷史已發的獎金（資料題見 §6 Q7，有就交人工）。
  - 不重建「付款當下的推薦鏈」（推薦邊沒有時間戳，W9-13 已定只能整筆交人工）。
  - 不動即時領取 `claim_referral_king_reward`（claimed_at＝now()，無晚到窗口；#557 審查已掃）。
  - 不動 Edge、前端（前端預算已滿）。

## 2. 系統設計

- **閘門位置**：`apply_referral_side_effects` 在 3a（推薦碼）、3a-bis（預設推薦人）、3b（推薦邊）**之後**、3c（三代）**之前**，
  呼叫 `referral_heal_gate_ok(p_user_id, coalesce(p_paid_at, now()))`（`coalesce` 同 3a-bis 既有寫法；正式呼叫端都帶值）。
  放這裡的理由：唯一發獎入口——即時、晚到開通、repair 三條路徑一次涵蓋；且在 3a-bis 之後，補綁的 D 進得了收獎人（W9-16）。
- **被擋時**（Q1、Q2）：跳過 3c（與 3d，待 Q2），寫一則 error 告警（推 LINE），回傳 `applied` 帶 `'reward_gated'`、`reason`。
  付款開通、訂閱、推薦碼、預設推薦人、推薦邊照常（皆付款人自身狀態，與事件時點無關）。
- **本人豁免沿用**：0d／3a-bis 以付款時點寫 changed_at（`20261117000001` 0d、`20261125000001` 3a-bis），gate 的本人豁免成立
  → 驗收 B 不受影響。這是規則現成的，不新增例外。
- **告警**：新函式 `log_referral_reward_gated(p_user, p_sub, p_reason)`（或併入既有 `log_referral_reward_failure` 的分支，施工時擇一，以不改既有
  message 格式為準）。message 前 60 字依 W6-24：`【獎金暫緩・請開 Claude 判定】單號 <trade_no> 三代獎金未發：付款後推薦關係有變動…`，
  下一步指向 supabase/README〈補發漏發獎金〉第 2 步（業主裁補或不補）。context：`kind=reward_gated`、`user_id`、`subscription_id`、
  `trade_no`、`reason`（changed_after／referrer_mismatch）、`recipients`（判定當下的 chain）。**同一 subscription 未處理的就不重寫**。
- **repair 端**（Q4）：建議缺推薦碼分支 (a) 移出閘門，只有獎金分支 (b) 留閘門；(a) 進來的事件由 apply 內的閘門擋獎金並告警
  ——同時解掉「缺碼被擋只寫 warning」。不採 Q4 建議則 repair 不動。
- **U4 防線**（Q3）：`track_referred_by_change` 讀到 `uknow.referred_by_changed_at` 後以 `set_config(..., '', true)` 清掉，
  同交易後續沒設時點的寫入回到 `now()`。
- **migration**：1 支（版本號施工時現算＋`check-migration-versions.py`）。基準：`apply_referral_side_effects`＝`20261125000001`、
  `repair_orphaned_payments`＝`20261207000001`、`track_referred_by_change`＝`20261201000001`；各段檔頭寫「基準與唯一差異」。
- **鎖**：閘門只讀 profiles／edges，不取鎖、不改既有鎖序（付款人 profiles 已在 apply 開頭 for update）。閘門與發獎之間上游換線的毫秒級
  TOCTOU 同 W9-15 nit-2，記已知限制。

## 3. 架構影響

- 動：`apply_referral_side_effects`（發獎前一行判斷＋被擋分支）、可能 `repair_orphaned_payments`（Q4）、`track_referred_by_change`（Q3）、新告警函式。
- 不動：`referral_event_gate`／`referral_heal_gate_ok` 規則本體（單一實作，W9-13）、`process_successful_payment`、`complete_paid_pending_order`、
  `pay_referral_generations`、Edge、前端。
- 效能：每筆付款多一次 chain（3 次 PK 查）＋2 個 exists，可忽略。
- 安全：新函式 security definer、revoke public/anon/authenticated（service_role 依 default privileges 持有 EXECUTE，措辭照 W9-15 nit-1）。

## 4. UI/UX

無畫面變更。後台推薦樹對被擋事件本來就判「無法判定」並寫「請停下回報業主，勿依現況補發」，與新行為一致。
告警文案為業主看的 LINE 推播，用語照 W5-53（推薦人／您推薦的會員），不出現「下線」。

## 5. 階段切分

測試落點皆為 `supabase/functions/api/referral-first-award-gate.test.ts`（新檔，DB 測試；CI api-tests 軌跑，本機拉不到映像時以 CI 紅燈為證）。

| # | 階段 | 測試 | 驗證標準 |
|---|---|---|---|
| 1 | 首次發獎閘門 | 驗收 A（晚到開通、R1 付款後換線）、C（W9-16 repair 補綁 D 後 D 上游換線）紅；正向對照 B（即時首購、3a-bis、0d 新約換線）綠 | A、C 三代 0 筆；B 與現況逐筆相同；既有 api-tests 全綠 |
| 2 | 被擋告警與去重 | A 被擋後一則 error、message 前綴與 context 鍵；重跑（repair／再呼叫 apply）不重寫 | 恰一則、`kind=reward_gated` |
| 3 | （Q4＝建議時）repair 缺碼分支脫鉤 | 被擋事件＋缺推薦碼 → repair 補建碼、獎金 0、告警一則 | 改寫 S4 的「缺碼一併被擋」案 |
| 4 | （Q3＝做時）U4 防線 | 同交易先設 GUC 寫推薦人、再無 GUC 寫 → 第二筆 changed_at＝now() | 改寫 `self-heal-upstream-gate.test.ts` 釘現行行為的 U4 案 |
| 5 | 文件 | — | 規格書 §8.3（首次發獎同閘門、被擋處置）、§13.2（措辭）、supabase/README〈補發漏發獎金〉加新告警入口、〈補建推薦碼〉、函式表；`check-spec-drift.py`、`check-test-names.py` 綠 |

## 6. 開放問題

- [ ] **Q1 被擋的首次發獎怎麼處理**：A（建議）整筆三代不發＋error 告警交人工，與 W9-13 一致；B 照發＋告警（只補可見性）；C 只擋第 2、3 代（第 1 代＝付款人自己的推薦人照發）。
- [ ] **Q2 被擋時任務 +1／推薦王對帳（3d）**：A（建議）一併擋——付款人本人在付款後被改推薦人時第 1 代也不可信，交人工依〈補計任務進度〉；B 照做（只擋錢）。
- [ ] **Q3 U4 防線（觸發器用過即清）**：A（建議）做——一行、無行為改變、測試改寫 2 案；B 不做（S4 調查：現行無觸發路徑）。
- [ ] **Q4 缺推薦碼被擋**：A（建議）repair 的缺碼分支移出閘門（推翻 W9-13 Q3），碼照補、獎金仍擋並推 error 告警——順帶解決「只寫 warning」；
      B 維持一起擋，只在 repair 偵測到「缺碼且被擋」時寫 error 告警（每次載入個人頁都會判，需去重）；C 不做。
- [ ] **Q5 告警等級**：A（建議）error 推 LINE（錢待人工判定）；B warning（不推）。
- [ ] **Q6 規格書 §8.2 表**：A（建議）表不動，§8.3 加一段「首次發獎同一閘門」；B 表加註腳。
- [ ] **Q7 資料面（請主 session 代跑，唯讀；正式站在晉升後跑，`referral_heal_gate_ok` 晉升前只在 develop）**：

```sql
-- (a) 晚到開通規模：開通（訂閱建立）比付款晚 >5 分的已完成單，及其中依新閘門會被擋的筆數
select count(*) as late,
       count(*) filter (where not public.referral_heal_gate_ok(po.user_id, po.completed_at)) as late_gated
from public.payment_orders po
join public.subscriptions s on s.source_payment_order_id = po.id
where po.status = 'completed' and s.created_at > po.completed_at + interval '5 minutes';

-- (b) 全部已完成付款依新閘門會被擋的筆數（＝後台「無法判定」，預期 0；非 0 的列交業主看，不回填）
select po.transaction_id, po.user_id, po.completed_at, s.created_at as opened_at,
       public.referral_event_gate(po.user_id, po.completed_at,
         (select array_agg(c.recipient_id order by c.generation) from public.referral_award_chain(po.user_id) c)) as reason
from public.payment_orders po
join public.subscriptions s on s.source_payment_order_id = po.id
where po.status = 'completed' and not public.referral_heal_gate_ok(po.user_id, po.completed_at);

-- (c) 付款時點退回建單時點（PayUni 回應缺 AuthDay 與 PayTime）的已完成單：這類事件時點最多早 3 天，閘門可能多擋
select count(*) from public.payment_orders
where status = 'completed'
  and coalesce(payuni_response->>'AuthDay', '') !~ '^\d{8}$'
  and coalesce(payuni_response->>'PayTime', '') = '';

-- (d) 可能當第 1、2 代的人（有 active 推薦碼）會員資料推薦人與推薦邊不一致：非 0 則這些人的推薦對象付款會被擋
select count(*) from public.profiles pr
join public.referral_codes rc on rc.user_id = pr.id and rc.status = 'active'
left join public.referral_edges e on e.referee_user_id = pr.id
where pr.referred_by_user_id is distinct from e.referrer_user_id;
```

## 7. 風險與回滾

- **最壞情況**：閘門誤擋正常即時付款 → 該筆三代獎金不發、但有 error 告警與後台「無法判定」可追、人工可依冪等鍵補（不會重複發）。
  已知會多擋的情形：(c) 付款時點退回建單時點、(d) 推薦人資料不一致——規模由 Q7 量；皆為「少發待人工」，不會多發。
- **對正常即時付款的行為改變**：讀碼推論為無（本人豁免成立；上游在付款後數秒內換線才會擋）；以階段 1 正向對照逐筆釘住。
- **回滾**：新 migration 重定義回基準版本（`apply_referral_side_effects`←`20261125000001`、`repair_orphaned_payments`←`20261207000001`、
  `track_referred_by_change`←`20261201000001`），無資料搬移、無 schema 變更。

## 8. r2 修訂（業主裁決＋審查 r1 處置，2026-12-06）

**裁決**：主 session 轉述 **W9-21**（15:02 UTC）與業主在本 session 的互動選項（15:05、15:16 UTC）有兩處不一致，業主 15:16 UTC 於本 session 定案：
Q1＝整筆三代不發＋error 告警（沿用【獎金未發・請開 Claude 判定】）；Q2＝**照做，只擋錢**（任務計數／推薦王照做，業主選本 session 的答案）；
Q3＝**U4 防線不做**（業主選 W9-21，維持 W9-13）；Q4＝維持一起擋＋偵測後寫 error 告警（W9-13 Q3 不推翻）；Q5＝error；
會員端少一筆獎金＝supabase/README 補救手冊列客服口徑「獎金審核中」，前端不改（W9-21）。
流程：業主 15:16 UTC 選「先重審 plan r2 再施工」——本節修完重跑 `/review-plan`、回報主 session，再由業主在本 session 親打 `/tdd-implement`。
（業主 15:05 UTC 已打過一次 `/tdd-implement`，循環 A 紅燈 b2aaace2 已推、產品碼未提交；重審後續用該紅燈或依審查調整。）
本節優先於 §2～§6 的舊敘述。

- **閘門（§2，審查 #1、#14）**：apply 在 3b 之後、3c 之前，以 `referral_event_gate(p_user, coalesce(p_paid_at, now()), chain)` 取原因（同規則、
  多拿原因字串；chain 取法同 `referral_heal_gate_ok`）。整段包自己的 begin/exception：閘門出錯 → `reason='gate_error'`，**fail-closed**（視為被擋）。
- **被擋時（Q1、Q2，審查 #5）**：只跳過 3c（三代）；3a、3a-bis、3b、3d **照做**——3d 只動第 1 代（付款人自己的推薦人）的任務計數與推薦王，
  照做才不會漏寫 `referral_pair_history`、日後把這位推薦對象算進較晚月份。3b 照寫是付款人自身的現況連結（3c 不發的理由是「付款當下的鏈不可考」，
  不是現況連結錯）。已知取捨：付款人本人在付款後被別的路徑改推薦人時，任務計數記給現況推薦人（交人工時一併看）。
- **告警（Q5，審查 #2、#13、#15、#16、#17）**：新函式 `log_referral_reward_gated`，`source='apply_referral_side_effects'`、error、
  message 前綴 **【獎金未發・請開 Claude 判定】單號 <trade_no> 三代獎金未發**（沿用「獎金未發」家族，README 查詢 `like '【獎金未發%'` 照樣撈得到），
  後接原因句（重用後台 `referralAudit.ts` 的文案：`changed_after`＝「推薦關係在付款後才寫入或有變動（含晚到開通）」、
  `referrer_mismatch`＝「推薦人資料兩處不一致」；`gate_error`＝「閘門判定出錯」）與下一步〈補發漏發獎金〉第 2 步。
  context：`kind=reward_gated`、`referee`、`subscription_id`、`trade_no`、`reason`、`recipients`。
  **去重**：同 source、`resolved_at is null`、`kind=reward_gated`、同 `referee`＋`subscription_id`（null 用 `is not distinct from`）就不重寫；
  **該事件已有任一代 referral_reward 列就不告警**（已發過的事件不是待判定）。告警整段包例外，失敗只 raise warning。
- **repair（Q4，審查 #3）**：候選查詢與重判**不動**（維持 W9-13 Q3：缺碼與獎金一起擋）。迴圈後若該會員**有已完成付款卻仍無 active 推薦碼**，
  寫 error 告警 `【推薦碼未建立・請開 Claude 補建】單號 <最新一筆已完成單>…`（`source='repair_orphaned_payments'`、`kind=referral_code_missing`，
  同會員未處理就不重寫）。會員載入個人頁才觸發；人工標處理後若仍缺會再寫一則（README 說明）。不涉歷史訂閱逐張進 apply，無洗版疑慮（審查 #2 的情境只在推翻 Q3 時成立）。
- **U4（Q3，審查 #7）**：不做（業主 15:16 UTC）；`self-heal-upstream-gate.test.ts` 的 U4 兩案維持釘現行行為。
- **既有測試 fixture（審查 #4）**：盤點結果——會因新閘門改變發獎結果的只有「付款人剛以推薦碼註冊（changed_at＝now）＋回溯付款時點」者：
  `self-heal-upstream-gate.test.ts` 的「付款人晚寫入且未豁免」等用 `payTimeMinutesAgo` 且付款人帶推薦碼者。改法：前置把付款人（及上游）的
  `referred_by_changed_at`／`referred_by_written_at` 校到付款時點之前（直接 UPDATE 這兩欄不觸發觸發器）。其餘回溯時點的檔：
  `referral-king-month-key`（只斷言月份 key，Q2 照做不受影響）、`default-referrer:271`／`renewal-referrer-intent:171`（本人豁免，上游無推薦人）、
  `duplicate-payment:191`、`subscription-period`（無推薦人或不斷言獎金）——讀碼判定不受影響，以 CI 為準。`applied` 回傳無任何讀取者（grep 確認），
  新增 `'reward_gated'` 元素不破契約（審查 #10）。
- **驗收 E（審查 #6）**：即時路徑（`process_successful_payment` 直呼、PayTime＝數秒前）上游在付款後換線 → 同樣三代 0 筆＋告警。正式呼叫端
  （`process_successful_payment`、repair）皆帶非 null 付款時點（讀碼確認）。
- **會員端（審查 #12、W9-21）**：被擋時推薦人看不到這筆獎金，直到人工裁補。客服口徑寫進 supabase/README〈補發漏發獎金〉：
  會員詢問時回「這筆獎金審核中」（付款後推薦關係有變動，正由人工核對）。前端不動（預算已滿）；規格書 §8.3 記這個已知行為。
- **Q7 資料題（審查 #8、#9、nit 22）改為窗口版**（主 session 代跑，唯讀）：

```sql
-- (a) 依新閘門「首次發獎當下」會被擋的事件：窗口 (付款時點, 開通時點] 內鏈上有人寫推薦人（付款人本人以付款時點寫入者豁免）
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
-- 註：用現況鏈與現況時間戳近似；窗口後又換線者會漏算（下界）。

-- (b) 付款時點退回建單時點的已完成單（payuni_paid_at 走 fallback）
select count(*) from public.payment_orders
where status = 'completed' and completed_at = created_at;

-- (c) 可能當第 1、2 代的人（有 active 推薦碼）會員資料推薦人與推薦邊不一致
select count(distinct pr.id) from public.profiles pr
join public.referral_codes rc on rc.user_id = pr.id and rc.status = 'active'
left join public.referral_edges e on e.referee_user_id = pr.id
where pr.referred_by_user_id is distinct from e.referrer_user_id;
```

- **階段（取代 §5）**：雲端容器跑不了 DB 測試（friction-log 2026-11-30／12 月：映像被 proxy 擋），紅燈以 CI api-tests 為證；為省 CI 來回，
  合成兩個紅綠循環——**循環 A＝階段 1＋2**（閘門、被擋告警與去重、驗收 A／B／C／D／E、fixture 校正）、**循環 B＝階段 3**（缺碼告警；階段 4 U4 取消）；
  文件（階段 5）隨循環 B 的綠燈 commit 一起。

# 推薦獎勵剩餘缺口：首次發獎閘門 規劃書審查報告（r1）

<!-- plans-keep: 第 9 波 S9 三段式鷹架；退場條件＝實作 PR 收尾時與 plan.md 一起刪除 -->

四視角 fresh-context subagent 審 `plan.md`（commit 42cdb32）。聚合只去重、排序，**不改判**；嚴重度照 reviewer 原判。
皆為讀碼推論，未跑 DB。

## 審查結論

| 視角 | P0 | P1 | P2 | nit | 無缺口面向 |
|---|---|---|---|---|---|
| 系統 | 0 | 4 | 4 | 3 | 本人豁免等價性（0d／3a-bis）、鎖序與 TOCTOU、repair 內外層不重複告警、冪等鍵、權限、回滾 |
| 架構 | 0 | 4 | 3 | 2 | 模組邊界、鎖序、閘門單一實作（沿用 `referral_event_gate`）；基準版本皆已確認為最新 |
| UI/UX | 0 | 2 | 3 | 1 | 後台推薦樹呈現與 §13.2 一致、不需改前端 |
| 需求 | 0 | 4 | 3 | 2 | 無硬編金額；被擋整筆三代不發對得上 §8.3／W9-13 |

## 發現清單（依嚴重度排序；同一缺口多視角命中者合併並標來源）

### P1

1. [P1]〔§2 閘門位置〕（系統）閘門是未包例外的裸呼叫；拋例外會讓 apply 整段回滾，連 3a 推薦碼、3a-bis 綁定、3b 推薦邊一起消失，比現況糟
   → 閘門＋被擋告警自成 begin/exception，出錯 fail-closed（視為被擋、reason=`gate_error`、寫 error），加測試。
2. [P1]〔§2 被擋時、Q4〕（系統）被擋前沒查「這筆事件獎金其實已發過」；Q4=A 時 repair 對缺碼會員的**每張歷史訂閱**都進 apply，
   上游事後換過線的舊單各推一則「三代獎金未發」→ LINE 洗版
   → 被擋分支先查 reward_transactions 該 subscription_id 已有任一代就靜默；或缺碼補建只對最新一張訂閱；加「歷史單已發過的缺碼會員」測試。
3. [P1]〔§6 Q4、§2 repair 端〕（需求＋架構）推翻 W9-13 Q3 的理由不足；Q4-B 同樣解掉「只寫 warning」且不動裁決。A 的實作也不完整：
   候選查詢要分 (a)／(b)、鎖後重判要分流、(a)+(b) 同時成立未定義；連動要改規格書 §8.3「缺推薦碼…一併被擋」、README 函式表與〈補建推薦碼〉、S4 的「缺碼一併被擋」測試
   → 補當初取捨與「為什麼現在值得改」，A／B 交業主裁，不默認 A；選 A 則明寫「repair 預閘門只管 (b)，(a) 全交 apply 閘門」並列受影響檔。
4. [P1]〔§5 階段 1、§7〕（架構＋系統 nit）既有 DB 測試大量以「剛註冊（changed_at／written_at＝now）＋回溯付款時點」造資料，
   新閘門會判付款人 changed_after 而靜默不發獎：`referral-king-month-key.test.ts:106`、`self-heal-upstream-gate.test.ts:105-180`、
   `default-referrer.test.ts:281`、`duplicate-payment.test.ts:209`、`renewal-referrer-intent.test.ts:70/108`、`subscription-period.test.ts`（13 處）、
   `payment-closeout.test.ts:148/214`、`referral-reward-failure-alert.test.ts:214`。正式站註冊先於付款不受影響
   → 紅燈前先盤點並在 plan 列改寫清單與 fixture 做法（例如 helper 把 changed_at／written_at 校到付款時點之前）；驗證標準改「已盤點並改寫 N 支」。
5. [P1]〔§2 被擋時、Q2〕（需求＋系統 P2＋架構 P2）被擋分支內部不一致：3b 推薦邊照寫、3c／3d 卻當鏈不可信；跳過 3d 也跳過
   `referral_pair_history`，之後續約會把這位推薦對象算進較晚月份、推薦王對帳位移；與規格書 L580「下次付款補計」的關係未說明
   → 明寫 3b／3d 被擋語意與後果、〈補計任務進度〉要補到哪個 month_key；〔需人工裁決〕`referrer_mismatch` 是否連 3d 一起擋。
6. [P1]〔§1、階段 1〕（需求）「即時 notify 同型窗口」只有論述，沒驗收案；「正式呼叫端都帶 p_paid_at」未驗
   → 加驗收 E（即時路徑上游在窗口內換線也擋）；把呼叫端帶值列為階段 1 前提。
7. [P1]〔§6 Q3、§2 U4〕（需求＋系統 P2＋架構 P2）「一行、無行為改變」未證：觸發器是 profiles 熱路徑，無條件清會被無關 UPDATE 吃掉 GUC、
   多列 UPDATE 第二列起回到 now()
   → 只在推薦人實際變動分支內清；補「無關 UPDATE 不吃 GUC」「0d 與 3a-bis 同交易」測試；或拆獨立 PR。
8. [P1]〔§6 Q7(a)(b)〕（系統）查詢用現況鏈量，任何事後換線的歷史付款都算被擋——量的是後台／自癒現況，不是首次發獎誤擋率；「(b) 預期 0」不成立
   → 改量窗口 `(completed_at, s.created_at]` 內鏈上（payer 排除本人豁免、R1、R2）的變動，分即時／晚到兩組。
9. [P1]〔§6 Q7(c)〕（系統）退回建單時點只抓「AuthDay 非 8 碼且 PayTime 空」，漏了非法日期、PayTime 格式不符、超出時間範圍三種
   → 改判 `payuni_paid_at(po.payuni_response, po.created_at) = po.created_at` 或 `completed_at = created_at`。
10. [P1]〔§2 回傳〕（架構）`applied` 加 `'reward_gated'`／`reason` 未查下游讀取者 → 實作前 grep `applied`、`v_side_effects` 消費者寫進 plan。
11. [P1]〔§5〕（架構）階段 1 驗證標準已預設 Q1=A、階段 3／4 依 Q3／Q4 → Q1～Q5 裁完才開 `/tdd-implement`。
12. [P1]〔§4、驗收 A／C〕（UI/UX）〔需人工裁決〕「無畫面變更」沒看會員端：被擋時推薦人看到朋友付款卻沒獎金、不會自行補上，客服無口徑
    → 接受並備客服口徑或列已知限制；核對 `RewardHistory.tsx`、`ReferralStats.tsx` 有無「處理中」類顯示會矛盾（前端預算已滿）。
13. [P1]〔§2 告警〕（UI/UX＋需求 P2）新前綴【獎金暫緩・請開 Claude 判定】與既有【獎金未發…】並存：README L156 查詢 `like '【獎金未發%'` 查不到、
    規格書 §8.3 告警清單未列、「暫緩」暗示之後會發與實際（業主裁補或不補、自癒不補）不符
    → 改【獎金未發・請開 Claude 判定】沿用家族；規格書與 README 查詢同步；先選定「新函式 vs 併入 `log_referral_reward_failure`」。

### P2

14. [P2]〔§2 閘門位置〕（系統）「在 3b 之後」須在 plan 與測試釘住（內層看得到同一 apply 內 3a-bis／3b 的寫入）；`referrer_mismatch` 人工修好後外層會放行、
    自癒在業主決定前自動補發而被擋告警仍留著 → README 說明。
15. [P2]〔§2 告警去重〕（系統＋需求）去重鍵寫死：`source＋error＋resolved_at is null＋kind=reward_gated＋subscription_id`；p_sub 為 null 時以 user_id 去重；
    人工 resolve 後再被擋會重寫一則（README 說明）。
16. [P2]〔§2 告警〕（UI/UX）前 60 字未試算 → 階段 2 斷言前 60 字含「單號」「三代獎金未發」、單號不被截斷。
17. [P2]〔§4〕（UI/UX）告警原因句重用 `referralAudit.ts` 的 reason 文案，加對照測試。
18. [P2]〔§6 Q1〕（UI/UX＋需求）Q1-C 與閘門整筆判定規則不同（等於改規則）、後台與告警呈現會不一致；Q5-B 與 §8.3 error 層級並存
    → 各選項註明對告警與後台呈現的影響；無依據則刪 C／Q5-B。
19. [P2]〔驗收 C〕（需求）C 的告警來自 apply 閘門而非 repair，與階段 3 的 Q4 情境分開寫。
20. [P2]〔階段 5〕（架構）`check-spec-drift.py` 無 §8.3 閘門措辭抽取，風險低；仍需跑 spec-drift 與 test-names。

### nit

21. （系統）被擋後 repair 仍計入 `repaired_user_ids`／`repaired_count` → apply 回 `rewards_gated`，確認 Edge 是否讀此計數。
22. （系統）Q7(d) 多筆 active 碼會重複計 → `count(distinct pr.id)`；且是上界。
23. （架構）行號：候選閘門 `20261207000001:203`、鎖後重判 `:250`（plan 寫 194、247）。
24. （架構）migration 檔頭逐段寫基準與唯一差異；版本號 > `20261207000001`，rebase 後跑 `check-migration-versions.py`。
25. （需求）「最多約 200 點」改「三代各依 `reward_config`」；不做清單補「不改 `referral_event_gate` 本體」。
26. （UI/UX）reason／context 中文過 `terminologyGuard.test.ts`。

## 需人工裁決

- Q4 A／B（#3、#2）；Q2 被擋時 3b／3d 語意、`referrer_mismatch` 是否連 3d 擋（#5）；會員端少一筆獎金的處置與客服口徑（#12）；
  閘門出錯 fail-closed（#1，規劃者建議採納）。
- 需求 reviewer 未讀到 W9-14 Q9 原文，請核對 Q4-A 與 Q9 是否衝突（規劃者判斷：Q9 是「同一付款人後續單照擋」，與缺碼補建無衝突）。

## 處置（人審後填寫）

- [x] 人審完成，裁決：■ 修訂後通過——業主 2026-12-06 23:05 於本 session 親打 `/tdd-implement referral-first-award-gate`，
  並以互動選項裁 Q1「整筆不發＋告警」、Q2「照做，只擋錢」、Q3「做，限推薦人變動時清」、Q4「維持擋＋error 告警」（皆為建議項）。
- P0：無。P1 #1～#13 依 plan §8（r2 修訂）處置：#1 fail-closed；#2 Q4 維持擋後情境不成立，另加「已發過不告警」；#3 Q4＝維持擋；
  #4 fixture 盤點與校正；#5 Q2＝照做；#6 驗收 E；#7 限分支清；#8／#9 Q7 改窗口版；#10 無讀取者；#11 已裁；#12 列已知限制；#13 前綴改「獎金未發」家族。
  P2／nit 併入 §8 或施工時處理。未重跑四視角審查（r2 只收斂審查建議、無新設計）；實作完由 `/review-implementation` 審偏離。

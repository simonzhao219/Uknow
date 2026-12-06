# 自癒閘門看上游與實際寫入時點 規劃書

<!-- plans-keep: 第 9 波 S4（W9-10）施工鷹架；退場條件＝feature/self-heal-upstream-gate 的 PR 合併前由 /tdd-implement 收尾刪除（決策升級進規格書 §8.3／§13.2） -->

## 0. 一句話

讓兩支自癒補發（`repair_orphaned_payments`／`repair_orphaned_claim_rewards`）和後台查帳用同一道「這筆事件能不能依現況判定」閘門。原因是現行自癒只看付款人本人的換線時點：第 1、2 代在事件之後才換線時，自癒會把獎金補給事件當下不在鏈上的人（#556 已實證）。

## 1. 使用者需求

- 對照規格書：
  - §8.3 冪等鍵（自癒只補「事件發生時推薦關係已存在」）
  - §13.2「付款與三代獎金」（後台「無法判定」條件）
  - 裁決：W8-12（本人豁免）、W8-13（晚到窗口一律無法判定）、W8-16、W8-19 U4，以及 W9-10（業主 2026-12-06 裁 S4＝A）
- 驗收情境（事件時點記為 t：付款單 `completed_at` 或推薦王 `claimed_at`）：
  1. 第 1 代（R1）的推薦人在 t 之後才變動或實際寫入，X 該筆付款缺第 2 代 → 自癒**不補**（現行補給新上游，#556 案 4）。
  2. 第 2 代（R2）的推薦人在 t 之後變動，缺第 3 代 → 不補。
  3. 第 1 或第 2 代的會員資料推薦人和推薦邊不一致 → 不補（比照後台 `referrer_mismatch`）。
  4. 付款人本人的推薦人實際寫入晚於 t，但 `changed_at = t`（就是這筆付款寫的：晚到開通的首購預設推薦人、新約換線）→ **照補**（W8-12 豁免；守住 `default-referrer.test.ts` 的 W5-52 案）。
  5. 付款人本人 `changed_at ≠ t` 且 `written_at > t` → 不補（#556 案 3 翻轉）。
  6. legacy（`changed_at`／`written_at` 為 null）→ 視為不晚於，照現行放行（W8-15）。
  7. 上述被擋的事件不寫新告警：原發獎失敗當下已推過「【獎金未發・請開 Claude 補發】」，人工補發手冊已在 `supabase/README`。
  8. 推薦王領取的自癒（`claim_rewards`）套用同一閘門。
- 不做：
  - 後台查帳函式重構（`admin_referral_evaluate_event` 不動，只加等價測試）
  - per-generation 部分補發（見開放問題 1）
  - 新告警、前端、Edge
  - 既有已誤補資料的追溯更正（見 §7 與開放問題 4）

## 2. 系統設計

- **新 SQL 函式** `public.referral_heal_gate_ok(p_user uuid, p_at timestamptz) returns boolean`
  - 屬性：stable、security definer、`search_path = public`，revoke anon／authenticated
  - 收獎人：R1＝`profiles.referred_by_user_id`（付款人），R2＝`referral_edges`（R1）。讀法同 `pay_referral_generations`／`referral_award_chain`
  - 回 false 的條件（與 `admin_referral_evaluate_event` 第 1～2 段逐條同義）：
    - 付款人 `changed_at > p_at`，或（`written_at > p_at` 且 `changed_at is distinct from p_at`）
    - R1、R2 任一人 `changed_at > p_at` 或 `written_at > p_at`
    - R1、R2 任一人的 `profiles.referred_by_user_id is distinct from` 其推薦邊的 referrer
  - `p_at` 為 null → false（與後台一致；`completed_at`／`claimed_at` 實務上不會是 null）
  - 成環（R1＝付款人等）不在閘門處理，交給 `pay_referral_generations` 既有的成環停發
- **`repair_orphaned_payments`**（基準＝20261125000001）：唯一差異是候選查詢頂層的 `changed_at <= completed_at` 換成 `public.referral_heal_gate_ok(po.user_id, po.completed_at)`。
- **`repair_orphaned_claim_rewards`**（基準＝20261125000001）：唯一差異是候選查詢的 `changed_at <= claimed_at` 換成同一函式。
- **競態**：閘門在候選查詢（迴圈開始前）評估，R1、R2 的列不上鎖。評估後到補發之間若有上游換線並 commit，補發會讀到新鏈。窗口是單一函式執行期間（毫秒級），和現行「付款人以外不看」相比只會更窄，列為已知殘留，不加鎖（加鎖會新增跨會員鎖序、碰互鎖，20261115000001 的教訓）。
- **（開放問題 2 裁 A 才做）U4 防線**：`track_referred_by_change`（基準＝20261201000001）在用到交易層時點並寫入 `changed_at` 後，`set_config('uknow.referred_by_changed_at', '', true)` 清掉，讓時點變成一次性。
- **資料庫變更**：1 支 migration，含新函式＋兩支 repair（＋觸發器函式，視開放問題 2 而定）。無新欄位、無回填、無 RLS 變更。
- **API／Edge**：不動。Edge 仍逐人呼叫 `repair_orphaned_payments(p_user_id)`，回傳格式不變（被擋的事件不列入 `candidates_found`，同現行閘門）。

## 3. 架構影響

- 只動 SQL。前端、Edge、`_shared/api-contract.ts`、bundle 預算都不受影響。
- 「同一條閘門規則」此後有兩份實作：後台 `admin_referral_evaluate_event` 內聯，自癒用新函式。以**等價測試**釘住：同一組情境矩陣，兩邊判定一致（後台「無法判定」⇔ 閘門 false；排除「無訂閱」這個後台獨有原因）。不在本 PR 把後台改成呼叫新函式：後台函式剛在 #548 重定義過，且它的 `p_recipients` 由 `referral_award_chain` 傳入，換成內部重算會改變簽章語意，風險不值得。
- 效能：候選查詢對每列多 2～3 次 profiles／edges 主鍵查找，逐人呼叫、單人事件數在百筆以內，可忽略。
- 安全：新函式 security definer，只回 boolean；revoke 對外執行權，同其他內部函式。

## 4. UI/UX

不適用：無畫面變更。後台查帳畫面對同一批事件本來就標「無法判定」，所以自癒改擋後，「無法判定」與「缺漏」的分布不變（被擋的事件後台本來就判無法判定）。

## 5. 階段切分

| # | 階段 | 測試落點 | 驗證標準 |
|---|---|---|---|
| 0 | 帶入 #556 特性測試 | cherry-pick `fa13304`（`self-heal-gate-probe.test.ts`）到本分支 | 原樣綠（現行行為基線） |
| 1 | 閘門函式＋`repair_orphaned_payments` 套用 | `self-heal-gate-probe.test.ts`：案 4 翻成「不補」、案 3 翻成「不補」，並新增情境 2、3、4、6 | 紅：翻轉案在現行 SQL 下紅；綠：全綠，且 `default-referrer.test.ts`、`repair-retro-rewards.test.ts`、`payment-closeout.test.ts` 仍綠 |
| 2 | `repair_orphaned_claim_rewards` 套用 | 同檔新增：推薦王 credit 領取後 R1 換線、缺第 1 代之外的第 2 代→不補；付款人本人晚寫入→不補 | 紅→綠；`repair-retro-rewards.test.ts` 的 claim 案仍綠 |
| 3 | 後台等價測試 | 同檔：情境矩陣 × `referral_heal_gate_ok` vs `admin_referral_evaluate_event` 的 undeterminable | 寫完即綠屬預期（等價釘），記入 progress |
| 4 | （開放問題 2＝A）U4 防線 | 同檔「U4 機制」案翻成「Z 的 changed_at＝now()」 | 紅→綠；`referral-written-at.test.ts`、`default-referrer.test.ts` 仍綠 |
| 5 | 規格書同步 | `python3 scripts/check-spec-drift.py` | §8.3 改寫「自癒閘門＝§13.2 的無法判定條件（扣除無訂閱）」；§13.2 刪掉「比 §8.3 的自癒更保守」；漂移檢查綠 |

#556 去向：階段 0 cherry-pick 進本分支，本分支的 PR 開出後關閉 #556（留言指向新 PR）。調查報告留在 #556 內文作紀錄。

## 6. 開放問題

- [ ] **1. 擋的粒度**
  - A（建議）：整筆事件擋下，三代都不補。理由：與後台 W8-13「一律無法判定」一致，也不改 `pay_referral_generations`。
  - B：分代擋。第 1 代只看付款人，第 2 代加看 R1，第 3 代加看 R2。補得較多，但要在 `pay_referral_generations` 加「最多補到第幾代」參數，動到付款主路徑共用的函式。
- [ ] **2. U4 防線（觸發器用過即清）**
  - A：做。1 支函式，成本低。
  - B（建議）：不做，列候選。理由：現行無路徑踩到（#556 盤點），清 GUC 屬加固；且「推薦人未變的 no-op UPDATE」不會進到清除分支，防線不完整，要完整就得改 0d／3a-bis 兩支大函式。
- [ ] **3. 缺推薦碼的修復也被擋**：候選查詢頂層的 (a)「已付款卻沒有 active 推薦碼」分支會一起被新閘門擋下（`apply_referral_side_effects` 碼與獎金同一次呼叫）。
  - A（建議）：接受。該會員下次付款仍會建碼，且需要「上游事後換線＋缺碼」同時成立。
  - B：閘門只擋獎金，另開缺碼分支。要拆 `apply_referral_side_effects`，範圍大。
- [x] **4. 已誤補的資料**：主 session 12/06 15:40（台北）代跑 #556 的 Q1、Q2，結果如下。兩站都沒有已發生的誤發，本規劃**不含資料回填或補正段**。
  - Q1 正式站：late_writers 1（12/03 付款，訂閱晚 2.6 秒；該會員沒有推薦對象，只有 1 筆已付款單），窗口內付款 0、窗口內領取 0
  - Q1 develop：全 0
  - Q2（上游事後換線的付款）：正式站 0、develop 0
- [ ] **5. 調查修正**：#556 案 3「付款人晚到換線窗口內的另一筆付款」在正式流程實際**到不了**。若窗口內另一筆先開通，晚到那張會被 0c 判為重複付款（付款時點已在效期內），不做 0d 換線。所以付款人側改看 written_at 主要是語意對齊，實際差異集中在上游。不需裁決，僅告知。

## 7. 風險與回滾

- 最壞情況：閘門寫錯成過寬，該補的不補，獎金漏發交人工。該補的情境由 `default-referrer.test.ts` W5-52 案與 `repair-retro-rewards.test.ts` 守住。不會多發：新閘門只會多擋，不會多放（條件是現行條件的超集，付款人分支的 `changed_at > t` 原樣保留）。
- 回滾：新 migration 重定義兩支 repair 回 20261125000001 版本，並 drop 新函式。無資料變更，可隨時回滾。
- 不擋本波晉升（W9-10）：本 PR 獨立排程，不需要和 #548 同批晉升。但 `written_at` 欄位由 #548 的 migration 新增，**本 migration 必須排在 20261201000001 之後**，正式站晉升時兩者同批或 #548 先行。

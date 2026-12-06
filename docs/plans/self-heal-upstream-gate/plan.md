# 自癒閘門看上游與實際寫入時點 規劃書

<!-- plans-keep: 第 9 波 S4（W9-10）施工鷹架；退場條件＝feature/self-heal-upstream-gate 的 PR 合併前由 /tdd-implement 收尾刪除（決策升級進規格書 §8.3／§13.2、supabase/README） -->

修訂紀錄：
- r1：初稿。
- r2（2026-12-06）：依業主裁決 W9-13、主 session 定 W9-12，以及 `review.md` 的 P1／P2 修訂。
- r3（2026-12-06）：依 r2 重審（`review.md` 第二輪）的 P1 1 項、P2 若干修訂。

## 0. 一句話

讓兩支自癒補發（`repair_orphaned_payments`／`repair_orphaned_claim_rewards`）和後台查帳共用**同一支**「這筆事件能不能依現況判定」的閘門函式。現行自癒只看付款人本人的換線時點，第 1、2 代在事件之後才換線時，會把獎金補給事件當下不在鏈上的人（#556 已實證）。

## 1. 使用者需求

- 對照規格書：
  - §8.3 冪等鍵：自癒只補「事件發生時推薦關係已存在」
  - §13.2「付款與三代獎金」：後台「無法判定」條件
- 依據的裁決：
  - W8-12（本人豁免）、W8-13（晚到窗口一律無法判定）、W8-15（legacy null 不擋）
  - W9-10（業主裁 S4＝A）
  - W9-12（告警文案不改，規格書補一句；#557 進實作後關閉 #556）
  - W9-13：粒度＝整筆三代都不補；單一實作；缺碼一起擋，手冊補處理法；U4 不做，列第 10 波候選
  - 自癒新增擋 `referrer_mismatch`（含 R1、R2 缺推薦邊）是單一實作的必然結果：自癒與後台共用規則（W9-13）
- 驗收情境（事件時點記為 t：付款單 `completed_at` 或推薦王 `claimed_at`；R1、R2＝`referral_award_chain(付款人)` 的第 1、2 代收獎人）：
  1. R1 的推薦人在 t 之後才變動或實際寫入，X 該筆付款缺第 2 代 → 自癒**整筆不補**。
     - 第 1 代若也缺，同樣不補（W9-13 整筆）。
     - 現行會補給新上游（#556 案 4 翻轉）。
  2. R2 的推薦人在 t 之後變動，缺第 3 代 → 整筆不補。
  3. R1 或 R2 的會員資料推薦人與推薦邊不一致 → 整筆不補（比照後台 `referrer_mismatch`）。
     - 「profiles 有推薦人、推薦邊缺列」也算不一致，後台既有測試已釘。
     - 兩站的現存筆數另請主 session 代跑（§6 開放問題 8）。
  4. 付款人本人的推薦人實際寫入晚於 t，但 `changed_at = t`（就是這筆付款寫的：晚到開通的首購預設推薦人、新約換線）→ **照補**。這是 W8-12 豁免，守住 `default-referrer.test.ts` 的 W5-52 案。
  5. 付款人本人 `changed_at ≠ t` 且 `written_at > t` → 整筆不補（#556 案 3 翻轉）。
  6. 時點為 null 的列（`changed_at`／`written_at`，含付款人、R1、R2）視為不晚於。付款人部分依 W8-15；R1、R2 部分比照後台現行行為（後台同一條件本來就適用 R1、R2），不是新裁決。
  7. 成環（R1 或 R2＝付款人）時，該代收獎人在 chain 為 null，不參與閘門。付款人只走本人分支（含豁免），與後台一致。
  8. 推薦王領取（`claim_rewards`）套同一閘門，t＝`claimed_at`。本人豁免為與後台等價而保留：沒有任何 claim 路徑會設 `uknow.referred_by_changed_at`（設定點只在付款路徑 0d、3a-bis），實務不會觸發。測試只釘「本人晚寫入 → 不補」，不造豁免情境。
  9. 後台查帳對同一批事件的判定**不變**：`admin_referral_evaluate_event` 改呼叫共用函式後，簽章與回傳不變，既有 `admin-referral-tree-db.test.ts` 全綠。
  10. 被擋的事件不寫新告警，告警文案也不改（W9-12）。原「【獎金未發・請開 Claude 補發】」告警的處理照手冊〈補發漏發獎金〉第 2 步：後台判「無法判定」就停下回報業主。
  11. 缺推薦碼分支 (a) 一起被擋（W9-13）。
     - 這條路徑的告警是 3a 建碼失敗時的 warning（`apply_referral_side_effects`，step=`referral_code`），不推 LINE。
     - 手冊補〈補建推薦碼〉段，寫查法與人工建碼步驟。
     - 被擋的範圍也含「付款人自己晚寫入＋缺碼」。
- 不做：
  - 分代補發（W9-13）
  - U4 清 GUC 防線（W9-13，第 10 波候選）
  - 新告警或改告警文案（W9-12）
  - 前端、Edge
  - 資料回填或更正：主 session 12/06 代跑 #556 的 Q1、Q2，兩站都沒有已發生的誤發

## 2. 系統設計

- **共用規則函式（單一實作，W9-13）**：`public.referral_event_gate(p_user uuid, p_at timestamptz, p_recipients uuid[]) returns text`
  - 屬性：stable、security definer、`search_path = public`
  - 回傳：null＝可依現況判定；`'changed_after'` 或 `'referrer_mismatch'`＝不可判定
  - 本體：從 `admin_referral_evaluate_event`（基準＝20261201000001）第 1～2 段原樣搬出，條件與判定順序都不變。**不早退**：`p_at` 為 null 時先得 `changed_after`，第 3 步仍照跑、仍可覆寫成 `referrer_mismatch`，同現行後台。
    1. `p_at is null` → `changed_after`
    2. `p_user` 及 `p_recipients[1..2]`（`array_remove` null）任一人觸發以下條件 → `changed_after`：
       - 任一人 `changed_at > p_at`
       - 付款人：`written_at > p_at and changed_at is distinct from p_at`
       - 非付款人：`written_at > p_at`
    3. R1、R2 任一人的 `profiles.referred_by_user_id is distinct from` 其推薦邊的 referrer → `referrer_mismatch`。此條覆寫前一條的結果，同現行後台。
  - 時點讀法：每個人的推薦人時點讀**該人自己那列** `profiles` 的 `referred_by_changed_at`／`referred_by_written_at`。
    - R1 的那兩欄代表「R1 換推薦人」，影響第 2 代。
    - R2 的那兩欄影響第 3 代。
    - 推薦邊沒有時間戳，所以另以第 3 條比對 profile 與推薦邊是否一致。
- **自癒用的薄包裝**：`public.referral_heal_gate_ok(p_user uuid, p_at timestamptz) returns boolean`
  - 屬性與 `referral_event_gate` 對齊：stable、security definer、`set search_path = public`。兩支都加 `comment on function`（照 `referral_award_chain` 慣例）。
  - chain 回 0 列時 `array_agg` 為 null：`p_recipients` 為 null 的陣列下標得 null，被 `array_remove` 剔除，只依付款人本人判定、不丟例外。
  - 收獎人以 `select array_agg(recipient_id order by generation) from referral_award_chain(p_user)` 取得，與 `admin_referral_payment_events`（20261116000004）取法相同。
  - 回傳 `referral_event_gate(p_user, p_at, recipients) is null`。
  - 這層只負責取收獎人，規則只在 `referral_event_gate` 一處。
- **`admin_referral_evaluate_event`**（基準＝20261201000001）：唯一差異是第 1～2 段內聯的 `v_gate_ok`／`v_reason` 計算，改成 `v_reason := public.referral_event_gate(p_user, p_at, p_recipients); v_gate_ok := v_reason is null;`。
  - `no_subscription` 分支、三代結果迴圈、簽章、ACL 都不變。
  - 用 create or replace，保留既有 ACL。
- **`repair_orphaned_payments`**（基準＝20261125000001）：唯一差異是候選查詢頂層的 `(changed_at is null or changed_at <= po.completed_at)`，換成 `public.referral_heal_gate_ok(po.user_id, po.completed_at)`。
- **`repair_orphaned_claim_rewards`**（基準＝20261125000001）：唯一差異是候選查詢的 `(changed_at is null or changed_at <= rkr.claimed_at)`，換成 `public.referral_heal_gate_ok(rkr.user_id, rkr.claimed_at)`。
- **超集性**：
  - 付款人的 `changed_at > t` 原樣保留，null 照現行放行，所以新閘門只會多擋、不會多放。
  - 唯一的「放行」差異是 `referrer_mismatch` 覆寫：它只會把可判定改成不可判定，不會反向。
- **權限**：兩支新函式都 `revoke execute ... from public, anon, authenticated`（照 `referral_award_chain` 寫法；`security-definer-grants.test.ts` 的要求）。
  - 不 grant service_role：只由 security definer 的 repair 與後台函式在內部呼叫（巢狀呼叫以 owner 執行）。
  - 因此階段 1 的矩陣測試**走直連 postgres**（同 `security-definer-grants.test.ts`、`referral-written-at.test.ts` 的做法）；anon、authenticated 的 42501 另用 `rpc` 驗。
  - 若 `security-definer-grants.test.ts` 的白名單要求登記，就照它的格式補。
- **column comment**：同一支 migration 更新 `profiles.referred_by_written_at` 的 comment。原文「後台推薦樹查帳閘門用，§8.3 自癒不看」改成「後台查帳與 §8.3 自癒閘門共用（referral_event_gate）」。
- **競態**：
  - 閘門在候選查詢評估，不鎖 R1、R2。評估後到補發前若有上游換線並 commit，補發會讀到新鏈。
  - 窗口是單一函式執行期間（毫秒級），比現行（完全不看上游）窄。
  - 不加鎖，避免新增跨會員鎖序（20261115000001 的互鎖教訓）。列為已知殘留。
- **migration**：1 支，版號須大於 repo 現存最大者。目前是 20261206000001，rebase 後重核，並跑 `check-migration-versions.py`。
  - 依賴 20261201000001（#548）新增的 `referred_by_written_at`。
  - 已核：20261125000001 之後沒有人重定義 `repair_orphaned_*`、`apply_referral_side_effects`、`pay_referral_generations`；20261201000001 之後沒有人重定義 `admin_referral_evaluate_event`。實作時重核一次。
- **API／Edge**：不動。Edge 仍逐人呼叫 `repair_orphaned_payments(p_user_id)`，回傳格式不變；被擋的事件不列入 `candidates_found`，同現行閘門。

## 3. 架構影響

- 只動 SQL 與文件。前端、Edge、`_shared/api-contract.ts`、bundle 預算都不受影響。
- 「能否依現況判定」的規則從後台內聯，收斂為 `referral_event_gate` 一處，後台與兩支自癒共用。這是 §13.2 原則「該拿與發獎同一套規則」的延伸：收獎人讀法已由 `referral_award_chain` 收斂，現在連可判定條件也收斂。
- `referral_heal_gate_ok` 只做「取收獎人＋呼叫規則」，不含規則，不構成第二份實作。
- 效能：候選查詢對每列多一次 `referral_award_chain`（三次主鍵查找）加 profiles 查找。逐人呼叫、單人事件在百筆以內，可忽略。

## 4. UI/UX

不適用：無畫面變更。
- 後台：「無法判定」的判定由同一支函式產生，結果不變（情境 9）。被自癒改擋的事件在後台本來就是「無法判定」，因為後台閘門先於缺漏判定；差別只在這些事件不再被自癒補上。
- 會員端：獎金明細只會少掉「補給事件當下不在鏈上的人」那種列，沒有新文案。

## 5. 階段切分

測試檔：`supabase/functions/api/self-heal-upstream-gate.test.ts`。由 #556 的 `self-heal-gate-probe.test.ts` 改名而來，需要資料庫，不叫 `.unit`。

| # | 階段 | 測試落點 | 驗證標準 |
|---|---|---|---|
| 0 | 帶入 #556 特性測試 | cherry-pick `fa13304`，改名為上述檔名、檔頭改寫，無行為變更 | 原樣綠（基線）；`check-test-names.py` 綠 |
| 1 | 共用規則函式抽出、後台改呼叫 | 新增 `referral_event_gate` 的情境矩陣（見下方說明），以及 anon、authenticated 呼叫兩支新函式回 42501 | 紅：函式不存在；綠：矩陣綠，且 `admin-referral-tree-db.test.ts` 與 `security-definer-grants.test.ts` 全綠（後台判定不變） |
| 2 | `repair_orphaned_payments` 套用 | 案 4 翻成「整筆不補」（斷言第 1、2 代都沒補）、案 3 翻成「不補」；新增 R2 換線缺第 3 代不補、R1 推薦人與推薦邊不一致不補、缺碼＋上游換線不補碼；新增多筆付款案（見下方說明） | 紅：翻轉案在現行 SQL 下紅；綠：全綠，且 `default-referrer.test.ts`（W5-52 豁免照補）、`repair-retro-rewards.test.ts`、`payment-closeout.test.ts` 仍綠；與基準版函式本體 diff 僅閘門那一行 |
| 3 | `repair_orphaned_claim_rewards` 套用 | 推薦王 credit 領取後 R1 換線、刪第 1 代 → 不補（整筆）；付款人本人晚寫入 → 不補 | 紅→綠；`repair-retro-rewards.test.ts` 的 claim 案仍綠；與基準版函式本體 diff 僅閘門那一行 |
| 4 | 文件同步 | `python3 scripts/check-spec-drift.py`、`check-document-naming.py` | 規格書與手冊逐句改完（見下方清單）；漂移檢查綠；`自癒不看`、`比 §8.3 的自癒` 在 `docs/`、`supabase/README.md` 中 grep 不再出現；README 全文掃「自癒」逐處核對 |

階段 1 的情境矩陣：

| 情境 | 預期 |
|---|---|
| 付款人 `changed_at > t` | `changed_after` |
| 付款人豁免（`changed_at = t`、`written_at > t`） | null |
| 付款人晚寫入、未豁免 | `changed_after` |
| R1 `changed_at > t`／`written_at > t` | `changed_after` |
| R2 同上 | `changed_after` |
| R1、R2 推薦人與推薦邊不一致 | `referrer_mismatch` |
| 不一致＋時點晚 | `referrer_mismatch`（覆寫） |
| `p_at` null＋不一致 | `referrer_mismatch`（不早退） |
| R1 有推薦人但缺推薦邊 | `referrer_mismatch` |
| `p_recipients` 為 null（chain 無列） | 依付款人本人判定，不丟例外 |
| 付款人、R1、R2 時點皆 null | null |
| `p_at` null | `changed_after` |
| 成環：recipients 含 null 的那代不參與 | 依其餘人判定 |

階段 2 的多筆付款案有兩案。結果與預期不符時，記入 progress 的 Blockers 並回報主 session，不擅改規劃。
- 0c 案：晚到換線那張單若在另一張先開通後才處理，會被 0c 判為重複付款、不做 0d 換線。證實 `review.md` 第一輪的需人工裁決項（窗口內付款到不了 0d）。
- 3a-bis 案：同一付款人的 T1 單由 repair 事後補綁預設推薦人（changed_at＝T1、written_at＝now），之後處理較晚的 T2 單 → 整筆被擋。舊版放行。這與後台現行判定一致（W8-13 延伸），依開放問題 9 的裁決釘預期。

階段 4 的文件逐句清單：
- 規格書 §8.3 第 569～572 行：
  - 原句「自癒只補…（`referred_by_changed_at` ≤ 付款時點）」與「`referred_by_written_at`…只供 §13.2 查帳閘門用，自癒不看」，改寫為：自癒與 §13.2 查帳共用同一閘門（付款人、第 1、2 代任一人的推薦人在事件後才變動或實際寫入、第 1、2 代會員資料推薦人與推薦邊不一致 → 整筆不補、交人工；付款人本人的推薦人正是這筆付款寫入的不算）。
  - 補一句（W9-12）：「【獎金未發】告警的處理先走〈補發漏發獎金〉第 2 步判定」。
- 規格書 §13.2 第 987～988 行：「——比 §8.3 的自癒更保守，這種情形不算缺漏」改為「與 §8.3 自癒同一閘門；付款單找不到訂閱是後台獨有原因（自癒的候選查詢本來就只看有訂閱的付款）」。
- `supabase/README.md`：
  - 〈補發漏發獎金〉第 2 步補一句：自癒對「無法判定」的事件同樣不補，所以這類告警不會自行消失。業主裁決後的收尾：裁「不補」就標告警 `resolved_at` 並在回報裡註記原因；裁「照現況補」就走第 3、4 步。
  - 第 70 行函式總覽 repair 列：補一句「閘門＝`referral_heal_gate_ok`，與後台查帳同規則」。
  - 第 203 行（〈補寫推薦連結〉「這不會自癒」）、第 306 行（補綁以付款時點，「自癒才補得到那筆」）、第 324～326 行（重新載入個人頁 repair 會補…）：逐處核對。仍成立的加一句「上游換線或推薦邊不一致時自癒同樣不補，見〈補發漏發獎金〉第 2 步」；不成立的改寫。
  - 新增〈補建推薦碼〉段，與其他補救段同格式：
    - 何時看到：這類 warning **不推 LINE、不會主動通知**，靠下面這條查詢或會員反映發現。查詢條件是 `system_alerts` 的 `source='apply_referral_side_effects'`、`context->>'step'='referral_code'`、`resolved_at is null`。
    - 先查：後台與 `referral_codes`。
    - 補建：`insert into referral_codes (user_id, code, status, subscription_id) values (<user>, generate_referral_code(), 'active', <context 的 subscription_id>)`。照 README 既有慣例，動資料前先回報業主、同意後才執行。
    - 確認：該會員有 active 碼，標告警處理。
- 規格書 §8.3 第 566 行告警說明：W9-12 的補句只落在一處（第 569～572 行改寫段末），不在第 566 行重複。
- 寫入點盤點（README「衍生 View／函數」表）：新增兩支函式各一列。

#556 去向（W9-12）：階段 0 cherry-pick 進本分支。本 PR 進入實作（業主親打 `/tdd-implement`）後，在 #556 留言指向本 PR 並關閉。調查報告留在 #556 內文作紀錄。「U4 機制」那案保留為特性測試，標註第 10 波候選。

## 6. 開放問題

- [x] 1. 擋的粒度：整筆三代都不補（W9-13）
- [x] 2. U4 防線：不做，列第 10 波候選（W9-13）
- [x] 3. 缺碼修復一起擋：接受，手冊補〈補建推薦碼〉（W9-13）
- [x] 4. 已誤補的資料：主 session 12/06 15:40（台北）代跑 #556 的 Q1、Q2，兩站都沒有已發生的誤發，不含資料回填或補正段。
  - Q1 正式站：late_writers 1（該會員沒有推薦對象、只有 1 筆已付款單），窗口內付款 0、窗口內領取 0
  - Q1 develop：全 0
  - Q2：兩站皆 0
- [x] 5. 實作形式：單一實作（W9-13）
- [x] 6. 告警文案：不改，規格書補一句（W9-12）
- [x] 7. 關閉 #556：W9-10 授權內，#557 進實作後關閉（W9-12）

- [x] 8. （業主 2026-12-06 16:51 互動選項：照擋。主 session 代跑：正式站 edge_missing 4、mismatch 4，皆為未付款會員、無被推薦人、無獎勵，屬正常狀態，影響 0 人；develop 0）**R1、R2 推薦人與推薦邊不一致的現存筆數**（r2 系統審查 P2-3）：新閘門會把這類事件整筆停補。請主 session 兩站代跑以下唯讀 SQL；非 0 時，請業主裁決「照擋」或「不一致不計入閘門」（後者偏離「與後台同一閘門」）。
  ```sql
  select count(*) filter (where e.referee_user_id is null) as edge_missing,
         count(*) filter (where e.referrer_user_id is distinct from p.referred_by_user_id) as mismatch
  from public.profiles p left join public.referral_edges e on e.referee_user_id = p.id
  where p.referred_by_user_id is not null;
  ```
- [x] 9. （業主 2026-12-06 16:51 互動選項：照擋）**同一付款人 T1 由 repair 事後補綁後，較晚的 T2 單整筆被擋**（r2 系統審查 P2-4，需人工裁決）：這與後台現行判定一致，屬 W8-13「晚到窗口一律無法判定」的延伸。只有業主能定這個窗口是否包含同一付款人的後續單。建議：照擋，與後台同口徑。
- [x] 10. 缺碼 warning 補主動通知：業主 2026-12-06 16:51 互動選項「列第 10 波候選」，本 PR 不做。

## 7. 風險與回滾

- 最壞情況：
  - 閘門過寬：該補的不補，獎金漏發，交人工。該補的情境由 `default-referrer.test.ts` W5-52 案、`repair-retro-rewards.test.ts` 守住。
  - 後台改呼叫後判定漂移：由 `admin-referral-tree-db.test.ts` 全套守住。
  - 新閘門是現行的超集，不會多發。
- 回滾：新 migration 把三支函式（兩支 repair 回 20261125000001、後台回 20261201000001）重定義回基準版，並 drop 兩支新函式。無資料變更，可隨時回滾。
- 不擋本波晉升（W9-10）。但本 migration 依賴 #548 的 `written_at` 欄，正式站晉升時必須與 #548 同批，或 #548 先行。

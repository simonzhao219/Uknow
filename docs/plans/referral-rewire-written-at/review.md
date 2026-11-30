# 後台推薦樹：換線實際寫入時點 規劃書審查報告

<!-- plans-keep: 第 8 波 S5 跨 session 鷹架；退場條件＝/tdd-implement 收尾刪除 -->

審查對象：`plan.md`（commit 1935f53）。四個 fresh-context reviewer 平行審，本檔只彙整、去重、排序，不改判。
需求 reviewer 無 Bash，未讀到 R6 review 與 dispatch-prompts 原文（只對 plan 轉述審）。

## 審查結論

| 視角 | P0 | P1 | P2 | 無缺口面向 |
|---|---|---|---|---|
| 系統 | 0 | 3 | 4 | 新舊 Edge×DB、migration 加法與鎖、ACL、觸發器對回填 UPDATE、寫入路徑無遺漏、RLS |
| 架構 | 0 | 2 | 4 | 觸發器 vs 付款函式邊界、evaluate_event 簽章／ACL、基準慣例、plans-keep、階段可各自紅綠、Edge 相容 |
| UI/UX | 0 | 2 | 3 | 行動版、三態、BottomNav、a11y、用語 |
| 需求 | 0 | 4 | 3 | 四條寫入路徑、migration 基準、bundle 0、正式站相容、範圍排除、Q1～Q3 附建議、溯源 |

## 發現清單（依嚴重度排序；相同缺口已合併，標來源）

### P1

1. **[P1]〔§2.2 本人豁免〕豁免靠「寫入與訂閱同交易 now() 相等」，有兩條事後另交易寫推薦人的路徑會破**（系統、架構、需求）
   - `repair_orphaned_payments`（`20261125000001:566-570`）事後呼叫 `apply_referral_side_effects` 補 3a-bis；`supabase/README.md:306-316` 手動補綁。
     兩者 `written_at`＝事後時刻 > `sub.created_at` → 本人那筆從照常判定退化為無法判定（情境 3 回歸、README 第 4 步「確認三代已發」看到無法判定）。
   - 需求另指：回填列的本人豁免未被測試覆蓋。
   - 建議（系統）：改為「本人 `referred_by_changed_at = p_at`（這筆付款自己寫的）即豁免 written_at」，不依賴交易邊界，涵蓋 repair 與手動補綁；或維持現案並明列為殘留。→ 需人工裁決 A。
2. **[P1]〔§2.3 回填〕回填函式何時被誰執行沒寫；migration 內呼叫會觸發 `trg_profiles_updated`（`20260620000003:23`）把全體 `updated_at` 推到現在**（系統、架構、需求）
   - 建議：明寫「migration 末段 `perform` 一次」、只填 `written_at is null`；grep `profiles.updated_at` 消費者，回填時同 UPDATE 保留原 `updated_at`（或暫停該觸發器），階段 2 釘「回填不改 updated_at」。
3. **[P1]〔§2.3 回填〕查無訂閱時的退路未寫；repair 事後寫入的列也會偏不保守**（系統、需求）
   - 建議：`coalesce(sub.created_at, changed_at)`、多筆訂閱取法與 `admin_referral_payment_events`（`order by created_at, id limit 1`）一致；資料題補「default_referrer 告警後才補成功」對照，或承認無法還原寫入 §7。
4. **[P1]〔§2.3、§6〕保守值的決策規則沒定：手動補綁／legacy null 都偏不保守，卻把「有沒有」丟給資料題**（需求）
   - 建議：升為 Q4（業主，附建議），或明寫「資料題回報後才定案」。
5. **[P1]〔§2.2、派工必答〕「閘門對 W6-15～19、W6-21 既有判讀的影響」只一句「其他分類不動」**（需求）
   - 建議：補「判讀 × 新閘門是否改變」對照表：成環停發／自我推薦在無法判定時的優先序、節點紅標與摘要計數、自動標異常。
6. **[P1]〔§4、Q2〕沿用「付款後推薦關係有變動」與換線紀錄時間（T1，早於 T2）互相矛盾，客服可能判為誤報、照現況補給 N**（UI/UX）
   - 建議：Q2 改選 C，文案如「推薦關係在付款後才寫入或有變動（含晚到開通）」，並在無法判定說明列加「請停下並回報，勿依現況補發」；只改 `referralAudit.ts:75-79` 與 `referralAudit.test.ts:90`。
7. **[P1]〔§1 不做、§4〕「不加僅供參考提示句」——畫面已有「依現況鏈為 N（僅供參考）」且同列顯示「實發 O」，正是誘因**（UI/UX）
   - 依據：`PaymentAuditList.tsx:55-62`。建議改為「現況推薦鏈為 N，付款當時可能不同，不可據此補發」，與第 6 項同 lazy chunk 一起改。
8. **[P1]〔§2.1 表格〕3a-bis 列沒標出 `apply_referral_side_effects` 有兩個呼叫者（付款交易內、repair 事後）**（架構；與第 1 項同源）

### P2

9. **[P2]〔§2.1〕批次 heal 一個交易處理多筆，`written_at`＝交易開始時點；column comment 寫「寫入交易開始時點」，不要寫「實際處理時刻」**（系統）
10. **[P2]〔§7 回滾〕觸發器與閘門須一起回滾，或回滾後重跑回填，否則中間期換線無 written_at、閘門靜默放行**（系統）
11. **[P2]〔§2.2〕推薦王 claim 事件無本人豁免，註明並測試釘住**（系統）
12. **[P2]〔§2.2〕本人豁免的訂閱 created_at 在函式開頭查一次，不寫成每個 exists 的相關子查詢**（系統）
13. **[P2]〔§5〕新測試檔名不加 `-db`（`.claude/rules/test-naming.md`）：`referral-written-at.test.ts` 或併入 `repair-retro-rewards.test.ts:167` 的觸發器測試**（架構）
14. **[P2]〔§5 階段 3〕既有案直接 UPDATE `changed_at` 造情境（`admin-referral-tree-db.test.ts:719,835,846,849,862`），「既有案全綠」未驗證；新案明確同時設 written_at**（架構）
15. **[P2]〔§5 階段 4〕`check-spec-drift.py` 不比對 changed_at／changed_after，只能證明不紅；驗證改成人工清單（§13.2 `:984`、§8.3、README）**（架構）
16. **[P2]〔§6 資料題 a〕精確相等匹配漏 `p_paid_at` 為 null 的 3a-bis；另列反向統計或註明邊界**（需求）
17. **[P2]〔§1 情境 5〕條件式不可測 → 改成造一筆回填前列（訂閱 created_at 晚 N 分鐘），回填後審下游付款預期無法判定**（需求）
18. **[P2]〔§4〕README〈補發漏發獎金〉第 2 步（`supabase/README.md:159-162`）是客服實讀句，補「含晚到開通（付款後才寫入）」**（UI/UX）
19. **[P2]〔Q2〕A 不是零風險（判讀負擔轉給客服）；同意不選 B；建議 C**（UI/UX、需求）
20. **[P2]〔§1 情境 2〕本人豁免後判定照常，但換線紀錄寫「現有資料無法確認是否生效」——既有行為，不處理就在 PR 記殘留**（UI/UX，標需人工裁決）

## 需人工裁決

- **A（第 1 項）本人豁免改法**：A1 改用「本人 `changed_at = p_at`」（系統建議，涵蓋 repair 與手動補綁）／A2 維持現案、接受 repair 與手動補綁後本人那筆無法判定並記殘留。
  規劃者（本 session）傾向 A1——補充一個要在施工時釘住的邊界：A1 下，本人在 T1 那筆以外的事件 `p_at ≠ changed_at`，照常比 written_at，不受影響。
- **Q2 改選**：UI/UX 與需求都指出 A 的認知風險，建議 C（只改文案＋行動指引，不加原因碼）。待業主。
- **Q4（新，需求）**：手動補綁與 legacy null 的回填保守值——照舊不擋，還是寧可判無法判定。待資料題回報後一併裁。
- 第 20 項（換線紀錄「無法確認是否生效」既有行為）：記 PR 殘留或順手處理。
- Q3（自癒閘門不看 written_at，動錢路徑）：系統、需求同意列第 9 波候選，PR 殘留清單明寫。

## 第 2 輪（plan v2，業主裁決 W8-12～16 後）

| 視角 | P0 | P1 | P2 | 無缺口面向 |
|---|---|---|---|---|
| 系統 | 0 | 0 | 5 | 情境 1～5 與 claim 逐一推演成立、hosted 可 disable trigger（表 owner）、相容、v1 20 項皆已處理或列殘留 |
| 架構 | 0 | 1 | 4 | 測試檔名、既有 `paidChain` 造情境不受影響、spec-drift 人工清單、migration 慣例、階段切分、Edge／appShell |
| UI/UX | 0 | 2 | 3 | 行動版、三態、BottomNav、a11y、用語 |
| 需求 | 0 | 1 | 3 | W8-12～16 逐條落實、v1 需求發現皆處理、範圍、溯源 §8.3 §13.2 |

P1（已在 v2.1 修訂，皆非結構性，故未重跑第 3 輪）：
1. **[P1]〔§4〕行動指引若放逐代列，一筆付款重複三次，且 `getByText` 測試會丟錯**（架構、UI/UX）→ 移到 `PaymentCard`，任一代無法判定顯示一次，圖示＋非 muted；階段 4 釘「只出現一次」。
2. **[P1]〔§4〕新文案與換線紀錄（T1 早於 T2）的矛盾只解一半**（UI/UX）→ 換線紀錄區加一行「這裡的時間是付款時點；晚到開通時資料實際寫入較晚」（W8-14 文案範圍內）。
3. **[P1]〔§1 情境 5、§5 階段 3〕回填列的本人那筆照常判定沒有測試**（需求）→ 情境 5 補斷言。

P2（v2.1 已收）：完整述詞與 recipients 含本人一案；README 手動補綁 set_config 改子查詢取 completed_at、第 4 步註明；回填函式只做 UPDATE、disable/enable 在 migration 內（不留可停用觸發器的函式）、獨立語句呼叫；`greatest(changed_at, sub.created_at)` 與同時點兩張單邊界；訂單↔訂閱走 `source_payment_order_id`；鎖等級更正（disable trigger＝SHARE ROW EXCLUSIVE）；「admin lazy chunk、entry 不變」；先改兩處既有斷言作紅燈起點；Badge 360px 換行與截圖；情境 1 計數、情境 6 顯示條件；§7 補 migration 窗口殘留。

需人工裁決（第 2 輪）：
- 行動指引的回報對象：v2.1 用「回報業主」（同 README〈補發漏發獎金〉第 2 步）；要改對象請告知。
- 晉升前是否重跑資料題 (a)(c)：v2.1 列為建議、由主 session 定。

## 處置（人審後填寫）

- [x] 人審完成，裁決：■ 通過（plan v2.1）□ 修訂後通過 □ 退回重規劃
  - 業主 2026-11-30 17:0x（UTC）互動選項：「通過 (Recommended)」；分工「本 session 全做 (Recommended)」。
  - 第 2 輪兩項待定由主 session 定 W8-17：行動指引對象「回報業主」不改；晉升前主 session 重跑資料題 (a)(c)、develop 套 migration 後抽查 updated_at。

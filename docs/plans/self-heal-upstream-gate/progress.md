# 自癒閘門看上游與實際寫入時點 實作進度

<!-- plans-keep: 第 9 波 S4（W9-10）施工鷹架；退場條件＝PR 合併前由 /tdd-implement 收尾刪除 -->

分支：`feature/self-heal-upstream-gate`
規劃書：`./plan.md`（r3）｜審查：`./review.md`（P0 須全數處置才可開工）

## 階段狀態

| # | 階段 | 狀態 | 紅燈 commit | 綠燈 commit |
|---|---|---|---|---|
| 0 | 帶入 #556 特性測試（改名 self-heal-upstream-gate.test.ts） | ✅ 綠 | — | 713f9f83 |
| 1 | 共用規則函式 referral_event_gate 抽出、後台改呼叫 | ✅ 綠（CI d895c56c：本階段 3 案綠、全套僅階段 2 的 5 案紅） | 805965a8（CI api-tests 斷言紅：矩陣 11 案、上游晚換線案） | 81287679 |
| 2 | repair_orphaned_payments 套用 | ✅ 綠（CI 2be6313c：本階段 6 案綠、全套僅階段 3 的 2 案紅） | d895c56c（CI api-tests 斷言紅 5 案；0c 案即綠＝現況特徵） | 2583cef9 |
| 3 | repair_orphaned_claim_rewards 套用 | ✅ 綠（CI eb6c9efd api-tests 全綠，含 admin-referral-tree-db） | 2be6313c（CI api-tests 斷言紅 2 案） | b6f3f9c9 |
| 4 | 文件同步（規格書 §8.3／§13.2、supabase/README） | ✅（spec-drift、naming 綠；grep「自癒不看」「比 §8.3 的自癒」0 處） | — | eb6c9efd |

## 目前位置與下一步

業主 12/06 16:51 親打 /tdd-implement 並裁通過。階段 0～4 完成，check:full 綠，/review-implementation 完成（P0 0）；收尾：修審查小項、清規劃檔、更新 PR。

## 偏離規劃（實作審查後補記）

- 階段 1 的「anon、authenticated 呼叫 42501（rpc）」改以 `has_function_privilege` 直接斷言（DB 測試），另由既有 `security-definer-grants.test.ts` 的白名單比對反向守住；不走 rpc 是因 service_role／anon client 的授權行為與目錄查詢等價，後者不依賴 PostgREST。
- README 函式表把兩支新函式合成一列（plan 寫各一列）：兩者是規則＋薄包裝，同列敘述更不易讀錯。

## Blockers（逃生口紀錄）

## 框架摩擦

- 本機起不了 supabase：映像拉取被擋（ghcr blob 403、Docker Hub 429），friction-log 11-30 的作法這次不可行。各階段紅綠改由 CI api-tests 軌驗證（紅燈 commit 先推、看斷言紅，再推綠燈）。
- 階段 1 的「成環豁免」案在 stub 下即綠（stub 一律可判定）；它守的是「付款人不得被當成 R2」的回歸，對 stub 無鑑別力，屬預期。
- 階段 2 的「0c 晚到新約單判重複付款、不換線」寫完即綠（逃生口 1 類：既有行為的特徵測試，plan 本就預期），證實 #556 調查修正。
- 開放問題 9（同一付款人 T1 事後補綁、T2 被擋）未另立測試：其謂詞與階段 2 第一案（付款人晚寫入且未豁免）完全相同。另觀察：同一次 repair 呼叫內 T1、T2 都是候選（閘門在迴圈前評估），兩筆會在同一輪一起補；被擋只發生在之後的另一輪。

# 自癒閘門看上游與實際寫入時點 實作進度

<!-- plans-keep: 第 9 波 S4（W9-10）施工鷹架；退場條件＝PR 合併前由 /tdd-implement 收尾刪除 -->

分支：`feature/self-heal-upstream-gate`
規劃書：`./plan.md`（r2）｜審查：`./review.md`（P0 須全數處置才可開工）

## 階段狀態

| # | 階段 | 狀態 | 紅燈 commit | 綠燈 commit |
|---|---|---|---|---|
| 0 | 帶入 #556 特性測試（改名 self-heal-upstream-gate.test.ts） | ✅ 綠 | — | 713f9f83 |
| 1 | 共用規則函式 referral_event_gate 抽出、後台改呼叫 | 🟢 綠燈待 CI | 805965a8（CI api-tests 斷言紅：矩陣 11 案、上游晚換線案） | （本 commit） |
| 2 | repair_orphaned_payments 套用 | ⬜ 未開始 | | |
| 3 | repair_orphaned_claim_rewards 套用 | ⬜ 未開始 | | |
| 4 | 文件同步（規格書 §8.3／§13.2、supabase/README） | ⬜ 未開始 | — | |

## 目前位置與下一步

業主 12/06 16:51 親打 /tdd-implement 並裁通過。階段 1 綠燈已推，待 CI api-tests 確認；下一步階段 2（repair_orphaned_payments）。

## Blockers（逃生口紀錄）

## 框架摩擦

- 本機起不了 supabase：映像拉取被擋（ghcr blob 403、Docker Hub 429），friction-log 11-30 的作法這次不可行。各階段紅綠改由 CI api-tests 軌驗證（紅燈 commit 先推、看斷言紅，再推綠燈）。
- 階段 1 的「成環豁免」案在 stub 下即綠（stub 一律可判定）；它守的是「付款人不得被當成 R2」的回歸，對 stub 無鑑別力，屬預期。

# 後台推薦樹：換線實際寫入時點 實作進度

<!-- plans-keep: 第 8 波 S5 跨 session 鷹架；退場條件＝/tdd-implement 收尾刪除 -->

分支：`feature/referral-rewire-written-at`
規劃書：`./plan.md`｜審查：`./review.md`（P0 須全數處置才可開工）

## 階段狀態

| # | 階段 | 狀態 | 紅燈 commit | 綠燈 commit |
|---|---|---|---|---|
| 1 | 欄位＋觸發器（`referred_by_written_at`） | ⬜ 未開始 | | |
| 2 | 回填 `backfill_referred_by_written_at()` | ⬜ 未開始 | | |
| 3 | 查帳閘門 `admin_referral_evaluate_event` | ⬜ 未開始 | | |
| 4 | 文件同步（規格書 §13.2／§8.3、supabase/README） | ⬜ 未開始 | | |

## 目前位置與下一步

規劃與 /review-plan 完成，等業主裁 plan §6 Q1～Q3、主 session 代跑資料題 SQL；業主親打 `/tdd-implement referral-rewire-written-at` 才開工。

## Blockers（逃生口紀錄）

## 框架摩擦

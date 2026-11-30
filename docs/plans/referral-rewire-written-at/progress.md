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
| 4 | 前端文案（W8-14） | ⬜ 未開始 | | |
| 5 | 文件同步（規格書 §13.2／§8.3、supabase/README） | ⬜ 未開始 | | |

## 目前位置與下一步

plan v2 已依 W8-12～16 修訂並重跑 /review-plan；業主親打 `/tdd-implement referral-rewire-written-at` 才開工。

## Blockers（逃生口紀錄）

## 框架摩擦

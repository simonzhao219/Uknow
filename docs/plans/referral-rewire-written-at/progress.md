# 後台推薦樹：換線實際寫入時點 實作進度

<!-- plans-keep: 第 8 波 S5 跨 session 鷹架；退場條件＝/tdd-implement 收尾刪除 -->

分支：`feature/referral-rewire-written-at`
規劃書：`./plan.md`｜審查：`./review.md`（P0 須全數處置才可開工）

## 階段狀態

| # | 階段 | 狀態 | 紅燈 commit | 綠燈 commit |
|---|---|---|---|---|
| 1 | 欄位＋觸發器（`referred_by_written_at`） | ✅ 綠 | d19d0e6b | 23dc3942 |
| 2 | 回填 `backfill_referred_by_written_at()` | ✅ 綠 | 050340a5 | （本 commit） |
| 3 | 查帳閘門 `admin_referral_evaluate_event` | ⬜ 未開始 | | |
| 4 | 前端文案（W8-14） | ⬜ 未開始 | | |
| 5 | 文件同步（規格書 §13.2／§8.3、supabase/README） | ⬜ 未開始 | | |

## 目前位置與下一步

plan v2 已依 W8-12～16 修訂並重跑 /review-plan；業主親打 `/tdd-implement referral-rewire-written-at` 才開工。

## Blockers（逃生口紀錄）

## 框架摩擦
- 雲端容器本機 DB 測試：`dockerd` 手動起、`supabase start -x studio,logflare,vector,supavisor,imgproxy,edge-runtime,realtime,mailpit,kong,postgrest`（kong／postgrest 映像被 proxy 擋），另 `docker run postgrest/postgrest:v14.1`（Docker Hub）接 supabase_network，加一支 node 反向代理把 54321 的 /auth/v1、/rest/v1 轉給 gotrue／postgrest。這樣 `deno task test:db` 能在雲端跑——〈慣例〉寫「留給 CI」可放寬，整併時評估寫進雲端 session 須知。

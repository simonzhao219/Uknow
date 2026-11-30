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

### Blocker（逃生口 2，階段 3，2026-11-30）
紅燈 4b99a0c4 有 3 案綠不了：「本人推薦人由這筆付款晚到寫入」「任務續約 credit 無本人豁免」「回填後的晚到列」。
根因在**測試造情境**、不在實作：測試把 `item.at`／`claim.claimed_at`／`o.completed_at` 當參數送回
`${...}::timestamptz`，postgres.js 對 timestamptz 參數以 JS Date 序列化 → 微秒被截成毫秒，
寫進去的 `changed_at` 與真實 `completed_at`（微秒）不相等，本人豁免（`changed_at = p_at`）自然不成立。
實作端（DB 內直接比對欄位）無此問題；以 psql 印出 `changed_at::text`＝`…19.495+00`、`completed_at::text`＝`…19.495581+00` 坐實。
擬修：三案改用 DB 端子查詢取時點（`(select completed_at from payment_orders where id = …)`），斷言不變。需人工裁決才改測試。
- 處置：業主 2026-11-30 17:3x（UTC）互動選項「准改測試造情境 (Recommended)」——只改上述 3 案的時點來源為 DB 端子查詢、斷言不變；
  依〈慣例〉由本 session 代刪 `.claude/tdd-lock` 改測試，改完重建鎖、重新確認紅→綠。

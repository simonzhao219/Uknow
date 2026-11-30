# 後台推薦樹：換線實際寫入時點 實作進度

<!-- plans-keep: 第 8 波 S5 跨 session 鷹架；退場條件＝/tdd-implement 收尾刪除 -->

分支：`feature/referral-rewire-written-at`
規劃書：`./plan.md`｜審查：`./review.md`（P0 須全數處置才可開工）

## 階段狀態

| # | 階段 | 狀態 | 紅燈 commit | 綠燈 commit |
|---|---|---|---|---|
| 1 | 欄位＋觸發器（`referred_by_written_at`） | ✅ 綠 | d19d0e6b | 23dc3942 |
| 2 | 回填 `backfill_referred_by_written_at()` | ✅ 綠 | 050340a5 | a7dadb7c |
| 3 | 查帳閘門 `admin_referral_evaluate_event` | ✅ 綠 | 4b99a0c4、590cd85e、1c2df461 | b18ed536 |
| 4 | 前端文案（W8-14） | ✅ 綠 | 5104424e | 413ac90f |
| 5 | 文件同步（規格書 §13.2／§8.3、supabase/README） | ✅ 完成（人工清單，無紅綠） | — | 14959745 |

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
- 改時點來源後再浮出 2 案的情境沒造對（同屬授權範圍：只改造情境、斷言不動）：
  (1) 續約 credit 案把本人 changed_at 設成 claimed_at——plan §2.2 寫明 claim 不寫推薦人、不會相等，此設定不可能發生；
      改成「X 自己那筆付款寫入（changed_at＝completed_at）、晚 2 天才實際寫入，中間第 1 天領 credit」＝真實會發生的情形。
  (2) 回填案 A 的新約單早於 B、C 的建鏈時點 → A 自己那筆因 B、C 的 written_at 較晚而無法判定（實作正確）；
      把 B、C 的時點移到 A 的單之前，只留 A 一個變因。
  兩案對舊閘門（20261116000004）仍紅、對新閘門綠（共 5 紅 → 55/55 綠）。
- 階段 3 本機 `deno task test:db`：635 過、47 敗；敗的全是 Storage（本機未代理 /storage/v1）與邀請信／GoTrue 寄信（mailpit 未起），與本改動無關，以 CI api-tests 為準。
- 階段 4 bundle：entry raw 1038627 B 不變（1014.3 kB）、entry gzip 316.4／316.5；總 JS raw 2031165→2031659 B（+494 B，全在 AdminDashboard lazy chunk），
  顯示 1984.0／1984——四捨五入後剛好在線內、實際餘裕約 10 B。第一版把換線紀錄說明寫成獨立 <p> 時是 1984.1（超標），
  改成併入既有說明段的 <span> 才收回；沒有動 BUDGET。回報主 session：下一個動前端的工項幾乎必然要 W7-12 授權。
- Badge 預設 nowrap＋省略號，長原因文案在 360px 會被截斷 → 只在這個徽章加 `whitespace-normal text-left`（twMerge 覆寫 nowrap）。
  360px 截圖自查：徽章換兩行、行動指引一行、無水平捲動（/tmp/claude-0/shot/card-360.png，靜態 harness 套建置 CSS）。

### 實作審查後補測試（逃生口 1：一寫就綠，功能已存在）
- 情境 3a／3b／3c 走真函式各一案、情境 4 一案、情境 2 補斷言——寫完即綠；暫套「無本人豁免」的天真述詞時本人相關 5 案紅，確認有守門作用。
- 偏離：「recipients 含 p_user」案不可造（chain 遇付款人即成環停發、recipient 為 null），不加。

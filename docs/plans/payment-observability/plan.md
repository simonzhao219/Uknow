# 付款可觀測性 規劃書

<!-- plans-keep: 第 11 波 S2 施工中的規劃（人審留痕、跨 session 接手）；S2 的 PR 合併前由 /tdd-implement 收尾刪除 -->

## 0. 一句話

會員按下付款後卡住時，讓業主**不用等客人反映就知道**、查得出**卡在哪一段**，也讓會員當下知道怎麼辦——12/23 有會員 7 分鐘內建單 5 次都沒付成，我們的紀錄在「建單成功」之後就斷了。後來同一支手機改連 Wi-Fi 才付款成功：最可能是當時的行動網路連不到統一金流（推論，未證實）。

## 1. 使用者需求

- 依據：業主裁 **W11-10**（2026-12-23，見 `../launch-wave-11/plan.md` §0）；規格書 §6 訂閱系統、§15 監控與隱私。
- 驗收情境：
  - **AC-1** 送往統一金流前記 `submit`；結帳頁被卸載時記 `leave`；回到結帳頁時記 `back`（定義見 §2「嘗試狀態」）。
  - **AC-2** 手冊 SQL 依下表判讀，只寫「多半」或「無法區分」，不下定論：

    | 紀錄 | 判讀 |
    |---|---|
    | 沒有任何事件 | 無法判斷（紀錄沒送到，或頁面是舊版） |
    | 只有 `submit` | 多半卡在開啟統一金流頁 |
    | `leave` 距 `submit` 10 秒內，且無 `back` | 多半已到統一金流頁 |
    | `leave` 距 `submit` 超過 10 秒，或之後有 `back`／又建新單 | 無法區分：可能等不到而關掉，也可能到了又回來 |

  - **AC-3** 同一會員 30 分鐘內第 3 次建單、且這些單都沒有付款結果時，寫一則 `error` 告警推 LINE；同一人同一台灣日只一則，**標處理後同日也不再推**（兩分頁同時建單可能多一則，屬既有取捨）。
  - **AC-4** 按付款**之前**就看得到換網路、別重複付款、客服帳號三件事，不必點開；有未完成嘗試時改以明顯提示框顯示。被銀行拒絕、已付款、開通中的人不會看到提示框。
  - **AC-5** 紀錄、告警任何一步失敗，付款照常進行，會員無感。
  - **AC-6** `supabase/README.md`〈會員說付款頁打不開〉一節逐項具備：①四個固定問題——截圖、時間、使用的網路（電信或 Wi-Fi）、有沒有輸入過卡號或收到刷卡通知；②換網路步驟；③給會員的訊息；④給統一金流的範本（單號、時間、裝置與瀏覽器，不含個資）；⑤判讀 SQL；⑥保存期內查電信業者的 log 查法；⑦統一金流「發生錯誤，請稍後再試」頁的判讀：付款網址不帶訂單資料開啟（例如載入途中改用 Safari 開啟、直接貼網址）就會出現，不等於付款系統故障，請會員回 Uknow 重新按付款。
- 不做：
  - 不改付款完成、發獎、對帳、訂單狀態；不改送給統一金流的內容；不自動重試。
  - 不記建單**之前**的失敗（斷線、502）：後端 log 已有 5xx，會員畫面也已有錯誤提示。
  - 事件表不記 IP、姓名、Email、電話；不送 PostHog（§15 明定付款單號不外送）。

## 2. 系統設計

**資料流**：結帳頁 →（既有）`POST /payuni/prepare` 建單，回應已帶 `tradeNo` → 送 `submit` → `form.submit()` → `pagehide` 送 `leave` → 返回時送 `back`。

**資料庫**（一支 migration）
- 新表 `payment_checkout_events`：`id`、`order_id`（FK `payment_orders`，on delete cascade）、`step` check in (`submit`,`leave`,`back`)、`user_agent`（截 300 字）、`created_at`（伺服器時間）；`unique(order_id, step)`，重送 `on conflict do nothing`，每單最多 3 列。
- 權限：enable RLS、`revoke all from anon, authenticated`、`grant all to service_role`（比照 `20261112000001`）。
- 清理：pg_cron 每日刪 90 天前的事件（比照 `prune-scheduled-job-runs`）。
- 重定義 `resolve_order_open_alerts`（基準 `20261210000001_alert_sqlstate_timeout_reconcile_terminal.sql`）：`completed` 分支加一條，標掉 `source='checkout_repeated_no_result'` 且 `context->>'user_id'` 等於該單會員的告警。Edge 與 DB 自癒路徑都已呼叫它，不必改呼叫端。

**API**：`POST /payuni/checkout-event`
- body `{ tradeNo, step }`，`navigator.sendBeacon` 送 `text/plain`：換頁當下才送得出去，且不觸發 preflight。它帶不了 `Authorization`，所以**不需登入**、憑單號寫入。
- 防護：單號格式、訂單存在且建立未滿 24 小時、步驟白名單、body ≤1 KB、`rateLimit` 鍵 `checkout-event:<ip>`，每 10 分鐘 1500 次（活動現場 500 人共用 IP × 3 事件；具名常數，不與 check-email 共用）。限流表會短暫存 IP（既有機制，≤2 天）。
- 一律回 204，不透露單號是否存在；寫入失敗與被限流都 `console.error`。

**告警**（`/payuni/prepare` 建單成功後，best-effort）
- 條件：該會員 30 分鐘內 `pending`／`expired` 且 `payuni_response is null` 的單 ≥3；被銀行拒絕（`failed`）不算。
- 去重：先查 `source`＋`user_id`＋`tw_day`，**不過濾 `resolved_at`**（`logSystemAlertOnce` 會過濾，不能直接用），沒有才寫；查詢出錯則照寫。
- 文案前 60 字（LINE 截斷處）內放完：單號末 6 碼、次數、「請開 Claude 處理」、手冊小節名。
- 推送沿用 `reconcile-payments.yml`：GitHub 排程會被丟棄，註解記載實測間隔中位數 1.7 小時、最大 6.3 小時（見 Q2）。
- 噪音依據：正式站全部 73 筆訂單回放，符合者只有 12/23 這一位；近 30 天 error 告警共 1 則。

**嘗試狀態**（前端，新 hook `useCheckoutAttempt`）
- localStorage 存 `{ userId, tradeNo, at }`，送出時寫入，24 小時過期；讀取時比對 `userId`。
- 清除：進入 `/payment/result`、登出、換帳號、無效 session（沿用既有帳號狀態清理）。
- `back` 與提示框由兩條路觸發：`pageshow` 且 `persisted`（bfcache 還原），以及元件掛載時讀到有效紀錄（重新載入、重開網站）。
- `pagehide` 監聽器：每次送出先移除舊的；`pageshow` 與元件卸載時也移除。
- 換裝置或換瀏覽器讀不到紀錄：只看得到固定小字，內容已含關鍵三件事。

## 3. 架構影響

- 前端：`src/utils/checkoutTrace.ts`（送事件，純函式＋注入 beacon，網址用 `buildApiUrl`）、`useCheckoutAttempt`、`PaymentCheckout.tsx`（呼叫與提示）、`PaymentResult.tsx`（清除紀錄）、帳號狀態清理一處。不走 `apiClient`：它附 token、處理 session，與 beacon 不相容，檔頭寫明。
- 後端：`index.ts` 一個端點與 `prepare` 尾端一次 best-effort 呼叫。不動 `process_successful_payment`、`prepare_payment_order`。
- 四契約（`multi-step-flow-recovery.md`）：付款進度仍由後端算出；localStorage 只決定要不要顯示提示，遺失無害。用 `pagehide`，不用 `beforeunload`／`unload`（破壞 Safari bfcache）。
- e2e：`e2e/mocks/backend_api_mock.py` 補新端點。
- 同 PR 更新：規格書 §6、§15；`supabase/README.md`〈告警 severity〉、〈排程〉與新小節。

## 4. UI/UX

- **平常**：緊接付款鈕下方固定兩行小字，不用點開：
  > 付款頁超過 1 分鐘沒打開？請換另一個網路（Wi-Fi 或行動網路），再重新開啟 Uknow 付款。
  > 輸入過卡號或收到刷卡通知，請先不要再付，聯絡 LINE 官方帳號 {帳號常數}。
- **有未完成嘗試**：小字換成 `StatusCallout variant="warning"`，標題「付款頁沒有打開嗎？」，內容同上兩句。外層放常駐容器再切換內容，讀屏才會念。
- 任一既有 `checkoutNotice` 或載入錯誤提示存在時，不顯示提示框，避免與「付款已完成，開通處理中」互相矛盾。
- **提示必須在送出前就在畫面上**：影片中 iPhone 送出後倒數停住，Chromium 模擬則繼續跳；iOS 未實測，所以不依賴送出後才出現或需要點開的內容。
- 保留既有 15 秒鎖定；提示不額外停用付款鈕，也不改變它的位置。

## 5. 階段切分

| # | 階段 | 測試落點 | 驗證標準 |
|---|---|---|---|
| 1 | 表、清理排程與端點 | deno test（DB） | 三步可寫、重送不重複；壞單號／壞步驟／過期單／超限不寫且同樣 204；`anon`／`authenticated` 讀寫被拒（報錯，不是空集合）；90 天清理 |
| 2 | 重複建單告警與自動標處理 | deno test（DB） | 第 3 次才寫；`failed` 不計；標處理後同日不再寫；完成付款（Edge 與 DB 自癒）都標掉；告警寫入失敗時 `prepare` 仍成功；文案關鍵字在前 60 字 |
| 3 | 嘗試狀態與送事件 | vitest（純函式＋jsdom） | `submit` 在 `form.submit()` 前送；兩條返回路徑都送 `back`；換帳號、過期、進結果頁後不再觸發；連按兩次不替舊單補 `leave`；beacon 或 localStorage 擲錯時付款照送 |
| 4 | 結帳頁提示 | vitest＋jsdom、e2e feature（CI） | 送出前三件事都看得到；有未完成嘗試才出提示框；既有提示存在時不出；360×640 捲到付款鈕時提示同在視窗內 |
| 5 | 排查卡與規格書 | deno test 跑手冊 SQL、`check-spec-drift.py` | AC-2 四種情況判讀正確；AC-6 七項逐一核對；告警指向的小節標題存在 |

分工：主 session 監工；一個 Opus 執行 session（`feature/payment-observability`，五階段一支 PR）；獨立 Opus session 審查。

## 6. 開放問題

皆已裁（W11-11，業主 2026-12-23「記錄並照建議進行」）：
- [x] **Q1 晉升時點**：與 #579 同一次；若 R10 先交件而這項未完成，#579 先上、不互等。
- [x] **Q2 LINE 推送速度**：沿用既有排程，通常 1～2 小時、最久 6 小時多。
- [x] **Q3 電信業者**：排查卡問會員，並附 7 天內查 Supabase log 的方法；程式不記 IP。

## 7. 風險與回滾

- **`leave` 在 iPhone 是否可靠未知**。上線後可請業主用測試帳號在 iPhone 開一次付款頁核對，並以「iPhone 已完成付款的單有沒有 `leave`」回頭驗證，滿 10 筆或 1 個月後檢討。
- 統一金流測試環境 12/24～1/4 維護（官網公告），develop 期間無法驗到測試付款頁；自動測試不受影響（mock）。
- 最壞情況：前端新增程式擲錯擋住付款 → 全包 try/catch、測試注入擲錯；回滾＝前端 revert 即停送，表留著無害。
- 付款頁最敏感：合併前獨立審查，晉升 PR 跑完整 journey。

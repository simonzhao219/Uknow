# 第 12 波：交接（第 11 波主 session 寫，2026-12-24 台北）

<!-- plans-keep: 跨 session 鷹架（第 12 波主／執行／審查 session 的共同事實來源）；退場條件＝第 12 波審查 session 結案後，值得長留的升級進規格書／friction-log，其餘隨 commit 刪除 -->

寫給**第 12 波主 session**：你沒有對話記憶，照這份就能接手。先讀 `CLAUDE.md`、`docs/README.md`〈慣例〉，再讀 `docs/plans/launch-wave-11/plan.md` §0（裁決 W11-1～21，標「已被取代」的除外，其餘仍有效，**已裁的不要再問業主**）。
派工共用開頭沿用 `docs/plans/launch-wave-11/dispatch-prompts.md`，換波號、主 session、分支。行號與狀態一律現查。

## 1. 現況（2026-12-24 05:50 台北）

- 正式站：main **adb9900**、Edge **v256**，本波的東西**都還沒上**。
- 已合 develop、等晉升：#579（發獎逾時仍完成付款、告警最後防線，migration `20261222000001`）、#580（付款頁探測）。
- 開著的 PR 與 session：

| 工項 | PR | 執行 session | 獨立審查 session | 狀態 |
|---|---|---|---|---|
| S2 付款 debug 改善 | #583（head 626eb900，CI 綠） | `session_01MQovbBjECDvjMi1okfDbqG` | `session_01MQovbDZgXDvvbPFf9SbhvQ` | 審查與複核都通過（P0 0／P1 0）；等業主看過最後畫面後合 develop（**晉升前就要合**） |
| S4 系統記住「不補」 | #582（head 1a029279，draft） | `session_01MQovbBFe17hEKGtp832149` | `session_01MQovbEwmLmiSESjKvs15Bq` | 審查與複核都通過；剩 #583 合併後 rebase、補 `index.ts` 註解並請審查員看那段差異；**晉升後才合**（W9-25），共三支 migration |

審查報告在審查 session 的最後回覆，也會送第 11 波主 session（`session_01MQovbEBts3DkFPVKmwS8Pz`）；用 send_message 或 list_events 取得。接手後先通知這四個 session：主 session 換成你。

## 2. 開局順序

1. **先查統一金流交易查詢是否恢復**（正式站，唯讀）：12/24 04:07 那輪起 10 筆查詢全失敗（`ERROR 系統異常`，告警 ba8bb3e4），05:07 那輪仍全失敗、代碼變 `DEF01005`（告警 20f7e1ed）；03:07 以前正常，期間正式站沒有部署。**05:07 之後未查**。
   - 看 `net._http_response` 最新幾列的 `queryFailures`／`notFound`（正常＝`queryFailures` 0），以及 04:00 後有沒有新建單、有沒有成功付款。
   - `DEF01005` 沒有公開說明；用假商店代號打查詢端點也回這個碼，所以**可能是商店認不得或停用**，不能只當成查詢故障。同族的 `DEF01006` 是 10/28 商店停用、全站付不了款。
   - 仍失敗：請業主以測試帳號開正式站付款頁（不付款）看能否出現刷卡欄位，並去電統一金流客服查商店狀態。恢復：請業主把兩則告警標記已處理。
2. 查 #583 是否已合 develop；還沒就等業主點頭後合。合後通知 S4 rebase（`supabase/README.md` 會撞，兩邊內容都保留）、補 `index.ts` 對帳段註解（R10 nit 1、2）。
3. S4 那段差異請審查員看過；PR 停在可合併，等晉升。
4. 其餘候選（§5）可以同時規劃與施工，不必等晉升；凍結規則照〈慣例〉。

## 3. 晉升（1/4 之後，W11-16）

統一金流測試環境 12/24～1/4 維護，`journey-full` 固定走測試環境，維護期間跑不過。晉升前核對：
1. 測試環境恢復（官網公告＋端點不再 403）。
2. 待晉升 commit 的排程 journey 結果與未關的 journey issue 都已判讀（R10 P2-2）。
3. 服務條款**不改**（W11-20），不必等律師。
4. 給業主「使用者看得到的改變」總表（下表＋其後新增的）。
5. 其餘照 `launch-wave-11/plan.md` §4。

| 位置 | 誰看得到 | 改變 | 來源 |
|---|---|---|---|
| 完成付款頁 | 24 小時內按過付款、沒走到結果頁又回來的人（含被銀行拒絕但沒回結果頁的人） | 付款鈕下方多一個框、兩組問答（W11-21），讀屏會念出；**平常畫面完全不變** | #583 |
| 同上 | 按下付款的人 | 資料庫變慢時，「處理中」最多多等約 2 秒 | #583 |
| 後台系統告警、LINE | 業主 | 多一種「付款頁多次沒結果」告警；會員後來付成了，LINE 仍可能推一次 | #583 |

截圖（業主帳號可開）：#583 <https://claude.ai/artifact/21Y2SwGzVb9GrepMG1MUTL>；#582 <https://claude.ai/artifact/WXCTrLKxrch6LbC6w7ZqN2>。

晉升後：付款頁探測會在部署後自動觸發一次；24～48 小時正式站現場查核；開 **R11/R12 審查**（一併審第 11 波，依 `launch-wave-10/review.md` §6.2 讓 `launch-wave-10/` 退場，再讓 `launch-wave-11/` 退場）；合 #582，並排第二次晉升。
**#582 上線步驟**：舊前端不認得「已裁不補」，正式站 migration、前端、Edge 全部換版完成前，**不得執行 `rule_reward_no_pay`**。上線後後台會員詳情對已裁事件顯示「已裁不補」（會員端不變）。

## 4. 業主待辦

| # | 事 | 狀態 |
|---|---|---|
| 1 | ~~把條款那一句交律師確認~~ | 取消（W11-20） |
| 2 | 付款頁探測：GitHub Secrets 設 `CHECKOUT_PROBE_EMAIL`、`CHECKOUT_PROBE_PASSWORD` → Actions 手動跑 Checkout Probe → 摘要有「付款頁有打開」且 `card_field=True` 才設變數 `CHECKOUT_PROBE_ENABLED=true` | 未確認是否已設（主 session 無權限看） |
| 3 | 12/23 付款連線事件寄統一金流客服、等回覆 | 信件內容已給業主 |
| 4 | `launch-wave-11/plan.md` §C 承接三項 | 待回報 |

## 5. 候選工項

- `launch-wave-11/plan.md` §9（本波新增）與 §A-1（第 10 波累積）。
- #583 審查判為可留後：付款結果頁會清掉另一分頁的付款嘗試紀錄；計數與寫入之間另一張單開通會留下未處理告警；LINE 推播排除已處理的告警；同來源告警合併成一行，免得擠掉更重要的明細。
- #582 已知限制：已有部分代數入帳的事件不能裁「不補」，資料修好後其餘各代仍會自動補；要不要改規則由業主裁。
- `HomePage.geoOrder.test.tsx` 偶發紅（兩個 session 各遇一次，單檔重跑皆綠），根因未查，走 `/fix-bug`。
- 前端入口檔 853.9／854 kB（業主 12/24 05:22 在 S2 session 授權 852→854），幾乎沒有餘裕：下一支動入口檔的前端工項要先拆包。

## 6. 裁決（本波從 W12-1 起編）

| # | 題 | 定案 |
|---|---|---|

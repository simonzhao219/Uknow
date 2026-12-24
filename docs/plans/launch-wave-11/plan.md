# 第 11 波：金流路徑 57014 盤點＋告警最後防線

<!-- plans-keep: 跨 session 鷹架（第 11 波主／執行／審查 session 的共同事實來源）；本檔與裁決表收尾後保留、路徑不變（業主 2026-12-24，見 docs/README.md〈慣例〉「波次裁決表不刪」）；第 11 波審查 session 結案後，值得長留的升級進規格書／friction-log，裁決表以外的章節與同目錄其他檔才可刪 -->

寫給**本波任何新開的 session**：開局只有 repo 和這份檔，沒有對話記憶。三種 session 的分工與凍結規則見 `docs/README.md`〈慣例〉；
派工 prompt 在同目錄的 `dispatch-prompts.md`（共用開頭已照抄第 10 波版本並換波號、主 session、分支；第 10 波原版在 `git show origin/claude/uknow-wave-10-lead:docs/plans/launch-wave-10/dispatch-prompts.md`，#570 合併後在 develop）。
主 session 是 `session_01MQovbEBts3DkFPVKmwS8Pz`，分支 `claude/uknow-wave-11-lead`。由第 10 波主 session（`session_01MQovbDenLvXC7GWTVtbkY8`）依 W10-14 代開。
行號一律現算。第 10 波主 session 寫的交接原文保留在下方 §A 起。`launch-wave-10/` 由本波審查 session（R11）依 R10 §6.2 收尾，`plan.md` 的裁決表保留不刪。

## 0. 目標與裁決

**目標**：S1 一支 PR 收「金流路徑出錯時看得見」兩項——W10-12（金流路徑 `when others` 不接 57014 的盤點＋注入測試）與 W10-6(a) 殘餘（`log_system_alert` 吞 INSERT 例外的最後防線）；獨立審查後合 develop，R10 交件後連同 R10 要修的一次晉升。

**第 10 波收尾不歸本 session**：12/23 02:20 台北第二次晉升 24 小時現場、R10 審查（兼 `launch-wave-9/` 退場）、合 #570 由第 10 波主 session 負責；R10 若有要修的會 send_message 過來排進本波。**R10 交件前若要晉升，先與第 10 波主 session 確認**（避免與 R10 現場量測重疊）。

**裁決（AskUserQuestion）**

| # | 題 | 裁決 |
|---|---|---|
| W11-1 | 本波範圍（AskUserQuestion，業主 2026-12-22） | **金流兩項**：W10-12 57014 盤點＋注入測試、W10-6(a) 殘餘告警最後防線，併一個 Opus `/fix-bug`（S1）＋獨立 Opus 審查（被推翻：只做 W10-12；金流＋維護；金流＋維護＋前端） |
| W11-2 | 本波晉升時點（AskUserQuestion，業主 2026-12-22） | **做完且 R10 交件後**：S1 合進 develop、R10 要修的一起排入，再開一次晉升（被推翻：做完就晉升） |

**主 session 定**

| # | 題 | 定案 |
|---|---|---|
| W11-3 | 模型與分工 | S1 Opus（`/fix-bug`，盤點表先回主 session，凡改變付款成敗結果或分類不確定者請業主裁）＋合併前獨立 Opus 審查（雲端 session）；四個 plan-reviewer 照 frontmatter（Sonnet）。維護與前端候選留第 12 波 |
| W11-4 | S1 Q3：Edge `repairOrphanedPaymentsBestEffort` 的 rpc `{error}` 不擲錯、三支 repair 失敗不留 log | 主 session 定：本 PR 補 `console.error`（不寫 `system_alerts`，避免每次載入個人頁推 LINE） |
| W11-5 | S1 Q1（AskUserQuestion，業主 2026-12-22）：`process_successful_payment` 第 3 段（包 `apply_referral_side_effects`）與第 4 段三則告警遇 57014 | **接住：付款照完成**——四個 handler 改 `when query_canceled or others`，獎金交 `repair_orphaned_payments` 自癒補、寫告警（被推翻：維持整筆回滾）。改變付款成敗結果，獨立審查、晉升後才上正式站。其餘各處照 S1 盤點表②刻意不接（含 claim 三處，維持 W10-12；依 S1 實測：接住 57014 後同頂層語句再無逾時保護，越早接越可能無上限等鎖） |
| W11-6 | S1 Q2（AskUserQuestion，業主 2026-12-22）：#573／#574 兩處直接 insert 退路的 raise warning 補 sqlstate | **不補，只改 `log_system_alert`**（被推翻：補、多重定義 `claim_referral_king_reward`／`apply_referral_side_effects`） |
| W11-7 | #579 獨立審查（P0 0／P1 1／P2 3／nit 4，[留言](https://github.com/simonzhao219/uknow/pull/579#issuecomment-7924623607)） | 主 session 定：P2-1～3、nit 1～4 同 PR 修，改完請審查員複核差異。**W11-5 的理由更正**：接住 57014 後 `statement_timeout` 不再觸發，但 `lock_timeout` 仍有效（每次等鎖最多 8 秒），不是「無上限等鎖」；分類結論不變。P1-1（業主裁見 W11-9）：第 3 段 57014 告警是否由 warning 改 error（推 LINE）＋行動句——審查實測鎖競爭持續時自癒也逾時、首次發獎閘門的 error 會隨回滾消失 |
| W11-8 | S1 同類掃描第四處：Edge 付款失敗標 `failed` 的 update 沒接 `error`；notify／return 把整包 PayUni 解密回應寫進 Edge log | 主 session 定：前者本 PR 補 `console.error`，線上是否中招（PostgREST 42703）待業主在場代跑查詢；後者列第 12 波候選 |
| W11-9 | #579 審查 P1-1：第 3 段接住 57014 後的告警等級（業主 2026-12-22 對話中就 1A／1B 答「照你建議」） | **1A 推 LINE**：57014 時改 error＋行動句，README〈補發漏發獎金〉加「發獎逾時」處理步驟；自癒補好後不自動標處理（沿 W10-10）（被推翻：維持 warning） |
| W11-10 | 付款可觀測性四項的時程（業主 2026-12-23 對話中選「排進第 11 波」） | **排進第 11 波**：①記錄付款卡在哪一步 ②多次付款沒結果推 LINE ③付款前先顯示怎麼辦 ④客服排查卡（被推翻：留到第 12 波）。規劃書在 `git show origin/feature/payment-observability:docs/plans/payment-observability/plan.md`（S2 收尾時刪，之後從該分支歷史取） |
| W11-11 | 付款可觀測性規劃 Q1～Q3 與測試帳號部署後驗證（業主 2026-12-23 對話中就 1A／2A／3A／4A 答「記錄並照建議進行」） | **1A** 與 #579 同一次晉升，R10 先交件則不互等（被推翻：一律分兩次）；**2A** LINE 沿用既有排程（被推翻：後端直接推）；**3A** 電信業者由客服問，附 7 天內查 log 的方法（被推翻：記 IP 反查）；**4A** 測試帳號部署後驗證排進本波＝S3，獨立小 PR，Sonnet 施工＋Opus 審查，正式站每次部署後＋每日一次（被推翻：只手動） |
| W11-12 | S2 啟動方式（業主 2026-12-23 對話中就「要授權我這次例外，代您啟動 S2 施工嗎」答：「授權你代替我執行必要的施工」） | **例外一次**：業主授權主 session 代為啟動 S2，視同業主親打 `/tdd-implement payment-observability`。只限 S2 照已核准規劃施工；規劃有誤仍停手請裁，合併前獨立審查、晉升與正式站核准照舊由業主決定。日後其他工項仍要業主親打 |
| W11-13（⚠️ 已被 W11-20 取代） | 付款步驟紀錄的個資告知（業主 2026-12-24 對話中就 2A／2B 答「照你的建議。」，建議項＝2A） | **2A** 上正式站前在服務條款第十二條補一句：「為排查付款問題，UKNOW 會記錄您進入付款流程的步驟時間及瀏覽器資訊，並於 90 日後刪除。」由 S2 同一 PR 更新（被推翻：2B 不記瀏覽器資訊） |
| W11-15 | 使用者看得到的改動（業主 2026-12-24 對話：「這次修改會改變使用者看到的東西嗎？如果會的話一定要讓我知道。」） | **固定規則**：任何會員、訪客或後台看得到的改動（文字、畫面、流程、通知、點數顯示），執行 session 在 PR 內文列「使用者看得到的改變」（沒有就寫「無」）並附改動前後畫面；主 session 合併前告知業主，晉升前再列一次總表 |
| W11-16 | 晉升時點（業主 2026-12-24 對話答「三題都照你的建議」，本題建議＝1A） | **1A 等統一金流測試環境維護（12/24～1/4）結束後再晉升**，#579、#580、S2 一次上，`journey-full` 用真 sandbox 跑（取代 W11-11 1A 的「R10 先交件就不互等」；被推翻：提早上、改模擬付款） |
| W11-17（⚠️ 已被 W11-20 取代） | 服務條款版本（同上，建議＝2A） | **2A** 版本改 v4、日期填晉升當天；業主先給律師看過（文字、是否屬第十七條非重大變更、是否要通知既有會員）。**律師回覆前不晉升這一句**（被推翻：版本號不改直接上） |
| W11-18 | S4 後台顯示（同上，建議＝3A） | **3A** 後台推薦樹對已裁事件顯示「已裁不補」、不計入獎金缺漏；會員看不到（被推翻：只寫手冊） |
| W11-19 | 第 11 波何時結束（業主 2026-12-24 對話：「我希望儘快結束 11 波，然後會由 Claude project 這邊去繼續 12 波」「不用特別等，所以你就是看怎麼結束吧」） | **現在結案**：開發已交件，S2／S4 的審查收尾、1/4 後晉升、晉升後審查轉第 12 波，交接在 `../launch-wave-12/plan.md` |
| W11-20 | 服務條款（業主 2026-12-24 對話：「服務條款的部分完全不需要改，就是維持沒有改之前的樣子就好。」；知道條款不會列出後，另裁「瀏覽器資訊還是記錄一下。」） | **條款一字不改**，不等律師、不改版本；付款步驟時間與瀏覽器資訊**照樣記錄 90 天**。取捨：條款沒有告知這項紀錄，業主知情；日後要補隨時可加（取代 W11-13、W11-17） |
| W11-21 | 付款頁提示（業主同日對話，看過實際頁面截圖後定） | **平常畫面完全不變**，拿掉固定小字；只有「按過付款但沒完成又回到這頁」才在付款鈕**下方**顯示**一個框、兩組問答**：「付款頁沒有打開嗎？→ 請換另一個網路（Wi-Fi 或行動網路），再重新付款。」「付款沒有成功嗎？→ 請先不要再付款，聯絡 LINE 官方帳號 @uknow。」（被推翻：框放鈕上方、分兩框、第二組問句補「已收到刷卡通知」） |

**主 session 定（續）**

| # | 題 | 定案 |
|---|---|---|
| W11-14 | W10-15（系統記住「不補」）與 R10 §6.3 其餘 | 開 **S4**（Opus＋獨立審查）：先交規劃給主 session 再施工；併 README W9-24 措辭、對帳段與 journey 小項。動發獎函式，依 W9-25 晉升後才合。付款說明維持在付款鈕下方（S2 規劃 §4 不改；業主 12/24 04:37 在 S2 session 授權改測試捲動步驟） |

## 1. 時程

| 時點 | 事 |
|---|---|
| 12/22 | 本檔擴寫、開本波紀錄 PR（draft）；向業主提 W11-1、W11-2 |
| 業主裁後 | 落 `dispatch-prompts.md`、開執行 session（tag `uknow-wave-11`） |
| R10 交件 | 收 R10 §6.3 補遺排進本波；確認可晉升 |
| 本波晉升後 24～48 小時 | 上線後現場（〈慣例〉）→ 開 R11（兼 `launch-wave-10/` 收尾，裁決表保留） |

## 2. 工作分解

在途上限：程式碼工項同時最多 3 個；調查／規劃期不佔名額。派工 prompt 在 `dispatch-prompts.md`。

| ID | 流程／分支 | 模型 | 撞檔 |
|---|---|---|---|
| S1 金流 57014 盤點＋告警最後防線（W10-12、W10-6(a)） | `/fix-bug`，`fix/payment-path-timeout-and-alert-lastline` | Opus＋獨立審查 | 新 migration（重定義盤點①類函式、`log_system_alert`）、Deno DB 測試、`supabase/README.md` 告警章節 |
| S2 付款可觀測性（W11-10） | `/tdd-implement`，`feature/payment-observability` | Opus＋獨立審查 | `PaymentCheckout.tsx`、`PaymentResult.tsx`、`index.ts`、新 migration（重定義 `resolve_order_open_alerts`）、`supabase/README.md`、規格書 §6／§15 |
| S3 正式站付款頁部署後驗證（W11-11 4A） | 對話內規劃 → 主 session 審 → 施工，`fix/post-deploy-checkout-check` | Sonnet＋獨立 Opus 審查 | `.github/workflows/deploy-smoke.yml`（或新 workflow）、`e2e/` 或 `scripts/` 探測腳本、`supabase/README.md` |
| S4 系統記住「不補」＋R10 小項（W10-15、W11-14） | 對話內規劃 → 主 session 審 → `/fix-bug` 施工，`fix/reward-no-pay-ruling` | Opus＋獨立審查 | 新 migration（`repair_orphaned_payments`、`repair_orphaned_claim_rewards` 等）、`supabase/README.md`〈補發漏發獎金〉、規格書 §8.3、`index.ts` 對帳段（S2 合併後 rebase） |
| R11 | 審查 session | Opus | 本波晉升後開；兼 `launch-wave-10/` 收尾，裁決表保留（R10 §6.2） |

## 4. 晉升清單（主 session）

沿用第 10 波 §4（`git show origin/claude/uknow-wave-10-lead:docs/plans/launch-wave-10/plan.md`，#570 合併後在 develop）：4a 人工核對（W6-38）；正式站 Edge 版本**不得**在核准前改變（核准前 v256）。動核心付款函式的 PR 一律晉升後才合（W9-25）；晉升 PR 開著時 develop 凍結（W10-3），**解凍條件**＝晉升 PR 合併 → 業主核准 `production` → deploy run success → 正式站 `/health` 的 sha 與 edgeVersion 核對無誤（合併本身不解凍）；Copilot 對晉升 PR 的 high 發現讀碼核實再定（W10-6、W10-12）；執行 session 審查後又改碼要請審查員複核差異（W10-9）。

**本波晉升前另要核對**：①統一金流測試環境已恢復（官網公告＋sandbox 端點不再 403）②待晉升 commit 的排程 journey 結果與未關 issue 已判讀（R10 P2-2）③（取消，見 W11-20：服務條款不改）④向業主列「使用者看得到的改變」總表（W11-15）。

## 7. 執行 session 名冊（主 session 維護）

| ID | session | 模型 | 分支 | PR | 狀態 |
|---|---|---|---|---|---|
| S1 | `session_01MQovbCTSCUxsWaFucKseNw` | Opus | `fix/payment-path-timeout-and-alert-lastline` | #579（(B) 紅 57086e5／綠 2b9ad04；(A) 紅 f7660d3／綠 d220c417；head 673bca23） | ✅ 486fa80c 收工（下一次晉升上正式站） |
| S1 審 | `session_01MQovbD684kvVY6saRkGnyk` | Opus | — | 審 #579 | 收工（afd9f7d8 P1 1 → 87358675 可合併） |
| S2 | `session_01MQovbBjECDvjMi1okfDbqG` | Opus | `feature/payment-observability` | #583（head 626eb900） | ✅ 6033ef1b 收工 |
| S2 審 | `session_01MQovbDZgXDvvbPFf9SbhvQ` | Opus | — | 審 #583 | 收工（1c9779bf → 626eb900 可合併） |
| S4 | `session_01MQovbBFe17hEKGtp832149` | Opus | `fix/reward-no-pay-ruling` | #582（head e3329ec3） | ✅ 完成，等晉升後合（第 12 波） |
| S4 審 | `session_01MQovbEwmLmiSESjKvs15Bq` | Opus | — | 審 #582 | 收工（e3329ec3 可合併，晉升後） |
| S3 | `session_01MQovbFHC8SARQbBAPcXgTH` | Sonnet | `fix/post-deploy-checkout-check` | #580（head 148348cb） | ✅ 36d9c1a5 收工；待業主設 Secrets → 手動跑 → 開關 |
| S3 審 | `session_01MQovbCtyMHZe8vnG6hsyFm` | Opus | — | 審 #580 | 收工（b4a80d7f P1 2／P2 5 → 148348cb 可合併） |

## 8. 進度與異動紀錄（主 session 每次被事件喚醒記一列；hash 以 PR 內文為準）

| 時間（台北） | 事件 | 下一步 |
|---|---|---|
| 12/22 | 主 session 開局：讀交接、第 10 波 plan／dispatch-prompts、〈慣例〉；develop 17af5c4、main adb9900、Edge v256。本檔擴寫、開本波紀錄 **#578**（draft） | 向業主提 W11-1、W11-2 |
| 12/22 | 業主裁 **W11-1**（金流兩項）、**W11-2**（做完且 R10 交件後晉升）；主 session 定 W11-3。落 `dispatch-prompts.md`；開 S1（Opus，tag `uknow-wave-11`） | 等 S1 盤點表；等 R10 交件 |
| 12/22 | S1 盤點表：①只有 `process_successful_payment` 第 3、4 段該接；其餘刻意不接；Edge 發現 repair 錯誤無 log。主 session 定 **W11-4**；業主裁 **W11-5**（接住）、**W11-6**（不補 sqlstate）。S1 開 **#579**。代跑 develop postgres_logs 查法（MCP `from logs where source='postgres_logs'` 可跑、0 列）；statement_timeout 引用第 10 波 12/19 代跑結果 | 等 S1 補綠 → 派獨立審查 |
| 12/22 03:46 | S1 交 **#579**（ready、CI 綠、head afd9f7d8）：migration 只重定義 `log_system_alert`、`process_successful_payment`。已知代價：SQL 自癒路徑遇第 3 段 57014 要等付款人下次載入個人頁才補獎金，告警為 warning 不推 LINE。未驗：WARNING 是否進 postgres log（晉升後實證）、W11-4 console.error 無自動測試。派獨立審查 | 等審查 → 合 develop → 等 R10 交件後晉升 |
| 12/22 04:25 | #579 獨立審查：先不合併（P1 1）。S1 修完 P2／nit（head 63e0a7b5，紅 80cfc78b／綠 63e0a7b5）。主 session 定 **W11-7、W11-8** | 業主裁 P1-1、在場時代跑兩站查詢（`log_min_messages`、付款失敗單狀態分布）→ S1 改 → 複核 → 合 |
| 12/22 11:22 | 業主裁 **W11-9**。S1 完成（紅 b9783bca／綠 87358675，CI 全綠）。S1 查出付款失敗標 failed 的 42703 是 PostgREST v14.1～14.3 的問題、14.4 起正常（S1 本機實測），線上版本未確認。請審查員複核 `afd9f7d8..87358675`。兩站唯讀查詢因核准視窗被 worker 重啟關掉、未跑 | 等複核 → 合 #579；業主在場時代跑兩站查詢（不擋合併） |
| 12/22 11:45 | #579 複核可合併（87358675；P2-4 手冊漏查推薦連結，[留言](https://github.com/simonzhao219/uknow/pull/579#issuecomment-7935735651)）→ S1 補 README（673bca23，主 session 核對差異只有文件＋統計檔）→ 合併 **486fa80c**。晉升時帶 migration `20261222000001` | 確認 develop 部署；等 R10 交件 → 晉升；業主在場時代跑兩站查詢（PostgREST 版本、`log_min_messages`、付款失敗單狀態分布） |
| 12/23 18:45 | develop 部署 #579 成功（run 50966929513，migration 已套、`/health` sha 相符）。**正式站唯讀查詢完成**：PostgREST **14.5**（不在 42703 有問題的 14.1～14.3）、`log_min_messages`＝warning（WARNING 會進 postgres log）、`payment_orders` completed 53／expired 9／failed 5／pending 5，failed 全有回應內容。develop 那邊未查。**付款連線事件**（業主回報影片）：同一會員 12/23 17:21～17:27 建單 5 次皆 200（iPhone Safari／Google App、台灣大哥大同一 IP），無 return／notify；18:07 對帳 5 筆皆 notFound、正控正常。最近一次付款成功是 12/15，其後另有 12/16 一位會員建單 1 次未付。12/08 → 現行 main 的付款頁與送 PayUni 內容無差異；容器以假資料 POST `/api/upp` 皆 1.2 秒內 200（不證明真訂單可開）。原因未定 | 等業主以任一裝置測真訂單能否開付款頁，或向 PayUni 查 5 筆；原因確定後把付款可觀測性四項交業主裁 |
| 12/23 19:00 | 業主以 Android（Edge、中華電信）18:49 測正式站：統一金流付款頁可開，非全面故障；客人那次原因仍未定。統一金流官網公告（至 12/22）無 12/23 異常；測試環境 12/24～1/4 維護。業主裁 **W11-10**；規劃書寫成、四視角審查 P0 0，P1 已修訂 | 業主裁規劃 §6 三題並核准 → 開 S2 |
| 12/23 19:25 | **付款連線事件：會員已付款成功**（19:22 建單、19:23:17 完成，NT$1,200，會籍開通、無重複扣款）。與 17:21～17:27 失敗的 5 筆同一會員帳號；業主確認是**同一支手機改連 Wi-Fi**。差別只剩網路（失敗 5 筆同一個台灣大哥大 IP → 成功走中華電信）與時間（晚 2 小時），手機、帳號、瀏覽器版本、Edge 版本皆同。業主以測試帳號開付款頁：Android／中華、Android／台灣大、iPhone Safari／中華、iPhone Safari／台灣大皆可開（台灣大測試走的 IP 與會員不同）；另有 19:20 iPhone LINE 內建瀏覽器建單 1 次，結果未回報。**判斷（推論，未證實）**：最可能是會員當時的行動網路連不到統一金流，不排除統一金流短暫異常。影片裡的錯誤頁＝付款網址不帶訂單資料開啟時的正常回應（容器 GET `/api/upp` → 302 `MethodNotAllowedHttpException`），多半是載入途中改用 Safari 開啟造成，不是卡住的原因 | 業主寄信請統一金流查 5 筆與該 IP 是否被擋；會員可關 Wi-Fi 開 `/api/upp` 測現在通不通 |
| 12/23 19:50 | 業主裁 **W11-11**（1A 2A 3A 4A，「記錄並照建議進行」）；開 S2、S3 | S2：業主在該 session 親打 `/tdd-implement payment-observability`；S3：先交規劃 |
| 12/23 19:40 | S2 已帶入規劃檔並推分支（62e71433），主 session 核對內容一致後從 #578 移除重複資料夾。S3 交規劃 → 主 session 核准附 7 點：只留「Edge 部署煙霧通過後」與每日一次兩個自動觸發、dispatch 失敗不影響部署、secrets 只給探測 step、判準定案前不開 `CHECKOUT_PROBE_ENABLED` | S2 等業主親打；S3 交 PR → 獨立 Opus 審查；業主設 `CHECKOUT_PROBE_EMAIL`／`CHECKOUT_PROBE_PASSWORD` 兩個 GitHub Secrets |
| 12/23 21:00 | S3 #580 獨立審查先不合併（P1 2：判準太寬、`context.route` 遮蔽 CORS 失敗，[留言](https://github.com/simonzhao219/uknow/pull/580#issuecomment-7992148488)）→ 修完複核可合併（[留言](https://github.com/simonzhao219/uknow/pull/580#issuecomment-7993480391)）→ 合併 **36d9c1a5**。未驗：正式站付款頁內容、統一金流／Cloudflare 是否擋 runner、workflow 實跑。部署後自動觸發要等晉升 main 才生效；每日排程與手動從 develop 生效，受開關控制 | 業主設 `CHECKOUT_PROBE_EMAIL`／`CHECKOUT_PROBE_PASSWORD` → 手動跑，摘要有「付款頁有打開」且 `card_field=True` 才設 `CHECKOUT_PROBE_ENABLED=true`；開後主 session 代跑查 `system_alerts`。S2 仍等業主啟動 |
| 12/23 21:10 | 業主裁 **W11-12**，主 session 通知 S2 開工 | 等 S2 交 PR → 派獨立 Opus 審查 |
| 12/24 04:50 | **R10 交件**（#581，P0 0／P1 0／P2 2，報告在 `../launch-wave-10/review.md`）；排進本波：README〈已知限制（W9-24）〉措辭、對帳段與 journey 小項；P2-1（裁「不補」後自癒仍可能發三代獎金）業主已裁 W10-15 → S4。12/23 兩筆真付款（0beb594b、dbcd063e）發獎代數與收獎人唯讀核對相符。12/24 04:07 那輪對帳 10 筆查詢全回統一金流「系統異常」（03:07 正常），告警 ba8bb3e4。S2 階段 1～4 綠；業主裁 **W11-13**；主 session 定 **W11-14**、開 S4 | 統一金流測試環境 12/24～1/4 維護、`journey-full` 固定走 sandbox，晉升時點請業主裁；下一輪對帳確認是否恢復 |
| 12/24 05:05 | S4 規劃核准（裁決獨立成表、以事件為鍵；補充 7 點）。業主裁 **W11-16～18**，已通知 S2、S4 | S2 交 PR → 獨立審查；業主把條款那句給律師看；5:15 查統一金流查詢是否恢復 |
| 12/24 05:50 | S2 交 #583、S4 交 #582，派兩個獨立審查。05:07 那輪對帳仍 10 筆全失敗，代碼變 `DEF01005`（告警 20f7e1ed）。業主裁 **W11-19** → **第 11 波結案** | 第 12 波依 `../launch-wave-12/plan.md` §2 接手 |
| 12/24 19:50 | #583（6033ef1b）、#584（f7c6157c）已合併並部署 develop；#582 完成等晉升。業主：「你工作先到這吧，因為我想要用 project 去追蹤了」→ 主 session 停止追蹤，統一金流查詢狀況寫進第 12 波 §2 | 第 12 波接手 |

## 9. 第 12 波候選（本波新增）

- 付款頁探測：排隊中的 Re-run 會被 `seconds_to_wait` 略過，罕見情況 30 分鐘內可到 4 筆、多一則重複建單告警（#580 複核 P2）；改成只略過 `run_attempt == 1` 的 run。
- 服務條款寫個資「利用之地區僅在中華民國境內」，資料庫所在地區未核對（S2 查核時發現，既有問題）。
- notify／return 在訂單處理失敗時把整包 PayUni 解密回應 `JSON.stringify` 進 Edge log（W11-8）：評估收斂成單號＋狀態。
- 自癒補好後自動核銷「發獎逾時」告警：本波依 W10-10 口徑不做，視實際推播量再議。
- 本波未收的其餘候選見 §A-1。

---

## A. 上游與現況（交接原文）

> 主 session 註：以下 §A～§D 保留第 10 波交接原文。原文的「本檔 §1」指候選清單，現在是 **§A-1**（整理 R10 §6.3 補遺時對照 §A-1）；原文開局順序（W10-13「收尾再開」）已由 **W10-14** 取代。

- 第 10 波 plan：`docs/plans/launch-wave-10/plan.md`（§0 W10-1～13 仍有效、§8 進度）；R10 審查報告（待交件）的 §6.3 候選補遺與本檔 §1 合併使用。
- 正式站：main **adb9900**、Edge **v256**（12/22 02:16 台北部署）。第 10 波兩次晉升已上：#564 首次發獎閘門、#563 vitest 5、#572 告警小修、#573 推薦王續約閘門、#574 付款告警收尾、#575 README。
- 晉升後資料題（12/19）：近 30 天已完成付款 23 筆照現況重判全 ok；`reward_gated` 告警 0；mismatch 母體 4 位、皆無推薦碼與被推薦會員。
- 前端預算：總 JS raw 約 1938／1984（餘約 46 kB）、entry raw 852／gzip 267（第 10 波未動前端）。
- develop `control_failed` 仍開（等新商店有已付款樣本，業主待辦）。

## A-1. 第 11 波候選（交接原文）（第 10 波累積，W10-x 為出處）

**金流／推薦獎勵（動錢：Opus＋獨立審查，晉升後才合核心付款函式）**
- W10-12：盤點金流路徑 `when others` 是否該接 `query_canceled`（57014）——`claim_referral_king_reward` 三處、`apply_referral_side_effects`、`process_successful_payment` 等；先例 `20261208000001`；補注入測試。
- W10-6(a) 殘餘：全系統 `log_system_alert` 吞 INSERT 例外（無退路的告警寫不進去時無聲）——評估是否需要「告警寫入失敗」的最後防線（例如 raise warning 進 postgres log 供監看）。
- W10-8 P2-1 已由 #574 補測試；W10-8 P2-2 業主裁維持人工核銷（W10-10），不再提。
- W9-25 nit (b)：PayTime＋AuthDay 而無 AuthTime 時改用 PayTime 當事件時點（正式站 0 筆）。
- W9-13／W9-21：U4 清 GUC 防線（業主兩度裁不做；僅在新增寫入點時重提）。
- R8 §6.3 其餘（明細見 `git show d7a66f07:docs/plans/launch-wave-9/review.md` §6.3）：`repair_orphaned_*` 死條件、Edge 空 userId guard 測試、R6 P2-5／P2-6／P2-10、W6-16 換線事件表、journey f70 缺章（W5-60）。
- 後台刪帳號工具（W5-12）、unknown 單手動開通入口（W5-44③）。

**維護**
- 稽核其餘 P1（ref P1-5／6／7／8、auth P1-3／5、ops P1-2）。
- R8 nit 明細（同上 §6.3）；`docs/plans/platform-growth-and-trust/dispatch-prompts.md:26` 過時。
- friction-log 2026-12-19 節：雲端 `test:db` 作法待整併進〈慣例〉（S1 回報）。
- #574 審查 nit 1：測試註解 `p_only_full` 應為 `onlyFull`。

**前端**
- S4 焦點還原搬進 useBrowseNav（W6-22）；#525「載入更多」aria-live 與 `LedgerState`／`PagedState` 合併；realtime-js／phoenix 約 55 kB。

## C. 業主待辦（承接）

| # | 事 | 狀態 |
|---|---|---|
| 1 | develop 用 PayUni 測試卡付一筆（讓正控換樣本、`control_failed` 自動收斂） | 可選 |
| 2 | PayUni sandbox 403：下次 journey 遇 403 時 summary 會印 runner IP／時間（#554），再寄 PayUni 查證 | 等真 403 |
| 3 | 320px 推薦樹三分頁、摺疊機實測、PostHog 專案端、`tel-national` 真機 | 待回報 |

## D. 慣例補充（第 10 波學到的）

- 晉升 PR 開著時 develop 凍結，但凍結期可以派「規劃」與「PR 先開不合」的施工（W10-3）——第 10 波 S1、S2 在一次晉升的空檔內完成規劃與施工，晉升後一小時內全數合併。
- 互動選項視窗遇 worker 重啟會被關掉：重問時改用文字 1A／1B，或在業主回來時重開 AskUserQuestion；Supabase MCP 的核准視窗同樣會逾時，代跑查詢要等業主在場。
- Copilot 對晉升 PR 的「high」發現要讀碼核實再定：第 10 波三次皆屬實但不擋晉升（W10-6、W10-12），處置寫在 PR 回覆與裁決表，候選帶到下一波。
- 執行 session 審查後又改碼（#573 依 Copilot 修告警寫法），要請審查員複核差異再合（W10-9）。

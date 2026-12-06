# 第 9 波：交接（第 8 波主 session 寫，2026-12-06）

<!-- plans-keep: 跨 session 鷹架（第 9 波主／執行／審查 session 的共同事實來源）；退場條件＝第 9 波審查 session 結案後，值得長留的升級進規格書／friction-log，其餘隨 commit 刪除 -->

寫給**全新的第 9 波主 session**：開局只有 repo 和這份檔，沒有對話記憶。本檔只是第 8 波主 session 的交接。
開局後請擴寫成本波完整的 plan（裁決表、工作分解、名冊、進度表），格式比照 `docs/plans/launch-wave-8/plan.md`。
三種 session 的分工、凍結規則、雲端執行環境須知在 `docs/README.md`〈慣例〉；派工 prompt 的共用開頭照抄
`docs/plans/launch-wave-8/dispatch-prompts.md` 的「共用開頭」（把「第 8 波」「主 session id」「分支」換成本波的），再補本檔 §1。

## 0. 上游與現況

**要讀的上游檔**

- `docs/plans/launch-wave-8/plan.md`：§0 裁決 W8-1～24（仍有效）、§8 進度（S1 部署閘門全鏈實證、兩次晉升 journey-full 紅的現場與判讀）。
- `docs/plans/launch-wave-8/review.md`（R8，#551；P0 0／P1 0／P2 7）：§1.3 P2 表、§2 未驗項、§5 待辦、**§6.3 第 9 波候選（完整清單，以它為準）**、§6.2 升級表（`launch-wave-8/` 退場依據，由本波 R9 執行）。
  ⚠️ 交接時 #551 仍是 draft（§3 上線後現場待第 8 波主 session 12/07 06:00 UTC 補）；未合併前用 `git show origin/docs/wave8-review:docs/plans/launch-wave-8/review.md` 讀。
- `docs/plans/friction-log.md` 第 8 波相關節。
- 第 7 波原文：`git show 4808ac0:docs/plans/launch-wave-7/{plan,review}.md`。

**現況**（2026-12-06 交接時）

- **第 8 波已上線**：main＝`dccba38`（晉升 #550）。業主 12/06 核准 production，deploy-supabase run 47610455562 全綠，正式站 Edge `api` v248→**v250**（中間無版本＝核准前零提前部署，S1 結案）；`/health` 新欄位 `edgeVersion` 正式站可用。
- **develop＝`4808ac0`，比 main 多 S5（#548，推薦樹換線實際寫入時點，migration `20261201000001`）**——依 W8-11 隨**本波晉升**上線。develop 已實證：回填完整、觸發器復原、`updated_at` 未被推進。
  本波晉升前照 W8-17，正式站重跑 S5 資料題（第 8 波 12/01 結果：正式站 (a) 0／0、(c) 0）——若出現付款交易內寫入或 default_referrer 告警，先評估回填偏差再晉升；上線後比對後台推薦樹「無法判定」筆數前後差：
  (a) `select count(*) filter (where s.created_at - po.completed_at > interval '5 minutes') late, count(*) in_payment_writes from profiles p join payment_orders po on po.user_id = p.id and po.status = 'completed' and po.completed_at = p.referred_by_changed_at join subscriptions s on s.source_payment_order_id = po.id;`
  (c) `select count(*) from system_alerts where source = 'apply_referral_side_effects' and context->>'step' = 'default_referrer';`
- **重疊期**（業主 2026-12-06 選「現在寫交接、今天就開」）：第 8 波主 session（`session_01MQovbBd5r7atKUQX4ZdLpf`）仍負責 12/07 06:00 UTC 的上線後現場、合 #551（R8）與 #543（第 8 波紀錄）。**現場若有異常，它會 send_message 給本波主 session**；本波第一次晉升前確認第 8 波現場已記進其 plan §8。
- 開著的 PR：#543（第 8 波紀錄，含本檔）、#551（R8）。合併 #551／#543 會讓 develop 前進，本波執行分支照常 rebase。
- **PayUni**：develop 已換新 sandbox 測試商店（業主 11/30～12/05；電子發票已啟用，`UPP02085` 已解）。sandbox 對 GitHub runner **偶發 HTTP 403**（推測為 WAF／來源封鎖，未證實），12/05 晉升 journey-full 因此紅一次、隔數小時重跑綠。**晉升閘門 journey-full 走 sandbox 模式**（不是 webhook——第 8 波交接曾誤述，R8 P2-6 已更正），所以 PayUni sandbox 狀態會直接擋晉升。
- **develop 正控**：`control_failed` 仍開（正控還在查舊商店樣本、得 `QUERY03001`；換商店後 develop 無新付款＝無新樣本）。新商店有一筆已付款單後會自動換樣本、轉 success 並自動標掉（S2 機制）。
- **前端預算**：總 JS raw **1984.0／1984 kB（餘約 10 B）**、entry gzip 316.4／316.5——**本波任何動前端的工項必撞**，規劃期就要排：逐支授權（W7-12）或先開一支瘦身工項。
- 工具：內建 GitHub MCP 已停用，一律 `gh api`（REST；`gh pr` 等 porcelain 會失敗）；Supabase MCP 工具名為 `mcp__Supabase__*`。

## 1. 本波工項（交接時的建議，開局後要和業主確認）

| # | 工項 | 來源 | 建議模型／流程 | 備註 |
|---|---|---|---|---|
| S1 | **SQL 自癒寫 `open_failed` 後再收斂**：`complete_paid_pending_order` 的 handler 在 log 之後 `perform resolve_order_open_alerts(p_order_id)`＋DB 測試（與 #544 Edge 端同型修法） | R8 P2-1、**W8-24（業主裁本波修）** | Opus，`/fix-bug` | 小工項；動金流周邊，合併前派獨立審查 |
| S2 | **S4 收尾**：分頁漂移去重與檔頭措辭（P2-2）、首頁首請求帶 count、避免剛好 1000 列下載兩次與重複卡片（P2-3）、提領姓名搜尋改 `profiles!inner` 內連讓 150 上限套在篩選之後（P2-4） | R8 P2-2～4 | Sonnet，`/fix-bug` | **動前端→撞 bundle 預算**，先量 |
| S3 | **測試與部署小修**：Radix Esc 的共用 test helper＋`MemberManagement.test.tsx` 兩案（P2-5）、S6 舊註解；deploy 煙霧測試改比 `edgeVersion` 前後（P2-7／W8-9 P2-6）；PayUni 403 時印出 runner 對外 IP 與時間（供向 PayUni 查證） | R8 P2-5、P2-7、第 8 波 §8 | Sonnet | 改 workflow 跑 check-workflows |
| S4 | **自癒閘門看 `referred_by_written_at`＋批次 heal 同交易內 `set_config` 付款時點沿用**（動錢路徑） | W8-16、R8 §6.3（W8-19 U4） | Opus，三段式 | 先查 U4 是否真會發生（讀碼＋DB 測試），再定修法 |
| — | **晉升**：S5（#548，已在 develop）必上；本波其他工項有完成才上 | W8-11、W8-17 | — | 晉升前 W8-17 資料題；PayUni sandbox 403 時照 W8-21 的先例（等數小時、經業主授權再重跑） |
| R9 | 第 9 波審查；兼做 `launch-wave-8/` 退場（依 R8 §6.2）；審 S5 | — | Opus，審查 session | |

其他候選以 **R8 §6.3** 為準（第 7 波／R7 未收、稽核其餘 P1、vitest／vite 大版本 #467、後台刪帳號 W5-12、unknown 單手動開通 W5-44③ 等）。

## 2. 業主待辦

| # | 事 | 狀態 |
|---|---|---|
| 1 | 讓 develop 正控有新樣本：在 develop（`https://develop.uknow.pages.dev`）用 PayUni 測試卡完成一筆付款，或接受等 journey／其他測試自然產生 | 可選；不做則 develop `control_failed` 持續開著（fail-safe） |
| 2 | 詢問 PayUni：sandbox 對雲端主機（GitHub runner）偶發 403 是否有 WAF／來源封鎖；Gmail 已有第 8 波擬的草稿（第 3 點），可改寫後寄出 | 可選 |
| 3 | 本波晉升時核准 `production` | 等晉升 |
| 4 | 承接：320px 推薦樹三分頁、摺疊機實測、第一筆真付款發票、PostHog、`tel-national` 真機、後台提領頁「符合的會員過多」文案目視（#547） | 待回報 |

## 3. 業主溝通與執行慣例（第 5～8 波累積）

- 每個決策用互動選項（題目、選項、說明、建議），回覆用繁體中文；開工前先推薦模型與分工。**雲端 worker 常重啟**：跳出的選項視窗或 MCP 核准視窗會被關掉——重啟後改用文字列「1A／1B」選項請業主回覆；要業主核准的 MCP 查詢等業主在場再跑。
- 對業主**不用「下線／上線」**指推薦關係（W5-53）：一律「推薦人／您推薦的會員／一代二代三代」。
- 業主常用手機操作：步驟以手機瀏覽器可完成為準；密鑰原值永遠不貼進對話。業主說「需要我做的事請給詳細操作說明，能做就你盡量做」（12/01）。
- 獨立審查員開成雲端 session（`create_session`），不要用背景 subagent。金流相鄰的 PR 合併前一律派。
- 晉升 PR 開著時不合任何 PR 進 develop；晉升卡在外部（PayUni）時要考慮這段凍結的成本（第 8 波凍結 5 天）。
- 推送守衛會在本地落後 develop 時攔下**任何** Bash 指令並自動 rebase：先 `git push --force-with-lease` 再重跑原指令。主 session 的紀錄分支連續 push 會讓舊 head 的 ci-ok 因 cancelled 而紅——屬預期。
- `workflow_run` 觸發的 deploy run 顯示的 head sha 是 develop tip，不是 main merge commit；核准前用 tree hash 比對（第 8 波 `dccba38`／`32f835e` 同 tree `2822602`）。
- 外部 API 的回應形狀以官方文件與真實回應為準（W7-16）；PayUni 的業務錯誤會帶碼（如 `UPP02085`），只有「403 Forbidden」一行的是閘道層擋下。

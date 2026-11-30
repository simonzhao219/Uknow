# 第 8 波：交接（第 7 波主 session 寫，2026-11-30）

<!-- plans-keep: 跨 session 鷹架（第 8 波主／執行／審查 session 的共同事實來源）；退場條件＝第 8 波審查 session 結案後，值得長留的升級進規格書／friction-log，其餘隨 commit 刪除 -->

寫給**全新的第 8 波主 session**：開局只有 repo 和這份檔，沒有對話記憶。本檔只是第 7 波主 session 的交接。
開局後請擴寫成本波完整的 plan（裁決表、工作分解、名冊、進度表），格式比照 `docs/plans/launch-wave-7/plan.md`。
三種 session 的分工、凍結規則、雲端執行環境須知在 `docs/README.md`〈慣例〉；派工 prompt 的共用開頭照抄
`docs/plans/launch-wave-7/dispatch-prompts.md`（把「第 7 波」「主 session id」「分支」換成本波的），再補本檔 §1。

## 0. 上游與現況

**要讀的上游檔**

- `docs/plans/launch-wave-7/plan.md`：§0 裁決 W7-1～25（仍有效）、§5 第 8 波候選、§8 進度（含上線後現場、Edge 提前部署的兩波證據）。
- `docs/plans/launch-wave-7/review.md`（R7，P0 0／P1 1／P2 5）：§1.2 P1-1、§1.3 P2 表、§5 待辦、§6.2 升級表（`launch-wave-7/` 退場依據，由本波 R8 執行）、§6.3 候選補遺。
- `docs/plans/friction-log.md` 的「2026-11-29」節（R7 寫）。
- 第 6 波原文：`git show b7e5e85:docs/plans/launch-wave-6/{plan,review,dispatch-prompts}.md`；第 5 波：`git show 252ebc6:docs/plans/launch-wave-5/{plan,review}.md`。

**現況**（2026-11-30 交接時）

- main＝`4c1ce5f`（第 7 波晉升 #537）；develop 含 #540 R7、#541（本檔）。正式站部署 run 45725637972（11/27 01:23 UTC）全綠，Edge `api` v248。
- 第 7 波上線後：PayUni 查詢正控每日 success（首個樣本 11/26 00:07 UTC）；**QUERY03001 改判已在正式站實證**——棄單 `20261125150452JU8SL8` 於 11/29 07:07 UTC 靜默 expired、帳本 `notFound 1`、零告警。reconcile 全 succeeded、上線後新告警 0。會員 49。
- **P1-1（W7-24，本波晉升前必修）**：Supabase GitHub 整合在 workflow 之外部署正式站 Edge——晉升 PR 開啟與合併 main 時都會換版，`production` 核准與人工 4a 只擋得住 workflow 那次部署。第 7 波新 Edge 早於核准上線 25 小時（帳本 `positiveControl` 為證）；第 6 波同機制、窗口數分鐘。證據在第 7 波 plan §8 11/29、11/30 兩列。**在 S1 合併並於 develop 驗證前，〈慣例〉與 CLAUDE.md「核准前不會動到線上」不成立。**
- 前端預算：entry gzip 316.3／316.5 kB、總 JS raw 約 1983.2／1984 kB（W7-15）——**動前端的 PR 幾乎必撞**，撞到時逐支授權（W7-12）。
- 開著的 PR：#541（本檔，合併後關）。T1（`session_01MQovbCJjZkMTv5WyNGKkD1`）已 triage #539：環境雜訊（sandbox 額度用罄），#539 已關、判讀進 friction-log（#542）。

## 1. 本波工項（交接時的建議，開局後要和業主確認）

| # | 工項 | 來源 | 建議模型／流程 | 備註 |
|---|---|---|---|---|
| S1 | **部署閘門修正**：拿掉 `supabase/config.toml` 的 `[functions.api]`，Edge 只由核准後的 deploy-supabase workflow 部署；先在 develop 驗一輪（整合 log 出現 no functions declared、Edge 版本只在 workflow 後才變——用 function_edge_logs 的 `log_attributes['version']` 比對）；同一支 PR 改寫 CLAUDE.md、`docs/README.md`〈慣例〉、`.claude/rules/github-actions.md` 規則 14、`supabase/README.md` 部署段與 `deploy-supabase.yml` 檔頭；附帶：`/health` 回報 Edge 自身版本 | W7-24、R7 P1-1 | Opus，`/fix-bug` | **必上、第一批、晉升前合併並驗證**；確認 journey 拋棄式分支仍以 CLI 部署 Edge、不受影響 |
| S2 | **告警自動收斂**：同單已 completed 就標掉三種開通失敗告警（heal／notify／查詢三條路徑共用；併 W7-18）；正控成功時標掉同 reason 的 `control_failed`；develop `sample_stale` 改 info 或只在正式站寫 | R7 P2-1、P2-3、W7-18、W7-19 P2-5 | Opus，`/fix-bug`（動 `process_successful_payment` 周邊） | 合併前派獨立審查 |
| S3 | **排程 journey 與 PayUni sandbox 額度**：T1 判定 #539 是環境雜訊——PayUni sandbox 測試商店「信用卡收款額度已達上限」，f70 第 3b～10 章 8 條紅都是連帶（friction-log 2026-11-30 節；09/12 起每週紅）；晉升閘門 journey-full 走 webhook 模式不受影響。待業主裁決排程去留（見 §2-6）；W5-60 f70 缺章另看 | R7 P2-4、W7-25、T1 #542 | 依裁決：改 webhook 模式為 Sonnet 小工項；停用／申請重置為業主操作 | 每場排程白開付費 Supabase preview branch |
| S4 | **PostgREST 1000 列截斷**：首頁 `public_listings` 全撈、後台提領姓名搜尋 `profiles ilike` 無上限、推薦網絡 >1000 列（ref P1-3） | W7-8、ref P1-3 | Sonnet，`/fix-bug` | 目前刊登 16、會員 49，不急但同類一次掃 |
| S5 | **後台推薦樹：換線實際寫入時點**（第 7 波 S5 未開） | R6 P2-4、W7-1、W7-5 | Opus，三段式 | 依 W7-5 等 S2 合併後開（同區函式） |
| S6 | **測試時序與覆蓋缺口**：`repair-retro-rewards.test.ts` 牆鐘依賴、`PhotoPicker.test.tsx` 負載下逾時；#536 覆蓋缺口（`open_failed` 查無單號、3a-bis 去重、告警函式擲錯）、`log_referral_reward_failure` 改呼叫 `classify_alert_sqlstate` | R7 P2-5、§6.3 | Sonnet | 純測試／小重構 |
| R8 | 第 8 波審查；兼做 `launch-wave-7/` 退場（依 R7 §6.2） | — | Opus，審查 session | 上線滿 48 小時、主 session 量完現場再開 |

**觀察項（不派工）**：R7 P2-2——#534 起對帳會把 TradeStatus 2／3 的單標 failed；本波上線後查
`status='failed' and payuni_response->>'Status' like 'FAILED_%'` 的單數與 `payuni-failure-burst` 告警數，出現誤報才改。

其他候選以第 7 波 plan §5 與 R7 §6.3 為準，重點：稽核其餘 P1（ref P1-5／6／7／8、auth P1-3／5、ops P1-2）、後台推薦樹其餘（P2-5、P2-6 規模效能、P2-10＋W6-21 portal 遮罩、W6-16 換線事件表）、
`log_referral_side_effect_failure` 去重部分索引、vitest／vite 大版本（#467）、後台刪帳號工具（W5-12）、unknown 單手動開通入口（W5-44③）、S4 焦點還原搬進 useBrowseNav（W6-22）。

## 2. 業主待辦（從第 7 波帶過來）

| # | 事 | 狀態 |
|---|---|---|
| 1 | Supabase Dashboard → Integrations → GitHub：「Deploy to production」與分支自動部署開關目前狀態（S1 規劃要用） | 待回報 |
| 2 | 第 8 波晉升時核准 `production`（S1 合併後，核准才真正擋得住 Edge） | 等晉升 |
| 3 | develop 後台推薦樹三個分頁在 320px 手機寬實看 | 待回報 |
| 4 | 實機確認（第 4 波起）：H1 邀請連結、`uknow.pages.dev` 導向、正式站登入；PayUni 第一筆付款（11/03）發票；PostHog 專案端勾選與 Network 面板、`tel-national` 真機；GitHub 設定補強 | 待回報 |
| 6 | **排程 journey 去留**（T1 #539）：(a) 排程改 webhook 模式（不再驗 PayUni 整合）、(b) 停用排程至 PayUni 恢復測試額度、(c) 向 PayUni 申請重置 sandbox 測試商店額度；T1 建議先 (b) 並同步 (c) | 待業主裁決 |
| 5 | 詢問 PayUni：sandbox UPP 端點對 GitHub runner 偶發 403 是否有 WAF／維護窗（第 7 波已改成 sandbox 單獨紅只推 P2） | 可選 |

## 3. 業主溝通與執行慣例（第 5～7 波累積）

- 每個決策用互動選項（題目、選項、說明、建議），回覆用繁體中文；開工前先推薦模型與分工。**雲端 worker 常重啟，跳出的選項視窗會被關掉**：重啟後改用文字列「1A／1B」選項請業主回覆，不要一直重試。
- 對業主**不用「下線／上線」**指推薦關係（W5-53）：一律「推薦人／您推薦的會員／一代二代三代」。
- 業主常用手機操作：步驟以手機瀏覽器可完成為準；密鑰原值永遠不貼進對話。
- 雲端主 session 可直接跑 Supabase MCP 唯讀 SQL（執行／審查 session 不行，交主 session 代跑）；Edge 版本歷史用 `query_logs` 的 function_edge_logs `log_attributes['version']` 查。
- **獨立審查員開成雲端 session**（`create_session`），不要用背景 subagent：worker 重啟會殺掉背景 agent、結果遺失（第 7 波兩次）。金流相鄰的前端 PR 也派（第 7 波 #531 抓到 P1）。
- 合併一支 PR 後其他 PR 要 rebase 才能合：同時有多支 ready 時，先合最不怕重跑的那支、告知其他 session，避免同一支連續 rebase 兩次（第 7 波 #533）。
- 推送守衛會自動 rebase 主 session 分支，之後要 `--force-with-lease`；sed 分隔符別用 `#`（PR 號會撞）。
- 第 7 波經驗：外部 API 的回應形狀要以官方文件與真實回應為準，測試夾具自己寫的形狀會讓整條路徑「綠著壞掉」（W7-16：PayUni 查詢 `Result[i][…]`，正式站從無成功樣本的根因）。

# 第 8 波：部署閘門修正＋告警自動收斂

<!-- plans-keep: 跨 session 鷹架（第 8 波主／執行／審查 session 的共同事實來源）；退場條件＝第 8 波審查 session 結案後，值得長留的升級進規格書／friction-log，其餘隨 commit 刪除 -->

寫給**本波任何新開的 session**：開局只有 repo 和這份檔，沒有對話記憶。三種 session 的分工與凍結規則見 `docs/README.md`〈慣例〉；
派工 prompt 在同目錄的 `dispatch-prompts.md`。主 session 是 `session_01MQovbBd5r7atKUQX4ZdLpf`，分支 `claude/uknow-wave-8-lead`。
行號一律現算。第 7 波主 session 寫的交接原文：`git show 03e7303:docs/plans/launch-wave-8/plan.md`（下方 §A 起保留原文）。

## 0. 目標與裁決

**目標**：S1、S2 合進 develop、S1 在 develop 驗證通過就晉升（W8-1）。S4、S6 有完成才上；S5 有完成才上，沒完成順延第 9 波。

**裁決（AskUserQuestion，業主 2026-11-30）**

| # | 題 | 裁決 |
|---|---|---|
| W8-1 | 本波範圍 | **S1、S2 必上**；S4、S6 有完成才上；S5 有完成才上（被推翻：只 S1 必上；S1＋S2＋S4 必上；S1～S6 全必上） |
| W8-2 | 首批派工 | **S1（Opus）＋S2（Opus）＋S6（Sonnet）同時開**（被推翻：只開 S1＋S2；只開 S1；S1＋S2＋S4） |
| W8-3 | 排程 journey 去留（交接 §2-6） | **(b)＋(c)：停用排程，業主同步向 PayUni 申請重置 sandbox 額度**，恢復後再開（被推翻：改 webhook 模式；只申請重置；先不動）。主 session 已在本分支把 `journey-scheduled.yml` 的 `schedule:` 註解掉（≤10 行 CI 修補），workflow_dispatch 保留 |
| W8-4 | 整合開關（交接 §2-1） | 業主去 Dashboard 看後回報；S1 先讀碼與規劃，回報後再定 develop 驗證步驟。**11/30 結案（主 session）**：MCP `list_branches` 顯示正式站 `main` 綁 git main（persistent develop 綁 develop），加上第 7 波 main push 即部署 Edge 的實證＝「Deploy to production」開著；S1 已在 develop 實證生效，不再需要業主看 Dashboard（整合 log warning 原文未看，列未驗） |

**主 session 定的**

| # | 題 | 定案 |
|---|---|---|
| W8-5 | S4 何時開 | 首批（S1／S2／S6）任一支合併、在途降到 2 支時開（在途上限 3） |
| W8-6 | S5 何時開 | S2 合併後開（同區函式 `process_successful_payment` 周邊，並行會互相 rebase migration 基準；沿 W7-5） |
| W8-7 | 合併前獨立審查 | **S1、S2 各派獨立 Opus 審查員，開成雲端 session**（交接 §3：背景 subagent 會被 worker 重啟殺掉）；S6 純測試由主 session 親審 |
| W8-8 | S3（交接表的 f70）| 依 W8-3 不派工；W5-60 f70 缺章留候選 |
| W8-12 | S5 本人豁免 | **A1：本人 changed_at＝付款時點即豁免**（涵蓋 repair 補 3a-bis、手動補綁）（被推翻：A2 維持同交易 now() 相等）（業主 2026-12-01） |
| W8-13 | S5 晚到窗口內您推薦的會員的付款 | **標「無法判定」**（被推翻：判新推薦人 N 應得；判舊推薦人 O 應得）（業主 2026-12-01） |
| W8-14 | S5 顯示 | **C：原因碼沿用、只改前端文案＋「勿依現況補發」行動指引**（lazy chunk）（被推翻：A 前端不動；B 新原因碼——migration 先於 Edge 核准套用，舊 Edge 驗契約會拒）（業主 2026-12-01） |
| W8-15 | S5 手動補綁與 legacy null 回填 | **照舊不擋**（正式站 legacy null 0、develop 8）（被推翻：一律無法判定）（業主 2026-12-01） |
| W8-16 | S5 Q3 自癒閘門看 written_at | 主 session 定：**列第 9 波候選**（動錢路徑，本工項只動後台判讀） |
| W8-25 | 第 9 波展開時點 | **現在寫交接、今天就開**；第 8 波主 session 仍負責 12/07 06:00 UTC 現場、合 #551／收尾紀錄，兩波重疊一天（被推翻：現場量完再開；提前量現場後開）（業主 2026-12-06） |
| W8-26 | 第 9 波主 session 由誰開 | **第 8 波主 session 代開**（`session_01MQovbEejexCc9yjZAnq9GU`）；第 8 波之後的狀況直接 send_message 給第 9 波主 session（業主 2026-12-06） |
| W8-24 | R8 P2-1（SQL 自癒同型收斂窗口，誤報 open_failed） | **A：第 9 波修**——`complete_paid_pending_order` handler 內寫告警後 `perform resolve_order_open_alerts`＋DB 測試，Opus 小工項（被推翻：B 只在 README 寫處理法）（業主 2026-12-06）；R8 其餘 P2 皆列第 9 波候選 |
| W8-23 | R8 開審時點 | **現在就開、先審程式**；上線後現場（12/07 06:00 UTC）量好再補給 R8（被推翻：等現場量完再開；跳過 R8）（業主 2026-12-06） |
| W8-22 | 排程 journey 恢復 | 主 session 定：**撤回 W8-3 的暫停**——恢復條件（sandbox 可刷卡）已達成：新商店 skeleton（run 47459677457）與晉升 journey-full（148 passed）皆綠；本分支不再改 `journey-scheduled.yml` |
| W8-21 | #550 被 PayUni sandbox 對 runner 偶發 403 擋住 | **2A：隔約 90 分鐘授權第 2 次重跑**；再紅就停（被推翻：2B webhook 暫時；2C 關 #550 先合 S5／#543；2D 先問 PayUni）（業主 2026-12-05） |
| W8-20 | 晉升處置（#550 journey-full 被新 sandbox 電子發票卡住） | **1A：業主核對並確認電子發票已開通後重跑**（被推翻：1B webhook 暫時；1C 暫放；1D 關 #550 先合 S5）（業主 2026-12-05） |
| W8-19 | #548 獨立審查（P0 0、P1 0、P2 4、nit 3） | **本 PR 修** P2-1（一次性回填函式於 migration 尾端 drop）、P2-2（`lock_timeout`）、P2-3（PR 註明紅燈為本機觀察）、P2-4（刪除不成立的毫秒窗口殘留）、n1、n2；n3 視 bundle 空間；**U4（批次 heal 同交易內 set_config 付款時點可能沿用到下一位）列第 9 波候選**，併 W8-16；U1（hosted 能否 disable trigger、tgenabled 復原）主 session 合併後實證 |
| W8-18 | 晉升前 S2 正控收斂未實證（develop 換新 sandbox、正控每日 05:07 UTC） | **現在開晉升 PR**，列未驗項（CI 真 DB 測試保證）（被推翻：等隔天正控；等新商店正控全綠）（業主 2026-12-01） |
| W8-11 | 晉升時點 | **develop 實證完（S2 告警被標、部分索引、S1 第二樣本）就先晉升**，S5 延下一次晉升（被推翻：等 S5 一起；先晉升但隔天才開 PR）（業主 2026-12-01） |
| W8-10 | #544 獨立審查（P0 0、P1 0、P2 4、nit 2） | **本 PR 修** P2-1（resolve_failed／付款處理失敗寫告警後再呼叫一次 resolveOrderOpenAlertsBestEffort，關掉 notify 先收斂的競態窗）、P2-2（正控 resolveSystemAlerts 補真 DB 測試）、P2-4（order_not_found 同單號不誤標的測試）；P2-3 部分索引是否被用到＝主 session 合併後在 develop 跑 EXPLAIN，PR 內文不宣稱已用上；n1（develop no_sample 時 sample_stale 不標）記已知限制 |
| W8-9 | #546 獨立審查（P0 0、P1 0、P2 6） | **本 PR 修** P2-1（規則 15a 改 tomllib，涵蓋 `remotes.*.functions`、方括號空白、dotted key）、P2-2（develop 驗證改用 MCP `list_edge_functions` 的 api version／updated_at＋deploy 步驟印 edgeVersion；SQL 統一 `log_attributes['version']`）、P2-3（首次晉升正式站無 edgeVersion，以 MCP 版本不變為準）、P2-4（config 註解與 checklist 手動部署三種寫法）、P2-5（15b 去行尾註解、`\b`、排除 echo／引號）、nit 行號；**P2-6 列第 9 波候選**（先 `secrets set DEPLOY_SHA` 再 deploy，未換碼也會過 sha 比對；未變更 bundle 被跳過時版本不遞增，硬性要求會讓純文件合併的部署紅） |

## 1. 時程

| 時點（台北） | 事 |
|---|---|
| 11/30 | 本檔擴寫；排程 journey 停用；開 S1、S2、S6 |
| 業主時間 | 回報 Supabase GitHub 整合開關（W8-4）；向 PayUni 申請重置 sandbox 額度（W8-3） |
| S1 PR 合併 | 主 session 在 develop 驗：整合 log 出現 no functions declared、Edge 版本只在 deploy-supabase 後變（`function_edge_logs` 的 `log_attributes['version']`），結果記 §8 |
| 首批任一合併 | 開 S4（W8-5） |
| S2 合併 | 開 S5（W8-6） |
| S1、S2 合併＋S1 develop 驗證通過 | 開晉升 PR → journey-full 綠 → merge commit → 4a → 業主核准 `production` → `/health` sha 對上；**並核對核准前正式站 Edge 版本未變**（S1 生效的實證） |
| 晉升後 24～48 小時 | 上線後現場（W4-26）＋觀察項 R7 P2-2 → 開 R8 |

## 2. 工作分解

在途上限：程式碼工項同時最多 3 個；三段式工項在規劃期不佔名額。工項內容與出處見下方 §B（交接表）；派工 prompt 在 `dispatch-prompts.md`。

| ID | 流程／分支 | 模型 | 撞檔 |
|---|---|---|---|
| S1 部署閘門 | `/fix-bug`，`fix/edge-deploy-gate` | Opus＋獨立審查 | `supabase/config.toml`、`deploy-supabase.yml`、CLAUDE.md、`docs/README.md`、`.claude/rules/github-actions.md`、`supabase/README.md`、`index.ts` `/health` 段 |
| S2 告警收斂 | `/fix-bug`，`fix/alert-auto-resolve` | Opus＋獨立審查 | migration、`index.ts` 對帳段、`payuni-positive-control.ts`、`supabase/README.md` 告警段——與 S1 同改 README 不同段，後合者 rebase |
| S6 測試時序 | 一般 PR，`test/flaky-timing-and-coverage` | Sonnet | Deno 測試、`PhotoPicker.test.tsx`；`log_referral_reward_failure` 改呼叫 `classify_alert_sqlstate` 若要 migration，與 S2 版本號 rebase 後跑 check |
| S4 1000 列 | `/fix-bug`，`fix/postgrest-row-cap` | Sonnet | 首頁、後台提領搜尋、推薦網絡；**bundle 預算**（W7-12 逐支授權） |
| S5 換線時點 | 三段式，`feature/referral-rewire-written-at` | Opus | S2 合併後開 |
| R8 | 審查 session，`docs/wave8-review` | Opus | — |

## 4. 晉升清單（主 session）

沿用第 7 波 §4：4a 人工核對（W6-38）。本波新增：S1 合併後，晉升 PR 開啟與合併 main 時，正式站 Edge 版本**不得**在核准前改變——以 `function_edge_logs` 版本序列核對並記 §8；若仍變，停下回報業主、不核准。

## 5. 第 9 波候選

交接 §1 觀察項與「其他候選」一段為準，扣掉本波收的。

## 7. 執行 session 名冊（主 session 維護）

| ID | session | 模型 | 分支 | PR | 狀態 |
|---|---|---|---|---|---|
| S1 | `session_01MQovbBbwPSgxTKsfyAqwKt` | Opus | `fix/edge-deploy-gate` | #546 ✅ c0c116e | 收工（develop 驗證通過） |
| S2 | `session_01MQovbDctVhkEqis6jretHo` | Opus | `fix/alert-auto-resolve` | #544 ✅ 99e128d | 收工 |
| S5 | `session_01MQovbB2qpHAdGLp2YQ3j68` | Opus | `feature/referral-rewire-written-at` | #548 ✅ 4808ac0 | 收工（下一次晉升上線） |
| S5 審 | `session_01MQovbC3waJ9APFpwF3qKU8` | Opus | — | 審 #548 | 收工（P0 0／P1 0／P2 4） |
| T2 | `session_01MQovbEs6YHiRP4pUeTLsLc` | Sonnet | `test/photopicker-escape-flake` | #549 ✅ 32f835e | 收工 |
| R8 | `session_01MQovbAo65WgLLKNKrbrW2v` | Opus | `docs/wave8-review` | #551 | 程式部分交件；§3 待現場 |
| S2 審 | `session_01MQovbEmdt5tqWDxbJypwe4` | Opus | — | 審 #544 | 收工（P0 0／P1 0／P2 4） |
| S4 | `session_01MQovbDJhrt9AiufQTi9FyE` | Sonnet | `fix/postgrest-row-cap` | #547 ✅ 7afdfc3 | 收工 |
| S6 | `session_01MQovbC2Kqtx6SZML8zb99h` | Sonnet | `test/flaky-timing-and-coverage` | #545 ✅ b4c966c | 收工 |
| S1 審 | `session_01MQovbBmpiJrHDRW3pyuZ1X` | Opus | — | 審 #546 | 收工（P0 0／P1 0／P2 6） |

## 8. 進度與異動紀錄（主 session 每次被事件喚醒記一列；hash 以 PR 內文為準）

| 時間（台北） | 事件 | 下一步 |
|---|---|---|
| 11/30 | 主 session 開局：讀交接、W7 plan／review、〈慣例〉、dispatch-prompts。現況同交接（main 4c1ce5f、develop 03e7303；`supabase/config.toml` 仍宣告 `[functions.api]`＝P1-1 未修）。業主裁 **W8-1～4**；主 session 定 W8-5～8。停用排程 journey（W8-3）。本檔擴寫、落 `dispatch-prompts.md` | 開 S1、S2、S6；等業主回報整合開關 |
| 11/30 14:26 | 開 **#543**（本檔，draft，已訂閱）。開 S1、S2（Opus）、S6（Sonnet），tag `uknow-wave-8`；prompt 只放指標，正本是本分支的 `dispatch-prompts.md` | 等各 session 回報；業主回報 W8-4、向 PayUni 申請重置額度 |
| 11/30 14:50 | #543 首個 run 的 ci-ok 紅＝第二次 push 取消了該 run（cancelled），新 head 全綠。S1 交 **#546**（紅 6d79c06／綠 af6d9fd；拿掉 `[functions.api]`、check-workflows 規則 15、`/health` 加 edgeVersion；hash 以 PR 內文為準）→ 照 W8-7 開獨立審查（名冊「S1 審」）。S6 交 **#545**，主 session 親審（migration 對基準 20261115000001 只差 v_reason、分類表與 classify_alert_sqlstate 一致、Deno 測試依序執行，替換全域函式的那支不互擾）、CI 全綠 → **#545 合進 develop（b4c966c）**，S6 收工。未驗：PhotoPicker 逾時根因是推論、本機未重現。S2 要的告警形狀唯讀 SQL 兩次卡在核准視窗被 worker 重啟關掉，S2 先照程式碼形狀施工。照 W8-5 開 S4 | 審 #546；S2 交件；業主核准代跑 SQL |
| 11/30 15:00 | 開 S4（`session_01MQovbDJhrt9AiufQTi9FyE`）。#546 獨立審查交件：P0 0／P1 0／P2 6，官方文件逐字核實（未宣告 functions＝deploy 步驟不部署、只出 warning；persistent branch 的 deploy 不受 remotes 限制；DENO_DEPLOYMENT_ID＝`{ref}_{function_id}_{version}`）→ 主 session 定 **W8-9**，退回 S1。S1 已 rebase 到 b4c966c。S2 交 **#544**（migration `20261130000002`、共用 `resolve_order_open_alerts`、部分索引 `idx_system_alerts_open_by_source`；CI 中） | S1 修 W8-9；#544 CI 綠後派獨立審查 |
| 11/30 15:15 | S1 修 W8-9（紅 e39b97f／綠 9bb6467），主 session 核 delta（self-test 73 條、全 repo 掃描綠）、CI 全綠。合併前基準：develop `api` v918（07:01:41 UTC）、正式站 v248（11/27 01:23 UTC）→ **#546 合進 develop（c0c116e，約 07:14 UTC）** | develop 驗證 |
| 11/30 15:25 | **S1 develop 驗證通過**：合併後 07:14:46 MCP 仍 v918；develop `function_edge_logs` 06:55～07:40 只有 v918（最後 07:07）與 v920（首見 07:23:14），**無 v919 流量**；deploy-supabase run 46373280045「部署 Edge Function」07:23:08～12，v920 updated_at＝07:23:10，煙霧測試「線上函式已是 c0c116e、Edge 版本：v920」。v919 推定是同一 run 的 `secrets set DEPLOY_SHA`（07:23:06～08；第 7 波 v247→v248 同樣一次部署跳兩號）。整合 log 原文（no functions declared）未看——只在 Dashboard，W8-4 待業主 | 晉升時核對正式站 v248 在核准前不變（§4） |
| 11/30 15:20 | S4 #547 主 session 審過（selectAllPages 全序排序＋count 對帳、首頁剛好 1000 列才從頭分頁、提領搜尋 151 偵測→422；nit：無 count 分支註解與行為不符）；真 DB 1001 列案例與紅燈 36b479d 已補（hash 以 PR 內文為準）；bundle 總 raw 1983.6／1984、entry gzip 316.4／316.5（預算內）。#544 獨立審查交件 P0 0／P1 0／P2 4 → 主 session 定 **W8-10**，退回 S2 | S4 rebase→CI→合；S2 修 W8-10 |
| 11/30 15:30 | S4 rebase、nit 改成缺 count 即擲錯、CI 全綠 → **#547 合進 develop（7afdfc3）**，S4 收工。未驗：提領頁 422 文案未在真瀏覽器目視 | — |
| 11/30 15:45 | 業主在場：主 session 代跑告警形狀查詢（兩環境）——develop 未處理＝`payuni-positive-control` 兩則（control_failed error、sample_stale warning，11/24 21:07 UTC，皆帶 reason、無 kind／merTradeNo）；正式站未處理 0；全歷史 `resolveOrderFromPayUni`／`reconcile-pending-payments`／`complete_paid_pending_orders`：正式站只有 expired_query_failed 5 則、develop 0——**從未出現「付款處理失敗」**，舊字形風險不存在 → 轉 S2。W8-4 以 MCP 分支清單＋第 7 波實證結案。主 session 在業主 Gmail 擬 PayUni 客服草稿（重置 sandbox 額度＋附帶詢問 403；未寄，待業主填商店代號後寄出） | 業主寄 PayUni 信 |
| 12/01 00:30 | S2 修 W8-10（8d5018a；主 session 核 delta：寫告警後再收斂一次、守衛保證未 completed 不誤標）、CI 全綠（Supabase Preview 紅＝改號，非閘門）→ **#544 合進 develop（99e128d）**，S2 收工。**必上 S1、S2 全數合併**。照 W8-6 開 S5 | develop 實證：EXPLAIN 部分索引、兩則正控告警被標；業主裁晉升時點 |
| 12/01 00:40 | #543 head 76e0878 unit-tests 紅：`PhotoPicker.test.tsx`「取消與 Esc 都只取消當張」——`cancelCrop` 2 次只得 1 次（findByRole 已成功，失敗在 Escape 路徑）＝**S6 #545 推論的冷啟動根因不成立**，develop 同樣會偶發紅 → 開 **T2**（Sonnet）追根因；#543 待該輪完成後重跑一次 | T2 回報 |
| 12/01 00:48 | 業主建新 PayUni sandbox 商店並換好憑證（GitHub secrets 與 develop Edge secrets 的 `PAYUNI_TEST_*` 三把；值未經對話）→ 主 session dispatch journey-scheduled（develop，skeleton＋sandbox）run 46466213736。S5 交規劃＋/review-plan（#548 draft；P0 0、P1 8、P2 12）；主 session 代跑 SQL（正式站 53 位：付款內寫入 0、legacy null 0；develop 13 位：legacy null 8）；業主裁 **W8-12～15**，主 session 定 W8-16 → 轉 S5 修訂規劃 | journey 綠 → 恢復排程；S5 修訂後業主親打 /tdd-implement |
| 12/01 01:00 | S5 規劃 v2.1（007b6f97，第 2 輪 /review-plan P0 0、P1 4 已修）→ 主 session 定 **W8-17**（行動指引對象＝業主；下一次晉升前重跑資料題 (a)(c)、develop 抽查 updated_at）；請業主到 S5 親打 /tdd-implement。T2 交 **#549**（根因：Radix DismissableLayer 的 layer 在 effect 登記、靠 dispatchUpdate 重繪後 isHighestLayer 才成立，空窗內 Esc 被吞；確定性探針佐證；修法＝送 Esc 前 `await act(async()=>{})`）→ 主 session 審、CI 全綠 → **#549 合進 develop（32f835e）**。新 sandbox journey run 46466213736 紅：`UPP02085 商店尚未啟用電子發票`（憑證本身可用）→ 業主去開電子發票 | 業主啟用電子發票 |
| 12/01 01:15 | **#544 develop 實證**：`20261130000003`／`000004` 已套；`idx_system_alerts_open_by_source` 在 `enable_seqscan=off` 下被去重查詢用到（3 列時 seq scan 屬預期）；正控每日 05:07 UTC，合併後未跑到，兩則舊告警仍開著（未驗，W8-18）。**S1 第二樣本**：develop `function_edge_logs` v920（07:23）→v922（07:39，#547）→v924（16:39，#544）→v929（17:06，#549），皆只在各自 deploy-supabase run 內出現；v925～928 無流量（推定業主換 3 把 secret＋sha 寫入）。業主裁 **W8-18** | 開晉升 PR |
| 12/01 02:10 | 開**晉升 PR #550**（develop 32f835e → main，draft、已訂閱；journey 全套跑中）。業主回報新 sandbox 電子發票已啟用（驗證等晉升 journey 跑完再 dispatch，避免搶 preview branch 名額）。**S1 在晉升 PR 上實證**：Supabase 整合對 develop 的 Preview 回 Edge Functions ⚠️「Only Functions declared in config.toml will be automatically deployed」＝不部署（W8-4 缺的 warning 原文到手）；開 PR 後 develop 仍 v929（第 7 波 #537 開 PR 時 develop 被換成 v904）、**正式站仍 v248** | journey 綠 → 合 main → 4a → 業主核准 production |
| 12/01 02:16 | **#550 journey-full 紅**（job 142069127463，14 failed／91 passed／43 skipped）：根因＝A0 首購在 PayUni sandbox 被商店級拒單 `UPP02085 商店尚未啟用電子發票`（交易 18:13:58 UTC 建單，業主回報已啟用之後），其餘 13 條皆為連帶（f10 第 0 代建置失敗、f70 各章 Locator 不可見）。**交接 §A／§C-6 的「journey-full 走 webhook 模式不受影響」不成立**：本 run `payment_mode: sandbox`（規則 13 的 webhook 暫時期早已結束）——PayUni sandbox 狀態直接擋晉升。非程式回歸 | 業主核對新商店電子發票設定 → 重跑 journey-full 一次 |
| 12/01 02:55 | 18:31 UTC 再核：正式站仍 v248。業主晉升處置待裁（1A 核對發票後重跑／1B webhook 暫時／1C 暫放／1D 關 #550 與 S5 一起晉升）。S5 交 **#548**（業主在 S5 親打 /tdd-implement；五階段紅綠，hash 以 PR 內文為準；偏離：業主互動選項授權改紅燈測試的造情境法，因 postgres.js 截斷微秒；bundle 總 raw 1984.0／1984 剩約 10 B，增量在 AdminDashboard lazy chunk）→ 派獨立審查 → P0 0／P1 0／P2 4 → 主 session 定 **W8-19**，退回 S5 | 業主裁晉升處置；S5 修 W8-19 |
| 12/05 09:10 | 四天無業主回覆（晉升處置 1A～1D 待裁；#550 仍 draft 開著，develop 因此凍結）。S5 修 W8-19（bc7f7a46：回填改 migration 內一次性 SQL、不建函式，測試讀同段 SQL；`lock_timeout`）→ 主 session 核 delta 通過，等 #550 處理後合併。develop 實況：**S2 `sample_stale` 於 12/01 05:07 UTC 自動標處理**（sandbox 路徑實證）；`control_failed` 仍開——正控持續查舊商店樣本 `20261028185459GUBRXE` 得 `QUERY03001`（換新商店後預期），11/30 起 develop 無新訂單（新商店卡 UPP02085），無新樣本可換。12/04 21:04 UTC Deploy Smoke 排程紅＝PayUni sandbox 偶發 403（R6 P2-12，P2），#550 已留言。**風險**：W8-3 的排程暫停在 #543、未合進 develop，12/05 18:00 UTC 排程 journey 會照跑並因 UPP02085 紅 | 業主裁晉升處置 |
| 12/05 09:16 | 業主回報新 sandbox 電子發票已設好（W8-20＝1A）→ dispatch journey-scheduled（develop，skeleton＋sandbox）run 47459677457 **success**（01:11～01:16 UTC）＝新商店可刷卡 → 對 #550 CI run 46481281918 `rerun-failed-jobs`（attempt 2，晉升 journey-full 重跑一次；再紅就停） | journey-full 結果 |
| 12/05 09:32 | #550 journey-full 重跑（attempt 2，job 145486372892）仍紅：01:27:31 UTC A0 POST `sandbox-api.payuni.com.tw/api/upp` 得 **HTTP 403 Forbidden**（頁面僅「403 Forbidden」）→ 找不到卡號欄位，其餘 13 條連帶。UPP02085 已解（15 分鐘前 skeleton 同步驟綠）。判讀＝PayUni sandbox 對 GitHub runner 偶發 403（R6 P2-12；12/04 21:04 Deploy Smoke 同碼），非本波程式。一次重跑已用，停下交業主裁 | 業主裁（再等再跑／webhook 暫時／其他） |
| 12/06 12:55 | W8-21 第 2 次重跑（#550 run 46481281918 attempt 3，12/05 18:57～19:21 UTC）**journey-full 148 passed、0 skipped**，ci-ok 綠（PayUni sandbox 403 已自癒）→ 轉 ready → **#550 合進 main（dccba38）**。**4a**：正式站 `schema_migrations` 含 `20261130000003`、`20261130000004`（整合已套）；develop 最近部署「確認 migration 已套用」綠（32f835e）。**S1 正式站實證**：main 合併、migration 已套之後正式站 Edge **仍 v248**（第 7 波同時點已是 v246）——核准前不換版成立。main push CI 跑中 → deploy-supabase 將停在 production 核准 | 業主核准 production → `/health` sha＋edgeVersion |
| 12/06 13:05 | #550 合併後 develop 解凍 → **#548（S5）合進 develop（4808ac0）**，S5 收工（依 W8-11 隨第 9 波晉升上線）。主 session 定 **W8-22**：撤回 W8-3 排程暫停（本分支的 `journey-scheduled.yml` 改回與 develop 相同） | develop 實證 S5 migration（tgenabled／unfilled／updated_at）；業主核准 production |
| 12/06 13:15 | **S5 develop 實證（審查 U1 結案）**：`20261201000001` 已套；profiles 觸發器 `trg_profiles_no_escalation`／`trg_profiles_referred_by_changed`／`trg_profiles_updated` 皆 `O`（hosted 可 disable／enable）；unfilled 0、earlier 0；近 30 分鐘 `updated_at` 被推進 0；一次性回填函式 absent。main push CI（dccba38）綠 → deploy-supabase run 47610455562 **waiting**（顯示 head 32f835e；與 dccba38 tree 同為 2822602） | 業主核准 production |
| 12/06 13:10 | **第 8 波上線**：業主核准 production → deploy-supabase run 47610455562 全綠（05:08 UTC：確認 migration 已套用、部署、`/health` sha 比對）；煙霧測試「線上函式已是 dccba38」「Edge 版本：v250」（`edgeVersion` 新欄位正式站首見）、PayUni production 憑證齊、預設推薦人 ok。正式站 `api` v248 → **v250**（updated 05:08:25 UTC），**中間無任何版本＝核准前零提前部署**——S1（R7 P1-1、W7-24）全鏈實證結案 | 24～48 小時後上線後現場（W4-26）→ 開 R8 |
| 12/06 13:47 | 開 **R8**（W8-23，`session_01MQovbAo65WgLLKNKrbrW2v`）→ 交 **#551**（程式部分）：P0 0、P1 0、P2 7（P2-1 SQL 自癒同型收斂窗口；P2-2～4 S4 分頁漂移／首頁重複卡片／提領搜尋上限先於篩選；P2-5 T2 同類掃描未出檔＋S6 舊註解；P2-6 webhook 誤述 5 處；P2-7 W8-9 P2-6 殘留評估），皆建議第 9 波候選、不開 hotfix；**launch-wave-7/ 已退場**（取回 `git show 4808ac0:`）。主 session 依 R8 交辦：本檔 §A 上游與 dispatch-prompts 改 `git show 4808ac0:`、§B S3 列加更正、`deploy-smoke.yml` 註解改正（≤10 行 CI 註解修補） | 業主裁 P2-1；12/07 06:00 UTC 現場 → R8 補 §3 → 合 #551 |
| 12/06 14:15 | 業主裁 **W8-25**（今天開第 9 波）→ 主 session 落**第 9 波交接** `docs/plans/launch-wave-9/plan.md`（S1 W8-24 SQL 自癒再收斂、S2 S4 收尾、S3 測試與部署小修、S4 W8-16＋U4、晉升必帶 S5 #548、R9；業主待辦；慣例）。#543 合進 develop 讓交接檔上 develop；第 8 波剩餘紀錄（12/07 現場、#551 合併）另開小 PR | 業主開第 9 波主 session；12/07 06:00 UTC 現場 |
| 12/06 14:20 | 業主裁 **W8-26** → 主 session 代開**第 9 波主 session**（`session_01MQovbEejexCc9yjZAnq9GU`）。#543 CI 綠 → **#543 合進 develop（79d92c1）**，交接檔上 develop。R8 rebase #551、記第 9 波 #554 已收 P2-5／P2-7；第 9 波轉述業主：正式站真付款已持續開立電子發票（承接項結案）→ 轉 R8 | 12/07 06:00 UTC 現場 |
| 12/07 19:40 | **上線後現場（W4-26）**，正式站，上線 12/06 05:08 UTC 起：Edge（12/06 05:09～12/07 05:09）只見 **v250**，59 筆＝200×45（avg 1479 ms／max 4229）、204×10、304×4，**零 4xx／5xx**；postgres ERROR／FATAL／PANIC 0；system_alerts 上線後新增 0、未處理 0（以第 9 波 W9-9 於 12/06 08:05 標掉 4faaa056 為基線）；訂單／訂閱新增 0、pending 0、會員 62；reconcile 30 輪全 succeeded（最長 1.1 s）、purge-photos 1 輪 succeeded；正控 12/04 21:07、12/05 20:07、12/06 20:07 UTC 全 success；**R7 P2-2 觀察項：11/26 起 failed 且 Status like 'FAILED_%'＝0，結案**。未驗：S2 開通告警收斂在正式站尚無真實觸發（上線後無付款）。結果已轉第 9 波主 session（無擋晉升異常）與 R8（補 #551 §3） | R8 補 §3 → 合 #551；第 8 波結案 |

---

以下為第 7 波主 session 的交接原文（§A＝原 §0 上游與現況、§B＝原 §1 工項、§C＝原 §2 業主待辦、§D＝原 §3 慣例）。

## A. 上游與現況

**要讀的上游檔**

- `git show 4808ac0:docs/plans/launch-wave-7/plan.md`（R8 #551 已退場）：§0 裁決 W7-1～25（仍有效）、§5 第 8 波候選、§8 進度（含上線後現場、Edge 提前部署的兩波證據）。
- `git show 4808ac0:docs/plans/launch-wave-7/review.md`（R7，P0 0／P1 1／P2 5）：§1.2 P1-1、§1.3 P2 表、§5 待辦、§6.2 升級表（`launch-wave-7/` 退場依據，由本波 R8 執行）、§6.3 候選補遺。
- `docs/plans/friction-log.md` 的「2026-11-29」節（R7 寫）。
- 第 6 波原文：`git show b7e5e85:docs/plans/launch-wave-6/{plan,review,dispatch-prompts}.md`；第 5 波：`git show 252ebc6:docs/plans/launch-wave-5/{plan,review}.md`。

**現況**（2026-11-30 交接時）

- main＝`4c1ce5f`（第 7 波晉升 #537）；develop 含 #540 R7、#541（本檔）。正式站部署 run 45725637972（11/27 01:23 UTC）全綠，Edge `api` v248。
- 第 7 波上線後：PayUni 查詢正控每日 success（首個樣本 11/26 00:07 UTC）；**QUERY03001 改判已在正式站實證**——棄單 `20261125150452JU8SL8` 於 11/29 07:07 UTC 靜默 expired、帳本 `notFound 1`、零告警。reconcile 全 succeeded、上線後新告警 0。會員 49。
- **P1-1（W7-24，本波晉升前必修）**：Supabase GitHub 整合在 workflow 之外部署正式站 Edge——晉升 PR 開啟與合併 main 時都會換版，`production` 核准與人工 4a 只擋得住 workflow 那次部署。第 7 波新 Edge 早於核准上線 25 小時（帳本 `positiveControl` 為證）；第 6 波同機制、窗口數分鐘。證據在第 7 波 plan §8 11/29、11/30 兩列。**在 S1 合併並於 develop 驗證前，〈慣例〉與 CLAUDE.md「核准前不會動到線上」不成立。**
- 前端預算：entry gzip 316.3／316.5 kB、總 JS raw 約 1983.2／1984 kB（W7-15）——**動前端的 PR 幾乎必撞**，撞到時逐支授權（W7-12）。
- 開著的 PR：#541（本檔，合併後關）。T1（`session_01MQovbCJjZkMTv5WyNGKkD1`）已 triage #539：環境雜訊（sandbox 額度用罄），#539 已關、判讀進 friction-log（#542）。

## B. 本波工項（交接時的建議；W8-1～8 為準）

| # | 工項 | 來源 | 建議模型／流程 | 備註 |
|---|---|---|---|---|
| S1 | **部署閘門修正**：拿掉 `supabase/config.toml` 的 `[functions.api]`，Edge 只由核准後的 deploy-supabase workflow 部署；先在 develop 驗一輪（整合 log 出現 no functions declared、Edge 版本只在 workflow 後才變——用 function_edge_logs 的 `log_attributes['version']` 比對）；同一支 PR 改寫 CLAUDE.md、`docs/README.md`〈慣例〉、`.claude/rules/github-actions.md` 規則 14、`supabase/README.md` 部署段與 `deploy-supabase.yml` 檔頭；附帶：`/health` 回報 Edge 自身版本 | W7-24、R7 P1-1 | Opus，`/fix-bug` | **必上、第一批、晉升前合併並驗證**；確認 journey 拋棄式分支仍以 CLI 部署 Edge、不受影響 |
| S2 | **告警自動收斂**：同單已 completed 就標掉三種開通失敗告警（heal／notify／查詢三條路徑共用；併 W7-18）；正控成功時標掉同 reason 的 `control_failed`；develop `sample_stale` 改 info 或只在正式站寫 | R7 P2-1、P2-3、W7-18、W7-19 P2-5 | Opus，`/fix-bug`（動 `process_successful_payment` 周邊） | 合併前派獨立審查 |
| S3 | **排程 journey 與 PayUni sandbox 額度**：T1 判定 #539 是環境雜訊——PayUni sandbox 測試商店「信用卡收款額度已達上限」，f70 第 3b～10 章 8 條紅都是連帶（friction-log 2026-11-30 節；09/12 起每週紅）；晉升閘門 journey-full 走 webhook 模式不受影響。待業主裁決排程去留（見 §2-6）；W5-60 f70 缺章另看 | R7 P2-4、W7-25、T1 #542 | 依裁決：改 webhook 模式為 Sonnet 小工項；停用／申請重置為業主操作 | 每場排程白開付費 Supabase preview branch **更正（R8 P2-6）**：本列「晉升閘門 journey-full 走 webhook 模式不受影響」不成立——journey-full 實為 sandbox 模式，見 §8 12/01 02:16 |
| S4 | **PostgREST 1000 列截斷**：首頁 `public_listings` 全撈、後台提領姓名搜尋 `profiles ilike` 無上限、推薦網絡 >1000 列（ref P1-3） | W7-8、ref P1-3 | Sonnet，`/fix-bug` | 目前刊登 16、會員 49，不急但同類一次掃 |
| S5 | **後台推薦樹：換線實際寫入時點**（第 7 波 S5 未開） | R6 P2-4、W7-1、W7-5 | Opus，三段式 | 依 W7-5 等 S2 合併後開（同區函式） |
| S6 | **測試時序與覆蓋缺口**：`repair-retro-rewards.test.ts` 牆鐘依賴、`PhotoPicker.test.tsx` 負載下逾時；#536 覆蓋缺口（`open_failed` 查無單號、3a-bis 去重、告警函式擲錯）、`log_referral_reward_failure` 改呼叫 `classify_alert_sqlstate` | R7 P2-5、§6.3 | Sonnet | 純測試／小重構 |
| R8 | 第 8 波審查；兼做 `launch-wave-7/` 退場（依 R7 §6.2） | — | Opus，審查 session | 上線滿 48 小時、主 session 量完現場再開 |

**觀察項（不派工）**：R7 P2-2——#534 起對帳會把 TradeStatus 2／3 的單標 failed；本波上線後查
`status='failed' and payuni_response->>'Status' like 'FAILED_%'` 的單數與 `payuni-failure-burst` 告警數，出現誤報才改。

其他候選以第 7 波 plan §5 與 R7 §6.3 為準，重點：稽核其餘 P1（ref P1-5／6／7／8、auth P1-3／5、ops P1-2）、後台推薦樹其餘（P2-5、P2-6 規模效能、P2-10＋W6-21 portal 遮罩、W6-16 換線事件表）、
`log_referral_side_effect_failure` 去重部分索引、vitest／vite 大版本（#467）、後台刪帳號工具（W5-12）、unknown 單手動開通入口（W5-44③）、S4 焦點還原搬進 useBrowseNav（W6-22）。

## C. 業主待辦（從第 7 波帶過來；#6 已由 W8-3 裁決，#1 見 W8-4）

| # | 事 | 狀態 |
|---|---|---|
| 1 | Supabase Dashboard → Integrations → GitHub：「Deploy to production」與分支自動部署開關目前狀態（S1 規劃要用） | 待回報 |
| 2 | 第 8 波晉升時核准 `production`（S1 合併後，核准才真正擋得住 Edge） | 等晉升 |
| 3 | develop 後台推薦樹三個分頁在 320px 手機寬實看 | 待回報 |
| 4 | 實機確認（第 4 波起）：H1 邀請連結、`uknow.pages.dev` 導向、正式站登入；PayUni 第一筆付款（11/03）發票；PostHog 專案端勾選與 Network 面板、`tel-national` 真機；GitHub 設定補強 | 待回報 |
| 6 | **排程 journey 去留**（T1 #539）：(a) 排程改 webhook 模式（不再驗 PayUni 整合）、(b) 停用排程至 PayUni 恢復測試額度、(c) 向 PayUni 申請重置 sandbox 測試商店額度；T1 建議先 (b) 並同步 (c) | 待業主裁決 |
| 5 | 詢問 PayUni：sandbox UPP 端點對 GitHub runner 偶發 403 是否有 WAF／維護窗（第 7 波已改成 sandbox 單獨紅只推 P2） | 可選 |

## D. 業主溝通與執行慣例（第 5～7 波累積）

- 每個決策用互動選項（題目、選項、說明、建議），回覆用繁體中文；開工前先推薦模型與分工。**雲端 worker 常重啟，跳出的選項視窗會被關掉**：重啟後改用文字列「1A／1B」選項請業主回覆，不要一直重試。
- 對業主**不用「下線／上線」**指推薦關係（W5-53）：一律「推薦人／您推薦的會員／一代二代三代」。
- 業主常用手機操作：步驟以手機瀏覽器可完成為準；密鑰原值永遠不貼進對話。
- 雲端主 session 可直接跑 Supabase MCP 唯讀 SQL（執行／審查 session 不行，交主 session 代跑）；Edge 版本歷史用 `query_logs` 的 function_edge_logs `log_attributes['version']` 查。
- **獨立審查員開成雲端 session**（`create_session`），不要用背景 subagent：worker 重啟會殺掉背景 agent、結果遺失（第 7 波兩次）。金流相鄰的前端 PR 也派（第 7 波 #531 抓到 P1）。
- 合併一支 PR 後其他 PR 要 rebase 才能合：同時有多支 ready 時，先合最不怕重跑的那支、告知其他 session，避免同一支連續 rebase 兩次（第 7 波 #533）。
- 推送守衛會自動 rebase 主 session 分支，之後要 `--force-with-lease`；sed 分隔符別用 `#`（PR 號會撞）。
- 第 7 波經驗：外部 API 的回應形狀要以官方文件與真實回應為準，測試夾具自己寫的形狀會讓整條路徑「綠著壞掉」（W7-16：PayUni 查詢 `Result[i][…]`，正式站從無成功樣本的根因）。

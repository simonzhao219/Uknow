# 第 9 波：SQL 自癒收斂＋S4／測試部署收尾＋S5 上線

<!-- plans-keep: 跨 session 鷹架（第 9 波主／執行／審查 session 的共同事實來源）；退場條件＝第 9 波審查 session 結案後，值得長留的升級進規格書／friction-log，其餘隨 commit 刪除 -->

寫給**本波任何新開的 session**：開局只有 repo 和這份檔，沒有對話記憶。三種 session 的分工與凍結規則見 `docs/README.md`〈慣例〉；
派工 prompt 在同目錄的 `dispatch-prompts.md`。主 session 是 `session_01MQovbEejexCc9yjZAnq9GU`，分支 `claude/uknow-wave-9-lead`。
行號一律現算。第 8 波主 session 寫的交接原文：`git show 0ae78f9:docs/plans/launch-wave-9/plan.md`（下方 §A 起保留原文）。

## 0. 目標與裁決

**目標**：S1 合進 develop、develop 實證完就晉升（帶上已在 develop 的 S5 #548）；S2 後端、S3、S4 有完成才上（W9-1、W9-4）。

**裁決（AskUserQuestion，業主 2026-12-06）**

| # | 題 | 裁決 |
|---|---|---|
| W9-1 | 本波範圍 | **S1 必上，其餘有完成才上**（S5 已在 develop，隨晉升上線）（被推翻：S1＋S3 必上；S1～S4 全必上） |
| W9-2 | 前端預算（總 JS raw 餘約 10 B） | **S2 拆前後端兩半**：後端（推薦網絡分頁去重＋檔頭措辭 P2-2、提領姓名搜尋改內連 P2-4）先做、不碰 bundle；首頁那半（P2-3，刊登 16 筆不急）延到有瘦身空間後（被推翻：照做逐支授權加預算；先開一支瘦身工項） |
| W9-3 | 首批派工 | **S1（Opus）＋S3（Sonnet）＋S2 後端（Sonnet）同時開**（被推翻：只開 S1；S1＋S4 調查） |
| W9-4 | 晉升時點 | **必上工項合併、develop 實證完就晉升**；晉升前照 W8-17 正式站重跑 S5 資料題（被推翻：等全部做完一次晉升；S1 一合併就晉升） |

**主 session 定**

| # | 題 | 定案 |
|---|---|---|
| W9-5 | S4 何時開 | S1 合併後開（兩支都碰 `complete_paid_pending_order`／自癒周邊，並行會互相 rebase migration 基準；沿 W8-6）。S4 先做調查（讀碼＋DB 測試證 U4 是否真會發生），結果回報後再定修法與是否走三段式 |
| W9-7 | 對帳 `catch(e)` 寫的 `reconcile-pending-payments` warning（無 reason）單開通後不收斂、殘留未處理列（S1 同類掃描） | **列第 10 波候選**：warning、不推 LINE，誤報成本低；不擴 S1 範圍 |
| W9-8 | #555 審查 nit 4：`complete_paid_pending_order` 的 `when others` 不接 57014（statement_timeout）——既有問題 | **列第 10 波候選**；本 PR 修 P2-1（殘餘窗口措辭：notify 已回 SUCCESS 不重送、對帳／heal 只掃 pending，只能人工）、P2-2（PR 內文空白）、nit 1～3 |
| W9-9 | 正式站舊告警 `4faaa056`（payuni-query QUERY03001，11/25 舊碼殘留，該單 11/29 expired） | **1A：由 11/16 告警事故 triage session（session_01MQovbB5tsEXzncvZyuX5eK）標 resolved**，只動該列、不改程式（被推翻：1B 晉升時主 session 一併標；1C 不動）（業主 2026-12-06） |
| W9-10 | S4 修法（#556 調查） | **A：兩支 repair 閘門比照後台，檢查付款人＋第 1、2 代 changed_at／written_at，本人豁免**；三段式、規格書 §8.3 同步；**不擋本波晉升**（趕不上就下一次晉升）（被推翻：B 只做 W8-16 原題；C 不修只加清 GUC 防線）（業主 2026-12-06） |
| W9-11 | #556 Q1／Q2 何時跑 | **3A：業主在場、主 session 立刻代跑**（被推翻：3B 晚點）（業主 2026-12-06） |
| W9-12 | S4 規劃的告警文案矛盾、#556 去向 | 主 session 定：告警文案不改，只在規格書補「先走手冊第 2 步判定」；#557 進實作後關閉 #556（屬 W9-10 授權內） |
| W9-13 | S4 規劃開放問題（#557） | **全照建議**：Q1 整筆三代都不補、交人工（被推翻：分代擋）；**單一實作**——共用函式，後台 `admin_referral_evaluate_event` 改呼叫、簽章不變（被推翻：兩份實作＋等價測試）；Q3 缺碼修復一起擋、手冊補寫（被推翻：拆開）；Q2 U4 防線不做、列第 10 波候選（被推翻：本次做）（業主 2026-12-06） |
| W9-14 | S4 規劃 r3 剩餘題（#557） | **規劃人審通過、開工**；Q8 推薦人與推薦邊不一致＝照擋（正式站 4 筆皆未付款、無推薦對象＝首付才建邊的正常狀態；develop 0）；Q9 同一付款人後續單＝照擋（與後台一致，W8-13 延伸）；缺碼 warning 補通知＝列第 10 波候選（業主 2026-12-06 16:51，於 S4 session 互動選項並親打 `/tdd-implement`） |
| W9-15 | #557 獨立審查（P0 0／P1 0／P2 2／nit 2） | 主 session 定：**P2-1 本 PR 修**（閘門只在迴圈前判一次，同一次 repair 內 T1 經 3a-bis 補綁後 T2 仍照發——未落實 W9-14 Q9；改迴圈內取鎖後重判、候選補 order by、補 DB 測試）；nit-1 措辭（service_role 依 default privileges 持 EXECUTE）本 PR 改；**P2-2 列第 10 波候選**（晚到開通 `complete_paid_pending_order`→`process_successful_payment` 的首次發獎不經閘門）；nit-2（R1／R2 不鎖的毫秒 TOCTOU）記已知限制 |
| W9-16 | #557 複核殘留（T1 自身經 3a-bis 補綁預設推薦人 D 時，重判在補綁前、看不到 D 的上游換線；最多約 200 點、後台事後判「無法判定」；既有問題、修要動 `apply_referral_side_effects`） | 主 session 定：**與 W9-15 P2-2 併列第 10 波候選**，本 PR 記已知限制 |
| W9-17 | 晉升前空檔要不要先開下一批 | **開 S5（W9-7＋W9-8 告警收斂兩處小修，Opus）、S6（前端瘦身，Sonnet）、S7（清兩個死 422 測試，Sonnet）**；皆有完成才上、不擋晉升，晉升 PR 開出後來不及的晉升後再合（被推翻：推薦獎勵剩餘漏洞 W9-15 P2-2＋W9-16 先規劃——留第 10 波）（業主 2026-12-06） |
| W9-18 | S6 前端瘦身後續（#560：LegalDialog lazy，entry raw 1014.3→897.3、gzip 316.4→279.3；總 JS raw 只 1984.0→1983.6） | **調低 entry 上限鎖住成果**（被推翻：不調）；**motion 改 LazyMotion 現在做、另開 PR**（預估總量省約 120 kB）（被推翻：留第 10 波）；realtime-js 不動（業主 2026-12-06） |
| W9-19 | #559 獨立審查（P0 0／P1 0／P2 1／nit 4） | 主 session 定：**P2-1 本 PR 修**（逾時測試在 subscriptions insert 時睡，「單仍 pending」不驗回滾——改在改 completed 後睡或另斷言無 subscriptions 列）；nit-1 檔頭補鎖競爭說明、nit-2「三種」措辭、nit-4 rebase；nit-3 接受。測試強化不再複審 |
| W9-20 | 晉升前空檔再開第三批 | **S8 首頁分頁去重（Sonnet，有完成才上）、S9 推薦獎勵剩餘缺口規劃（Opus，三段式只到規劃審查，W9-15 P2-2＋W9-16＋U4＋缺碼通知）、S10 vitest／vite 大版本升級（Sonnet，#467，晉升後才合）**（被推翻：不動等晉升）（業主 2026-12-06） |
| W9-21 | S9 規劃 r1 開放問題（P0 0／P1 13／P2 7） | Q1 被擋＝**整筆三代不發＋error 告警**（前綴沿用【獎金未發・請開 Claude 判定】）（被推翻：只記後台不推 LINE）；Q2 任務+1／推薦王＝~~一併擋~~ → **更正：照常計數、只擋錢**（業主 12/06 15:16 UTC 於 S9 session 互動選項擇定，推翻主 session 轉達的「一併擋」；pair_history 位移問題因此不存在）；Q4 缺碼＝**維持一起擋＋寫 error 告警**（被推翻：拆開）；U4 防線不做、會員端少獎金列客服口徑（被推翻：本次做防線；會員端加提示）（業主 2026-12-06） |
| W9-22 | S10（#563 vitest 3.2.7→5.1.2）的覆蓋率口徑變動與殘留 audit | 主 session 定：**棘輪以 vitest 5 實測值重校**（v8 量測口徑變動、非覆蓋下降）；**dompurify high（posthog-js 帶入、runtime）另開 `fix/dompurify-audit` 小 PR、趕本次晉升**；cross-spawn（coverage 工具鏈、Windows 限定、dev only）不處理 |
| W9-23 | S9 r3 兩點 | **1A：接受**付款人本人付款後改線時推薦王 credit 依現況計，README 寫撤銷法（被推翻：1B 本人改線時連 3d 一起擋）；**2A：告警前綴沿用【獎金未發・請開 Claude 判定】**（被推翻：2B 另立前綴）（業主 2026-12-06） |
| W9-24 | #564 獨立審查（P0 0／P1 2／P2 3／nit 2） | 主 session 定：**P1-1 本 PR 修**（AuthDay 有、AuthTime 缺時閘門時點錨到當日 00:00 會擋正常首購；正式站 0／46、develop 0／12）；**P1-2 降級已知限制**（mismatch 擋其第 1、2 代所有付款；正式站有推薦碼且 mismatch＝0）；P2-1（缺碼段先判斷再鎖）、P2-2（max null → coalesce -infinity）本 PR 修；**P2-3 列第 10 波候選**（claim_referral_king_reward 未過 mismatch 閘門） |
| W9-25 | #564 複核（無新 P0／P1／P2；nit 2）與合併時點 | 主 session 定：nit (a) 測試不依賴執行時段——本 PR 修（只改 fixture）；nit (b) PayTime＋AuthDay 無 AuthTime 改用 PayTime 列第 10 波；**#564 晉升後才合**（核心付款函式重定義，不帶進本次晉升，與 #563 同） |
| W9-26 | 晉升前空檔是否再開工作 | **先不開，等晉升完**（被推翻：開任務續約缺口規劃；開小型維護）（業主 2026-12-07）。主 session 預寫晉升 PR 內文（`promotion-pr-draft.md`）與第 10 波交接（`launch-wave-10/plan.md`） |
| W9-27 | 第 9 波結案後是否接著開第 10 波 | **現在開第 10 波**：主 session 代開第 10 波主 session（Opus），由它向業主確認範圍再派工；必帶 #564／#563 晉升（被推翻：先只晉升 #564、#563；先暫停）（業主 2026-12-13） |
| W9-6 | 合併前獨立審查 | **S1 派獨立 Opus 審查員，開成雲端 session**（金流相鄰，交接 §D）；S2 後端、S3 主 session 親審；S4 若改碼一樣派 |

## 1. 時程

| 時點（台北） | 事 |
|---|---|
| 12/06 | 本檔擴寫、落 `dispatch-prompts.md`；開 S1、S2 後端、S3 |
| 12/07 14:00（06:00 UTC） | 第 8 波主 session 量上線後現場；有異常會 send_message 給本 session |
| S1 PR 合併 | 開 S4 調查（W9-5）；develop 部署後確認 S1 函式已套用 |
| S1 合併＋develop 實證 | 正式站重跑 W8-17 資料題 (a)(c)（§A）→ 確認第 8 波現場已記進其 plan §8 → 開晉升 PR → journey-full 綠 → merge commit → 4a → 業主核准 `production` → `/health` sha／edgeVersion 對上 |
| 晉升後 24～48 小時 | 上線後現場（W4-26）＋比對後台推薦樹「無法判定」筆數前後差 → 開 R9 |

## 2. 工作分解

在途上限：程式碼工項同時最多 3 個；調查／規劃期不佔名額。派工 prompt 在 `dispatch-prompts.md`。

| ID | 流程／分支 | 模型 | 撞檔 |
|---|---|---|---|
| S1 SQL 自癒收斂 | `/fix-bug`，`fix/self-heal-open-alert-resolve` | Opus＋獨立審查 | 新 migration（`complete_paid_pending_order`）、Deno DB 測試、`supabase/README.md`〈已付款未開通〉 |
| S2 後端 | `/fix-bug`，`fix/paging-and-withdrawal-search` | Sonnet | `supabase/functions/api/paging.ts`、`index.ts` `/admin/withdrawals` 段 |
| S3 測試與部署小修 | 一般 PR，`test/radix-esc-and-deploy-smoke` | Sonnet | `src/**/*.test.tsx`（不進 bundle）、`deploy-supabase.yml`、`journey.yml`／`deploy-smoke.yml`、`scripts/check-remote-migrations.py` 註解 |
| S4 自癒閘門 written_at＋U4 | 先調查，再定流程 | Opus | S1 合併後開；`complete_paid_pending_order`／heal 批次 |
| S2 前端（P2-3） | 延後（W9-2） | — | 首頁 `fetchAllListings.ts`；bundle |
| R9 | 審查 session | Opus | 兼 `launch-wave-8/` 退場（R8 §6.2）、審 S5 |

## 4. 晉升清單（主 session）

沿用第 8 波 §4：4a 人工核對（W6-38）；正式站 Edge 版本**不得**在核准前改變（以 `/health` edgeVersion 與 MCP `list_edge_functions` 版本核對）。
本波另加：晉升前正式站 W8-17 (a)(c) 兩題；PayUni sandbox 403 擋 journey-full 時照 W8-21 先例（隔約 90 分鐘、經業主授權再重跑）。

## 5. 第 10 波候選

R8 §6.3 為準，扣掉本波收的（S1＝P2-1、S2 後端＝P2-2／P2-4、S3＝P2-5／P2-7／nit、S4＝W8-16／U4）。

## 7. 執行 session 名冊（主 session 維護）

| ID | session | 模型 | 分支 | PR | 狀態 |
|---|---|---|---|---|---|
| S1 | `session_01MQovbCBch9J8tRxgrn6zo7` | Opus | `fix/self-heal-open-alert-resolve` | #555 ✅ 8d4a9fb | 收工 |
| S4 | `session_01MQovbBVu1AKiuVtnZjJyPM` | Opus | `feature/self-heal-upstream-gate`（調查 PR #556 暫不合） | #557 ✅ 94a675e | 收工 |
| S4 審 | `session_01MQovbErqujuXL3MT96wSP6` | Opus | — | 審 #557 | 收工（複核可合併） |
| S5 | `session_01MQovbAzQiQy3nFBNFomASe` | Opus | `fix/alert-gaps-reconcile-timeout` | #559 ✅ aa851a8 | 收工 |
| S5 審 | `session_01MQovbEz3WXKKAPkS294QUZ` | Opus | — | 審 #559 | 收工（P0 0／P1 0／P2 1／nit 4） |
| S6 | `session_01MQovbAu9TMffB1qs98wCu4` | Sonnet | `refactor/frontend-bundle-slim`；`refactor/motion-lazy` | #560 ✅ 849ceba；#561 ✅ 7a30135 | 收工 |
| S7 | `session_01MQovbBw3qLLcBykv3iVoF3` | Sonnet | `test/remove-dead-422-cases` | #558 ✅ e5450f9 | 收工 |
| S8 | `session_01MQovbEQwvkvB3ReTQCg4JD` | Sonnet | `fix/home-listings-paging` | #562 ✅ 61879fc | 收工 |
| S9 | `session_01MQovbBaqRKPGNH9ivQciQm` | Opus | `feature/referral-first-award-gate` | #564 ✅ 11925da | 收工（晉升後合，W9-25） |
| S10 | `session_01MQovbB1CLuLd7rZvTXJXs5` | Sonnet | `chore/vitest-vite-major`；`fix/dompurify-audit` | #563（CI 綠、draft，晉升後合）；#565 ✅ 3a6e0d8 | W9-22 |
| S9 審 | `session_01MQovbCa82cpC9q9URb6V7M` | Opus | — | 審 #564 | 收工（複核可合併） |
| S1 審 | `session_01MQovbEPMwRDKuFMDFUnFLC` | Opus | — | 審 #555 | 收工（P0 0／P1 0／P2 2／nit 4） |
| S2 後端 | `session_01MQovbBA1RKNa6etAVmB11U` | Sonnet | `fix/paging-and-withdrawal-search` | #553 ✅ 5e5a287 | 收工 |
| S3 | `session_01MQovbCTxwmp5dGHRP9CQHh` | Sonnet | `test/radix-esc-and-deploy-smoke` | #554 ✅ 9cc2af1 | 收工（develop 實證 v933→v934→v935） |

## 8. 進度與異動紀錄（主 session 每次被事件喚醒記一列；hash 以 PR 內文為準）

| 時間（台北） | 事件 | 下一步 |
|---|---|---|
| 12/06 | 主 session 開局：讀交接、W8 plan、R8（#551 draft）、〈慣例〉。現況同交接（main `dccba38`、develop `4808ac0`）。業主裁 **W9-1～4**；主 session 定 W9-5、6。本檔擴寫、落 `dispatch-prompts.md`。本分支從 `claude/uknow-wave-8-lead` 切（#543 合併後 rebase 會自然收斂） | 開 S1、S2 後端、S3 |
| 12/06 14:21 | 開 S1（Opus）、S2 後端（Sonnet）、S3（Sonnet），tag `uknow-wave-9`；prompt 只放指標，正本是本分支 `dispatch-prompts.md` | 等各 session 回報；S1 合併後開 S4 調查（W9-5） |
| 12/06 14:31 | S2 後端交 **#553**（d7d1af7）：selectAllPages keyOf 去重、提領搜尋改 `profiles!inner`、拿掉 150／422。主 session 審：selectInChunks 現有呼叫末位排序鍵皆唯一、withdrawals→profiles 單一外鍵；nit＝把「末位排序鍵須唯一」寫進契約。偏離：無獨立紅燈 commit（pre-commit deno 型別檢查擋），本機還原證紅。前端 422 死測試列後續 | 等 CI api-tests（DB 端 `!inner` 行為）→ 合併 |
| 12/06 14:35 | S3 交 **#554**（ec8fd53）：`src/test-utils/radixEscape.ts`（重送 Esc 至生效）套 PhotoPicker、MemberManagement 15 處、WithdrawalManagement 2 處，刪 S6 預載與舊根因註解；deploy-supabase 記三個 edgeVersion 進 summary（不硬擋）；journey sandbox 失敗且報告含 403 時印 runner IP／UTC。主 session 審：`PAYMENT_MODE` 為 workflow 層 env、條件成立；helper 送前先查 isDone 不會多送。殘餘（記錄、不擋）：helper 也會放過「Esc 需按兩次」的退化；403 grep 未對真實報告驗、edgeVersion summary 待 develop 部署驗 | 等 CI → 合併；合併後 develop 部署看 summary 三個版本 |
| 12/06 14:37 | S1 交 **#555**：紅 8197dc4 → 綠 f87ca2e；migration `20261206000001`（基準 `20261130000004`，唯一差異＝handler 寫 open_failed 後同區塊子交易 `perform resolve_order_open_alerts`）。advisory lock 造 R8 交錯，基準紅、修後綠（notify 以直接 update 代表）；殘餘毫秒窗口寫進檔頭。同類掃描：SQL 僅此一處；Edge 已有 W8-10。主 session 定 **W9-7**。派獨立審查員（W9-6） | 等審查＋CI；S1 合併後開 S4 調查（W9-5） |
| 12/06 14:41 | #555 獨立審查完成（[留言](https://github.com/simonzhao219/Uknow/pull/555#issuecomment-7453142512)）：與基準逐行 diff 只差 handler 8 行；本機 PG16 以真實 `for update` 等鎖路徑重現，基準紅、修後綠；變異測試（拿掉子交易）被第 3 支測試擋下。Deno 測試未在審查容器跑（交 CI）。主 session 定 **W9-8**，轉 S1 修 | S1 修完＋CI 綠 → 合併 → 開 S4 調查 |
| 12/06 14:45 | #554 CI 全綠（Supabase Preview cancelled＝預覽分支數上限，無 migration、無關）→ 主 session 合併 **9cc2af1** | develop deploy-supabase run 的 summary 核對三個 edgeVersion，記此表 |
| 12/06 14:50 | 業主經 session_01MQovbAmFwuW2e99tUQL3rz 轉述：正式站真付款已持續開立電子發票 → 業主待辦 §C-4「第一筆真付款發票」結案（R8 §2／§5-5 的「仍未回報」以此為準，R9 核對）；§C-4 #547 文案目視因 #553 免驗 | — |
| 12/06 14:56 | #553 rebase 至 9cc2af1、CI 全綠（api-tests 實測 `profiles!inner` 與 row-cap 新案）→ 主 session 合併 **5e5a287** | 前端 422 死測試（`WithdrawalManagement.test.tsx`、`apiClient.test.ts`）列第 10 波清理 |
| 12/06 14:58 | #554 develop 實證：deploy-supabase run 47620167280（9cc2af1）印出部署前 **v933** → secrets set 後 **v934** → 部署後 **v935**。坐實 R8 P2-7「secrets set 本身產生新版本」；deploy 確實再遞增 | 403 診斷 step 待下一次真實 403 驗 |
| 12/06 15:12 | #555 審查修正（P2-1 措辭、P2-2 內文、nit 1～3）＋rebase 至 5e5a287，CI 全綠（紅 651492c → 綠 58cee5e → 審查修正 0027426）→ 主 session 合併 **8d4a9fb**。**本波必上（W9-1）完成**。另：11/16 告警事故 triage session（session_01MQovbB5tsEXzncvZyuX5eK）回報正式站唯一未處理告警 `4faaa056`（payuni-query QUERY03001，11/25，舊碼殘留、該單 11/29 已 expired），不在本波待辦——待業主裁 | 開 S4 調查（W9-5）；develop 部署後確認 `20261206000001` 已套用；準備晉升（W9-4） |
| 12/06 15:23 | S4 調查交 **#556**（fa13304，4 支特性測試，產品碼未動）。**U4：不會發生**（GUC 確會沿用到交易結束，但只有 0d 換線與 3a-bis 兩個寫入點設 GUC，皆 UPDATE 前一刻在子交易內設；跨會員單交易路徑已關——`complete_paid_pending_orders` 已 drop、repair 全量擲 U6R02）。**W8-16**：自癒閘門（`repair_orphaned_payments`／`claim_rewards`）只看付款人本人 changed_at；改看 written_at 只影響晚到窗口內本人另一筆付款／推薦王領取（需 notify 遺失＋重複付款＋發獎失敗同時成立），且要比照 W8-12 本人豁免。**新發現**：自癒閘門不看上游，第 1 代付款後才換推薦人時，自癒把第 2、3 代照現況補給新上游（測試實證；後台閘門有看 recipients[1..2]）。影響皆為誤發（每代約 100 點）。建議 A＝兩支 repair 閘門比照後台（付款人＋第 1、2 代，本人豁免），1 支 migration、三段式、規格書 §8.3 同步；B＝只做 W8-16 原題；C＝不修只加清 GUC 防線 | 業主裁 A／B／C；主 session 代跑 #556 的 Q1、Q2（正式站＋develop，需業主在場核准 MCP） |
| 12/06 15:40 | 業主裁 **W9-9～11**（照建議）。主 session 代跑（業主在場核准 MCP）：**#556 Q1** 正式站 late_writers 1、窗口內付款 0、窗口內推薦王領取 0；develop 全 0。**Q2**（上游事後換線的付款）正式站 0、develop 0。**W8-17 晉升前資料題**正式站 (a) late（>5 分）0／付款交易內寫入 **1**（12/01 為 0）、(c) 0。評估該筆：12/03 03:47:24 付款、訂閱 2.6 秒後建立、該會員無推薦對象、僅 1 筆已付款單 → 回填偏差不影響任何判定，**不擋晉升** | S4 三段式規劃（不擋晉升）；等 triage session 回報 4faaa056；確認 S1 develop 部署＋第 8 波 12/07 現場已記 → 開晉升 PR |
| 12/06 16:06 | W9-9 完成：triage session 以 `id=… and resolved_at is null` 標掉 `4faaa056`（1 列，08:05:45 UTC），正式站未處理 system_alerts＝**0** | — |
| 12/06 16:13 | S4 規劃＋四視角審查交 **#557**（7015f306 規劃、570f5220 審查、794d055b 結案開放問題 4）：新 SQL 函式 `referral_heal_gate_ok` 與後台 `admin_referral_evaluate_event` 閘門同義，兩支 repair 改呼叫；只多擋不多放；1 支 migration、不動 Edge／前端、無回填。審查 P0 0／P1 6／P2 10（R1／R2 改用 `referral_award_chain` 防成環失豁免、revoke 含 public、規格書 §8.3／§13.2 與 column comment 漏列、claim 路徑本人豁免明文、缺碼修復被擋的手冊）。主 session 定 **W9-12**：告警文案不改、只在規格書補「先走手冊第 2 步判定」；#557 進實作後關閉 #556（屬 W9-10 授權內） | 業主裁 Q1 粒度／Q2 U4 防線／Q3 缺碼修復／單一實作 → 轉 S4 修 plan |
| 12/06 16:35 | 業主裁 **W9-13**（全照建議），轉 S4 修 plan（含審查 P1） | S4 修 plan 後回報 → 業主在 S4 session 親打 `/tdd-implement self-heal-upstream-gate` |
| 12/06 16:52 | S4 規劃 r2／r3 重審（P0 0、P1 1 已補、P2 13 併入）：單一實作 `referral_event_gate`（後台改呼叫、簽章／ACL 不變）＋自癒 `referral_heal_gate_ok`（`referral_award_chain` 取收獎人）。主 session 代跑 Q8 SQL：正式站 edge_missing 4（皆未付款、無推薦對象、無 reward）、develop 0。業主裁 **W9-14** 並親打 `/tdd-implement` | S4 施工階段 0～4 → 合併前派獨立審查（W9-6） |
| 12/06 18:00 | S4 施工完成 **#557**（head cc4daaa2，CI 全綠、api-tests 704 passed）：migration `20261207000001`（`referral_event_gate` 規則唯一一份、`referral_heal_gate_ok` 以 chain 取收獎人；後台改呼叫、簽章／ACL 不變；兩支 repair 只換閘門行）。紅綠：1 805965a8→81287679、2 d895c56c→2583cef9、3 2be6313c→b6f3f9c9（皆 CI 斷言紅；本機拉不到 supabase 映像）。實作四視角 P0 0／P1 1 已處置。#556 已關。主 session 代跑 `completed 且 completed_at is null`：兩站皆 0。依賴 #548 written_at（已在 develop、同批晉升）。派獨立審查（W9-6） | 等審查；有完成才上（W9-1），趕得上就併本次晉升 |
| 12/06 18:06 | #557 獨立審查完成（[留言](https://github.com/simonzhao219/Uknow/pull/557#issuecomment-7455572483)）：後台判定與 `20261201000001` 逐行等價；兩支 repair 只換閘門行、只多擋；chain 與 `pay_referral_generations` 同口徑；紅燈皆斷言紅；spec-drift OK。主 session 定 **W9-15**，轉 S4 | S4 修 P2-1＋nit-1 → 原審查員複核 → 合併 |
| 12/06 18:30 | S4 W9-15 修正（紅 4adc6bd5 → 綠 97846dc4，api-tests 705 passed）；原審查員複核（[留言](https://github.com/simonzhao219/Uknow/pull/557#issuecomment-7455897063)）：鎖順序未變、無新死鎖環、重判只多擋、order by 確定、紅燈為斷言紅、nit-1 屬實；主 session 定 **W9-16** → 合併 **94a675e**。**本波四支工項全部合併**（S1、S2 後端、S3、S4） | develop 部署確認 `20261207000001` 套用；12/07 06:00 UTC 第 8 波現場記錄後開晉升 PR |
| 12/06 19:13 | develop deploy-supabase run 47639727003（94a675e）成功：check-remote-migrations「已套用全部 107 支」（含 `20261206000001`、`20261207000001`）；Edge v939 → secrets set v940 → 部署後 v941 | 12/07 06:00 UTC 第 8 波現場記錄後開晉升 PR |
| 12/06 20:29 | 業主裁 **W9-17**：趁晉升前空檔開第二批 S5（Opus）、S6、S7（Sonnet），prompt 在 `dispatch-prompts.md`〈第二批〉 | 晉升 PR 開出前能合的就帶上；其餘晉升後合 |
| 12/06 20:56 | #558（S7）CI 綠 → 合併 **e5450f9**。S5 交 **#559**（紅 138b574 → 綠 a9c02e7，紅燈 CI job 146086134055 705 passed／3 failed＝新 3 案）：W9-7 對帳 catch 帶 `kind=reconcile_exception`＋寫後收斂、migration `20261208000001` 擴 `resolve_order_open_alerts`；W9-8 handler 改 `when query_canceled or others`（基準 `20261206000001`）。派獨立審查（W9-6） | 等 #559 審查、#560 棘輪 |
| 12/06 21:06 | #560（S6）entry 棘輪下調至 raw 898／gzip 280（實測 897.3／279.3，W9-18），CI 綠 → 合併 **849ceba** | S6 續做 `refactor/motion-lazy`；S5 修 W9-19 |
| 12/06 21:20 | S6 交 **#561**（LazyMotion，只改 NotificationCard／ToastCard——全站僅此兩處用 motion；domAnimation＋strict）：總 JS raw 1983.6→**1937.9**（-45.7）、entry raw 897.3→851.5、gzip 279.3→265.9。主 session 審過；依 W9-18 原則請再下調 entry 棘輪，總 raw 1984 不動（留空間給後續前端工項）。S5 #559 W9-19 已修、CI 綠，待 rebase（#560 後落後） | #559、#561 CI 綠即合 |
| 12/06 21:26 | #559（S5）W9-19 修正（紅 58919fb5 → 綠 ea006033 → 審查修正 a2c4f466），rebase 至 849ceba、CI 綠 → 合併 **aa851a8**（migration `20261208000001`） | #561 下調棘輪後合；develop 部署確認 `20261208000001` 套用 |
| 12/06 21:39 | #561（S6）entry 棘輪再下調至 raw 852／gzip 267（總 raw 1984 不動），rebase 含 #559、CI 綠 → 合併 **7a30135**。**第二批 S5～S7 全部合併**；develop 現含 #548、#553、#554、#555、#557、#558、#559、#560、#561 | develop 部署確認 `20261208000001`；12/07 07:30 UTC 提醒→晉升 |
| 12/06 22:23 | develop deploy-supabase：849ceba、aa851a8、7a30135 三輪皆成功；最新 run 47657086555「已套用全部 108 支」（含 `20261208000001`），Edge v945 → v946 → v947 | 12/07 07:30 UTC 提醒 → 晉升 |
| 12/06 22:48 | 業主裁 **W9-20**：開第三批 S8（Sonnet）、S9（Opus，規劃）、S10（Sonnet，晉升後合），prompt 在 `dispatch-prompts.md`〈第三批〉 | S8 趕得上就帶進晉升；S9 審完停等業主；S10 晉升後合 |
| 12/06 23:07 | #562（S8 首頁分頁去重：id 去重、首請求 count 對帳、接續不重抓；entry 851.7／852、gzip 266.0／267、總 1938.1／1984）CI 綠 → 合併 **61879fc**。S9 依 W9-21 修 r2；S10 #563 晉升後合，dompurify 另開（W9-22） | dompurify 小 PR 趕晉升 |
| 12/06 23:18 | S9：業主 15:05 UTC 已在 S9 親打 `/tdd-implement` 並答 Q1～Q4，與 W9-21 的 Q2／U4 不一致；15:16 UTC 業主在 S9 擇定：Q2 **只擋錢**（任務／推薦王照計）、U4 不做、先修 r2 重審再施工。W9-21 已更正。#564 draft 只有紅燈測試 b2aaace2 | r2 重審完回報 → 續施工；合併前派獨立審查 |
| 12/06 23:25 | S9 規劃 r3（2e0f58dd；r2 重審 P0 0／P1 8／P2 21 全併入）停等 `/tdd-implement`。主 session 代跑 develop 資料題：(a) late=false **1**／late=true 0、(b) 0、(c) 1。(a) 該筆＝10/28 首購（早於 #548），本人 changed_at＝written_at＝交易內 now() 10:56:01 ≠ paid_at 10:55:57，W8-12 豁免未對上；已發 1 筆 reward、repair 不再碰。要求 S9 循環 A 前以 DB 測試證明現行碼首購 3a-bis／0d 即時路徑 changed_at＝paid_at，否則停工。正式站資料題晉升後跑 | 業主裁 S9 兩點（推薦王 credit 副作用、告警前綴） |
| 12/06 23:41 | #565（dompurify 3.4.17→3.5.1，只動 package-lock，posthog-js 範圍內；audit high 消除、bundle 不變）CI 綠 → 合併 **3a6e0d8**。#563 head 0ae9815 CI 綠，維持 draft 至晉升後 | 晉升 PR 準備 |
| 12/07 00:37 | S9 完成 **#564**（head 3c81e9b4，CI 全綠 719 passed）：migration `20261209000001`——`apply_referral_side_effects` 於 3b 後、3c 前過 `referral_event_gate`（事件時點＝付款時點），被擋只跳三代、寫【獎金未發・請開 Claude 判定】，閘門擲錯 fail-closed；`repair_orphaned_payments` 缺碼寫【推薦碼未建立・請開 Claude 補建】。紅綠：A 紅 b04afabf／4befde1d → 綠 12ed7135；B 紅 f03ae089 → 綠 7078827e；B2／B3 綠。偏離：heal-lock-split fixture 校正（業主於 S9 核准）。派獨立審查（W9-6）。派工範本 `-f body=@` 改 `-F`（S9 指出） | 審查結果；不趕本次晉升 |
| 12/07 02:09 | S9 W9-24 修正（紅 27cbe2bc → 綠 9d588651，api-tests 721 passed）：P1-1 於 migration 加第 4 段重定義 `process_successful_payment`（基準 `20261117000001`，AuthDay 有、AuthTime 空時 `v_paid_at := greatest(當日 00:00, 建單時點)`；效期錨點不變）；P2-1 double-checked 鎖；P2-2 coalesce；README 寫 mismatch 已知限制。請原審查員複核（動核心付款函式） | 複核結果；不趕本次晉升 |
| 12/07 02:24 | S9 W9-25 nit (a) 完成：#564 head 4ff8f232 CI 綠，只改測試 fixture（推薦人時點固定為 least(台北今日 00:00 與現在中點, now()−2 分)，不再依賴執行時段）；維持 ready，晉升後合 | 晉升後通知 S9（#564）、S10（#563）rebase 合併 |
| 12/07 19:22 | 第 8 波主 session 回報上線後現場（12/06 05:09～12/07 06:00 UTC）：Edge 零 4xx／5xx、postgres ERROR 0、新增／未處理告警 0、排程 30 輪全成功、正控 success——無擋晉升異常；#551（R8）、#566（第 8 波收尾）合進 develop（461d73a），第 8 波結案 | — |
| 12/08 11:17 | 主 session 正式站重跑 W8-17（業主核准）：(a) late 0／付款交易內寫入 1（同 12/03 那筆）、(c) 0；正式站 migrations ≥20261201 無（4a 預期）。develop deploy run 47810225451 attempt 1 因 CLI 下載 HTTP 403 失敗（#567，暫時性）→ 重跑一次成功：108 支、Edge v953→v954→v955；#567 關 | 開晉升 |
| 12/08 11:25 | **開晉升 PR #568**（develop→main，已訂閱）：#548＋#553、#554、#555、#557、#558、#559、#560、#561、#562、#565（＋文件 #551、#566）。**develop 凍結**；#563、#564 晉升後合 | journey-full 綠 → merge commit → 4a → 業主核准 production → /health sha＋edgeVersion |
| 12/08 12:05 | #568 CI 全綠（journey-full success、ci-ok success）；合併前正式站 Edge＝v250 → 以 merge commit 合併 **9569f5f**。**4a 通過**：正式站 schema_migrations 已有 `20261201000001`／`20261206000001`／`20261207000001`／`20261208000001`。合併後 Edge 仍 v250（核准前未換版）。deploy run 47981587141 等 `production` 核准（顯示 head＝develop tip 461d73a，屬預期） | 業主核准 → `/health` sha＋edgeVersion → 合 #563、#564 → 上線後現場 → R9 |
| 12/08 23:50 | **業主核准 production → 第 9 波上線**：deploy run 47981587141 成功——migration 108 支、Edge v250（核准前不變）→ secrets set v251 → 部署後 **v252**，`/health` sha＝**9569f5f**（第 1 次探測即對上）。develop 解凍；通知 S9（#564）、S10（#563）rebase | 合 #563、#564；上線後 24～48 小時現場（W4-26）→ 開 R9 |
| 12/08 23:55 | #564（S9 推薦獎勵首次發獎閘門，migration `20261209000001`）CI 綠 → 合併 **11925da**（下一次晉升上線）。#563 請 S10 rebase 後合 | develop 部署確認 109 支；上線後現場 12/09 16:07 UTC |
| 12/09 00:08 | #563（S10 vitest 3.2.7→5.1.2，W9-22）rebase 到含 11925da 的 develop、ci-ok 綠、clean → 合併 **be8cf81**（下一次晉升上線）。S10 收工 | develop 部署確認 109 支；上線後現場 |
| 12/09 00:19 | develop 部署：11925da run 48101681811（109 支、Edge v955→v956→v957）、be8cf81 run 48103972115（109 支、v957→v958→部署後），兩次 `/health` sha 比對皆成功、Deploy Smoke 綠 | 上線後現場（等業主在線核准 MCP）→ R9 |
| 12/13 17:50 | **上線後現場（W4-26）**，正式站，上線 12/08 15:49 UTC 起（業主核准 MCP）：Edge 近 24 小時只見 **v252**，124 筆＝200×74（avg 1104 ms／max 2475）、204×23、302×1、304×26，**零 4xx／5xx**；postgres ERROR／FATAL／PANIC 0；system_alerts 上線後新增 0、未處理 0；**付款單新增 6：已付款 5、各建 1 筆訂閱、推薦獎金依推薦鏈發 3／2／3／3／3 筆（缺的 1 代為 no_referrer）**，失敗 1（12/11 12:31，1 分鐘後同人重付成功）；pending 0；會員 62→67；排程 reconcile／prune-rate-limits 各 114 輪、purge／prune-runs／purge-invites 各 5 輪全 succeeded（最長 0.1 s）；GitHub 排程 Deploy Smoke（含正控）7、Reconcile 8、Purge 5、Queue Audit 7、Journey Scheduled 1 全 success。**推薦樹「無法判定」**（`referral_event_gate`，以 completed_at 為事件時點估算）：已付款 51 筆中 3 筆，皆 10/28～11/03 舊單 changed_after、已發獎、非本波引入；上線後 5 筆全可判定。正式站 migration 至 `20261208000001`（#564 的 `20261209000001` 待下次晉升，P1-2 (b) 屆時再跑）。**無異常**。17:57 開 **R9**（`session_01MQovbCf1xVjfq9RV7Vj7gb`，Opus，`docs/wave9-review`） | R9 交件 → 業主裁 → 合 R9 PR、#552，清鷹架 |
| 12/13 18:20 | **R9 交件 #569**：P0 0／P1 0／P2 1（W9-16 已知限制未彙整進 #557 內文／檔頭／README；main 上窗口仍開、正式站 0 筆，#564 晉升即關——主 session 定：不另修，第 10 波第一次晉升必帶 #564）、nit 5；**launch-wave-8/ 已退場**（`git show be8cf81:`）；需業主裁決 0。主 session 依 R9 §5 與 Copilot 審查改本檔 §A、dispatch-prompts 共用開頭（拿掉已刪分支的 fetch）、第 10 波交接 §0／§1；#569 ci-ok 綠 → 合併 **e60bca6** | 合 #552 → 第 9 波結案；launch-wave-9/ 由第 10 波審查 session 依 R9 §6.2 退場 |
| 12/15 11:00 | 業主裁 **W9-27**（開第 10 波）。#552 本波紀錄 PR 轉 ready、ci-ok 綠 → 以 merge commit 合併；主 session 代開第 10 波主 session → **第 9 波結案** | 第 10 波主 session 接手 |

## A. 上游與現況

**要讀的上游檔**

- `git show be8cf81:docs/plans/launch-wave-8/plan.md`（R9 已退場該目錄）：§0 裁決 W8-1～24（仍有效）、§8 進度（S1 部署閘門全鏈實證、兩次晉升 journey-full 紅的現場與判讀）。
- `git show be8cf81:docs/plans/launch-wave-8/review.md`（R8，#551；P0 0／P1 0／P2 7）：§1.3 P2 表、§2 未驗項、§5 待辦、**§6.3 第 9 波候選（完整清單，以它為準）**、§6.2 升級表（`launch-wave-8/` 退場依據，由本波 R9 執行）。
  （R8 §6.3 未收的候選已由 R9 搬進 `launch-wave-9/review.md` §6.3。）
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

## B. 本波工項（交接時的建議；W9-1～6 為準）

| # | 工項 | 來源 | 建議模型／流程 | 備註 |
|---|---|---|---|---|
| S1 | **SQL 自癒寫 `open_failed` 後再收斂**：`complete_paid_pending_order` 的 handler 在 log 之後 `perform resolve_order_open_alerts(p_order_id)`＋DB 測試（與 #544 Edge 端同型修法） | R8 P2-1、**W8-24（業主裁本波修）** | Opus，`/fix-bug` | 小工項；動金流周邊，合併前派獨立審查 |
| S2 | **S4 收尾**：分頁漂移去重與檔頭措辭（P2-2）、首頁首請求帶 count、避免剛好 1000 列下載兩次與重複卡片（P2-3）、提領姓名搜尋改 `profiles!inner` 內連讓 150 上限套在篩選之後（P2-4） | R8 P2-2～4 | Sonnet，`/fix-bug` | **動前端→撞 bundle 預算**，先量 |
| S3 | **測試與部署小修**：Radix Esc 的共用 test helper＋`MemberManagement.test.tsx` 兩案（P2-5）、S6 舊註解；deploy 煙霧測試改比 `edgeVersion` 前後（P2-7／W8-9 P2-6）；PayUni 403 時印出 runner 對外 IP 與時間（供向 PayUni 查證） | R8 P2-5、P2-7、第 8 波 §8 | Sonnet | 改 workflow 跑 check-workflows |
| S4 | **自癒閘門看 `referred_by_written_at`＋批次 heal 同交易內 `set_config` 付款時點沿用**（動錢路徑） | W8-16、R8 §6.3（W8-19 U4） | Opus，三段式 | 先查 U4 是否真會發生（讀碼＋DB 測試），再定修法 |
| — | **晉升**：S5（#548，已在 develop）必上；本波其他工項有完成才上 | W8-11、W8-17 | — | 晉升前 W8-17 資料題；PayUni sandbox 403 時照 W8-21 的先例（等數小時、經業主授權再重跑） |
| R9 | 第 9 波審查；兼做 `launch-wave-8/` 退場（依 R8 §6.2）；審 S5 | `session_01MQovbCf1xVjfq9RV7Vj7gb` | Opus，審查 session | |

其他候選以 **R8 §6.3** 為準（第 7 波／R7 未收、稽核其餘 P1、vitest／vite 大版本 #467、後台刪帳號 W5-12、unknown 單手動開通 W5-44③ 等）。

## C. 業主待辦（交接時）

| # | 事 | 狀態 |
|---|---|---|
| 1 | 讓 develop 正控有新樣本：在 develop（`https://develop.uknow.pages.dev`）用 PayUni 測試卡完成一筆付款，或接受等 journey／其他測試自然產生 | 可選；不做則 develop `control_failed` 持續開著（fail-safe） |
| 2 | 詢問 PayUni：sandbox 對雲端主機（GitHub runner）偶發 403 是否有 WAF／來源封鎖；Gmail 已有第 8 波擬的草稿（第 3 點），可改寫後寄出 | 可選 |
| 3 | 本波晉升時核准 `production` | 等晉升 |
| 4 | 承接：320px 推薦樹三分頁、摺疊機實測、PostHog、`tel-national` 真機 | 待回報。~~第一筆真付款發票~~：**已完成**（業主 12/06 經 session_01MQovbAmFwuW2e99tUQL3rz 轉述：PayUni 正式商店電子發票已開通，真付款持續開立發票一段時間）。~~後台提領頁「符合的會員過多」文案目視（#547）~~：#553 拿掉 422，該文案不再出現，免驗 |

## D. 業主溝通與執行慣例（第 5～8 波累積）

- 每個決策用互動選項（題目、選項、說明、建議），回覆用繁體中文；開工前先推薦模型與分工。**雲端 worker 常重啟**：跳出的選項視窗或 MCP 核准視窗會被關掉——重啟後改用文字列「1A／1B」選項請業主回覆；要業主核准的 MCP 查詢等業主在場再跑。
- 對業主**不用「下線／上線」**指推薦關係（W5-53）：一律「推薦人／您推薦的會員／一代二代三代」。
- 業主常用手機操作：步驟以手機瀏覽器可完成為準；密鑰原值永遠不貼進對話。業主說「需要我做的事請給詳細操作說明，能做就你盡量做」（12/01）。
- 獨立審查員開成雲端 session（`create_session`），不要用背景 subagent。金流相鄰的 PR 合併前一律派。
- 晉升 PR 開著時不合任何 PR 進 develop；晉升卡在外部（PayUni）時要考慮這段凍結的成本（第 8 波凍結 5 天）。
- 推送守衛會在本地落後 develop 時攔下**任何** Bash 指令並自動 rebase：先 `git push --force-with-lease` 再重跑原指令。主 session 的紀錄分支連續 push 會讓舊 head 的 ci-ok 因 cancelled 而紅——屬預期。
- `workflow_run` 觸發的 deploy run 顯示的 head sha 是 develop tip，不是 main merge commit；核准前用 tree hash 比對（第 8 波 `dccba38`／`32f835e` 同 tree `2822602`）。
- 外部 API 的回應形狀以官方文件與真實回應為準（W7-16）；PayUni 的業務錯誤會帶碼（如 `UPP02085`），只有「403 Forbidden」一行的是閘道層擋下。

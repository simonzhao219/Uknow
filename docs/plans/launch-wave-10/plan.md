# 第 10 波：#564／#563 晉升＋推薦王續約閘門＋R9 小修

<!-- plans-keep: 跨 session 鷹架（第 10 波主／執行／審查 session 的共同事實來源）；本檔與裁決表收尾後保留、路徑不變（業主 2026-12-24，見 docs/README.md〈慣例〉「波次裁決表不刪」）；第 10 波審查 session 結案後，值得長留的升級進規格書／friction-log，裁決表以外的章節與同目錄其他檔才可刪 -->

寫給**本波任何新開的 session**：開局只有 repo 和這份檔，沒有對話記憶。三種 session 的分工與凍結規則見 `docs/README.md`〈慣例〉；
派工 prompt 在同目錄的 `dispatch-prompts.md`。主 session 是 `session_01MQovbDenLvXC7GWTVtbkY8`，分支 `claude/uknow-wave-10-lead`。
行號一律現算。第 9 波主 session 寫的交接原文：`git show d7a66f07:docs/plans/launch-wave-10/plan.md`（下方 §A 起保留原文）。
`launch-wave-9/` 由本波審查 session（R10）依 R9 §6.2 退場；退場後用退場前的 commit 讀（hash 記在該審查 PR）。

## 0. 目標與裁決

**目標**：立刻晉升 develop 上的 #564、#563（關掉 main 上的 W9-16 窗口）；晉升凍結期間先做 S1 規劃與 S2 施工，晉升後再合；有完成的帶進下一次晉升。

**裁決（AskUserQuestion，業主 2026-12-15 提問、12-19 作答）**

| # | 題 | 裁決 |
|---|---|---|
| W10-1 | 本波範圍 | **晉升（#564／#563 必帶）＋S1 推薦王續約領獎閘門（W9-24 P2-3，動錢，三段式）＋S2 R9 三項 nit**；S1、S2 有完成才上（被推翻：只晉升＋R9 小修；推薦獎勵全套；再加維護與前端） |
| W10-2 | 晉升時點 | **立刻晉升**，只帶 develop 上已有的（#564、#563、#569、#552 文件）（被推翻：等本波必上做完一次晉升） |
| W10-3 | 凍結期派工 | **凍結期先規劃**：S1 只做 /plan-feature→/review-plan（docs 不合進 develop）；S2 施工、PR 先開，晉升後才合（被推翻：晉升完才派） |

**主 session 定**

| # | 題 | 定案 |
|---|---|---|
| W10-4 | 模型與分工 | S1 Opus（動錢，三段式；/tdd-implement 業主在 S1 session 親打）＋合併前獨立 Opus 審查（雲端 session，W9-6 先例）；S2 Sonnet（/fix-bug）——若需重定義 `complete_paid_pending_order` 等核心付款函式，另派獨立 Opus 審查、晉升後才合（W9-25）；四個 plan-reviewer 照 frontmatter（Sonnet） |
| W10-6 | #571 Copilot 兩點（#564 程式碼） | 主 session 定：不擋晉升。(a) `log_system_alert` 吞 INSERT 例外，降級重試接不到 INSERT 失敗——列候選（全系統告警共用，重試多半同樣失敗）；(b) 暫時性 `gate_error` 消失後 repair 依現況重判會補發，README〈補發漏發獎金〉「自癒也不會補」不符——併入 S1 Q4，README 措辭由 S1 修 |
| W10-7 | S1 規劃 Q1～Q5（AskUserQuestion，業主 2026-12-19） | **Q1 過同一閘門**（事件時點＝本次領取）（被推翻：不修記已知限制）；**Q2 續約照完成、只擋錢**（被推翻：整筆領取失敗）；**Q4 維持自動補發、手冊寫核銷**（被推翻：被擋只准人工補）；**Q5 續約另用「確認中」**（被推翻：兩路一起改；沿用「審核中」）；Q3 待 plan §2.5 資料（為 0 免裁）。業主 12:35 另於 S1 session 親打 `/tdd-implement` 並人審通過 |
| W10-8 | #573 獨立審查（P0 0／P1 0／P2 2／nit 3） | 主 session 定：P2-1 降級精簡版告警無測試（付款路徑同缺）列候選；**P2-2 自癒補發後收斂同 claim 的 reward_gated 告警——改變 Q4「人工核銷」字面，待業主裁**、本 PR 不做；nit §8.3 用詞本 PR 改（不複審），其餘接受 |
| W10-9 | #573 複核（無新 P0／P1／P2；原 P2-1 關閉）＋新 P2-3 | 主 session 定：#573 可合併（晉升部署完成後）。**付款路徑告警收尾**併成一個候選工項（動 `apply_referral_side_effects`，晉升後才合）：W10-6(a) 退路改直接 insert、P2-3 付款告警「系統不自動補發」與 W10-6(b) 不符、nit gate_error 時「後台判無法判定」不一定成立；是否本波做待業主裁 |
| W10-10 | 付款路徑告警收尾、W10-8 P2-2（AskUserQuestion，業主 2026-12-19） | **本波做**：S3（Opus，/fix-bug＋獨立審查）——付款路徑 `log_referral_reward_gated` 與精簡版退路改直接 insert（W10-6(a)）、告警句改成「推薦資料修好後自癒可能自動補發，告警仍須人工核銷」（P2-3）、gate_error 時「後台判無法判定」措辭（nit）；下一次晉升帶上（被推翻：留下一波）。**W10-8 P2-2 維持人工核銷**（被推翻：補發成功自動標掉） |
| W10-11 | 第二次晉升時點（AskUserQuestion，業主 2026-12-19） | **先看現場再晉升**：第一次晉升滿 24 小時（12/20 16:05 台北）量上線後現場，無異常再開晉升 PR（#572、#573、#574、#575）（被推翻：現在就晉升） |
| W10-12 | #577 Copilot：`claim_referral_king_reward` 三處 `when others` 不接 57014 | 主 session 定：**不擋晉升**——逾時時整筆領取交易回滾（續約／credit／獎金都不寫、會員可重試），不會錯發或半寫，與付款路徑同型。列第 11 波候選：盤點金流路徑 `when others` 是否接 57014（先例 `20261208000001`）＋注入測試 |
| W10-13 | 第 10 波收尾與第 11 波銜接（AskUserQuestion，業主 2026-12-22） | **照流程收尾再開**：主 session 寫第 11 波交接（`launch-wave-11/plan.md`）；12/23 02:20 台北量第二次晉升 24 小時現場 → 開 R10（Opus，兼 `launch-wave-9/` 退場）→ R10 交件後合 #570 結案 → 代開第 11 波主 session（被推翻：現在就開第 11 波） |
| W10-14 | 第 11 波何時開（業主 2026-12-22 親口：「如果已經可以結案並且開始十一波的話，那就由你負責開十一波吧，然後就可以直接繼續執行了」） | **現在代開第 11 波主 session**（推翻 W10-13 的「收尾再開」順序）。本 session 仍負責第 10 波收尾：12/23 02:20 第二次晉升 24 小時現場、開 R10、合 #570；R10 發現若需修，交第 11 波主 session 排程 |
| W10-15 | R10 P2-1：業主裁「不補」並核銷後，自癒仍可能發三代（業主 2026-12-23 對話中就 1A／1B 答「上你的建議」，建議項＝1A） | **1A 系統記住「不補」**：核銷時記下裁決，自癒只跳過該事件的三代獎金寫入，推薦碼／推薦連結／任務計數／推薦王照常補；`repair_orphaned_payments` 不可整筆排除，`repair_orphaned_claim_rewards` 可直接排除（被推翻：1B 只改手冊）。轉第 11 波，Opus＋獨立審查 |
| W10-5 | 晉升 4a（12/19） | 正式站 `schema_migrations` ≥20261201 有 `…01000001`、`…06000001`、`…07000001`、`…08000001`，**缺 `20261209000001`**（#564，預期由整合在 merge 後套用）；正式站 Edge `api` v252。develop 部署實證：run 48101681811（11925da）「已套用全部 109 支」；最新 run 49452075158（d7a66f0）success |

## 1. 時程

| 時點 | 事 |
|---|---|
| 12/19 | 本檔擴寫、落 `dispatch-prompts.md`；開晉升 PR（develop 凍結）；開 S1（規劃）、S2 |
| 晉升 PR journey-full 綠 | merge commit → 4a 核對 migration 已套用 → **業主核准 `production`** → `/health` sha／edgeVersion 對上 → develop 解凍 |
| 晉升後 24～48 小時 | 上線後現場（`docs/README.md`〈慣例〉：Edge、Postgres、告警、訂單／訂閱、排程），本次晉升也要做，不等下一次 |
| 晉升後 | 主 session 代跑 #564 P1-2 (b) 資料題（近 30 天付款照現況重判會被擋的筆數）；確認 W9-16 窗口關閉；觀察【獎金未發・請開 Claude 判定】、【推薦碼未建立・請開 Claude 補建】告警；合 S2 |
| S1 規劃審完 | 業主人審 → 在 S1 session 親打 `/tdd-implement` → 獨立審查 → 合併 → 下一次晉升 |
| 下一次晉升後 24～48 小時 | 同樣做上線後現場 → 開 R10（兼 launch-wave-9/ 退場） |

## 2. 工作分解

在途上限：程式碼工項同時最多 3 個；調查／規劃期不佔名額。派工 prompt 在 `dispatch-prompts.md`。

| ID | 流程／分支 | 模型 | 撞檔 |
|---|---|---|---|
| 晉升 | 晉升 PR develop→main | 主 session | — |
| S1 推薦王續約領獎閘門（W9-24 P2-3） | 三段式，`feature/referral-king-claim-gate` | Opus＋獨立審查 | `claim_referral_king_reward` 新 migration、`referral_event_gate`、規格書 §8.3／§9、Deno DB 測試 |
| S2 R9 nit | `/fix-bug`，`fix/alert-sqlstate-and-reconcile-nits` | Sonnet | `classify_alert_sqlstate`（新 migration）、`reconcile_exception` 收斂（`20261208000001` 系列與 `index.ts` 對帳段，現算）、`supabase/functions/api/paging.ts` 註解、`supabase/README.md`〈已付款未開通〉第 2 步 |
| R10 | 審查 session | Opus | 下一次晉升後開；兼 `launch-wave-9/` 退場（R9 §6.2） |

S1、S2 都會新增 migration：後合的那支 rebase 後必跑 `python3 scripts/check-migration-versions.py`。

## 4. 晉升清單（主 session）

沿用第 9 波 §4：4a 人工核對（W6-38）；正式站 Edge 版本**不得**在核准前改變（`/health` edgeVersion 與 MCP `list_edge_functions` 核對，核准前 v252）。
PayUni sandbox 403 擋 journey-full 時照 W8-21 先例（隔約 90 分鐘、經業主授權再重跑一次）。本次另加：晉升後 #564 P1-2 (b) 資料題、W9-16 窗口關閉確認。

## 5. 第 10 波其餘候選（本波不做，留第 11 波）

§A-1 與 R9 §6.3 扣掉本波收的（W9-24 P2-3＝S1；R9 三項 nit＝S2；#564 晉升＝本波晉升）。

## 7. 執行 session 名冊（主 session 維護）

| ID | session | 模型 | 分支 | PR | 狀態 |
|---|---|---|---|---|---|
| 晉升 | 主 session | — | develop→main | #571 ✅ d839ad9 | 正式站部署完成（Edge v252→v254，線上 sha d839ad9） |
| 第二次晉升 | 主 session | — | develop→main | #577 ✅ adb9900 | 正式站部署完成（Edge v256） |
| R10 | `session_01MQovbE7uVgerGXRF3qMNSR` | Opus | `docs/wave10-review` | #581 | P0 0／P1 0／P2 2／nit 6 |
| S1 | `session_01MQovbC14gpXy5QFQZQqZec` | Opus | `feature/referral-king-claim-gate` | #573（紅 6d551db4／綠 292eff57，migration `20261211000001`） | ✅ 1a5c806 | 收工（下一次晉升上正式站） |
| S3 | `session_01MQovbActRP5tiBYWEqKY5A` | Opus | `fix/payment-gated-alert-fallback` | #574（紅 75146cae／綠 c3799f13，migration `20261212000001`） | ✅ 6b2a534 | 收工（下一次晉升上正式站） |
| S3 審 | `session_01MQovbCbshfwBS2eTHYNFmm` | Opus | — | 審 #574 | 收工（P0 0／P1 0／P2 0／nit 2） |
| S1 審 | `session_01MQovbEok8qVfFVpqaLAyNN` | Opus | — | 審 #573 | 收工（複核可合併，[留言](https://github.com/simonzhao219/Uknow/pull/573#issuecomment-7861549863)） |
| S2 | `session_01MQovbCcqEw9cpqnCMN68W2` | Sonnet | `fix/alert-sqlstate-and-reconcile-nits` | #572（紅 a031794／綠 9d6a4c9；Copilot 補 notify 失敗分支 紅 ff7e9ad／綠 0af97d0） | ✅ afcc114 | 收工 |

## 8. 進度與異動紀錄（主 session 每次被事件喚醒記一列；hash 以 PR 內文為準）

| 時間（台北） | 事件 | 下一步 |
|---|---|---|
| 12/15 | 主 session 開局：讀交接、第 9 波 plan／R9、〈慣例〉；#564（11925da）、#563（be8cf81）已在 develop；main 9569f5f。向業主提 W10-1～3 | 等業主作答 |
| 12/19 | 業主裁 **W10-1～3**；主 session 定 W10-4、5（#552 已合 d7a66f0）。本檔擴寫、落 `dispatch-prompts.md` | 開晉升 PR、S1、S2 |
| 12/19 09:53 | 本波紀錄 **#570**（draft）；晉升 **#571** 開出（develop 凍結）；開 S1（Opus）、S2（Sonnet），tag `uknow-wave-10` | 等 #571 journey-full；等 S1 規劃審完、S2 回報 |
| 12/19 10:01 | S2 交 **#572**（draft）：migration `20261210000001` 只重定義 `classify_alert_sqlstate`、`resolve_order_open_alerts`（不動核心付款函式，不另派審查）；Edge 對帳段 expired 寫入後／resolveFn FAILED 後補收斂。待主 session 代跑 statement_timeout 查詢 | 業主在場時代跑 |
| 12/19 10:03 | S1 規劃＋審查完成（r1 P0 0／P1 7／P2 15，已修進 r2）：claim 發三代前呼叫 `referral_event_gate(claimer, now(), …)`，被擋續約照延展、只擋錢＋error 告警；同類掃描無其他未過閘門的發錢路徑。待業主裁 Q1～Q5、代跑 plan §2.5 五題 | 業主裁 |
| 12/19 10:20 | **#571** journey-full、ci-ok 綠。Copilot 兩點主 session 定 **W10-6**（不擋）→ 以 merge commit 合併 **d839ad9**（develop 仍凍結到正式站部署完）。#570 Copilot 三點（fetch 順序、S1 事件時點＝`claimed_at`、本次晉升也做上線後現場）照改 | 4a 核對 migration → 業主核准 `production` |
| 12/19 13:05 | 業主裁 **W10-7**。主 session 代跑 statement_timeout（正式站＝develop：service_role 無設定、authenticator 8s／lock 8s、authenticated 8s、anon 3s、postgres 直連 2min）回 S2。4a：正式站已套用 `20261209000001`、Edge v252 未變；production 部署等核准 2h40m。S1 交 **#573**；開 S1 獨立審查（Opus）。S1 plan §2.5 五題代跑因工具核准逾時未跑 | 業主核准 `production`；業主在場時代跑 §2.5 |
| 12/19 13:14 | #573 獨立審查可合併（[留言](https://github.com/simonzhao219/Uknow/pull/573#issuecomment-7861413985)）→ 主 session 定 **W10-8** | 晉升部署核准後合 #572、#573 |
| 12/19 13:16 | S1 依 Copilot 改 #573 告警（任務續約與精簡版退路改直接 insert `system_alerts`、告警句配 Q4；紅 c4d68330／綠 03202320）→ 派審查員複核差異。付款路徑同型（`apply_referral_side_effects` 退路經 `log_system_alert` 不觸發）併入 W10-6(a) 候選 | 等複核；等業主核准 `production` |
| 12/19 13:22 | S2 補 README timeout（8s，標推論；head f43b0219）。主 session 審 #572：收斂與註解 OK；**P2** `classify_alert_sqlstate` 57014 句共用於 `log_referral_reward_failure`，「下一輪自動重試」在人工補發路徑不成立 → 退 S2 改中性句、行動句留在會重試的呼叫端 | 等 S2；等業主核准 `production` |
| 12/19 13:25 | #573 複核可合併（head 3fbec6fc api-tests 綠）→ 主 session 定 **W10-9** | 晉升部署核准後合 #573；問業主付款路徑告警收尾是否本波做 |
| 12/19 13:36 | S2 修完 P2（e2434512）、S1 改 §8.3 用詞（3fbec6fc），兩支都 CI 綠、ready | 業主核准 `production` → develop 解凍 → 合 #572、#573 |
| 12/19 16:05 | 業主核准 `production`：deploy run 50431154380 success，Edge v252→v253（secrets）→**v254**，探測「線上函式已是 d839ad9」→ **晉升完成、develop 解凍**；W9-16 窗口隨 #564 上 main 關閉 | — |
| 12/19 晉升後 | 合 **#572**（afcc114）。正式站資料題：#564 P1-2 (b) 近 30 天已完成付款 23 筆照現況重判全 ok（0 筆會被擋）；`reward_gated` 告警 0、近一日【推薦碼未建立】0。S1 §2.5：(a) 未領 1＝no_referrer、(b) 已領 0 → **Q3 免裁**、(c) mismatch 4／有推薦碼 0／有被推薦會員 0 | S1 rebase #573 → 合；24～48 小時後量上線後現場；業主裁付款告警收尾（W10-9） |
| 12/19 16:58 | S1 rebase #573（e002c8f5，紅 0e8b4ace／綠 79548139；Copilot 組 3d72b909／a46a9326；migration 111 支依序）CI 綠 → 合併 **1a5c806**。本波 S1、S2 全數進 develop | 業主裁 W10-9；24～48 小時後上線後現場；下一次晉升帶 #572、#573 |
| 12/19 17:05 | 業主裁 **W10-10**：付款告警收尾本波做、P2-2 維持人工核銷 → 開 S3 | 等 S3 PR → 獨立審查 → 合 → 下一次晉升 |
| 12/19 17:38 | S3 交 **#574**：付款分支與精簡版退路改直接 insert、Q4 結尾與任務續約逐字同、gate_error 措辭兩口徑一起改（偏離，記 PR）；同類掃描只有兩處有退路。派獨立審查 | 等審查 → 合 → 開下一次晉升 |
| 12/19 17:45 | #574 獨立審查可合併（[留言](https://github.com/simonzhao219/Uknow/pull/574#issuecomment-7864806344)）→ 合併 **6b2a534**。nit 1（測試註解參數名）接受；nit 2（README〈補發漏發獎金〉第 2 步未接上「gate_error 顯示缺漏也以告警為準」）主 session 以 ≤10 行文件修補在本 PR 補一行。本波 S1～S3 全數進 develop | 開下一次晉升 PR（#572、#573、#574） |
| 12/19 19:03 | README 一行修補拆成 **#575** 合併（17af5c4）。業主裁 **W10-11**；排 12/20 16:10 台北回查（send_later） | 量現場 → 第二次晉升 |
| 12/20 16:10 | 第一次晉升 24 小時現場（12/19 08:06～12/20 08:06 UTC）：Edge 全 2xx／304、postgres ERROR／FATAL 0、新增／未處理告警 0、`reward_gated` 0、排程 53 輪全成功、無新訂單 → 無異常 | 開第二次晉升 |
| 12/21 | 4a：正式站 ≥20261209 只有 `…09000001`，缺 `…10`、`…11`、`…12`；develop 四次部署皆 success → 開第二次晉升 **#577**（#572～#575），develop 凍結 | journey-full 綠 → 合併 → 業主核准 `production` |
| 12/21 | #577 journey-full、ci-ok 綠（12/20 18:50 UTC）→ 合併 **adb9900**。4a 合併後：正式站已套用 `20261210000001`～`20261212000001`；Edge 仍 v254；deploy run 50865819232 等業主核准 `production` | 業主核准 → 核對 sha／edgeVersion → develop 解凍 |
| 12/22 02:16 | 業主核准 `production`：deploy run 50865819232 success，Edge v254→**v256**，探測「線上函式已是 adb9900」→ **第二次晉升完成、develop 解凍** | 24～48 小時現場 → R10 → 第 11 波交接 |
| 12/22 | 業主裁 **W10-13**。寫第 11 波交接 `launch-wave-11/plan.md`；排 12/23 02:20 台北回查（send_later） | 現場 → R10 |
| 12/22 02:40 | 業主裁 **W10-14** → 代開第 11 波主 session `session_01MQovbEBts3DkFPVKmwS8Pz`（Opus，tag `uknow-wave-11`） | 第 10 波收尾照 W10-13 |
| 12/23 22:10 | **第二次晉升現場**（原定 12/23 02:20，Supabase 核准視窗逾時，延後補量）。24 小時窗口（12/21 18:16～12/22 18:16 UTC）：Edge 200×74／304×28／204×21、零 4xx／5xx、postgres ERROR／FATAL 0。至 12/23 14:00 UTC：Edge 仍零 4xx／5xx、ERROR 0、排程 93 輪全成功、新增／未處理告警 0、`reward_gated` 0、新訂閱 1 | 開 R10 |
| 12/23 22:10 | **觀察項：連續未付成的付款單——已由第 11 波查清，非本波回歸**。12/23 09:21～11:20 UTC 兩個帳號各連建 5 筆 pending。`509a536e`＝同一位會員，改連 Wi-Fi 後 11:22 付成、已開通；`d0db989f`＝業主測試帳號（第 11 波主 session 核對五筆時間並經業主確認）。本 session 獨立核對：`/payuni/prepare` 十次皆 200、這十筆零回呼、12:07～14:07 對帳未判任何一筆已付款、無告警；本波對 `index.ts` 的差異不含建單路徑、無產品前端改動。原因推論為會員當時行動網路連不到統一金流（未證實），可觀測性由第 11 波 S2／S3 處理（W11-10～12） | — |
| 12/23 22:20 | 第 11 波交接檔 `launch-wave-11/plan.md` 自本分支移除：第 11 波主 session 已擴寫並由 #578 維護（§A 起保留交接原文），避免兩支 PR 同檔衝突；原文 `git show 9365e9af:docs/plans/launch-wave-11/plan.md`。開 **R10**（Opus，`docs/wave10-review`） | R10 交件 → 補遺轉第 11 波 → 合 #570 結案 |
| 12/23 22:35 | R10 交 **#581**：P0 0／P1 0／P2 2／nit 6。**P2-1** 業主裁「不補」並核銷後，自癒在推薦資料恢復一致時仍會發三代（R10 本機實測；正式站 0 筆）→ 待業主裁。**P2-2（主 session 缺失）** #577 的 head 17af5c46 在 12/19 20:40 UTC 有一次排程 journey 紅（run 50537119665、#576），晉升前沒看到也沒記；補判讀：2 failed／146 passed，第 5 章登入送出 email 後步驟 2 逾時未出現，第 10 章餘額不符是缺了那筆首購的連帶結果；同 commit 於 12/20 18:50 UTC journey-full 全綠 → 單次環境慢，check-email 為何慢無證據。#576 留言後關閉。本檔 §8 自 12/19 10:01 起誤接在 §D 之後的列搬回 | 業主裁 P2-1 → 轉第 11 波；合 #581、#570 |
| 12/23 22:45 | 合 **#581**（7f5d520，`launch-wave-9/` 退場）。業主裁 **W10-15** → 轉第 11 波。**新閘門上線後第一筆真付款核對**（12/23 19:23 台北，單 `0beb594b`）：閘門 ok、推薦鏈只有第 1 代、已發第 1 代 100 點給該推薦人、無第 2／3 代可發 → 正確 | 合 #570 → **第 10 波結案** |

---

## A. 上游與現況（交接原文）

- 第 9 波 plan：`docs/plans/launch-wave-9/plan.md`（§0 W9-1～26 仍有效，§8 進度含 12/13 上線後現場：無異常）。
- **R9 審查**（#569，`docs/plans/launch-wave-9/review.md`）：P0 0／P1 0／P2 1。**§6.3 第 10 波候選補遺與本檔 §1 合併使用**（R8 §6.3 明細已搬到那裡，launch-wave-8/ 已退場：`git show be8cf81:docs/plans/launch-wave-8/<檔>`）；§6.2 是 launch-wave-9/ 退場依據。
- **main 上 W9-16 窗口仍開**（R9 P2-1：自癒經 3a-bis 補綁預設推薦人後，看不到該推薦人在付款後的換線，最多約 200 點；正式站目前 0 筆）——**#564 晉升才關**，所以 #564 是第 10 波第一次晉升的必帶項；晉升後確認窗口關閉。
- **晉升後待合（第 9 波留下，第 10 波主 session 開局第一件事確認是否已合）**：
  - #564 推薦獎勵首次發獎閘門（migration `20261209000001`，重定義 `process_successful_payment`、`apply_referral_side_effects`、`repair_orphaned_payments`）——獨立審查＋複核通過（W9-24、W9-25）。**合併並晉升後**：正式站跑 #564 審查留言的 P1-2 (b) 資料題（近 30 天付款照現況重判會被擋的筆數），以及觀察【獎金未發・請開 Claude 判定】、【推薦碼未建立・請開 Claude 補建】告警。
  - #563 vitest 3.2.7→5.1.2（#467 critical），覆蓋率棘輪已以新口徑重校（W9-22）。
- 前端預算：總 JS raw 約 1938／1984（餘約 46 kB）、entry raw 852／gzip 267 棘輪（W9-18）。
- develop `control_failed` 仍開（等新商店有已付款樣本，業主待辦）。

## A-1. 第 10 波候選（交接原文）（第 9 波累積）

**推薦獎勵／金流（動錢，三段式或 /fix-bug＋獨立審查）**
- W9-24 P2-3：`claim_referral_king_reward`（任務續約）首次發獎未過 `referrer_mismatch` 閘門。
- W9-25 nit (b)：PayTime＋AuthDay 而無 AuthTime 時改用 PayTime 當事件時點（正式站 0 筆）。
- W9-13／W9-21：U4 清 GUC 防線（業主兩度裁不做；僅在新增寫入點時重提）。
- R8 §6.3 其餘：`repair_orphaned_*` 死條件、Edge 空 userId guard 測試、R6 P2-5／P2-6／P2-10、W6-16 換線事件表、journey f70 缺章（W5-60）。
- 後台刪帳號工具（W5-12）、unknown 單手動開通入口（W5-44③）。

**R9 補遺（細目見 review.md §6.3）**
- `classify_alert_sqlstate` 補 57014 行動句＋查實際 `statement_timeout`；`reconcile_exception` 在同單轉 expired／failed 時也收斂；`paging.ts` 註解用語；#562 PR 內文補寫（可選）。

**維護**
- 稽核其餘 P1（ref P1-5／6／7／8、auth P1-3／5、ops P1-2）。
- R8 nit：`docs/plans/platform-growth-and-trust/dispatch-prompts.md:26` 過時、e2e 設計書優化表措辭、S2 告警標記人工／自動不可分等。
- 前端：S4 焦點還原搬進 useBrowseNav（W6-22）、#525「載入更多」aria-live 與 `LedgerState`／`PagedState` 合併；realtime-js／phoenix 約 55 kB 無法 tree-shake（W9-18 未動）。

## C. 業主待辦（承接）

| # | 事 | 狀態 |
|---|---|---|
| 1 | develop 用 PayUni 測試卡付一筆（讓正控換樣本、`control_failed` 自動收斂） | 可選 |
| 2 | PayUni sandbox 403：下次 journey 遇 403 時 summary 會印 runner IP／時間（#554），再寄 PayUni 查證 | 等真 403 |
| 3 | 320px 推薦樹三分頁、摺疊機實測、PostHog 專案端、`tel-national` 真機 | 待回報 |

## D. 慣例補充（第 9 波學到的）

- 業主可能直接在執行 session 回答互動選項（W9-14、W9-21 Q2）：以業主在該 session 的親口選擇為準，主 session 更正裁決表並註明來源。
- 晉升前空檔可開「有完成才上」的工項（W9-17、W9-20）；動核心付款函式的 PR 一律晉升後才合（W9-25）。
- 前端瘦身：lazy 化只降 entry、不降總 raw；真正減總量要換套件用法（LazyMotion，W9-18）。

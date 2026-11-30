# 第 7 波：結帳頁迴圈＋PayUni 查詢正控與改判＋金流收尾

<!-- plans-keep: 跨 session 鷹架（第 7 波主／執行／審查 session 的共同事實來源）；退場條件＝第 7 波審查 session 結案後，值得長留的升級進規格書／friction-log，其餘隨 commit 刪除 -->

寫給**本波任何新開的 session**：開局只有 repo 和這份檔，沒有對話記憶。三種 session 的分工與凍結規則見 `docs/README.md`〈慣例〉；
派工 prompt 在同目錄的 `dispatch-prompts.md`。主 session 是 `session_01MQovbAnpCoXEVXZWSckKyc`，分支 `claude/uknow-wave-7-lead`。
行號一律現算。第 6 波主 session 寫的交接原文：`git show 3e76edd:docs/plans/launch-wave-7/plan.md`。

## 0. 上游與裁決

**上游**

- `git show b7e5e85:docs/plans/launch-wave-6/plan.md`（R7 #540 已退場）：§0 裁決 W6-1～38（仍有效）、§4 晉升清單（4a 人工核對保留＝W6-38）、§5 第 7 波候選（含〈承接第 5 波〉）、§8 進度。
- `git show b7e5e85:docs/plans/launch-wave-6/review.md`（R6，P0 0／P1 1／P2 12）：§1.2 P1-1、§1.3 P2 表、§3 `QUERY03001` 判讀與工項、§5 待辦、§6.2 升級表（`launch-wave-6/` 退場依據，由本波 R7 執行）。
- `docs/plans/friction-log.md` 的「2026-11-17｜第 6 波審查」節。
- 第 5 波原文：`git show 252ebc6:docs/plans/launch-wave-5/{plan,review}.md`；第 4 波稽核：`git show 3a7f506:docs/plans/launch-wave-4/audit-*.md`。

**開局現況**（11/24 台北）

- main＝`653e31e`（第 6 波晉升 #527）；develop＝`3e76edd`（含 #528 R6、#529 第 6 波收工紀錄與本檔交接）。開著的 PR：無。open issue：#467、#395、#384、#383。
- **正式站查詢路徑從未有過一次成功樣本**（R6 §3.3 Q1＝0）。
- **`QUERY03001` 過期單結案**（第 6 波主 session 收尾後查得，業主 11/24 轉述）：共 5 張——`202611121258381GSCF7`、`20261112224703BRI1XE`、
  `20261113121138HSZTIE`、`20261114175042776H9S`、`MS0K73`（單號尾碼）。業主已在 **PayUni 正式後台確認 5 張皆查無紀錄**，Supabase `payuni_response` 皆為空；
  其中 3 張（`BRI1XE`、`HSZTIE`、`MS0K73`）是會員放棄後**數分鐘內重下單付款成功**。6 筆相關告警已於 2026-11-24 標處理，**正式站目前無未處理告警**。
  → 這是 S2「`QUERY03001`＝PayUni 端沒有這張單＝棄付」的現場佐證：5/5 張在 PayUni 後台都不存在、0 張有付款通知，與官方碼義（R6 §3.1）一致。
  它**不取代**正控：佐證的是「棄單會回 03001」，沒證明「已付款的單一定查得到」（R6 §3.1 剩下的風險）。
- PayUni sandbox `sandbox-api.payuni.com.tw/api/upp` 偶發 403（11/09、11/11、11/14），deploy-smoke 每次推 LINE [P1]，下一輪自癒（R6 P2-12）。
- 前端首屏預算：entry gzip 316.2／316.5 kB（W6-25 業主授權後的上限），**再動 entry 的 PR 幾乎必撞**。

**目標**：S1、S2、S4 三項全部合進 develop 就晉升（不設截止，W7-4）。S3、S5、S6 有完成才上，沒完成順延第 8 波。

**裁決（AskUserQuestion，業主 2026-11-24）**

| # | 題 | 裁決 |
|---|---|---|
| W7-1 | 本波範圍 | **S1、S2、S4 必上**；S3、S6 有完成才上；S5 只做 R6 P2-4（換線實際寫入時點，會誤導補發）、有完成才上，S5 其餘留候選（被推翻：S1～S4 必上；只 S1、S2 必上；S1～S6 全必上） |
| W7-2 | S2 正控與改判怎麼接 | **一支 PR、程式內自動把關**：`QUERY03001` 改判以「最近一次正控成功、且在 36 小時內」為前提；正控失敗或尚無樣本時，自動維持現行 error 告警路徑。一次晉升即完成，W6-36 的「正控先、改判後」由程式保證（被推翻：兩支 PR，本波只上正控、改判延第 8 波） |
| W7-3 | 首批派工 | **S1＋S2 施工（`/fix-bug`）、S4＋S3 規劃（三段式）**；S6 等首批有一支合併後開；S5 見 W7-5（被推翻：只開 S1＋S2；範圍內全部同時開） |
| W7-4 | 晉升時點 | **不設截止，必上（S1、S2、S4）全合就晉升**（被推翻：12/06 22:00 收件；11/29 收件） |

**主 session 定的**

| # | 題 | 定案 |
|---|---|---|
| W7-5 | S5 何時開 | **S4 合併後開**：S5 的 P2-4 要動 `process_successful_payment`／0d 寫 `changed_at` 的路徑與推薦樹閘門 migration，S4 也動 `apply_referral_side_effects` 同區函式，並行會互相 rebase migration 基準 |
| W7-6 | S1 合併前審查 | **派獨立 Opus 審查員**（R6 §4.1：P1-1、P2-2 都落在沒派獨立審查的 #522，金流相鄰的結帳頁前端也要派） |
| W7-8 | 業主 11/24 提報 P0 疑慮：會員 47 人、試營運時超過 50 人出過「查不到」 | **結案，不加工項**（業主 2026-11-24 互動選項）。主 session 排查：舊事故是 `/auth/check-email` 只看 GoTrue 第一頁 50 位（friction-log 2026-10-25，已由 `find_auth_user_by_email` 修好，正式站函式在、有 50 位壓力測試釘住），後端已無 GoTrue 名單呼叫；後台會員／提領／證件列表皆伺服器端分頁＋搜尋＋全站統計；heal 一輪 50 張是訂單、處理完離開清單；推薦網絡分批 150 位。會到頂的是 PostgREST 1000 列：首頁 `public_listings` 全撈（16/1000）、後台提領姓名搜尋 `profiles ilike` 無上限 → 併 ref P1-3 列第 8 波候選（被推翻：本波加小工項；加 GoTrue 手寫呼叫機械守門） |
| W7-9 | S4 規劃 Q1、Q2、Q5～Q7 | **全照 S4 預設**：Q1＝A（`repair_orphaned_*` 以 null 呼叫擲 U6R02，單人路徑不動）；Q2＝3d 失敗也推 LINE；Q5＝本 PR 順修後台「批次自癒期間…」半句；Q6＝文案照規劃；Q7＝同單之後成功開通自動標處理（被推翻：Q1 改 B 拆 list＋單筆＋Edge 迴圈；Q2 只推 3b）（業主 2026-11-24） |
| W7-10 | S4 Q3：3a-bis（首購套用預設推薦人）失敗只 warning | **一起升 error**（範圍外追加，PR 內文寫明）（被推翻：列第 8 波）（業主 2026-11-24） |
| W7-11 | S3 規劃 Q1、Q2 | **詳情頁照片不加高度上限**（以 841×701 探針斷言名稱首屏可見）；**摺疊展開首頁維持 2 欄**；≥768 觸控大螢幕無 BottomNav 接受為既有行為（被推翻：照片加上限；改 3 欄）（業主 2026-11-24） |
| W7-12 | 前端總 JS raw 只剩約 11 bytes 餘裕（#531 刪死碼後 1983.04／1983 kB） | **撞到時逐支授權**：PR 附實測、增量在 lazy chunk、entry 不變，主 session 審過再請業主核准（比照 W6-25／32）（被推翻：預先放寬 +10 kB）（業主 2026-11-24） |
| W7-13 | #531 獨立審查（P0 0、P1 1、P2 3） | **本 PR 修**：P1-1′ 掛載的 API 分支（無 localStorage pendingUser）導 `/dashboard` 前也寫 context＋經守衛的紅綠測試，輪詢與 CompleteProfile 分支補測試；P2-a 丟棄過期的 validate 回應；P2-c 規格書 §6.2 措辭；P2-b 紅燈期望值寫錯只在 PR 內文註明 |
| W7-14 | #532 獨立審查（P0 0、P1 0、P2 3＋nit） | **本 PR 修**：P2-1 正控挑單加「付款完成至少 1 小時」下限；P2-2 記樣本付款時間、超過 14 天寫 warning（不推 LINE、不影響 fresh），直接改未合併的 `20261124000001`；P2-3 deploy-smoke 改成「非 sandbox 一律算正式端點」（防 fail-open）；README 告警字串對齊 |
| W7-15 | #531 修 P1 後總 JS raw 1983.17／1983 kB（entry gzip 316.3／316.5，增量在 PaymentCheckout lazy chunk） | **追認總量上限 +1 kB（1983→1984）**，PR 附實測（被推翻：再找死碼瘦身）（業主 2026-11-25） |
| W7-16 | develop 正控每小時 `no_matching_trade`（樣本為真 sandbox 已付款單） | **S2 開後續 `/fix-bug`，晉升前必修**：先取證 PayUni 單筆查詢解密後的真實形狀（疑為 `Result[0][…]` 平鋪鍵，`URLSearchParams` 解析後兩條路都對不到），再修共用解析；既有 `queryPayUniTradeStatus` 同一解析，「已付款但 notify 遺失」的單靠查詢收斂不了（fail-safe 轉 `missing_field` error，非靜默）。正式站目前無 pending 單、晉升前不受影響 |
| W7-17 | #534 獨立審查（P0 0、P1 1 條件式、P2 4） | **本 PR 修**：P1 同一單號回多列時，有任一列 TradeStatus=1 才取，狀態衝突回 unknown（不下結論；否則已付款單可能被標 failed）；P2-2 查詢路徑缺 TradeAmt 不開通；P2-3 reason 只輸出合格鍵名；P2-4 拒絕前導 0 索引；P2-5 補測試；PR 內文逐字引用官方欄名 |
| W7-18 | S4：`open_failed` 告警只在 heal 本輪開通成功時自動標處理；改由 notify 完成時會一直掛著 | **接受**，列第 8 波候選（要改 `process_successful_payment`，本波不碰）；README〈已付款未開通〉第 1 步兜底 |
| W7-19 | #536 獨立審查（P0 0、P1 0、P2 5） | **本 PR 修** P2-1～3（README 補救手冊三處：補計任務綁 `if found` 防重複計數、補綁預設推薦人防查無寫髒列、補寫推薦連結前先查舊邊）＋P2-4 補分類直呼測試；P2-5（去重 exists 掃整個 source）接受、列第 8 波 |
| W7-20 | #535 偏離：768–1023px 詳情頁標題 3xl→2xl（雙欄後標題欄約 356px，10 全形字會換行） | **接受**（業主 2026-11-25 實機看完：「OK」） |
| W7-21 | 晉升時點 | **等 #535 合併後一起晉升**（被推翻：現在晉升、#535 留第 8 波）（業主 2026-11-25） |
| W7-22 | R7 審查 session 何時開 | **現在就開**（上線約 50 小時，已過 W6-35 的 48 小時門檻）；先合 #530 再開；R7 一併查「production 核准是否擋得住 Edge 上線」（被推翻：再等幾天累積樣本）（業主 2026-11-29） |
| W7-23 | 第 8 波何時展開 | **等 R7 交件、業主裁決 R7 題目後**，主 session 寫第 8 波交接檔、業主開新主 session（被推翻：現在就並行開）（業主 2026-11-29） |
| W7-24 | R7 P1-1：Supabase GitHub 整合在 workflow 之外部署 Edge，production 核准擋不住 | **1A：拿掉 `supabase/config.toml` 的 `[functions.api]`**，整合只套 migration、Edge 只由核准後的 workflow 部署；先在 develop 驗一輪；同一支 PR 改掉 CLAUDE.md／〈慣例〉／規則 14／README「核准前不會動到線上」敘述；**排第 8 波第一批、第 8 波晉升前完成**（被推翻：1B 關 Dashboard「Deploy to production」；1C 接受現況改人工閘時點）（業主 2026-11-30） |
| W7-25 | #539 Journey Scheduled f70 紅 8 條（R7 P2-4） | **2A：現在開 Sonnet 執行 session triage**（被推翻：停用排程；先不動）（業主 2026-11-30） |
| W7-7 | 5 張 `QUERY03001` 過期單 | **結案**（業主 11/24 PayUni 後台查無、告警已標處理）；第 6 波業主待辦 #1 關閉。S2 測試夾具可引用這組事實當情境，但不得把單號寫進產品碼 |

## 1. 時程

| 時點（台北） | 事 |
|---|---|
| 11/24 | 本檔落檔；開 S1、S2（`/fix-bug` 施工）、S4（Opus 規劃）、S3（Sonnet 規劃） |
| 業主時間 | 審 S4、S3 規劃與 `/review-plan` 報告 → 在各自 session 親打 `/tdd-implement <slug>` |
| 首批第一支合併後 | 開 S6（Sonnet） |
| S4 合併後 | 開 S5（Opus，三段式，只做 P2-4） |
| S1、S2、S4 全合併後 | 開晉升 PR（develop→main，標題 `chore(release): 晉升 develop → main——第 7 波`）→ journey-full 綠 → merge commit → 4a 人工核對（W6-38）→ 業主核准 `production` → `/health` sha 對上 |
| 晉升後 | 確認 S2 正控在正式站跑出第一個成功樣本（改判才會啟用）；24～48 小時現場查詢（W4-26） |
| 現場查完 | 開 R7 第 7 波審查 session（兼做 `launch-wave-6/` 退場，依 R6 §6.2） |

## 2. 工作分解

在途上限：**程式碼工項同時最多 3 個**；三段式工項在規劃期不佔名額，進實作才佔。

| ID | 工項 | 流程／分支 | 模型 | 主要動到 | 撞檔 |
|---|---|---|---|---|---|
| S1 | **結帳頁導頁迴圈＋碼欄文案**（R6 P1-1、P2-2、P2-3）：「已有有效訂閱」、輪詢、掛載導向三處導 `/dashboard` 前先寫進 context（`ingestProfile`／`refreshUser`），測試改經 `RequireMembershipRoute`；新約碼欄填自己的碼顯示後端專屬文案；keeps_same 的 placeholder 與確認框改成與 keeps 同一句 | `/fix-bug`，`fix/checkout-dashboard-loop` | Sonnet（合併前獨立 Opus 審查，W7-6） | `PaymentCheckout.tsx`、`freshRenewalCopy.ts`、對應測試 | 純前端；不動 entry chunk |
| S2 | **PayUni 查詢正控＋`QUERY03001` 改判＋sandbox 403**（W6-36、W7-2、R6 §3.2、P2-1、P2-12）：①每日正控查一張正式站 completed 單（`SUCCESS`＋`TradeStatus=1`），結果落檔，失敗寫 error（推 LINE P1）②正控 36 小時內成功時，`QUERY03001`＝確認查無：不寫 `payuni-query`、滿 4 天靜默 expired、summary 另計 `notFound`；否則維持現行 ③已存 `payuni_response` 的單回 03001 一律寫 error ④查詢加 `User-Agent: payuni` ⑤deploy-smoke sandbox 403 單次不推 P1 ⑥`supabase/README.md` 告警／碼表段改寫 | `/fix-bug`，`fix/payuni-query-positive-control` | Opus（合併前獨立審查） | `index.ts` 對帳段、`reconcile-handler.ts`、可能新 migration（正控結果表或欄位）、`deploy-smoke.yml`、`supabase/README.md` | 與 S4 都可能動 migration：版本號 rebase 後跑 check |
| S3 | **摺疊手機展開態／平板版面＋首頁卡片外框對齊**（業主 11/09 兩則截圖，W6 plan §5） | 三段式，`feature/foldable-tablet-layout` | Sonnet | `HomePage.tsx`、`ServiceProviderCard`、`ServiceProviderDetail.tsx`、`docs/ui-ux-guidelines.md` | **entry gzip 已頂上限**：規劃要先量、增量放 lazy chunk |
| S4 | **金流收尾**：drop `complete_paid_pending_orders` wrapper（W6-14→W6-30）＋改直接呼叫它的測試；`apply_referral_side_effects` 3b／3d 失敗升 error；`repair_orphaned_*` 改逐筆交易；`complete_paid_pending_order` 單筆失敗告警 message 不含原始 sqlerrm；順修檔頭 R6 P2-7／P2-8；README〈補發漏發獎金〉以 `referral_award_chain` 為準（P2-9） | 三段式，`feature/payment-closeout` | Opus（合併前獨立審查） | 新 migration（以 `20261115000001`／`20261117000001` 為基準）、`supabase/README.md`、Deno 測試 | S5 等它合併（W7-5） |
| S5 | **後台推薦樹：換線實際寫入時點**（R6 P2-4）：另記寫入時點，閘門任一者晚於付款時點即判「不可判定」 | 三段式，`feature/referral-rewire-written-at` | Opus | migration、推薦樹 SQL、`AdminReferralTree` 相關 | S4 合併後開 |
| S6 | **Playwright 升版＋journey-suite 改回 `ubuntu-latest`**（W4-23 退場條件，`journey.yml` 的 `runs-on: ubuntu-24.04` 註解） | 一般 PR，`chore/playwright-upgrade` | Sonnet | `e2e/` requirements、e2e image tag、`journey.yml` | 跑 `check-playwright-image.py`、`check-workflows.py` |
| R7 | 第 7 波審查；兼做 `launch-wave-6/` 退場（依 R6 §6.2） | 審查 session；報告 `docs/plans/launch-wave-7/review.md` | Opus | — | — |

主 session 自己做：本檔 §7、§8；審每支 PR（S1、S2、S4、S5 另派獨立 Opus 審查員）；合併後 dispatch 驗證；代跑唯讀 SQL；上線後現場查詢（W4-26）。

## 3. 執行環境須知（寫進每個派工 prompt）

`docs/README.md`〈慣例〉的「雲端 session 的執行環境須知」全部適用（R6 已把第 5、6 波的各條搬進去）。

## 4. 晉升清單（主 session）

沿用 `launch-wave-6/plan.md` §4：4a 人工核對保留（W6-38）——develop 最近一次部署的「確認 migration 已套用」步驟綠＋正式站 `schema_migrations` 含本次新版本。
本波新增：S2 上線後主 session 確認正式站正控**第一個成功樣本**的時間（之後 36 小時內的 `QUERY03001` 才走新判讀），寫進 §8；若正控失敗，先看是查詢層、單號格式還是 PayUni 端，再決定要不要 hotfix。
S4 drop wrapper 前提（W6-30）：正式站 Edge 已是 S1 版本並跑過多輪（第 6 波 §8：上線後 217 輪 succeeded）——已滿足。

## 5. 第 8 波候選

以 `launch-wave-6/plan.md` §5（含〈承接第 5 波〉）與 R6 §5、§6.3 為準，扣掉本波收的（P1-1、P2-1～3、P2-4、P2-7～9、P2-12、W6-14／30、W6-36、3b／3d、`repair_orphaned_*`、單筆 sqlerrm、W4-23）。
本波 W7-1 留下的：S5 其餘——P2-5（`fresh_events` 未換線標示）、P2-6（規模效能＋頂層 unplaceable）、P2-10＋W6-21（後台 portal 遮罩）、W6-16（完整換線事件表）。
W7-19 留下的：`log_referral_side_effect_failure` 去重查詢加部分索引。
W7-18 留下的：notify 完成開通時自動標掉同單 `open_failed` 告警。
W7-8 留下的：首頁 `public_listings` 全撈、後台提領姓名搜尋 `profiles` 無上限，到 1000 筆會被 PostgREST 靜默截斷（與 ref P1-3 同類，一起做）。
重點未收：稽核其餘 P1（ref P1-3／5／6／7／8、auth P1-3／5、ops P1-2）、journey f70 缺章（W5-60）、vitest／vite 大版本（#467）、後台刪帳號工具（W5-12）、unknown 單手動開通入口（W5-44③）、S4 焦點還原搬進 useBrowseNav（W6-22）、#525「載入更多」aria-live 與 `LedgerState`／`PagedState` 合併。

## 6. 業主待辦

| # | 事 | 狀態 |
|---|---|---|
| 1 | PayUni 後台查 `QUERY03001` 過期單是否實付、標告警處理 | ✅ 11/24 結案（5 張皆查無、6 筆告警已標處理，W7-7） |
| 2 | 審 S4、S3 規劃與 `/review-plan` 報告，通過後在各自 session 親打 `/tdd-implement` | 等規劃 |
| 3 | develop 後台推薦樹三個分頁在 320px 手機寬實看（R6 §5-4） | 待回報 |
| 4 | 詢問 PayUni：sandbox UPP 端點對 GitHub runner 偶發 403 是否有 WAF／維護窗 | 可選 |
| 5 | 實機確認（第 4 波起）：H1 邀請連結、`uknow.pages.dev` 導向、正式站登入；PayUni 第一筆付款（11/03）發票；PostHog 專案端勾選與 Network 面板抽看、`tel-national` 真機；GitHub 設定補強 | 待回報 |
| 6 | 晉升合進 main 後核准 `production` 部署 | 等晉升 |

## 7. 執行 session 名冊（主 session 維護）

| ID | session | 模型 | 分支 | PR | 狀態 |
|---|---|---|---|---|---|
| S1 | `session_01MQovbDabamShr6Fkx2Lt2J` | Sonnet | `fix/checkout-dashboard-loop` | #531 ✅ d31227a | 收工 |
| S2 | `session_01MQovbEZhJ3VifEeRuWhKcD` | Opus | `fix/payuni-query-positive-control`；後續 `fix/payuni-query-result-shape` | #532 ✅ 214fc97；#534 ✅ 9de8043 | 收工（develop 正控 11/25 06:07 UTC success） |
| S4 | `session_01MQovbCnBaBPj9q5RuMCWqf` | Opus | `feature/payment-closeout` | #536 ✅ bc0f86a | 收工 |
| S3 | `session_01MQovbEmiLwz2w5g6WJa6nT` | Sonnet | `feature/foldable-tablet-layout` | #535 ✅ b7e5e85 | 收工 |
| S6 | `session_01MQovbE6b87q2pL3QQTXwmv` | Sonnet | `chore/playwright-upgrade` | #533 ✅ 27db22e | 收工 |
| R7 | `session_01MQovbFH1iuFZcBzSEG396C` | Opus | `docs/wave7-review` | #540 ✅ 46eed6b | 收工 |
| T1 | `session_01MQovbCJjZkMTv5WyNGKkD1` | Sonnet | `docs/journey-539-triage` | #542 ✅ 7d79bdb | 收工 |

## 8. 進度與異動紀錄（主 session 每次被事件喚醒記一列；hash 以 PR 內文為準）

| 時間（台北） | 事件 | 下一步 |
|---|---|---|
| 11/24 | 主 session 開局：讀交接、W6 plan／review、〈慣例〉、dispatch-prompts。現況同交接（main 653e31e、develop 3e76edd、無開著的 PR）。業主補 `QUERY03001` 5 張過期單結案事實（§0）。業主裁 **W7-1～4**；主 session 定 W7-5～7。本檔擴寫、落 `dispatch-prompts.md` | 開 S1、S2、S4、S3 |
| 11/24 22:32 | 開 #530（本檔，draft，已訂閱）。開 S1、S3（Sonnet）與 S2、S4（Opus），tag `uknow-wave-7`；prompt 只放指標，正本是本分支的 `dispatch-prompts.md` | 等各 session 回報；S4、S3 規劃交業主審 |
| 11/24 23:00 | 回報：S3 規劃交件（P0 0、P1 6；Q1 照片高度上限、Q2 摺疊展開首頁欄數待業主）；S1 交 **#531**（CI 綠、ready；總 JS raw 1983.04／1983 kB 餘裕約 11 bytes，請主 session 定預算）；S4 規劃交件（Q1～Q7 待業主，Q4 唯讀 SQL 待主 session 代跑）；S2 交 **#532**（CI 綠、ready；migration `20261124000001`、新表 `payuni_query_controls`）。業主提報 P0 疑慮（超過 50 人查不到）→ 主 session 排查、業主裁 **W7-8** 結案。正式站：auth.users 47、profiles 47、listings 16、referral_edges 32、單人最多直接推薦 10 | 派 #531、#532 獨立審查；代跑 S4 Q4；S3、S4 裁決交業主 |
| 11/25 04:45 | 開 #531、#532 獨立 Opus 審查（雲端 session，見 §7）。代跑 S4 Q4（兩環境）：wrapper 無 cron／函式呼叫者、pg_depend 實為 0（正式站 2 列是 OID 撞號的 pg_toast 索引）、side-effect 與開通失敗告警 0 列；正式站 missing_edge 3＝有推薦人但從未付款（edge 首次付款才寫，預期）；gate ① 以部署紀錄核（#527 含 #524）。業主裁 **W7-9～12**，已轉 S4、S3 | 等審查回報；業主到 S4、S3 親打 `/tdd-implement` |
| 11/25 04:50 | 獨立審查回報。**#532**：P0 0、P1 0——不會假成功（樣本單號＝建單送出的 MerTradeNo、嚴格同號 TradeStatus=1、無樣本不算成功）、正控無效時逐項同現行、migration 權限與新舊組合皆核實；P2 3＋nit → **W7-14**。**#531**：P0 0、**P1 1**（掛載 API 分支沒寫 context，同 R6 P1-1 迴圈；主 session 讀碼核實）、P2 3 → **W7-13**。兩支皆退回本 PR 修 | S1、S2 修 → CI 綠 → 主 session 核 delta → 合併 |
| 11/25 04:55 | S4 plan 修訂（8c94616a；W7-9／10／12 記進 §6、3a-bis 進驗收第 8 列、Q4 結果）、S3 plan 修訂（cd8fb470；審查 P1 1～3、W7-11、W7-12）主 session 親審通過 | 業主到 S4 親打 `/tdd-implement payment-closeout`、到 S3 親打 `/tdd-implement foldable-tablet-layout` |
| 11/25 13:00 | S2 修 #532 W7-14（紅 155dad8／綠 b04c283：挑單付款滿 1 小時、樣本 >14 天 warning、deploy-smoke 反向判斷、README 字串）；主 session 核 delta、CI 全綠 → **#532 合進 develop（214fc97）**，S2 收工。首批已有合併 → 照 W7-3 開 **S6**。S1 修 #531 W7-13（綠 904891cf）但總 JS raw 超 120 bytes → 業主裁 **W7-15** | S1 調預算＋rebase → 合 #531；develop 驗證 `20261124000001` 已套、正控首輪紀錄 |
| 11/25 13:15 | #532 develop 驗證：`20261124000001` 已套、表在；正控自 11/24 21:07 UTC 起每小時 **failed／no_matching_trade**，樣本 `20261028185459GUBRXE` 是真 sandbox 已付款單（payuni_response 有 MerID、TradeNo、TradeStatus=1）→ 查詢 SUCCESS 且可解密，但解析找不到同號交易。develop 有 error＋sample_stale warning 各一筆未處理（不標，留作修好後的對照）。主 session 讀碼：既有對帳查單同一解析 → 定 **W7-16**，交 S2 後續 | S2 取證＋修；修好前不晉升 |
| 11/25 13:20 | S1 修 #531 W7-13／W7-15（審查紅 98ec5ef6、e6a1e600／綠 0fc546f6；預算 3d5191e3：API 分支導頁前寫 context、新碼驗證序號丟棄過期回應、規格書 §6.2 措辭、總 raw 上限 1984）；rebase 到 214fc97、主 session 核 delta、CI 全綠 → **#531 合進 develop（d31227a）**，S1 收工。S6 開 **#533**（Playwright 1.56→1.65.2、image v1.65.2-noble、journey-suite 回 ubuntu-latest；journey dispatch 驗證中） | 必上剩 S4（等業主親打）；W7-16 S2 後續；#533 |
| 11/25 13:25 | S2 交 **#534**（W7-16；紅 300cd3c／綠 da60442，無 migration）。根因取證：官方「交易查詢 Ver 2.0」回傳統一為 Result 陣列、官方 SDK 以 http_build_query／parse_str 編解碼 → 解密後鍵名 `Result[0][MerTradeNo]`，舊解析只認 JSON／平鋪。新共用 `extractPayUniTrades`；同類：查詢回應付款時間是 `PaymentDay`，舊碼只認 PayTime／AuthDay → 經查詢收斂會用建單時間，一併補；正控對不到時 reason 帶鍵名（不含值）。e2e／journey 從未打真查詢端點（注入 queryFn、自寫夾具），所以沒抓到。主 session 派獨立 Opus 審查 | 審查＋CI → 合併 → 看 develop 下一輪正控轉 success |
| 11/25 13:30 | #534 獨立 Opus 審查：P0 0、**P1 1**（同號多列取第一筆→可能把已付款單標 failed；舊碼同形但走不到，本 PR 讓它可觸發）、P2 4；已核實：同號比對未放寬、PaymentDay 時區與 notify 一致、金額不符仍走 amount_mismatch、兩個呼叫端都改用共用 parser → 主 session 定 **W7-17**，退回 S2 | S2 修 → CI 綠 → 合 #534 |
| 11/25 13:58 | S2 修 #534 W7-17（紅 235fffb／綠 7ddf16c：`pickSameTrade` 同號多列任一 TradeStatus=1 才取、衝突回 unknown；查詢路徑缺 TradeAmt 不開通；鍵名白名單；PR 內文逐字引用官方欄位表——有 TradeAmt、PaymentDay、DataSource，**沒有 AuthDay**）；主 session 核 delta、CI 全綠 → **#534 合進 develop（9de8043）**。S6 rebase 兩次後 CI 綠、journey run 45551228386（ubuntu-latest）success → **#533 合進 develop（27db22e）**，W4-23 退場條件達成，S6 收工。S3 交 **#535**（業主 11/25 親打 /tdd-implement；CI 綠；偏離：768–1023px 詳情頁標題 3xl→2xl 待業主裁；bundle +82 B，預算內） | 業主裁 #535 偏離；業主到 S4 親打；排程 06:35 UTC 查 develop 正控 |
| 11/25 14:02 | S4 交 **#536**（業主 11/25 在 S4 互動選項裁規劃「修訂後通過」並親打 /tdd-implement；六階段紅綠，hash 以 PR 內文為準；實作審查 P0 0、P1 2 已修；bundle 總 raw 1983.1／1984）。主 session 定 **W7-18**，派獨立 Opus 審查 | 審查＋CI → 合 #536 → 必上三項齊 → 晉升 |
| 11/25 14:06 | #536 獨立 Opus 審查：**P0 0、P1 0**、P2 5——逐函式 diff -w 只含宣稱差異、P0 防線三層齊、3b 失敗 3c 照跑、去重互不遮蔽、wrapper 無殘留、前 60 字實算 55～59。主 session 定 **W7-19**，退回修 README 三處與兩支測試 | S4 修 → CI 綠 → 合 #536 |
| 11/25 | S4 修 #536 W7-19（c747acc2：README 三節＋分類直呼測試兩支）；主 session 核 delta（另核 `validate_referral_code` 回傳欄位 `referrer_user_id` 存在）、CI 全綠 → **#536 合進 develop（bc0f86a）**，S4 收工。**必上三項（S1、S2、S4）全數合併**。develop 驗證：`payuni_query_controls` 06:07 UTC **success**（同一張 10/28 sandbox 樣本，前一輪 05:07 仍 no_matching_trade）→ W7-16 修正在真 PayUni sandbox 證實；schema_migrations 到 `20261125000001`、wrapper 已 drop、`log_referral_side_effect_failure` 在；reconcile 至 17:07 UTC 皆 succeeded。develop 仍有 2 筆未處理的正控告警（error control_failed、warning sample_stale；sample_stale 因 develop 無 14 天內新付款會持續存在），主 session 未標 | 業主裁 #535 偏離與晉升時點 → 開晉升 PR |
| 11/25 17:30 | 業主裁 **W7-20**（#535 標題字級偏離實機看過接受）、**W7-21**（#535 合併後一起晉升）。S3 已自行 rebase（head 14007888，紅綠 hash 以 PR 內文為準）、CI 全綠 → **#535 合進 develop（b7e5e85）**，S3 收工。本波程式 PR 全數合併：#531 S1、#532＋#534 S2、#535 S3、#536 S4、#533 S6（S5 未開，留第 8 波） | develop push CI 綠 → 開晉升 PR |
| 11/26 07:20 | 晉升前正式站基線：會員 47、最後 migration `20261117000002`（本波待套 `20261124000001`、`20261125000001`）、pending 單 1（`20261125150452JU8SL8`，11/25 07:04 UTC 建立，會員無 completed、無 payuni_response——疑棄單）、未處理告警 1（`payuni-query` 11/25 08:07 UTC，舊碼對 QUERY03001 的反應）。該單約 11/29 07:04 UTC 達 4 天門檻；本波上線且正控成功後改走「確認查無」靜默 expired，否則舊碼再推一則 error。develop push CI（b7e5e85）跑中 | CI 綠 → 開晉升 PR |
| 11/26 07:35 | develop push CI 45720261751 綠、deploy-supabase 45721641782 綠（含確認 migration 已套用）→ 開**晉升 PR #537**（develop b7e5e85 → main，draft、已訂閱；journey 全套跑中）。#530 於晉升後合併 | journey 綠 → 合 main → 4a 核對 → 業主核准 production → 正式站正控首個成功樣本 |
| 11/26 08:40 | #537 journey 全套綠（journey-suite 23:34–23:59 UTC，25 分）、ci-ok 綠 → 轉 ready → **晉升 #537 合進 main（4c1ce5f）**；main push CI 45725584166 綠。**4a 核對通過**：正式站 schema_migrations 含 `20261124000001`、`20261125000001`；`payuni_query_controls` 在、wrapper 已 drop。deploy-supabase run 45725637972 waiting（等 production 核准；workflow_run 顯示 head b7e5e85，主 session 核對其 tree 818b4ef 與 main 4c1ce5f 完全相同） | 業主核准 production → 確認步驟／health sha → 正式站正控首個成功樣本 |
| 11/29 11:30 | **第 7 波上線**：業主核准 production → deploy-supabase run 45725637972 全綠（11/27 01:23 UTC：確認 migration 已套用、部署、`/health` sha 比對）；正式站 Edge `api` v248 updated_at＝01:23:14 UTC。**上線後現場（W4-26，至 11/29 03:07 UTC）**：正控 4 輪全 success（首個樣本 11/26 00:07 UTC `2026112116002573IYU0`，之後 `20261126223743XB0HCA`）；reconcile 50 輪全 succeeded；部署後 system_alerts 0 則；會員 49；pending 1（`20261125150452JU8SL8`，約 11/29 07:04 UTC 達門檻，預期走「確認查無」靜默 expired）。**疑點（列 R7）**：正控首兩輪（11/26、11/27 00:07 UTC）早於 production 核准的 Edge 部署（11/27 01:23），而寫 `payuni_query_controls` 的程式只在新 Edge——疑 main push 時 Supabase GitHub 整合已先部署 Edge，production 核准實際上沒擋住 Edge 上線；本次無害（4a 已先做） | 合 #530；開 R7 |
| 11/29 14:20 | 業主裁 **W7-22**（開 R7）、**W7-23**（等 R7 再展開第 8 波）。#530 合進 develop（a19343b）。主 session 代查 R7 Q1～Q7：正式站 Edge 日誌 v245 至 11/25 23:07、**v246 首見 11/26 00:07（main 合併 00:00、核准前）**、核准後 v248 01:23；develop v901／902 落在 push 與 workflow 部署之間、#537 開啟後又有 v904 → 坐實 Supabase GitHub 整合在 workflow 之外部署 Edge。**R7 交 #540**（P0 0、P1 1、P2 5；`launch-wave-6/` 退場；規格書 §13.2 補 W6-26、README 補 W6-13）→ 主 session 核規格書／README 改動符合原裁決 → **#540 合進 develop（46eed6b）** | 業主裁 R7 題目（P1-1 修法、#539） |
| 11/29 20:20 | **QUERY03001 改判首個真實樣本**：正式站棄單 `20261125150452JU8SL8` 在 11/29 07:07 UTC 那輪滿 4 天 → **靜默 expired**（帳本 checked 1、notFound 1、expired 1、queryFailures 0），11/29 07:00 UTC 後 system_alerts 0 筆；後續 08:07～12:07 五輪 succeeded。W6-36 新判讀在正式站實證 | — |
| 11/30 13:00 | 業主裁 **W7-24**（1A）、**W7-25**（2A，開 T1 triage #539）。業主要求再確認提前部署：①第 7 波**坐實**——正式站 11/26 00:07 UTC 那輪帳本已有 `positiveControl`（只有新 Edge 會寫），v246 服務，早於核准部署 v248（11/27 01:23）25 小時。②第 6 波**同機制、窗口僅數分鐘**：#527 開啟 22:43:12 → **v242 首見 22:54:49（合併前）**，但 23:07 那輪帳本仍是舊格式（無 `heal`／`unknownByReason`）＝舊碼被整合重部署、無害；合併 23:12:32 → **v243 首見 23:15:17（核准前）**，只服務 1 筆非對帳請求，內容無法證實；核准部署 v245 23:19:29，新格式首見 00:07（v245）。→ 晉升 PR 開啟／合併時整合都會重部署正式站 Edge；1A 一併消除 | T1 回報；寫第 8 波交接 |
| 11/30 13:10 | 主 session 落**第 8 波交接** `docs/plans/launch-wave-8/plan.md`（S1 部署閘門必上第一批、S2 告警自動收斂、S3 f70、S4 1000 列截斷、S5 推薦樹換線時點、S6 測試時序；業主待辦；慣例）。**第 7 波收工**（T1 #539 triage 在途，結果由第 8 波主 session 接） | 合 #541；業主開第 8 波新主 session |
| 11/30 13:15 | T1 交 **#542**：#539 判定**環境雜訊**——PayUni sandbox 測試商店「信用卡收款額度已達上限」（job log 印出的頁面文字），f70 8 條紅皆連帶；journey-full 走 webhook 模式不受影響；09/12 起每週紅。#539 以 not_planned 關閉；主 session 核 friction-log 改動 → **#542 合進 develop（7d79bdb）**。排程去留（webhook／停用／申請重置額度）列第 8 波業主待辦 §2-6 | — |

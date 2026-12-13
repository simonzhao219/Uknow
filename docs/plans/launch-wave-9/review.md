# 第 9 波審查報告（審查 session R9，2026-12-13）

<!-- plans-keep: 第 9 波審查報告；與 launch-wave-9/plan.md 同生命週期——第 10 波審查 session（R10）依 §6「升級進長期文件」逐條處置、結案後，隨整個 launch-wave-9/ 目錄刪除 -->

範圍：`git log --first-parent dccba38..9569f5f`（第 9 波晉升 #568，12/08 04:05 UTC 合進 main；業主核准 `production` 後 deploy-supabase run 47981587141
於 12/08 15:49 UTC 完成，Edge v250→v251→**v252**，`/health` sha＝9569f5f）。程式 PR 11 支：#548（S5 推薦樹換線實際寫入時點，第 8 波做、本波上線）、
#553（S2 後端分頁去重＋提領搜尋內連）、#554（S3 Radix Esc helper＋部署版本記錄＋PayUni 403 診斷）、#555（S1 自癒 open_failed 收斂）、
#557（S4 自癒上游閘門）、#558（S7 死 422 測試）、#559（S5 告警兩處缺口）、#560（S6 LegalDialog lazy）、#561（S6 LazyMotion）、
#562（S8 首頁分頁去重）、#565（dompurify）；文件 PR #543、#551、#566。67 檔，+3,903／−766 行；migration 4 支
（`20261201000001`、`20261206000001`、`20261207000001`、`20261208000001`）。
**#564（推薦獎勵首次發獎閘門，`20261209000001`）與 #563（vitest 5）已合 develop、未上 main，不在範圍**（第 10 波審；交互見 §1.1 末列）。
行號一律引用 main `9569f5f` 的樹。事實來源：`claude/uknow-wave-9-lead` 上的 `docs/plans/launch-wave-9/plan.md`（§0 W9-1～26、§8 至 12/13 20:00）。

審法：#555、#557、#559 合併前各有獨立 Opus 審查（W9-6；#548 於第 8 波已審，W8-19），#553、#554、#558、#560～#562、#565 由主 session 親審。
本輪由本 session 親讀 4 支 migration 與前一版逐段 diff、Edge／前端 diff、workflow diff，跑 `check-spec-drift.py`，
並以舊實作重跑 #562 的新測試補紅燈證據（§1.4）。沒有派子 agent。

**總結：P0 0、P1 0、P2 1。** 推薦閘門的「單一實作」屬實——規則本體只在 SQL `referral_event_gate` 一處，Edge 只有原因碼字面、前端只有文案；
告警收斂兩處（#555、#559）條件與寫入點對得上、文件同步。唯一 P2 是 **W9-16 的已知限制沒有如 plan 所述彙整進 #557 內文**（只在複核留言裡；main 上至今仍是開著的窗口，#564 晉升才關）。
其餘是流程紀錄缺口（#562 PR 內文是路徑字面、沒有紅燈 commit）與幾條 nit。

## 1. 發現

### 1.1 已核實沒問題的

| 項目 | 核實 |
|---|---|
| `referral_event_gate` 單一實作（W9-13） | `20261207000001:22-60` 規則本體與 `20261201000001` 的 `admin_referral_evaluate_event` 內聯條件逐行相同（三條 changed／written 條件、W8-12 本人豁免、`referrer_mismatch` 覆寫、`p_at` null 不早退）；後台改呼叫（`:120`）、簽章與 ACL 不變。`git grep changed_after` 在 Edge 只命中 `_shared/admin-referral-contract.ts:144` 的字面列舉、前端只命中 `referralAudit.ts:76` 文案——沒有第二份規則 |
| 自癒閘門（#557） | 兩支 repair 只換閘門行；W9-15 迴圈內「取付款人鎖 → 重判」（`:249-252`、`:324-336`），候選 `order by po.completed_at, s.id` 在 `select distinct` 下合法（兩欄皆在 select list）。重判只會多擋。收獎人以 `referral_award_chain` 取，與 `pay_referral_generations` 同口徑、成環那代為 null 被 `array_remove` 剔除 |
| W8-12 豁免與回填（#548） | 觸發器只在 INSERT 與推薦人變更兩處記 `written_at := now()`；回填只填 null 列、冪等，`trg_profiles_updated` 暫停後恢復、失敗整支 rollback；`lock_timeout 5s` 只作用本檔。正式站上線後「無法判定」3 筆皆 10/28～11/03 舊單，上線後 5 筆全可判定（plan §8 12/13）——回填偏差（W8-15 已接受）未造成新判定錯誤 |
| 告警收斂（#555） | `20261206000001` 與基準只差 handler 寫告警後同區塊子交易 `perform resolve_order_open_alerts`；收斂擲錯不回滾告警、不讓 handler 擲出。殘餘「notify 在重查之後才提交」毫秒窗口寫在檔頭，R8 已判可接受 |
| 告警收斂（#559） | `resolve_order_open_alerts` 新增的第 4 條只認 `kind='reconcile_exception'`＋同單號：整批失敗（無 tradeNo）、`reconcile_unknown_at`、expired 寫入失敗、舊例外列（無 kind）都不會被誤標。Edge 端 catch 帶 kind 並在寫入後補收斂（`index.ts:3095-3103`，同 W8-10 形狀）。handler 改 `when query_canceled or others`，與基準只差一行；「接住後不 re-raise」的理由（re-raise 會回滾剛寫的告警）成立 |
| 告警前綴與規格書 | 本波沒有新增前綴；`【已付款未開通・請開 Claude 處理】` 沿用，`supabase/README.md:75-76`、`:138`、〈已付款未開通〉:361-374 已寫 57014 與 `reconcile_exception`；規格書 §8.3 只描述【獎金未發】類（未動） |
| 規格書漂移 | `python3 scripts/check-spec-drift.py`（main 樹）OK。§8.3（:567-575）、§13.2（:987-992）與 `20261207000001`／`20261201000001` 行為一致；§14 沒有本波該刪的列 |
| `selectAllPages` 去重（#553） | offset 以原始取回列數計（不是去重後），插入造成的重複只回一次、總數對帳仍成立；檔頭措辭改成「擋得住截斷、擋不住刪除」屬實。`selectInChunks` 以 order 末位鍵去重，契約寫明「末位須唯一且在 columns」；現有呼叫末位皆唯一（主 session 已核） |
| 提領搜尋內連（#553） | 只在有搜尋時 `profiles!inner(name)`，回傳形狀不變（後段另查 profiles 組 `profMap`，不讀內連欄）；補 `.order('id')`（R8 nit）。CI api-tests 以真 DB 驗 `!inner` 剔除 |
| 首頁分頁（#562） | 首請求帶 `count: 'exact'`、以 count 對帳、從已收列數接續、依 id 去重；`got.length === 0` 必停，不會無窮迴圈。拿不到 count 退回舊判斷。刊登 16 筆，分頁路徑尚未被真資料觸發（§2） |
| LazyMotion（#561） | 全站 `motion/react` 只剩兩檔，皆 `LazyMotion features={domAnimation} strict`＋`m.div`；用到的 opacity／y／scale 與 exit 都在 `domAnimation` 內，無 layout／drag。`strict` 讓日後誤用 `motion.*` 在執行期就報錯 |
| 預算棘輪（W9-18） | `check-bundle-budget.mjs:40-41` entry raw 852／gzip 267（#561 實測 851.5／265.9；#562 後 851.7／266.0），總 raw 1984 刻意不動、餘約 46 kB；註解歷史完整 |
| 部署版本記錄（#554） | develop 實證 v933→v934→v935（plan §8 12/06 14:58）、正式站 v250→v251→v252（12/08 23:50），坐實 R8 P2-7「secrets set 也遞增」；只記錄不硬擋，純文件合併不會紅 |
| 用語（W5-53） | 本波新增的告警句、後台文案沒有「上線／下線」指推薦關係（`paging.ts` 舊程式註解有，見 §1.3 nit） |
| 與 #564 的交互 | `20261209000001` 重定義 `apply_referral_side_effects`（基準 `20261125000001`）、`repair_orphaned_payments`（基準 **`20261207000001`**）、`process_successful_payment`（基準 `20261117000001`）——三支的基準都是各自最新一版，重定義鏈沒有斷。`repair_orphaned_payments` 與本波版本逐段 diff：候選查詢、鎖後重判、迴圈本體一字未改，只在迴圈後加缺推薦碼告警段。`referral_event_gate` 未重定義、被 3b-bis 多一處呼叫——規則仍單一。**#564 晉升時同時改變本波 S4 的行為面**：repair 經 3a-bis 補綁後，`apply_referral_side_effects` 自己的 3b-bis 閘門會再判一次（看得到 D 的上游），即關掉下方 P2-1 |

### 1.2 P0／P1

無。

### 1.3 P2

| # | 檔:行（`9569f5f`） | 問題（具體輸入 → 錯誤結果） | 建議 |
|---|---|---|---|
| P2-1 | `20261207000001:236-262`（`repair_orphaned_payments` 迴圈）；#557 PR 內文 | **W9-16 的已知限制沒有彙整進 PR 內文，而它在 main 上至今仍開著**。plan §0 W9-16 寫「本 PR 記已知限制」；完整情境與約 200 點的風險在 [#557 複核留言](https://github.com/simonzhao219/Uknow/pull/557#issuecomment-7455897063)「殘留」節，但 #557 內文的已知限制只列 nit-2（毫秒 TOCTOU），migration 檔頭、README、規格書也都沒有——讀 PR 內文或程式的人看不到。情境：付款人 T1 無推薦人、付款後發獎失敗 → repair 的閘門在 3a-bis 補綁預設推薦人 D **之前**判（看不到 D）→ `apply_referral_side_effects` 補綁 D 後依現況發三代；若 D 在 T1 付款後才換過推薦人，第 2、3 代照新鏈發（最多約 200 點），後台事後判「無法判定」。需「發獎失敗＋無推薦人＋預設推薦人付款後換線」同時成立，正式站目前 0 筆（12/13 已付款 51 筆中「無法判定」3 筆皆舊單、皆已發獎）。#564（`20261209000001` 3b-bis，閘門放在 3a-bis 之後）會關掉它，但要等第 10 波晉升 | 不另修碼。**第 10 波第一次晉升帶上 #564**；在第 10 波 plan 記「main 在 #564 上線前 W9-16 窗口仍開」，晉升後照 #564 的 P1-2 (b) 資料題一併確認。教訓見 §4.1 |

**nit**

- `#562` PR 內文是 `@/tmp/…/pr.md` 路徑字面（`-f body=@檔`），且只有一個 commit（`f2a0b608`）、沒有獨立紅燈；`/fix-bug` 要求的紅燈證據不存在。本 session 以舊實作重跑新測試補證（§1.4），建議主 session 以 `gh api -X PATCH …/pulls/562 -F body=@檔` 補內文（取材：plan §8 12/06 23:07＋本報告 §1.4）。
- `#559`：`reconcile_exception` 只在同單轉 `completed` 時被標；同單之後被標 `expired`／`failed` 的，該 warning 永久留在未處理（warning、不推 LINE；形狀與舊例外列相同，屬既有語意）。另 57014 的告警原因顯示「系統錯誤（57014）」（`classify_alert_sqlstate` 未列逾時，PR 已列已知限制）。
- `#559`：Supabase 上經 PostgREST 呼叫 heal RPC 實際的 `statement_timeout` 值未查（PR 自述未驗；不影響修法，但〈已付款未開通〉第 2 步「57014 反覆出現就查」時需要這個數）。
- `paging.ts:57`、`:62` 程式註解「150 位上線 × 每人多位下線」「誤以為沒有下線」——非給業主看的文字，不違反 W5-53，但與全站用語不一致，下次動到時順手改。
- 〈慣例〉雲端 session 須知仍寫「看 CI 用 GitHub MCP」「GitHub MCP `actions_run_trigger`」，內建 GitHub MCP 已停用（第 9 波起一律 `gh api`）——**本 PR 已改**（§6.2）。

### 1.4 被反駁推翻或降級的

| 候選 | 結論 |
|---|---|
| #562 沒有紅燈 commit，新測試可能不分辨新舊行為（列 P2） | **降 nit**：本 session 把 `fetchAllListings.ts` 換回 `dccba38` 版本跑 `src/utils/fetchAllListings.test.ts`——新增 3 案（id 去重、count 800 從 500 接續、剛好 1000 列不重抓）全部斷言紅、既有 4 案綠；測試有牙，缺的只是紀錄 |
| `select distinct … order by po.completed_at, s.id` 在 PG 會擲「ORDER BY expressions must appear in select list」 | **推翻**：兩個運算式都在 select list（別名 `paid_at`、`subscription_id`），PG 允許以原運算式排序；CI api-tests 705 passed 且正式站已套用 |
| #559 handler 接住 57014 後，handler 內的查重／寫告警會再被逾時取消、告警寫不進去 | **推翻**：PR 以本機 PG16 實測同一頂層語句的 `statement_timeout` 只觸發一次；即使擲出，外層 `exception when others` 只 `raise warning`、仍回 failed，不會更糟於基準 |
| W9-16 列 P1（動錢、main 上開著） | **未升**：需三個條件同時成立、單次上限約 200 點、後台事後判「無法判定」可追；修法已在 develop（#564），只差晉升 |
| LazyMotion 改寫漏掉 exit 動畫 | **推翻**：`domAnimation` 含 exit；`AnimatePresence` 保留在 `LazyMotion` 內側，結構與改前相同（NotificationCard 由父層卸載時本來就不播 exit，屬既有） |

## 2. 未驗項

來源：#548～#565 的 PR 內文與 plan §0／§8，對照上線後現場（plan §8 12/13 20:00）。

| PR | 自述未驗／待真實觸發／偏離 | 之後 | 結論 |
|---|---|---|---|
| #548 | 正式站回填偏差（W8-17 (a)） | 晉升前兩次重跑：(a) late 0、付款交易內寫入 1（12/03 那筆，無推薦對象、不影響判定），(c) 0；上線後「無法判定」3 筆皆舊單、上線後 5 筆全可判定 | 已驗 |
| #548 | 360px 只以靜態 harness 截圖 | — | 仍開（低風險，業主承接 320px 推薦樹時順看付款卡兩行徽章） |
| #553 | DB 測試本機未跑 | CI api-tests 綠（含 `!inner`、row-cap 新案） | 已驗 |
| #554 | edgeVersion 記錄只能在真實部署驗 | develop v933→v934→v935；正式站 v250→v251→v252 | 已驗 |
| #554 | 403 診斷 step 觸發條件（報告含 `403 Forbidden`）為推論 | 晉升 #568 journey-full 一次綠、之後無 403 | **仍開：待真實觸發** |
| #554 | Esc helper 對自然 flake 的封閉性無法實測 | 合併後 CI 未再見 PhotoPicker／MemberManagement Esc 逾時（未逐 run 統計） | 部分驗 |
| #555 | 殘餘毫秒窗口（notify 在重查後才提交） | 正式站上線後 `open_failed` 0、未處理告警 0 | 已接受；**待真實觸發**（零樣本） |
| #557 | 新閘門在正式站擋下的實例 | 資料盤點：#556 Q1／Q2 正式站 0、`completed 且 completed_at is null` 兩站 0。注意 main 版 repair 被閘門擋下時（候選查詢排除、鎖後重判 `continue`，`20261207000001:203`、`:250-251`）**不寫任何告警**——「無新告警」不能證明沒被擋 | 資料盤點已驗；**攔截實例仍待真實觸發**（main 上無法從告警觀察；#564 上線後被擋會寫【獎金未發・請開 Claude 判定】） |
| #559 | `reconcile_exception` 自動收斂、57014 路徑 | 正式站上線後對帳無例外、無 open_failed | **待真實觸發**；statement_timeout 實值未查（§1.3 nit） |
| #560／#561 | 真瀏覽器目視（條款彈窗 Suspense「載入中…」、通知卡／Toast 動畫） | 只有 jsdom 測試；Edge 零錯誤不涵蓋前端（PostHog `capture_exceptions` 關閉） | **仍開（低風險）**：業主下次用手機時順手開一次服務條款、觸發一個 Toast |
| #562 | 分頁路徑 | 正式站刊登 16 筆，只走首請求＋count 分支 | 部分驗（分頁分支待量級） |
| #565 | dompurify 升版後 PostHog 錄影 | posthog-js 範圍內 patch；bundle 不變 | 已驗（audit high 消除），錄影端未看 |
| 承接 R8 | develop 正控 `control_failed` 自動收斂（W8-18） | develop 仍無新商店已付款樣本 | **仍開：待真實觸發**（業主待辦 1） |
| 承接 R8 | 後台提領 422 目視（#547） | #553 拿掉 422 | 免驗（結案） |
| 承接 R8 | 320px 推薦樹三分頁、摺疊機、PostHog 專案端、`tel-national` 真機、PayUni 403 詢問 | 仍未回報 | 沿用（§5-3） |

## 3. 上線後現場

主 session 12/13 20:00（台北）量，正式站，上線＝12/08 15:49 UTC 部署 v252（plan §8 12/13 20:00 列原文，本 session 未另查）：

| 項目 | 結果 |
|---|---|
| Edge（近 24 小時） | 只見 **v252**；124 筆：200×74（平均 1,104 ms、最長 2,475 ms）、204×23、302×1、304×26；**零 4xx／5xx** |
| postgres ERROR／FATAL／PANIC | 0 |
| `system_alerts` | 上線後新增 0、未處理 0 |
| 付款與發獎 | 新增 6：已付款 5、各建 1 筆訂閱、推薦獎金依推薦鏈發 3／2／3／3／3 筆（缺的 1 代為 no_referrer）；失敗 1（12/11 12:31，1 分鐘後同人重付成功）；pending 0；會員 62→67 |
| 排程 | reconcile／prune-rate-limits 各 114 輪、purge／prune-runs／purge-invites 各 5 輪全 succeeded（最長 0.1 s）；GitHub 排程 Deploy Smoke（含正控）7、Reconcile 8、Purge 5、Queue Audit 7、Journey Scheduled 1 全 success |
| 推薦樹「無法判定」 | 已付款 51 筆中 3 筆，皆 10/28～11/03 舊單（changed_after、已發獎、非本波引入）；上線後 5 筆全可判定 |
| migration | 正式站至 `20261208000001`；#564 的 `20261209000001` 待下次晉升 |

### 3.1 判讀

- **沒有回歸跡象**；本波第一次在上線窗口內有真付款（5 筆），三代發獎筆數與推薦鏈一致，S4 閘門沒有誤擋正常首購（閘門在 repair 才判，即時路徑本波未加閘——那是 #564）。
- 平均延遲 1,104 ms（第 8 波 1,479 ms、樣本 59）——樣本翻倍、仍以冷啟動為主，同量級，不列發現。
- 告警收斂三處（#544、#555、#559）在正式站仍是零樣本：§2 維持「待真實觸發」。
- 「無法判定」3 筆是 #548 的判讀新增語意下對舊單的正確判定（後台寫「請停下回報業主，勿依現況補發」），不需要處置；若業主要清，走 README〈補發漏發獎金〉第 2 步。

## 4. 流程

### 4.1 三種 session 分工

- **照〈慣例〉走**：主 session 沒寫產品碼；11 支程式 PR 由 10 個執行 session 施工，金流相鄰 3 支（#555、#557、#559）另派獨立 Opus 審查、開成雲端 session（W9-6），
  加上 #564 共 4 輪，P1 2（皆 #564）、P2 6，全在合併前修掉或裁成第 10 波候選（W9-15、W9-19、W9-24）。
- **「已知限制記在 PR」沒有回頭核**（P2-1）：主 session 在裁決表寫「本 PR 記已知限制」，但合併前沒有核 PR 內文；後來 S9 規劃又把它收進 #564，所以沒有遺失——
  但 main 上的開放窗口只記在 plan 一句話與 [#557 複核留言](https://github.com/simonzhao219/Uknow/pull/557#issuecomment-7455897063)，PR 內文與程式都沒有。教訓：**裁決表寫「記已知限制」時，合併前確認它落在一個會隨程式碼走的地方**（PR 內文、migration 檔頭或 README），
  並在下一波交接標明「main 上仍開著、直到某 PR 晉升」。
- **晉升前空檔開了三批「有完成才上」**（W9-17、W9-20）：develop 凍結前帶上 6 支、凍結後 2 支（#563、#564）晉升後才合——動核心付款函式的 #564 不進本次晉升（W9-25），
  這個切法讓本波晉升的風險面維持在自癒與告警，判斷正確。
- **業主在執行 session 直接答選項**（W9-14、W9-21 Q2）：兩次都由執行 session 回報主 session 更正裁決表並註明來源，沒有造成錯誤施工；但 W9-21 Q2 與主 session 轉述相隔 2 分鐘相反，
  是兩條指揮鏈同時在問業主的結果（friction-log 已記）。
- **R9 開在上線後 5 天**（12/08 上線、12/13 現場）：比第 8 波晚，因主 session 要等業主在場核准 MCP 量現場。程式審查本可先開（W8-23 的做法），本波沒有這樣排。

### 4.2 框架摩擦

已寫進 `docs/plans/friction-log.md` 新節「2026-12-13｜第 9 波審查」：業主在執行 session 直接答選項、`gh api -f body=@檔` 寫成路徑字面（#555、#562）、
部署 CLI 下載 403（#567）、worker 重啟關掉選項視窗、裁決表的「記已知限制」沒有落點。

## 5. 給主 session／業主的待辦

| # | 事 | 給誰 | 建議 |
|---|---|---|---|
| 1 | 第 9 波 plan 的 `launch-wave-8/` 引用改成 `git show be8cf81:docs/plans/launch-wave-8/<檔>`：`claude/uknow-wave-9-lead` 的 plan.md §A（「要讀的上游檔」兩點與 ⚠️ 那行）、dispatch-prompts.md:15；develop 上舊版 `launch-wave-9/plan.md`:6、8、14-16、43 會被主 session 合併紀錄分支時覆蓋，一併確認 | 主 session | 本 PR 已刪 `launch-wave-8/`；`check-plans-scaffold` 不查斷鏈，要人改 |
| 2 | 第 10 波 plan §0 加一句：「main 上 W9-16 窗口仍開，#564 晉升才關」；§1 候選併入本報告 §6.3 補遺 | 主 session（或第 10 波主 session） | — |
| 3 | `#562` PR 內文補寫（§1.3 nit） | 主 session | 可選；`-F body=@檔` |
| 4 | 第 10 波第一次晉升帶上 #564（P2-1）；晉升後跑 #564 的 P1-2 (b) 資料題，並觀察【獎金未發・請開 Claude 判定】【推薦碼未建立・請開 Claude 補建】 | 第 10 波主 session | 沿用第 10 波交接 |
| 5 | 承接：develop 用 PayUni 測試卡付一筆（正控換樣本）；下次 journey 遇 403 時拿 summary 的 runner IP／時間問 PayUni；320px 推薦樹三分頁、摺疊機、PostHog 專案端、`tel-national` 真機；**新增**：手機開一次服務條款彈窗、觸發一個 Toast，看動畫與「載入中…」是否正常（#560／#561） | 業主 | 全部可選、不擋第 10 波 |

**需業主裁決**：無。P2-1 的處置（不另修、#564 晉升即關）屬第 10 波交接已排的事，主 session 可直接定。

## 6. 升級進長期文件

### 6.1 第 8 波退場（本 PR 執行）

`docs/plans/launch-wave-8/` 已依 R8 §6.2 逐條處置後刪除（`git show be8cf81:docs/plans/launch-wave-8/<檔>` 取得回）：

| R8 §6.2 項目 | 去處 | 狀態 |
|---|---|---|
| W8-9、S1（config 不宣告 functions、`--no-verify-jwt`、`edgeVersion`） | CLAUDE.md（正式站部署段）、〈慣例〉4a、`check-workflows.py` 規則 14／15、`supabase/README.md`、`supabase-setup-checklist.md` | 已含；**本 PR 刪**〈慣例〉4a「首次晉升以 MCP `list_edge_functions` 為準」一句（第 9 波晉升已有 `edgeVersion` 可比，R8 預告可刪） |
| W8-10、S2（開通失敗告警自動收斂、正控標 `control_failed`、sandbox 不寫 `sample_stale`） | `supabase/README.md:75-76`、:113-138 告警段 | 已含；R8 P2-1 由 #555 修、#559 擴 `reconcile_exception`，README 已同步 |
| W8-12～15、W8-17、W8-19（S5 規則） | 規格書 §13.2（:987-992）、`supabase/README.md`〈補發漏發獎金〉第 2 步（:174-178）、〈補綁預設推薦人〉（:335、:350）、`20261201000001` 檔頭與 column comment | 已含 |
| W8-20、W8-21（晉升 journey-full 被 PayUni sandbox 擋的處置） | 〈慣例〉「晉升 journey 紅」段 | **本 PR 補**（業務碼先核商店設定；閘道層 403 隔約 90 分鐘授權重跑一次、再紅停；#554 的 runner IP） |
| W8-22（排程 journey 恢復） | 隨目錄刪除 | 一次性 |
| 雲端容器跑 `deno task test:db`（S5） | 〈慣例〉雲端 session 須知 | **本 PR 補**指標（作法留在 friction-log 2026-11-30／12-06 三節，〈慣例〉只寫何時可跑、拉不到映像時怎麼證紅綠、紅燈 run 期間不推）；同段 GitHub MCP 兩條改成 `gh api` |
| R8 §4.2 摩擦 | friction-log「2026-12-06｜第 8 波審查」節 | 已含；**本 PR** 標題與兩處內文引用改成 `git show be8cf81:…` |
| R8 §6.3 候選 | 本報告 §6.3（第 9 波 plan §5 只指向 R8 §6.3，目錄刪除後會斷，所以未收的整份搬到這裡） | 本 PR 搬 |
| 其餘（§1 時程、§2、§4、§7 名冊、§8 進度、§A～§D 交接原文、dispatch-prompts.md） | 隨目錄刪除 | 一次性施工紀錄 |

`scripts/`、`.github/`、`src/`、`supabase/`、`.claude/` 都沒有引用 `launch-wave-8/` 路徑；剩餘引用在第 9 波 plan／dispatch-prompts（§5-1 交主 session）。

### 6.2 第 9 波（R10 執行）

| 內容 | 去處 | 理由 |
|---|---|---|
| W9-13、W9-15（`referral_event_gate` 單一規則、自癒整筆三代不補、迴圈內鎖後重判、缺碼一起擋） | 規格書 §8.3（:567-575）、`supabase/README.md:70-71`、〈補建推薦碼〉、`20261207000001` 檔頭（S4 已寫）——R10 核對 | 產品規則 |
| W9-16（3a-bis 補綁前判閘門的窗口） | #564 晉升後由 `20261209000001` 關掉；R10 核對 #564 已上 main 後此列結案，**不寫進長期文件** | 一次性風險窗口 |
| W9-7、W9-8（`reconcile_exception` 收斂、handler 接 57014） | `supabase/README.md:75-76`、`:138`、〈已付款未開通〉第 2 步、`20261208000001` 檔頭（S5 已寫） | 營運規則 |
| W9-18（entry 棘輪 852／267；lazy 只降 entry、換套件用法才降總量） | `scripts/check-bundle-budget.mjs:36-41` 註解（已含）；「lazy 只降 entry」原則寫進 `docs/README.md` 或 ui-ux-guidelines 的效能段 | 前端預算原則 |
| 第 10 波交接 §3 慣例補充（業主在執行 session 答選項以其為準；晉升前空檔開「有完成才上」；動核心付款函式的 PR 晉升後才合） | 〈慣例〉 | 三種 session 分工 |
| 雲端 `test:db` 的 JWKS 步驟、ghcr／Docker Hub 拉不到時的 CI 紅綠法、`cancel-in-progress` 吃紅燈（friction-log 2026-12-06 三節） | 〈慣例〉雲端 session 須知（本 PR 已放指標）；作法全文待 friction-log 雙週整併時決定是否移進 `supabase/README.md` 測試段 | 環境須知 |
| 本報告 §4.2 摩擦 | friction-log「2026-12-13」節 | 本 PR 已寫 |
| 本報告 §6.3 候選 | 第 10 波 plan §1 | — |
| 其餘（plan §1 時程、§2、§4、§7 名冊、§8 進度、§A～§D、dispatch-prompts.md、promotion-pr-draft.md） | 隨目錄刪除 | 一次性施工紀錄 |

### 6.3 第 10 波候選（補遺：第 10 波 plan §1 沒列的，與它合併使用）

第 10 波交接（`claude/uknow-wave-9-lead` 上的 `launch-wave-10/plan.md` §1）已列：W9-24 P2-3、W9-25 nit (b)、U4、R8 §6.3 其餘、W5-12、W5-44③、稽核其餘 P1、R8 nit、前端三項。以下是**它沒列、本報告補的**：

**本報告**
- P2-1：#564 晉升（第 10 波第一次晉升的必帶項；晉升後確認 W9-16 窗口關閉）。
- nit：`classify_alert_sqlstate` 補 57014（逾時／取消）的行動句；查 Supabase 上 service_role 經 PostgREST 的實際 `statement_timeout`，寫進〈已付款未開通〉第 2 步。
- nit：`reconcile_exception` warning 在同單轉 `expired`／`failed` 時不收斂（可併入 W9-7 的同一函式：非 completed 的終態也標）。
- nit：`paging.ts` 程式註解用語。

**未驗項帶過去的**（§2）
- #554 403 診斷 step 待真實 403；develop 正控 `control_failed` 待新商店樣本；#560／#561 真瀏覽器目視；#562 分頁分支待量級。

**R8 §6.3 原清單中、第 10 波 plan §1 以「R8 §6.3 其餘」概括的明細**（目錄刪除後只剩這裡）
- `repair_orphaned_*` 三支的死條件；Edge 空 userId guard 單元測試。
- R6 P2-5（`fresh_events` 未換線標示）、P2-6（規模效能＋頂層 unplaceable）、P2-10＋W6-21（後台 portal 遮罩）、W6-16（完整換線事件表）。
- journey f70 缺章（W5-60）。
- R8 nit 明細：S2 的 `control_record_failed`／`control_read_failed` 不隨正控成功自動標；`system_alerts` 無「誰標的」欄位；README「sandbox 既有的自動標掉」只在挑到樣本那輪成立；
  〈已付款未開通〉第 1 步改建議 `select public.resolve_order_open_alerts('<id>')`；`/payuni/result` 對已 completed 的單每次多一次 RPC；推薦網絡每 150 位 × 4 表各一次 `count: 'exact'`（效能）；
  3a-bis 去重測試沒走 `apply_referral_side_effects`；`log_referral_reward_failure` 的 40P01 測試只釘措辭；e2e 設計書優化表（:353、:378、:380）的設計期構想讀起來像現況；
  `docs/plans/platform-growth-and-trust/dispatch-prompts.md:26` 過時。
- 前端：S4 焦點還原搬進 useBrowseNav（W6-22）；#525「載入更多」aria-live 與 `LedgerState`／`PagedState` 合併；realtime-js／phoenix 約 55 kB（W9-18 未動）。

**R8 §6.3 已由第 9 波收的**（供 R10 不必再找）：P2-1（#555）、P2-2／P2-4（#553）、P2-3（#562）、P2-5／P2-7／「前提：規則 15」nit／repair-retro 時鐘註解（#554）、
W8-16＋U4 調查（#557；U4 業主兩度裁不做）、`/admin/withdrawals` 補 `.order('id')`（#553）、vitest／vite 大版本 #467（#563，develop）、
P2-6 的 `deploy-smoke.yml` 註解（#554 前已由主 session 改）。

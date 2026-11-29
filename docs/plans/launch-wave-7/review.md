# 第 7 波審查報告（審查 session R7，2026-11-29）

<!-- plans-keep: 第 7 波審查報告；與 launch-wave-7/plan.md 同生命週期——第 8 波審查 session（R8）依 §6「升級進長期文件」逐條處置、結案後，隨整個 launch-wave-7/ 目錄刪除 -->

範圍：`git log --first-parent 653e31e..4c1ce5f`（第 7 波晉升 #537，11/26 00:00 UTC 合進 main；`production` 核准後
deploy-supabase run 45725637972 於 11/27 01:23 UTC 完成）。程式 PR 6 支：#531（S1）、#532＋#534（S2）、#533（S6）、#535（S3）、#536（S4）。
61 檔，+4,444／−1,017 行；migration 2 支（`20261124000001`、`20261125000001`）。行號一律引用 main `4c1ce5f` 的樹。
事實來源：develop 上的 `docs/plans/launch-wave-7/plan.md`（#530 合入 a19343b；§0 W7-1～22、§8）。

審法：#531、#532、#534、#536 合併前都有獨立 Opus 審查（P0 0；P1 共 2 條，已在各 PR 修掉，見 plan §8），本輪只找那幾輪沒看到的**跨 PR 交互**。
金流段（#534 讓對帳查單第一次真的會標 completed／failed，與 #536 單筆 heal、開通失敗告警自動標處理、#532 `QUERY03001` 改判的交互）
與 #531 結帳頁 × 後端 400／409 由本 session 親讀 `index.ts`、`payuni-query-result.ts`、`20261125000001`；Edge 上線途徑、R6 §6.2 升級表、
PR 未驗項各派一個子 agent，結論由本 session 讀碼或讀 Actions 核實後才收（§1.4 列推翻與降級）。

**總結：P0 0、P1 1、P2 5。** 點名的跨 PR 交互都核實沒有金錢或資料錯誤（§1.1）。P1-1 是本輪最大的事：
**Supabase 原生 GitHub 整合在 main push 時就部署了 Edge**，`production` 核准、W5-62／W6-38 的人工 4a 都只擋得住 workflow 自己那次（第二次）部署。
主 session 11/29 代查日誌已坐實（§3.2）。本波無害（整合同一流程先套 migration、4a 也做了），但「核准前不會動到線上」這個假設在 CLAUDE.md、〈慣例〉、規則 14、README 都寫著，實際不成立。
需業主裁修法（§5-1），不開 hotfix。

## 1. 發現

### 1.1 已核實沒問題的（派工點名的交互）

| 交互 | 核實 |
|---|---|
| #534 查詢解析修好 × 已付款單經查詢開通 | 查詢路徑 TradeStatus=1 → `resolveOrderFromPayUni`（`index.ts:2676`）→ 金額比對 → `process_successful_payment`。缺 TradeAmt 先在 `queryPayUniTradeStatus` 擋成 `missing_field`（`:3183-3187`，W7-17），所以 `:2753` 的「缺欄位放行」走不到。付款時間 `PaymentDay` 補成 `PayTime`（`payuni-query-result.ts:85-91`），`payuni_paid_at` 認得 |
| #534 × 標 failed（TradeStatus 2／3） | 同號多列任一 TradeStatus=1 就取已付款列、狀態衝突回 unknown（`pickSameTrade`，`payuni-query-result.ts:67-79`）。標 failed 只動 `status='pending'` 且未存 SUCCESS 回應的單（`index.ts:2712-2717`）。之後若真的付款成功，notify 照樣開通：`process_successful_payment` 只擋 `completed`（`20261117000001:80`），failed／expired 都會被收斂。合成的 `FAILED_2/3` 不會被判成商店類拒單（`payuni-rejection.ts:29-31`） |
| #534 × #536 單筆 heal | 兩者處理的單不重疊：對帳只撈 `payuni_response` 為空或非 SUCCESS 的單（`index.ts:2866`），heal 只撈已存 SUCCESS 的（`20261125000001:367-372`）。查詢路徑開通失敗時，`persistRawResponseBestEffort` 存下帶 `Status:'SUCCESS'` 的查詢回應，下一輪改由 heal 接手、不會兩邊同時跑（後續告警見 P2-1） |
| #534 × #536 開通失敗告警自動標處理 | `open_failed` 只由 `complete_paid_pending_order` 寫、只由它在同單開通成功時標掉（`20261125000001:449-459`），以 `order_id`＋`kind` 精確比對，不會誤標別單或金額不符告警（`kind='amount_mismatch'` 分開去重，`:395-402`） |
| #534 × #532 `QUERY03001` 改判 | 改判只在三條件同時成立：查詢層回 `QUERY03001`、本輪正控 `fresh`、訂單從沒存過 PayUni 回應且沒標過 `reconcile_unknown_at`（`index.ts:2913-2932`）。曾有回應的單另寫 error，再照改判前路徑告警與 4 天 expired。#534 只改解析，沒動這段；正控與對帳共用 `payUniQueryRaw`（`:3086`），正控的成功判準嚴格同號＋TradeStatus=1。正控例外時本輪不改判（`:3232-3244`） |
| #536 `repair_orphaned_*` 擲 U6R02 × Edge | 生產唯一呼叫者 `repairOrphanedPaymentsBestEffort`（`index.ts:2594`）先擋空 userId；workflow、scripts、cron 都沒有全量呼叫（grep 0 筆）。舊 Edge 也只帶真 userId，部署順序無風險 |
| #536 drop wrapper × 部署順序 | Edge 自 #524 起只用 `list_paid_pending_order_ids`＋單筆（W6-30 前提已滿足）；P1-1 的「main push 即換 Edge」也不影響這條 |
| #531 結帳頁 × 後端 400／409 | 後端先查 active 回 400、RPC 才回 409，前端先判 409，兩條不重疊（R6 §1.1，本波未改）。400「已有有效訂閱」改為拿到 `kind==='ok'` 先 `ingestProfile` 再導頁；輪詢、掛載導向、API 分支、CompleteProfile 四處同修（R6 P1-1 同類全收） |
| #531 新約文案「維持不變」 × 後端 | `keeps` 與 `keeps_same` 改同一句後，「維持不變」只在 `freshDefaultReferrerAvailable !== true` 時出現；後端該欄恆為布林（讀取失敗整支 500，`index.ts:3533-3536`），false＝付款時確實維持原推薦人。讀現任推薦人失敗只省略 `IsCurrent`，前端落「將改變」（W6-30），不會說錯 |
| #535 × 第 6 波換篇手勢 | 只改 grid 斷點與字級，`data-browse-content` 結構不變；e2e 矩陣涵蓋 767／768／841×701／884×1104／1023／1280 |
| #533 × journey | journey-suite 改回 `ubuntu-latest`，#537 晉升 journey 全套綠（25 分）；W4-23 退場條件達成 |
| 用語（W5-53） | 本波新增文案與告警句沒有禁用詞 |

### 1.2 P0／P1

P0 無。

**P1-1｜Supabase GitHub 整合在 main push 時就部署 Edge，`production` 核准與人工 4a 擋不住 Edge 上線**

- 現場：正式站 `payuni_query_controls` 首兩輪在 11/26 00:07、11/27 00:07 UTC，早於核准後的部署（11/27 01:23 UTC）。
  migration `20261124000001` 只建表（`:18-37`，表註解寫「由 Edge Function 以 service_role 寫入」），寫入在 `payuni-positive-control.ts:331`，
  由 pg_cron 每小時第 7 分打 Edge 的對帳端點觸發——**00:07 是 main 合併（00:00:32 UTC）後第一個 tick，當時線上已是新 Edge**。
- 機制（Supabase 官方 Branching／GitHub integration 文件，子 agent 取自官方 docs 原始碼）：
  開啟「Deploy to production」時，push／merge 到正式分支會「New migrations are applied; **Edge Functions declared in your config file are deployed**」；
  「If your repository has a `supabase/functions` directory, the step deploys the functions declared in your config file under `functions.<slug>`」。
  本 repo `supabase/config.toml:3` 宣告了 `[functions.api]`。`remotes` 的限制只管 config 與 seed，不管 deploy 步驟。
- 後果：
  1. `production` 環境的 required reviewer 只擋得住 `deploy-supabase.yml` 自己那次部署（實際是第二次），**新 Edge 在核准前約 25 小時已在線上**。
  2. W5-62／W6-38 的人工 4a（核准前確認 migration 已套）照做也來不及攔 Edge；所幸整合同一流程先 migrate 再 deploy，「新 Edge 配舊 DB」本波沒發生。
  3. 整合部署不寫 `DEPLOY_SHA`，00:00～01:23 之間 `/health` 回報舊 sha、線上卻是新碼，sha 比對在這段失準。
  4. 錯的敘述：CLAUDE.md「核准前不會動到線上」、`deploy-supabase.yml:4-5`（「Database migrations 不在這裡」暗示 Edge 只在這裡）、
     規則 14 前提「兩者各走各的」（`.claude/rules/github-actions.md`）、`supabase/README.md:385-391`「Migration 由 Supabase 整合先套、Edge 後換」、〈慣例〉4a 段。
  5. develop 也一樣（已坐實，§3.2 Q3）：b7e5e85 push 後、deploy-supabase develop run 完成前出現 v901／v902；#537 開啟後 Supabase Preview 又把 develop 換成 v904。develop 在 CI 綠之前、甚至在開晉升 PR 時就換 Edge，`workflow_run` 等 CI 綠的設計（`deploy-supabase.yml:7-10`）同樣落空。
- 為什麼不是 P0：沒有錢或資料損失；migration 與 Edge 在整合內順序正確；本波 4a 在合併後 08:40（台北）就核過。
- 坐實（§3.2 Q2）：正式站 `function_edge_logs` 的版本 v245 最後見於 11/25 23:07；**v246 首見 11/26 00:07:06**（main 合併 00:00:36 之後、核准之前），跑到 11/27 01:22:48；v248 首見 01:23:17（核准後 workflow 部署）。Dashboard 整合開關待業主看（Q7）。
- 建議修法：見 §5-1（業主裁）。不論選哪條，同一支 PR 要改掉上列錯的敘述、friction-log 記一筆；`/health` 建議另回報 Edge 自身版本或部署時間，不只 `DEPLOY_SHA`。

### 1.3 P2

| # | 檔:行（`4c1ce5f`） | 問題（具體輸入 → 錯誤結果） | 建議 |
|---|---|---|---|
| P2-1 | `index.ts:2766-2783`（`logSystemAlert` 不去重）、`:3041-3047`（`resolve_failed`）；`20261125000001:449-459` | 查詢路徑開通失敗（例：40P01）→ 寫「付款處理失敗」error＋`resolve_failed` error，並存下 SUCCESS 回應 → 下一輪改由 heal 開通成功，只標掉 `open_failed`；**前兩則 error 一直掛著**。#534 之前查詢路徑走不到開通，這是本波才會發生的組合 | 併 W7-18（notify 完成時自動標 `open_failed`）成一項：「同單已 completed 就標掉三種開通失敗告警」，在 heal／notify／查詢三條收斂路徑共用 |
| P2-2 | `index.ts:3191-3193`；`payuni-rejection.ts:50` 起 | #534 起，建單滿 20 分鐘仍 pending、PayUni 回 TradeStatus 2／3 的單會在對帳時標 failed。使用者若還開著 PayUni 頁重刷，結果頁會先顯示失敗，直到成功的 notify 把它收斂（會收斂，見 §1.1）；一小時內 3 位以上棄卡的人也可能被對帳一次標完而觸發 `payuni-failure-burst` error | 不改碼，先觀察：第 8 波上線後查 `status='failed'` 且 `payuni_response->>'Status' like 'FAILED_%'` 的單與 failure-burst 告警數；若出現誤報，failure-burst 排除 `FAILED_` 前綴 |
| P2-3 | `payuni-positive-control.ts`（`control_failed`／`sample_stale` 告警） | 正控某輪失敗推 error、之後轉 success 不會自動標處理；develop 兩則至今未處理，`sample_stale` 因 develop 無 14 天內新付款會永久掛著 | 正控成功時標掉同 reason 的 `control_failed`；develop 的 `sample_stale` 改 info 或只在正式站寫 |
| P2-4 | Journey Scheduled run 46199704664（11/28 23:03 UTC，develop `b7e5e85`）、issue #539 | f70 續約 saga 第 3b～8 章 8 條紅（等不到 `payment-result-success`、「送出後 45 秒 PayUni 刷卡表單仍在畫面上」、click 逾時）。**同一棵樹 3 天前在 #537 的 journey 全套綠**，所以不是本波程式回歸；plan §8 沒記、#539 未 triage | 照 #539 SOP 下載 artifacts 判讀（疑 PayUni sandbox 端）；與 W5-60 f70 缺章同區，一起排第 8 波 |
| P2-5 | CI run 45416530005、45483753572（#531） | api-tests `repair-retro-rewards.test.ts` 時序不穩，重跑轉綠；PR 內文有記，plan §5 沒列 | 列第 8 波：找出依賴牆鐘的斷言，改注入時間或放寬窗口 |

### 1.4 被反駁推翻或降級的

| 候選 | 結論 |
|---|---|
| #534 讓查詢路徑把已付款單標 failed（同號多列取第一列） | **已修**：W7-17 `pickSameTrade`，本輪核過實作（§1.1） |
| 查詢路徑標 failed 後，晚到的成功 notify 收斂不了 | **推翻**：`process_successful_payment` 只擋 completed（§1.1） |
| 查詢路徑與 heal 同時處理同一張單、重複開通 | **推翻**：兩者撈單謂詞互斥；heal 另有 `for update skip locked` 與重驗謂詞 |
| #531「維持不變」在預設推薦人狀態未知時說錯 | **推翻**：`freshDefaultReferrerAvailable` 恆為布林，讀取失敗整支 500（§1.1） |
| `QUERY03001` 改判會把曾有回應的單靜默 expired | **推翻**：`payuni_response` 有值走 error＋改判前路徑（§1.1） |
| P1-1 列 P0 | **未升**：無損失、整合內 migration 先於 Edge（正式站 `schema_migrations` 沒有套用時間欄，順序以官方文件的步驟序為據）；但修法前每次晉升都同樣繞過核准，要在第 8 波晉升前定案 |
| Deployment Queue Audit 11/26、11/27 兩次紅 | **不列**：正式站部署等核准約 25 小時，超過 6 小時開 issue 正是它的設計（規則 11 另一半防線） |
| deploy-smoke sandbox 403 降 P2（W7-14 P2-3 反向判斷）會把正式端點紅降級 | **不列**：清單外網址一律算正式端點，step 中途壞掉落 P1（fail-safe）；尚無真實觸發（§2） |

## 2. 未驗項

來源：#531～#537 的 PR 內文，對照 plan §8 與 Actions（11/24 起 114 支 run；失敗 5 支：#531 CI 2 支、Deployment Queue Audit 2 支、Journey Scheduled 1 支）。

| PR | 自述未驗／待真實觸發／偏離 | 之後 | 結論 |
|---|---|---|---|
| #531 | 紅燈期望值寫錯（P2-b）；總 raw 上限 1984（W7-15） | 主 session 接受、業主裁 | 已驗（偏離已接受） |
| #531 | api-tests 時序不穩 | 重跑轉綠 | **未列候選** → P2-5 |
| #532／#534 | 真實 PayUni 查詢回應形狀 | develop 11/25 06:07 UTC 轉 success；正式站 4 輪全 success（首樣本 11/26 00:07） | 已驗 |
| #532 | `QUERY03001` 確認查無 → 靜默 expired | pending `20261125150452JU8SL8` 11/29 07:04 UTC 達門檻 | **未驗：待真實觸發**（§3.2 Q6，主 session 07:15 UTC 後補查） |
| #532 | 單號格式只在新單被改壞時，正控仍成功（殘餘風險，靠 `sample_stale` 可見） | 已知限制 | 已記錄（另見 P2-3） |
| #532 | sandbox 403 降 P2、反向判斷 | 11/24～11/28 deploy-smoke 18 次 success、0 次 failure | 未驗：待真實觸發 |
| #534 | 同號多列、缺 TradeAmt、`PaymentDay` | 只有單元測試，無真實樣本 | 未驗：待真實觸發 |
| #533 | journey 在 ubuntu-latest | run 45551228386、#537 journey 全套綠 | 已驗 |
| #533 之後 | 排程 journey | 46199704664 f70 紅 | **未列候選** → P2-4 |
| #535 | 768–1023px 標題 3xl→2xl | W7-20 業主實機接受 | 已驗（偏離） |
| #535 | 手機／摺疊機實測步驟 | plan §6-3、§6-5 待回報 | 未驗：待業主 |
| #536 | notify 完成不標 `open_failed`（W7-18）；去重沒有部分索引（W7-19 P2-5） | plan §5 已列 | 已列第 8 波（併 P2-1） |
| #536 | 接受的覆蓋缺口：`open_failed` 查無單號、3a-bis 去重、告警函式擲錯；後續清理：`log_referral_reward_failure` 改呼叫 `classify_alert_sqlstate`、repair 三支的死條件；Edge 空 userId guard 無單元測試 | plan §5 沒有 | **未列候選** → §6.3 |
| #536 | 本機 3 支 grant 測試紅（CLI 差異） | CI 綠；friction-log 11/25 節已記 | 已驗 |
| #537 | journey、4a、核准、`/health` sha | §8 11/26 08:40、11/29 11:30 | 已驗；但「核准前 Edge 未動」不成立 → P1-1 |
| 承接第 6 波 | 正式站第一筆真付款發票、PostHog 專案端、`tel-national` 真機、320px 推薦樹三分頁 | 仍未回報 | 沿用（plan §6-3、§6-5） |

## 3. 上線後現場

主 session 11/29 11:30（台北）量的數字見 plan §8 最後一列：正控 4 輪全 success；reconcile 50 輪全 succeeded；部署後 `system_alerts` 0 則；
會員 49；pending 1。**沒有回歸跡象**；`QUERY03001` 改判、查詢路徑開通／標 failed、`open_failed`、3b／3d error 告警都還是零樣本。
R6 那種「每張棄單一則 LINE error」本波起應該消失，第一個樣本是 `JU8SL8`。

### 3.1 判讀

- 正控首樣本 `2026112116002573IYU0`、之後 `20261126223743XB0HCA`，都是正式站真付款單——**正式站查詢路徑第一次有正向樣本**（R6 §3.3 Q1＝0 的缺口補上）。
- 正控首兩輪的時間正是 P1-1 的現場證據，不是正控本身的問題。

### 3.2 主 session 代跑的唯讀查詢（11/29 06:10 UTC）

| # | 查詢 | 結果 | 判讀 |
|---|---|---|---|
| Q1 | 正式站 Edge `api` 版本 | 目前 v248，updated_at 11/27 01:23:14 UTC；MCP 只回最新版 | 改以日誌坐實（Q2） |
| Q2 | 正式站 `function_edge_logs` 的版本 | v245 最後 11/25 23:07:03；**v246 首見 11/26 00:07:06**、跑到 11/27 01:22:48；v248 首見 11/27 01:23:17；v247 未見流量 | **P1-1 坐實**：新 Edge 在核准前約 25 小時已上線 |
| Q3 | develop Edge 版本 | v900 至 11/25 23:16:24；v901／902 未見流量（b7e5e85 push 約 23:18 到 workflow 部署之間）；v903 首見 23:28:51＝deploy-supabase run 45721641782 完成；v904 首見 11/26 00:07:03（#537 開啟後 Supabase Preview 部署）；目前 v907 | develop 也在 workflow 之外被換版，含晉升 PR 開啟／更新時（P1-1 第 5 點） |
| Q4 | 正式站 `schema_migrations` 套用時間 | 兩支都在；該表沒有時間欄 | 套用時刻無從得知 |
| Q5 | `payuni_query_controls` 與帳本 | 4 列：11/26～11/29 每日 00:07 皆 success、reason null；11/25 23:07 那輪 summary 無 `positiveControl`，11/26 00:07 那輪 `ran:true, outcome:success, fresh:true` | 與 Q2 一致：00:07 那輪已是新 Edge |
| Q6 | 棄單 `JU8SL8`、11/27 後告警 | 06:10 UTC 仍 pending（07:04 才滿 4 天）；system_alerts 自 11/27 00:00 起 0 筆 | **未驗：待真實觸發**，主 session 07:15 UTC 後補查、記 plan §8 |
| Q7 | Dashboard 整合開關 | 待業主看 | §5-1 修法前提 |

## 4. 流程

### 4.1 三種 session 分工

- **照〈慣例〉走**：主 session 沒寫產品碼；6 支程式 PR 由執行 session 施工，其中 4 支（#531、#532、#534、#536）合併前另派獨立 Opus 審查，
  抓到 P1 2 條（#531 掛載 API 分支沒寫 context、#534 同號多列；#532、#536 P1 0）、P2 15 條，全部在合併前修掉或裁成第 8 波。
  R6 §4.1 建議「金流相鄰的前端 PR 也派獨立審查」本波照做（W7-6），#531 的 P1 就是那一輪抓到的。
- **develop 的真 sandbox 正控抓到 W7-16**：單元測試與 e2e 都注入 queryFn、自寫夾具，從沒打過真查詢端點；是 #532 在 develop 每小時對真 sandbox 跑，
  才發現解析從第 5 波起就不通。**「上 develop 先讓它對真外部系統跑幾輪」是本波最有效的一道防線**。
- **裁決編號全由主 session 發**：W7-1～22 沒有撞號。
- **R7 開在上線約 50 小時**（W6-35 的 48 小時門檻內），沒有重演第 6 波延一週。
- **審查 session 不碰 Supabase MCP**：正式站／develop SQL 全交主 session 代跑（§3.2）。

### 4.2 框架摩擦

已寫進 `docs/plans/friction-log.md` 新節「2026-11-29｜第 7 波審查」：整合部署繞過核准（P1-1，假設寫進四處文件卻沒人查證過部署途徑）、
排程 journey 紅沒進 plan §8、`git show` 取回第 6 波裁決原文。

## 5. 給主 session／業主的待辦

| # | 事 | 給誰 | 建議 |
|---|---|---|---|
| 1 | P1-1 修法：讓「main push 即部署 Edge」與核准閘門一致 | 業主裁決 | **建議 A：拿掉 `supabase/config.toml` 的 `[functions.api]`**，整合只套 migration、Edge 只由核准後的 workflow 部署（官方：config 未宣告函式時 deploy 步驟不部署、只出 warning；workflow 本來就帶 `--no-verify-jwt`，journey 拋棄式分支也是 CLI 部署）。前提：Q7（整合開關）確認；先在 develop 驗一輪（整合 log 出現「no functions declared」warning、Edge 版本只在 workflow 後才變）。其他選項：B 關掉 Dashboard「Deploy to production」（migration 也改由 workflow `db push`，要重寫規則 14 與 4a）；C 接受現況——「main push＝正式站 Edge 上線」，把人工閘移到晉升 PR 合併前、改寫 CLAUDE.md／〈慣例〉／規則 14／README |
| 2 | `JU8SL8` 是否如預期靜默 expired、無新告警 | 主 session | 07:15 UTC 後補查（§3.2 Q6），結果記 plan §8 |
| 3 | #539 排程 journey f70 紅 | 主 session | 派一個 Sonnet `/fix-bug` 或 triage session 讀 artifacts；是 sandbox 雜訊就照 SOP 註記關閉 |
| 4 | `docs/plans/launch-wave-7/plan.md` §0 上游仍指向 `docs/plans/launch-wave-6/`（:13、:14） | 主 session | 本 PR 已刪該目錄；請在下一支紀錄 PR 改成 `git show b7e5e85:docs/plans/launch-wave-6/<檔>`（plan 由主 session 維護，本 PR 不碰） |
| 5 | 承接：320px 推薦樹三分頁、摺疊機實測、第一筆真付款發票、PostHog、`tel-national` 真機 | 業主 | 沿用 plan §6-3、§6-5 |

## 6. 升級進長期文件（launch-wave-7/ 退場依據，由第 8 波 R8 執行）

### 6.1 第 6 波退場（本 PR 執行）

`docs/plans/launch-wave-6/` 已依 R6 §6.2 逐條處置後刪除（`git show b7e5e85:docs/plans/launch-wave-6/<檔>` 取得回）：

| R6 §6.2 項目 | 去處 | 狀態 |
|---|---|---|
| W6-10、W6-12、W6-24（非預期錯誤升 error、unique_violation 除外、不承諾自動補發、行動放前 60 字） | 規格書 §8（:563-566） | 已含 |
| W6-11、W6-23、W6-8（heal 失敗不推 LINE、下一步＝開 Claude Code session、`unknownByReason`、`p_trigger`） | `supabase/README.md:83`、`:138`、`:420` | 已含 |
| W6-13（per-user 自癒逐筆） | `supabase/README.md` 函式表 `complete_paid_pending_order` 列 | **本 PR 補**「`/profile`、`/payuni/result` 只掃本人，同一支逐筆迴圈」 |
| P2-9（補發以 `referral_award_chain` 為準） | `supabase/README.md`〈補發漏發獎金〉（:153 起） | 已含 |
| W6-15～19、W6-21、W6-18（推薦樹：照發不可提領、成環停發、第 N 層／第 N 代、無法接上群組、四條跨表核對） | 規格書 §13.2（:966-1000） | 已含 |
| W6-26（姓名搜尋 NFKC、節點只留到期日） | 規格書 §13.2 | **本 PR 補**（實作：`20261116000002:210-228`、`AdminReferralTree.tsx:95`） |
| W6-27～31、W6-37（新約綁建單時預設碼、第三態、不揭露範圍、競態措辭、清帳本時點） | 規格書 §6.2（:316-337）、§7.4（:500-518） | 已含 |
| W6-20（換篇手勢數值、reduced-motion） | `docs/ui-ux-guidelines.md:117` | 已含；W6-22 焦點還原是候選不是規則 |
| W6-9（array_replace 冪等改名） | `20261114000001` 檔頭 | 已含 |
| W6-4／34（`PHOTO_PURGE_LIVE` 兩處一致） | `docs/supabase-setup-checklist.md:131`、`:631`、`:711` | 已含 |
| W6-36（`QUERY03001` 新判讀，第 7 波已修） | `supabase/README.md:47`、`:110-112`、`:126` | 已含 |
| W6-38（人工 4a 保留） | `docs/README.md`〈慣例〉雲端須知末條 | 已含（內容在；P1-1 修法定案後要改寫） |
| R6 §4.2 摩擦 | friction-log「2026-11-17」節 | 已含；標題改成 `git show b7e5e85:…` |
| plan §5 候選＋R6 §6.3 補遺 | `launch-wave-7/plan.md` §5 | 已搬（第 7 波 plan §5 以它們為準、扣掉本波收的） |
| 其餘（§1 時程、§2 工作分解、§7 名冊、§8 進度、dispatch-prompts.md） | 隨目錄刪除 | 一次性施工紀錄 |

`scripts/`、`.github/`、`src/`、`supabase/`、`.claude/` 都沒有引用 `launch-wave-6/` 路徑，CI 不受影響；
唯一引用在 `launch-wave-7/plan.md` §0（§5-4 交主 session）。

### 6.2 第 7 波（R8 執行）

| 內容 | 去處 | 理由 |
|---|---|---|
| W7-2、W7-14（正控：每約 23 小時一張付款滿 1 小時的 completed 單、36 小時內成功才改判、樣本 >14 天 warning） | `supabase/README.md` 告警／排程段（S2 已寫）——R8 核對 | 營運規則 |
| W7-16、W7-17（查詢結果形狀 `Result[i][欄位]`、同號多列規則、查詢路徑缺 TradeAmt 不開通、`PaymentDay`） | `payuni-query-result.ts` 檔頭（已寫）＋`supabase/README.md` 碼表段——R8 核對 | 外部契約 |
| W7-9、W7-10、W7-19（3a-bis／3b／3d 升 error、`repair_orphaned_*` 逐人、補救手冊三節） | `supabase/README.md` 函式表與〈補綁預設推薦人〉〈補寫推薦連結〉〈補計任務進度〉（S4 已寫）——R8 核對 | 營運手冊 |
| W7-13（結帳頁導 `/dashboard` 前先寫 context）、R6 P2-3（keeps／keeps_same 同一句） | 規格書 §6.2（S1 已改措辭）——R8 核對 | 前端契約 |
| W7-11、W7-20（摺疊機／平板：`md` 起雙欄、md–lg 標題 2xl、照片不加上限、首頁維持 2 欄） | `docs/ui-ux-guidelines.md` §7（S3 已寫）——R8 核對 | UX 規則 |
| W7-12、W7-15（bundle 撞上限逐支授權、總 raw 1984） | `scripts/check-bundle-budget.mjs` 註解即可 | 一次性 |
| P1-1 修法結論（§5-1） | CLAUDE.md、〈慣例〉、規則 14、`deploy-supabase.yml` 檔頭、`supabase/README.md` 部署段 | 部署事實 |
| 本報告 §4.2 摩擦 | friction-log「2026-11-29」節 | 本 PR 已寫 |
| plan §5 候選＋§6.3 補遺 | 第 8 波 plan | — |
| 其餘（§1 時程、§2、§7 名冊、§8 進度、dispatch-prompts.md） | 隨目錄刪除 | 一次性施工紀錄 |

### 6.3 第 8 波候選補遺（plan §5 漏列；主 session 併入第 8 波 plan §5）

本報告：**P1-1（第 8 波晉升前必定案）**；P2-1（併 W7-18：三條收斂路徑共用「同單已 completed 就標掉開通失敗告警」）；P2-2 觀察項；
P2-3 正控告警自動標處理、develop `sample_stale`；P2-4 #539 f70；P2-5 `repair-retro-rewards.test.ts` 時序（同類：`PhotoPicker.test.tsx`「取消與 Esc 都只取消當張」在 R7 本機全套 pre-commit 負載下逾時紅一次、單跑 32/32 綠）。
PR 未驗與已知限制：#536 覆蓋缺口（`open_failed` 查無單號、3a-bis 去重、告警函式擲錯）、`log_referral_reward_failure` 改呼叫
`classify_alert_sqlstate`、repair 三支的死條件、Edge 空 userId guard 單元測試；`/health` 回報 Edge 自身版本（P1-1 附帶）。

# 第 8 波審查報告（審查 session R8，2026-12-06）

<!-- plans-keep: 第 8 波審查報告；與 launch-wave-8/plan.md 同生命週期——第 9 波審查 session（R9）依 §6「升級進長期文件」逐條處置、結案後，隨整個 launch-wave-8/ 目錄刪除 -->

範圍：`git log --first-parent 4c1ce5f..dccba38`（第 8 波晉升 #550，12/06 04:55 UTC 合進 main；`production` 核准後 deploy-supabase run 47610455562
於 12/06 05:08 UTC 完成）。程式 PR 5 支：#546（S1 部署閘門）、#544（S2 告警自動收斂）、#547（S4 1000 列截斷）、#545（S6 測試時序與覆蓋）、
#549（T2 PhotoPicker Esc）；文件 PR：#540、#541、#542、#530。46 檔，+2,413／−684 行；migration 2 支（`20261130000003`、`20261130000004`）。
#548（S5）已合 develop、未上 main，不在範圍（第 9 波審）。行號一律引用 main `dccba38` 的樹（§6.1 退場表引用 develop `4808ac0`）。
事實來源：`claude/uknow-wave-8-lead` 上的 `docs/plans/launch-wave-8/plan.md`（§0 W8-1～23、§8 至 12/06 13:15）。

審法：#546、#544 合併前各有獨立 Opus 審查（W8-9：P2 6；W8-10：P2 4；P0／P1 皆 0），#545、#547、#549 由主 session 親審。
本輪找那幾輪沒看到的：S1 由本 session 親讀 `check-workflows.py` 規則 15、`deploy-supabase.yml`、`edge-version.ts` 並跑 self-test／scan；
S2、S4、S6＋T2＋文件掃描各派一個子 agent，結論由本 session 讀碼核實後才收（§1.4 列推翻與降級）。

**總結：P0 0、P1 0、P2 7。** S1 全鏈實證（正式站 v248→v250，中間無版本）；S2 比對條件逐一核過寫入點，沒有誤標別單。
本輪的 P2 集中在兩處：**S2 的 W8-10 競態修補只做在 Edge 端，SQL 自癒端同型窗口還開著**（P2-1）；**S4 的分頁「count 對帳」擋不住分頁期間的增刪**，
文件宣稱「絕不靜默少算」過頭（P2-2、P2-3）。另外「晉升 journey-full 走 webhook 模式」的錯誤敘述共 5 處，本 PR 改掉長期文件的 2 處（P2-6）。

## 1. 發現

### 1.1 已核實沒問題的

| 項目 | 核實 |
|---|---|
| S1 config 無 functions 宣告 | `supabase/config.toml` 只剩 `project_id`＋註解；規則 15a 以 `tomllib` 解析，頂層 `functions` 與任何 `remotes.<env>.functions` 即紅，解析失敗也紅（`check-workflows.py` `config_violations`）。本 session 跑 `check-workflows.py`（scan）與 `--self-test`（73 條）皆綠 |
| S1 `--no-verify-jwt` | repo 內 `functions deploy` 只有兩處：`deploy-supabase.yml:178-179`、`journey.yml:403`，都帶旗標；15b 會擋續行、行尾註解、echo 的變體。journey 拋棄式分支以 CLI 部署、PayUni 回調通——晉升 journey-full 148 passed（attempt 3）即實證 |
| S1 `/health` `edgeVersion` | `edge-version.ts` 解析 `DENO_DEPLOYMENT_ID` 尾段數字，格式不符回 null、原字串照回，不會讓 `/health` 失敗；正式站首見「Edge 版本：v250」、develop v920 起各次部署都印出（plan §8），格式假設已被真實值證實 |
| S1 文件 | CLAUDE.md:143、`docs/README.md`〈慣例〉4a、規則 14／15、`supabase/README.md` 部署段、`supabase-setup-checklist.md` 步驟 4、`deploy-supabase.yml` 檔頭皆與現況一致（殘留措辭見 nit） |
| S2 比對條件 × 寫入點 | 三種告警各只有一個寫入點：`open_failed`＝`complete_paid_pending_order`（context `kind`／`order_id`）；`resolve_failed`＝`index.ts:3097-3099` `alertOnce`（去重鍵併入 context 的 `tradeNo`）；「付款處理失敗」＝`index.ts:2828-2834`（`merTradeNo`＋`kind:'process_failed'`）。`resolve_order_open_alerts`（`20261130000004:31-66`）三條分支逐一對上；舊字形分支（無 `reason`）與主 session 11/30 代跑的歷史查詢（正式站從未出現「付款處理失敗」）一致 |
| S2 不誤標 | 函式先確認同單 `completed` 才動手、只動 `resolved_at is null`；`order_not_found`／`amount_mismatch`／`missing_mer_trade_no` 都帶 `reason`，被排除；`complete_paid_pending_orders` 的金額不符是 `kind='amount_mismatch'`，被排除。測試 `alert-auto-resolve.test.ts` 涵蓋別單、金額不符、同號 `order_not_found`、二次呼叫回 0 |
| S2 migration 基準 | `complete_paid_pending_order` 對 `20261125000001:345-491` 只差註解與 inline update→`perform resolve_order_open_alerts`；`log_referral_reward_failure`（S6，`000003`）對 `20261115000001` 只差 `v_reason` 一行，分類表與 `classify_alert_sqlstate` 一致。W6-10／12／24、W7-2、W7-17 的段落未動 |
| S2 權限 | 新函式 SECURITY DEFINER、`search_path=public`、revoke anon／authenticated／public、只 grant service_role，有測試；部分索引 `if not exists` |
| S2 正控 | 成功即標掉所有未處理的 `control_failed`（去重鍵只有 reason，最多一則）；failed／no_sample／未跑不動作；`production` 由 `PAYUNI_SANDBOX !== 'true'` 推得，沒設定時預設正式站、照寫告警（安全側）。develop `sample_stale` 12/01 05:07 UTC 已被自動標掉（plan §8 12/05 09:10） |
| S4 分頁算術與排序鍵 | `range(n, n+999)` 包含端點正確；offset 用 `out.length` 而非頁號，`max_rows` 若被調低到 1000 以下後端照樣正確。排序鍵皆唯一：`referral_edges.referee_user_id` 是 PK（`20260620000001:143`）、`profiles.id`、`listings.id`、`user_account_status.user_id`（每位一列的 view）、`public_listings.id` |
| S4 提領搜尋 | 查詢失敗回 500「查詢提領單失敗」；`limit(151)` 偵測超量回 422；`.in()` 最多 150 個 UUID，不爆 URL。前端 `apiClient` 只特判 401，422 的伺服器訊息經 `apiErrorFromBody` 帶到 `WithdrawalManagement` 錯誤態（vitest 證實顯示「符合的會員過多，請輸入更完整的姓名」） |
| S4 掃描完整性 | 子 agent 獨立 regex＋人工掃 `index.ts` 與 `src/`：其餘無上限查詢都被一頁提領、單一會員、`limit(40)` 或 `limitedIds` 夾住；後台推薦樹 RPC 回帶 `p_limit／p_offset` 的 JSON。唯一理論缺口是 `useCustomCategories.ts:32`（distinct 類別數 >1000 才會截，nit） |
| S4 bundle | `HomePage` 在 `App.tsx:15` eager import，`fetchAllListings` 進 entry，25 行、增量可忽略；主 session 量得 entry gzip 316.4／316.5、總 raw 1983.6／1984（預算內） |
| S6 repair-retro 牆鐘 | 修前 `completed_at` 取 runner 的 `new Date()`（毫秒），閘門 `referred_by_changed_at <= po.completed_at`（`20261125000001:522-523`）的另一側是 DB `now()`（微秒）；修後 `paidAt = changed_at + 1h` 兩側同為 DB 時鐘，閘門依構造成立。CI run 45416530005 的失敗斷言正是這條（`rewards?.length === 1`） |
| S6 #536 覆蓋缺口 | 三支新測試都有牙：`open_failed` 查無單號斷言「（查無單號）」與 `trade_no=null`；3a-bis 去重斷言 1→標處理後 2；告警函式擲錯以替換 `classify_alert_sqlstate` 造錯、斷言 failed 且 0 告警（若告警路徑沒呼叫 classify，測試會紅）。替換全域函式只在 deno test 依序執行下安全（`deno.json` 無 `--parallel`），以 `pg_get_functiondef` 還原 |
| T2 根因 | Radix `DismissableLayer` 在 effect 內 `layers.add`、靠 `dispatchUpdate` 重繪後 `isHighestLayer` 才成立，空窗內 Esc 被吞；PR 的 MutationObserver 確定性探針證明空窗存在（`cancelCrop` 0 次）。修法是 async `act`，React 18.3.1 會跨 macrotask 排空 act 佇列（殘餘風險見 P2-5） |
| 用語（W5-53） | 本波新增文案與告警句沒有禁用詞 |

### 1.2 P0／P1

無。

### 1.3 P2

| # | 檔:行（`dccba38`） | 問題（具體輸入 → 錯誤結果） | 建議 |
|---|---|---|---|
| P2-1 | `20261130000004:175-212`（`complete_paid_pending_order` 外層 handler） | **W8-10 的「寫告警後再收斂一次」只做在 Edge 端（`index.ts:2838`、`:3105`），SQL 自癒端同型窗口還在**：自癒的內層子交易（`for update skip locked`＋`process_successful_payment`）遇暫時性錯誤（40P01、lock／statement timeout）回滾 → 訂單列鎖隨子交易釋放 → 外層 insert `open_failed`（未提交）→ 原本等在同一列的 notify 開通成功並提交，它的 `resolveOrderOpenAlertsBestEffort` 看不到自癒未提交的那則 → 自癒提交後，訂單已 completed，`list_paid_pending_order_ids` 與對帳都不再碰它、PayUni 也不重送 → **「【已付款未開通・請開 Claude 處理】」永久掛著並推 LINE，但單其實已開通**。需「自癒拿到鎖後失敗」＋「同單 notify 等鎖」同時發生，機率低；後果是誤報（README〈已付款未開通〉第 1 步會看到已 completed、只標處理），不是金錢錯誤 | 第 9 波：handler 內 `log_system_alert` 之後同一個 begin／exception 區塊 `perform public.resolve_order_open_alerts(p_order_id)`（READ COMMITTED 下看得到已提交的 notify）；殘餘「notify 在這次重查之後才提交」的極小窗口可接受。補一支以 `pg_sleep`／advisory lock 造序的 DB 測試或在 PR 註明靠審查 |
| P2-2 | `paging.ts:14-35`（`selectAllPages`） | **count 對帳擋不住分頁期間的增刪**：每頁重取 count、`out.length >= count` 即回。1500 列時第 1 頁之後有一列（排序在 offset 1000 之前）被刪 → 第 2 頁從原第 1002 列起、漏一列，新 count 1499＝取得 1000＋499 → 靜默回傳少一列的結果；反向插入則重複一列、漏一列，總數仍對得上。只有「頁回空但不足 count」才擲錯。檔頭「對不上就擲出，絕不靜默少算」過頭 | 影響只是單次請求的唯讀檢視（推薦網絡），且 `firstGenCount` 數值仍對；第 9 波以唯一鍵去重＋改寫檔頭措辭（「擋得住 max_rows 截斷，擋不住分頁期間的增刪」）；要真正一致就改 keyset 分頁或單一 RPC 回 JSON |
| P2-3 | `src/utils/fetchAllListings.ts:9-25` | (a) 首頁分頁以 `created_at desc, id desc` 排序，分頁間有新刊登 → 第 1 頁最後一列被推到第 2 頁、**同一卡片出現兩次**（React 重複 key）；`public_listings` 的 `has_active_subscription` 依 `now()` 過濾，會員到期就掉出、不需要寫入就漏列；(b) 第一次請求以「少於 1000 列」判斷完整，`max_rows` 若被調到 500，首請求 500 列即被當成完整——正是 S4 要擋的形態，前端也沒有 count 對帳；(c) 剛好 1000 列時從 0 重抓、資料下載兩次（`select *` 含照片與聯絡方式） | 目前刊登 16，不急。第 9 波：依 `id` 去重；首請求改帶 `count: 'exact'`（或改 RPC），不再假設 1000 |
| P2-4 | `index.ts:1406-1417`（`/admin/withdrawals` 姓名搜尋） | 150 上限套在「姓名命中的全部會員」上，早於狀態、日期、有無提領單的篩選。會員到 1～2 千、搜單字姓（陳、林）就 422，即使其中只有幾位有提領單 | 第 9 波：改 `withdrawals` 經 `profiles!inner(name)` 內連 `ilike` 過濾，不必帶 ID 清單、也就不需要上限 |
| P2-5 | `src/components/admin/MemberManagement.test.tsx:958-960`、`:979-983`；`PhotoPicker.test.tsx:75-78` | **T2 的同類掃描只掃同檔**：MemberManagement 這兩案點「查看」後 `loadMemberDetail` 在 act 外 await、Radix `Sheet` 在 act 外提交，`findByRole('dialog')` 後立刻送 Escape、中間沒有 act 包住的更新——與 PhotoPicker 同一個空窗，吞掉就 `waitFor(dialog null)` 逾時（結構推論，尚未觀察到紅）。另外 T2 的 async `act` 依賴「act 之前已排進 Scheduler 的被動 effect 先於 act 的 task 執行」，負載下 Scheduler 5ms 讓出可能讓 act 先看到空佇列，屬低機率殘餘（推論）。S6 的 `beforeAll` 預載與註解仍寫著被推翻的冷啟動根因 | 第 9 波（Sonnet 小工項）：抽一個「Radix 層就緒後再送 Esc」的 test helper（`waitFor` 內重送 Esc 直到 onOpenChange 被呼叫，或先送一個 act 包住的更新），套到 PhotoPicker 與 MemberManagement 兩案；刪掉或改寫 S6 的預載註解 |
| P2-6 | `launch-wave-8/plan.md` §B S3 列；`.github/workflows/deploy-smoke.yml:149`；`docs/plans/friction-log.md`（2026-11-30 #539 節）；`docs/e2e-journey-test-design.md:165`；第 7 波 plan §B（已隨目錄刪除） | **「晉升閘門 journey-full 走 webhook 模式、不受 PayUni 影響」是錯的**：`ci.yml:507-509` 以 `payment_mode: sandbox` 呼叫 `journey.yml`，第 7 波 #537 時就已是 sandbox；第 8 波 #550 因此被 UPP02085、403 擋兩次（plan §8 12/01 02:16、12/05 09:32）。friction-log 那句還給出錯的因果（「所以 #537 全綠」）；e2e 設計書寫「連續失敗自動降級 webhook 重跑」，`journey.yml` 沒有這段邏輯 | **本 PR 已改**：friction-log 該句劃線＋更正、e2e 設計書 :165 改成現況。**待主 session**：plan §B S3 列加註更正；`deploy-smoke.yml:149` 註解（workflow 檔，留給下一支 CI 修補 PR）。e2e 設計書 §優化表（:353、:378、:380 的「平日 webhook、週日 sandbox」「連紅自動降級」）是設計期構想，讀起來像現況——列 nit |
| P2-7 | `.github/workflows/deploy-supabase.yml:159-163`（承 W8-9 P2-6） | 先 `secrets set DEPLOY_SHA` 再 deploy：secrets set 本身就會產生新版本（v919、v925～928 推定即此），若 deploy 回 0 但未換碼，`/health` 的 sha 已是新值，煙霧測試照過。**殘留評估**：deploy 連 4 次失敗會 `exit 1`、煙霧測試不跑，所以只剩「deploy 回 0 卻沒真的換碼」這種平台異常，機率低；`edgeVersion` 上線後已有便宜的補法 | 維持第 9 波候選，修法改寫成：煙霧測試在 `secrets set` 前記下 `edgeVersion`，部署後要求 `edgeVersion` 大於 secrets set 後的值，或至少把兩個版本號都印進 summary（不硬擋，避開「bundle 未變不遞增」讓純文件合併紅） |

**nit**

- `deploy-supabase.yml:143`、`scripts/check-remote-migrations.py:5` 仍寫「Migration 由整合、Edge 由本 workflow，兩者各走各的」，沒帶「前提：規則 15」——正是 friction-log 2026-11-29 點名的錯誤假設句型，S1 後成立但宜補前提。
- `docs/plans/platform-growth-and-trust/dispatch-prompts.md:26`「config.toml 現在只有 project_id 與 [functions.api]」已過時（該檔有 plans-keep）。
- S2：`control_record_failed`／`control_read_failed` 不隨正控成功自動標掉；`system_alerts` 沒有「誰標的」欄位，後台分不出自動與人工；README「sandbox 既有的自動標掉」只在挑到樣本的那輪成立（`no_sample` 不標，即 W8-10 n1）；〈已付款未開通〉第 1 步可改建議 `select public.resolve_order_open_alerts('<id>')` 而非手寫 update；`/payuni/result` 對已 completed 的單每次多一次 RPC（`index.ts:2793`）。
- S4：`/admin/withdrawals` 列表只以 `requested_at` 排序（`index.ts:1422-1425`），同時間的列在分頁間可能漂移，補 `.order('id')`（S4 之前就有）；推薦網絡每 150 位 × 4 表各一次 `count: 'exact'`，大樹延遲隨塊數線性增加（效能，非正確性）。
- S6：`repair-retro-rewards.test.ts:97-99` 註解歸因「測試機與 DB now() 時鐘偏差」——CI 的 DB 容器與 runner 同一顆核心時鐘，偏差不是已證實的機制；改寫成「測試端時間不得與 DB `now()` 比較」即可。3a-bis 去重測試直接呼叫 `log_referral_side_effect_failure`，沒走 `apply_referral_side_effects`，也沒斷言「別的 step／會員不被壓掉」。`log_referral_reward_failure` 的 40P01 測試只釘措辭，沒釘「確實呼叫共用函式」。

### 1.4 被反駁推翻或降級的

| 候選 | 結論 |
|---|---|
| 子 agent 把 plan §B S3「webhook 模式」與 friction-log 那句列 P1 | **降 P2**：錯誤已在 plan §8 12/01 02:16 被主 session 指出、晉升時兩次紅都正確判讀，沒有造成錯誤決策；本 PR 已改長期文件的兩處 |
| S2 舊字形「付款處理失敗」的 legacy 分支會誤標 | **推翻**：該訊息自 root commit 未改、舊列從無 `reason` 鍵，且只比對同 `merTradeNo` 的已 completed 單 |
| S4 count 不符擲錯會讓推薦網絡在併發寫入下變成不穩的 500 | **推翻（反向成立）**：擲錯條件極窄（頁回空），實務上幾乎不會擲——問題反而是靜默（P2-2） |
| S6 修好 repair-retro 只是放寬窗口 | **推翻**：改成兩側同為 DB 時鐘，閘門依構造成立，不是放寬 |
| T2 修法只是推一個 microtask | **降級**：React 18.3.1 async act 會跨 macrotask 排空 act 佇列，涵蓋 effect→dispatchUpdate→重繪鏈；只剩 Scheduler 讓出的低機率殘餘（併入 P2-5） |
| CI run 45483753572 是 repair-retro 時序的第二個證據（R7 P2-5） | **更正**：該 run 紅在 build-bundle，不是這支測試；時序證據只有 45416530005 |
| W8-9 P2-6 應升為晉升前必修 | **未升**：deploy 失敗會 `exit 1`、煙霧不跑，剩平台異常一種；見 P2-7 |

## 2. 未驗項

來源：#544～#549 的 PR 內文，對照 plan §8 與 Actions。

| PR | 自述未驗／待真實觸發／偏離 | 之後 | 結論 |
|---|---|---|---|
| #546 | journey skeleton 未 dispatch | skeleton run 47459677457 綠；#550 journey-full 148 passed（拋棄式分支 CLI 部署＋PayUni 回調通） | 已驗 |
| #546 | 整合真的不再部署 | develop 11/30 15:25、12/01 01:15 兩組版本序列；12/01 02:10 Preview warning 原文「Only Functions declared in config.toml will be automatically deployed」；正式站 v248→v250 中間無版本（plan §8 12/06 13:10） | 已驗（R7 P1-1、W7-24 結案） |
| #546 | `DENO_DEPLOYMENT_ID` 實際格式 | develop v920 起、正式站 v250 皆解析成功 | 已驗 |
| #546 | `/health` DB 測試本機沒跑 | CI api-tests 綠 | 已驗 |
| #546 | 整合 log warning 原文（W8-4） | 12/01 02:10 取得 | 已驗 |
| #544 | DB 測試沒有 CI 紅燈紀錄 | 紅燈 commit 的 run 被同 ref concurrency 取消 | 未驗（已接受；斷言的函式／索引在紅燈 commit 不存在，必紅） |
| #544 | notify 端競態補收斂沒有自動化測試 | — | **仍開**；SQL 端同型窗口見 P2-1 |
| #544 | planner 是否用上部分索引 | develop `enable_seqscan=off` 下被用到；3 列時 seq scan 屬預期 | 部分驗（規模未到，真實 planner 行為待量級長大） |
| #544 | 現有未處理告警形狀 | 主 session 11/30 15:45 代跑 | 已驗 |
| #544 | 正控 `control_failed` 自動收斂（W8-18） | develop 因換新 sandbox 商店、正控仍查舊樣本 `QUERY03001`，告警未標；正式站上線後無 `control_failed` 可標 | **仍開：待真實觸發**（develop 有新商店的 completed 單後，正控成功那輪應標掉）；`sample_stale` 已驗（12/01 05:07） |
| #547 | 後台提領 422 未在真瀏覽器目視 | — | **仍開：待業主**（develop 後台搜一個字、會員數不夠時造不出 151 位命中；可接受只靠 vitest） |
| #547 | `check:full` 本機未跑 | CI 綠 | 已驗 |
| #545 | PhotoPicker 冷啟動根因 | **被 T2 推翻**（plan §8 12/01 00:40） | 推翻；殘留註解見 P2-5 |
| #545 | Deno 測試、migration 未套用 | CI 綠；正式站 `schema_migrations` 含 `20261130000003`／`000004`（plan §8 12/06 12:55） | 已驗 |
| #549 | 自然 flake 未重現，只有確定性探針 | `--repeat 30` 綠（原本就重現不了，不構成證據） | 根因已證（空窗存在）；修法是否完全封閉未驗（P2-5） |
| #550 | 晉升：journey、4a、核准、`/health` sha＋edgeVersion | plan §8 12/06 12:55～13:10 | 已驗 |
| 承接第 7 波 | 第一筆真付款發票 | 業主 12/06 回報（經第 9 波主 session 轉述）：正式站真付款持續開立電子發票（PayUni 正式商店電子發票已開通） | 已驗 |
| 承接第 7 波 | 320px 推薦樹三分頁、摺疊機實測、PostHog、`tel-national` 真機、PayUni 403 詢問 | 仍未回報 | 沿用（§5-5） |

## 3. 上線後現場

主 session 12/07 量（正式站；上線＝12/06 05:08 UTC 部署 v250）：

| 項目 | 窗口 | 結果 |
|---|---|---|
| Edge | 12/06 05:09～12/07 05:09 UTC | 只見 v250；59 筆請求：200×45（平均 1,479 ms、最長 4,229 ms）、204×10、304×4；**零 4xx／5xx** |
| postgres ERROR／FATAL／PANIC | 12/06 06:00～12/07 06:00 UTC | 0 |
| `system_alerts` | 上線後 | 新增 0、未處理 0（基線：第 9 波 W9-9 於 12/06 08:05 UTC 標掉 `4faaa056`） |
| 訂單／訂閱 | 上線後 | 新增 0、pending 0；會員 62 |
| 排程 | 上線後 | reconcile 30 輪全 succeeded（最長 1.1 s）；purge-photos 1 輪 succeeded |
| 正控 | 12/04～12/06 | 12/04 21:07、12/05 20:07、12/06 20:07 UTC 全 success |
| R7 P2-2 觀察項 | 11/26 起 | `status='failed' and payuni_response->>'Status' like 'FAILED_%'`＝0 → **結案**（無誤報） |

### 3.1 判讀

- **沒有回歸跡象**：Edge 零錯誤、DB 零 ERROR、告警零新增、排程全綠；正控在 v250 下照常每日 success（W7-2 正控把關未被 S2 改壞的現場證據）。
- **S1 全鏈實證**（plan §8 12/06 13:10），本節不重複；24 小時內只見 v250、沒有 workflow 外的版本。
- **S2 的開通告警收斂在正式站零樣本**：上線後無付款、無開通失敗，三種告警與 `control_failed` 都沒有可標的對象——維持 §2「未驗：待真實觸發」。
- 平均延遲 1.5 s 偏高但樣本只有 59 筆、以冷啟動為主（低流量），與第 7 波同量級；不列發現，第 9 波上線後同口徑再量一次比較。
- 正式站第一筆真付款發票：業主 12/06 回報已持續開立（§2）。

## 4. 流程

### 4.1 三種 session 分工

- **照〈慣例〉走**：主 session 沒寫產品碼；5 支程式 PR 由執行 session 施工，#546、#544（以及 develop 上的 #548）另派獨立 Opus 審查、開成雲端 session（W8-7），
  三輪共 P2 14 條、P0／P1 0，全部在合併前修掉或裁成第 9 波。#545、#547、#549 主 session 親審。
- **「推論的根因」被下一個紅燈推翻**：S6 對 PhotoPicker 的冷啟動推論在本機無法重現下寫進 PR，主 session 審過合併；隔天 #543 同一案又紅才由 T2 找到真因。
  本輪核對 S6 其餘三項：repair-retro 修法有效但註解歸因同樣是推論（nit）、覆蓋測試有牙、migration 差異屬實。**教訓：PR 內文標「未驗證」的根因，審查要把它當成未修**。
- **獨立審查的修補只修到被點名的那一端**：W8-10 P2-1 點名 Edge 的 notify 競態，修補只在 Edge；SQL 自癒的同型窗口沒人掃（P2-1）。與 T2 同類掃描只掃同檔（P2-5）是同一個模式。
- **S1 全鏈實證是本波最有價值的證據鏈**：develop 兩組版本序列、Preview warning 原文、正式站核准前版本不變，三層獨立證據；`edgeVersion` 讓之後每次晉升都能直接比對。
- **PayUni sandbox 狀態直接擋晉升**：新商店電子發票（UPP02085）＋偶發 403，#550 從開 PR（12/01）到合併（12/06）5 天，其中 4 天在等業主回覆。錯的「journey-full 走 webhook」敘述讓這個風險在規劃期沒被看見（P2-6）。
- **R8 開在上線當天、先審程式**（W8-23），現場隔天補——比第 7 波（上線約 50 小時才開）早，但 §3 要等主 session 通知。

### 4.2 框架摩擦

已寫進 `docs/plans/friction-log.md` 新節「2026-12-06｜第 8 波審查」：worker 重啟關掉核准視窗、PayUni sandbox 換商店的連鎖、根因推論被當成已修、
同類掃描只掃被點名處。雲端本機 DB 測試做法 S5 已記（2026-11-30 節），本節只指向。

## 5. 給主 session／業主的待辦

| # | 事 | 給誰 | 建議 |
|---|---|---|---|
| 1 | 12/07 06:00 UTC 上線後現場，含 R7 P2-2 觀察項 | 主 session | ✅ 12/07 已量、§3 已補；R7 P2-2 結案 |
| 2 | plan §0／§A 的上游改指 `git show 4808ac0:docs/plans/launch-wave-7/<檔>`（本 PR 已刪該目錄）；§B S3 列「journey-full 走 webhook 不受影響」加註更正（P2-6） | 主 session | ✅ 12/06 已改（`claude/uknow-wave-8-lead` ef21e59，含 dispatch-prompts） |
| 3 | `deploy-smoke.yml:149` 的「晉升閘門走 webhook 模式不碰 PayUni」註解（P2-6）＋`deploy-supabase.yml:143`／`check-remote-migrations.py:5` 補「前提：規則 15」（nit） | 主 session | `deploy-smoke.yml` ✅ 12/06 已改（ef21e59）；「前提：規則 15」兩處 ✅ #554 已改（develop 9cc2af1） |
| 6 | P2-1 修或觀察 | 業主裁決 | ✅ **W8-24（業主 2026-12-06）：A 第 9 波修**——SQL handler 寫 `open_failed` 後再呼叫 `resolve_order_open_alerts`＋DB 測試，Opus 小工項；其餘 P2 列第 9 波候選 |
| 4 | develop 正控 `control_failed` 仍開：等新商店有 completed 單後看是否自動標掉（#544 未驗） | 主 session | 有樣本後查一次，結果記 plan §8 |
| 5 | 承接：320px 推薦樹三分頁、摺疊機實測、PostHog 專案端、`tel-national` 真機、詢問 PayUni sandbox 對 runner 403 | 業主 | 沿用第 8 波 plan §C；第一筆真付款發票 ✅ 12/06 業主回報已持續開立 |

## 6. 升級進長期文件

### 6.1 第 7 波退場（本 PR 執行）

`docs/plans/launch-wave-7/` 已依 R7 §6.2 逐條處置後刪除（`git show 4808ac0:docs/plans/launch-wave-7/<檔>` 取得回）：

| R7 §6.2 項目 | 去處 | 狀態 |
|---|---|---|
| W7-2、W7-14（正控每約 23 小時、36 小時內成功才改判、樣本 >14 天 warning） | `supabase/README.md:47`、`:113-127` | 已含（S2 另寫 sandbox 不寫 `sample_stale`） |
| W7-16、W7-17（`Result[i][欄位]`、同號多列、缺 TradeAmt 不開通、`PaymentDay`） | `payuni-query-result.ts` 檔頭（:9-21、:81-91）＋`supabase/README.md:104-109` | 已含 |
| W7-9、W7-10、W7-19（3a-bis／3b／3d 升 error、`repair_orphaned_*` 逐人、補救手冊三節） | `supabase/README.md:70`、`:72`、〈補寫推薦連結〉:199、〈補計任務進度〉:239、〈補綁預設推薦人〉:289 | 已含 |
| W7-13（結帳頁導 `/dashboard` 前先寫 context）、R6 P2-3（keeps／keeps_same 同一句） | R6 P2-3：規格書 §6.2（:316-318）；W7-13：`PaymentCheckout.tsx` 三處導頁註解＋紅綠測試 | 已含——W7-13 是實作契約、不是產品規則，留在程式與測試，規格書不另寫 |
| W7-11、W7-20（`md` 起雙欄、md–lg 標題 2xl、照片不加上限、首頁維持 2 欄） | `docs/ui-ux-guidelines.md`〈雙欄起點是 md〉 | W7-20 已含；**本 PR 補** W7-11 一行（照片不加高度上限、摺疊展開首頁維持 2 欄） |
| W7-12、W7-15（bundle 撞上限逐支授權、總 raw 1984） | `scripts/check-bundle-budget.mjs:40-48` 註解 | 已含 |
| P1-1 修法結論（§5-1） | CLAUDE.md:143、〈慣例〉4a、規則 14／15、`deploy-supabase.yml` 檔頭、`supabase/README.md` 部署段、`supabase-setup-checklist.md` | 已含（S1 #546） |
| R7 §4.2 摩擦 | friction-log「2026-11-29」節 | 已含；**本 PR** 標題改成 `git show 4808ac0:…` |
| 第 7 波 plan §5 候選＋R7 §6.3 補遺 | 本報告 §6.3（第 8 波 plan §5 只指向交接 §A「其他候選」，而交接又指回第 7 波檔——目錄刪除後會斷，所以整份搬到這裡） | 本 PR 搬 |
| 其餘（§1 時程、§2、§7 名冊、§8 進度、dispatch-prompts.md） | 隨目錄刪除 | 一次性施工紀錄 |

`scripts/`、`.github/`、`src/`、`supabase/`、`.claude/` 都沒有引用 `launch-wave-7/` 路徑；唯一引用在 `launch-wave-8/plan.md` §0、§A（§5-2 交主 session）。

### 6.2 第 8 波（R9 執行）

| 內容 | 去處 | 理由 |
|---|---|---|
| W8-9、S1（config 不宣告 functions、`--no-verify-jwt` 唯一來源、`edgeVersion`、首次晉升以 MCP version 為準） | CLAUDE.md、〈慣例〉4a、規則 14／15、`supabase/README.md`、`supabase-setup-checklist.md`（S1 已寫）——R9 核對；〈慣例〉4a 的「首次晉升」一句在第 9 波晉升後可刪 | 部署事實 |
| W8-10、S2（三種開通失敗告警自動收斂、正控成功標 `control_failed`、sandbox 不寫 `sample_stale`） | `supabase/README.md` 函式表與告警段（S2 已寫）——R9 核對；本報告 P2-1 修掉後同步 | 營運規則 |
| W8-12～15、W8-17、W8-19（S5：本人豁免、晚到窗口判「無法判定」、文案＋行動指引、手動補綁不擋、回填不留函式） | 規格書 §13.2、`supabase/README.md` 推薦樹段（S5 #548 已寫）——R9 審 #548 時核對 | 產品規則 |
| W8-20、W8-21（晉升 journey-full 被 PayUni sandbox 擋時：先確認商店狀態、隔約 90 分鐘重跑一次、再紅交業主） | `docs/README.md`〈慣例〉晉升段或 friction-log | 晉升 SOP |
| W8-22（排程 journey 恢復；W8-3 停用撤回） | 隨目錄刪除（`journey-scheduled.yml` 本身即現況） | 一次性 |
| 雲端容器跑 `deno task test:db` 的做法（S5） | 〈慣例〉雲端 session 須知（friction-log 2026-11-30 節待整併） | 環境須知 |
| 本報告 §4.2 摩擦 | friction-log「2026-12-06」節 | 本 PR 已寫 |
| 本報告 §6.3 候選 | 第 9 波 plan §5 | — |
| 其餘（§1 時程、§2、§4、§7 名冊、§8 進度、§A～§D 交接原文、dispatch-prompts.md） | 隨目錄刪除 | 一次性施工紀錄 |

### 6.3 第 9 波候選（含第 7 波 plan §5、R7 §6.3、第 8 波交接「其他候選」中未收的）

**本報告**：P2-1（SQL 自癒寫 `open_failed` 後再收斂；**W8-24 業主裁第 9 波修**，Opus 小工項＋DB 測試）、P2-2／P2-3（分頁去重與措辭、首頁首請求帶 count）、P2-4（提領搜尋改內連）、
P2-6 殘留（e2e 設計書優化表；plan §B 與 `deploy-smoke.yml` 已由主 session 改）；nit 見 §1.3。
**已於 develop 收（#555，8d4a9fb）**：P2-1（W8-24；migration `20261206000001` 自癒寫 `open_failed` 後同區塊再收斂＋造序 DB 測試）。
**已於 develop 收（#553，5e5a287）**：P2-2（`selectAllPages` 分頁去重）、P2-4（提領姓名搜尋改內連）；P2-3 首頁 `fetchAllListings` 未動、仍是候選。
**已於 develop 收（#554，9cc2af1，隨第 9 波晉升上 main）**：P2-5（`src/test-utils/radixEscape.ts` 反覆送 Esc 直到生效，套到 PhotoPicker／MemberManagement／WithdrawalManagement；刪 S6 預載與舊註解）、
P2-7（煙霧測試記部署前／secrets set 後／部署後 `edgeVersion`，不硬擋）、nit「前提：規則 15」與 repair-retro 時鐘註解——R9 審第 9 波晉升時核對。

**第 8 波裁決留下的**：W8-16＋W8-19 U4（S5 自癒閘門改看 `referred_by_written_at`；批次 heal 同交易內 `set_config` 付款時點沿用到下一位）——動錢路徑；**已於 develop 收（#557，94a675e，第 9 波 S4）**；
develop 正控 `control_failed` 待真實觸發（§2）。

**第 7 波／R7 帶過來未收的**：（R7 P2-2 觀察項 12/07 結案，見 §3）；`repair_orphaned_*` 三支的死條件；Edge 空 userId guard 單元測試；
S5（第 7 波 W7-1）其餘——R6 P2-5（`fresh_events` 未換線標示）、P2-6（規模效能＋頂層 unplaceable）、P2-10＋W6-21（後台 portal 遮罩）、W6-16（完整換線事件表）；
journey f70 缺章（W5-60）。

**稽核與長期**：稽核其餘 P1（ref P1-5／6／7／8、auth P1-3／5、ops P1-2）；vitest／vite 大版本（#467）；後台刪帳號工具（W5-12）；
unknown 單手動開通入口（W5-44③）；S4 焦點還原搬進 useBrowseNav（W6-22）；#525「載入更多」aria-live 與 `LedgerState`／`PagedState` 合併。

**前端預算**：S5 後總 JS raw 曾到 1984.0／1984（餘約 10 B）；第 9 波 #560（LegalDialog lazy 載入 react-markdown，entry −117 kB raw）、#561（LazyMotion，總 raw −45.7 kB）已騰出空間並下調棘輪（W9-18），餘裕以 `scripts/check-bundle-budget.mjs` 現值為準。

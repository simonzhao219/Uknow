# Uknow 後端（Supabase）

Supabase（PostgreSQL + Auth + Storage）+ 單一 Edge Function。
取代舊版「單一 KV 表 + 15,000 行手動維護 JSON」的架構。

> **業務規則不在這裡**：完整規則見 `docs/uknow-software-specification.md`。
> 本文件只講**後端結構**（schema、函數、部署）。規則寫兩份必然漂移
> ——這份 README 就曾把獎金與任務門檻寫成早已作廢的舊值。

## 設計核心：單一真相來源（SSOT）

舊系統最大的問題是**同一個事實存好幾份、彼此對不上**，因此需要
`data_repair.ts`（2,050 行）和針對個別用戶的 hotfix。新設計遵守一條鐵律：

> **每個事實只存一次。能算出來的，就即時算，絕不另存第二份。**

| 想知道的事 | 舊版（存多份，會打架） | 新版（即時算） |
|---|---|---|
| 會員是否有效 | `account_status` + `subscription.status` + `listing.isActive` | `user_account_status` View（用訂閱日期算） |
| 刊登能否被看到 | `listing.isActive` | `public_listings` View（用訂閱算） |
| 點數餘額 | `rewards` 快取欄位 | `reward_balances` View（用流水帳加總） |
| 三代推薦樹 | `referral_tree` 快取 | Edge Function 查 `referral_edges`（RPC 已移除） |
| 註冊進度 | 前端 state | `effective_registration_step()`（用實際資料推導） |

同一條鐵律延伸出第二條：**會變的業務數字收斂到 `reward_config` 單列表**，
SQL / Edge / 前端皆讀它，不各自硬編（見 `20260719000002` 檔頭的血淚史）。

## 資料表（真相表）

| 表 | 說明 | 筆數 |
|---|---|---|
| `profiles` | 用戶資料（email 由 `auth.users` 管） | 1/人 |
| `listings` | 刊登（一人一個，1:1） | ≤1/人 |
| `subscriptions` | 訂閱歷史（不存 status 欄位） | N/人 |
| `payment_orders` | 付款訂單歷史（含 `renewal_mode`） | N/人 |
| `referral_codes` | 推薦碼歷史（同時僅 1 個 active） | N/人 |
| `referral_edges` | 推薦關係（只記直接上線一層） | 1/人 |
| `reward_transactions` | 點數流水帳（只進不改） | N |
| `withdrawals` | 提領申請 | N |
| `task_progress` | 任務計數器（`monthly_referrals` jsonb） | 1/人 |
| `referral_king_rewards` | 推薦王「免費續約 1 年」credit（可多張） | N/人 |
| `reward_config` | 業務常數單列表（獎金額度、推薦王門檻） | 1（全域） |
| `announcements` | 系統公告 | N |
| `system_alerts` | 背景失敗告警（error 級推 LINE，見下方〈告警 severity〉） | N |
| `rate_limits` | 端點限流計數（pg_cron 每小時清掉超過 2 天的列） | N |
| `scheduled_job_runs` | 排程端點（對帳、刊登照片清理）的執行帳本兼租約；GitHub 看門狗與準時度量測都讀它（見下方〈排程〉） | N |
| `payment_checkout_events` | 會員按付款後走到哪一步（`submit`／`leave`／`back`，每單最多 3 列；只有單、步驟、瀏覽器字串與時間，不記 IP；90 天清理；判讀見〈會員說付款頁打不開〉） | ≤3/單 |
| `payuni_query_controls` | PayUni 交易查詢正控紀錄（約每日 1 列）；最近一次 success 且 36 小時內，對帳才把 `QUERY03001` 判棄單（見〈告警 severity〉） | N |

## 衍生 View / 函數（即時計算）

**View**

- `user_account_status` — 會員現在狀態（**兩態：active / expired**，無寬限期）
- `public_listings` — 訪客瀏覽（只含有效會員的刊登）
- `reward_balances` — 點數餘額（`total_earned` / `available` / `withdrawn`）
- `reward_transactions_with_balance` — 明細 + 逐筆結餘 + `source_category` 分類

**關鍵函數**（完整清單見 migrations）

| 函數 | 用途 |
|---|---|
| `process_successful_payment` | 付款成功的總入口（訂閱效期、推薦連動） |
| `apply_referral_side_effects` | 推薦碼 / 推薦邊 / 三代獎勵 / 任務計數。發三代前先過 `referral_event_gate`（第 9 波 S9：首次發獎與自癒同一閘門；放在補綁預設推薦人、寫推薦邊之後）：被擋只不發三代、寫【獎金未發・請開 Claude 判定】（`log_referral_reward_gated`），推薦碼、推薦人、推薦邊、任務計數／推薦王照做；閘門自己出錯也視同被擋（`reason=gate_error`） |
| `pay_referral_generations` | **三代發獎的單一真相**（付款與任務續約共用） |
| `reconcile_king_credits` | 推薦王 credit 對帳補發（自癒） |
| `claim_referral_king_reward` | 領取免費續約 credit（延展效期 + 連動發獎）。發三代前過 `referral_event_gate`（事件時點＝本次領取），被擋只不發三代、寫 `log_referral_reward_gated`；續約與 credit 已領照舊；沒有第 1 代不判不告警（第 10 波 S1） |
| `register_profile` | Step 2 資料寫入：與付款完成共用 profiles 列鎖，註冊完成後拒寫（只給 service_role） |
| `request_withdrawal` / `confirm_withdrawal_collection` | 提領申請與查收 |
| `admin_update_withdrawal_status` | 管理端審核（含退件退款） |
| `repair_orphaned_payments` / `repair_orphaned_claim_rewards` / `repair_orphaned_forfeitures` | 付款／任務續約／新約清帳本的自癒補償。**必須帶 `p_user_id` 逐人呼叫**（Edge `repairOrphanedPaymentsBestEffort`）；null 全量路徑一個交易跨多位會員會與線上付款互鎖，第 7 波 S4 起擲 `U6R02`。前兩支的候選閘門＝`referral_heal_gate_ok`，與後台查帳同一規則（第 9 波 S4）：付款人或第 1、2 代的推薦人在事件後才變動／實際寫入、或第 1、2 代推薦人與推薦邊不一致 → 整筆不補（含缺推薦碼的修復）。`repair_orphaned_payments` 跑完若該會員仍「有已完成付款卻無推薦碼」，寫 error【推薦碼未建立・請開 Claude 補建】（`kind=referral_code_missing`；同會員寫過、且其後沒有新付款就不再寫，**不論是否已標處理**——見〈補建推薦碼〉，第 9 波 S9） |
| `referral_event_gate` / `referral_heal_gate_ok` | 事件能否依現況推薦鏈判定的唯一規則（回 null 或 `changed_after`／`referrer_mismatch`），後台 `admin_referral_evaluate_event` 與兩支自癒共用；後者以 `referral_award_chain` 取收獎人。供內部呼叫；不授權 anon／authenticated（service_role 依 default privileges 持有）。兩支自癒在候選查詢與迴圈內取鎖後各判一次，同一次呼叫內前一筆補綁推薦人後，後續單照擋 |
| `log_referral_reward_gated` | 首次發獎被閘門擋下的 error 告警（第 9 波 S9；第 10 波 S1 擴及任務續約，5 參數 `p_claim_id default null`）：`kind=reward_gated`、`reason`（`changed_after`／`referrer_mismatch`／`gate_error`）、`recipients`。付款：`source=apply_referral_side_effects`、同事件（`referee`＋`subscription_id`）未處理就不重寫；任務續約：`source=claim_referral_king_reward`（與同 source 的發獎失敗告警以 `kind` 區分）、context 帶 `claim_id`、同 `claim_id` 未處理就不重寫。該事件已有任一代獎金列就不寫；寫入失敗退回精簡版（`degraded=true`）——完整版與精簡版都直接 insert `system_alerts`（不經吞錯的 `log_system_alert`，退路才接得到；付款第 10 波 S3、任務續約 S1）。訊息結尾兩口徑同句「目前不發放；推薦資料修好後自癒可能自動補發，告警仍須人工核銷」；`gate_error` 的括號句寫後台「可能顯示『缺漏』」。context 沒有 `amount`／`generation`／`beneficiary`。處理見〈補發漏發獎金〉 |
| `rule_reward_no_pay` / `revoke_reward_no_pay` / `reward_ruling_preview` | 業主裁「不補」的記錄、撤回與裁決前唯讀預覽（第 11 波 S4；步驟見〈裁「不補」〉）。裁決存 `referral_reward_rulings`，以訂閱或 `claim_id` 為鍵、同事件最多一筆有效；`referral_reward_ruled_no_pay` 是發獎、自癒、告警共用的唯一查詢。`pay_referral_generations` 遇裁決回 `{no_pay_ruling}`（沒有推薦人回空陣列），不擲錯也不告警；只給 service_role 與 SQL Editor，anon／authenticated 無權 |
| `log_referral_reward_failure` | 三代獎金沒發出的 error 告警（訊息含單號／第幾代／點數／推薦碼／下一步；補發步驟見〈補發漏發獎金〉） |
| `log_referral_side_effect_failure` | `apply_referral_side_effects` 周邊寫入失敗的 error 告警：預設推薦人（step `default_referrer`）、推薦連結（`referral_edge`）、任務進度／推薦王（`task_king`）；同 step＋同訂閱未處理就不重寫，本體與呼叫端各包一層 exception，告警壞掉不連坐三代發獎（處理見〈補綁預設推薦人〉〈補寫推薦連結〉〈補計任務進度〉） |
| `classify_alert_sqlstate` | 告警「原因」的固定分類字串（40P01 資料庫互鎖、40001 序列化衝突、57014 逾時或被取消、其他系統錯誤），不讓 sqlerrm 進 message |
| `list_paid_pending_order_ids` / `complete_paid_pending_order` | 「已付款待開通」單的自癒：Edge（`paid-pending-heal.ts`）逐筆呼叫，一筆一個交易，不與線上付款互鎖；排程 reconcile 掃全站，`/profile`、`/payuni/result` 只掃本人（W6-13），兩條同一支逐筆迴圈；單筆在委派前以 `lock_timeout` 3s 預取付款人 profiles 鎖，拿不到記 `skipped_locked`（只給 service_role）。單筆開通失敗（含 `statement_timeout`／取消的 57014，第 9 波 S5）寫 error（message 是行動句、sqlerrm 只進 context，`kind=open_failed` 同單去重，寫完當場再收斂一次——同單已被 notify 開通就標掉（第 9 波 S1），之後開通成功也自動標處理；見〈已付款未開通〉）。告警 `source` 仍是 `complete_paid_pending_orders`——歷史名，舊的單交易 wrapper 已於第 7 波 S4 drop |
| `resolve_order_open_alerts` | 同單已 `completed` 就把三種開通失敗告警（`open_failed`、`resolve_failed`、「付款處理失敗」）與對帳單筆例外 warning（`kind=reconcile_exception`，第 9 波 S5）標處理，也標掉該會員在這張單開通前寫的 `checkout_repeated_no_result`（第 11 波 S2），回傳筆數；heal（`complete_paid_pending_order`）與 Edge `resolveOrderFromPayUni`（notify／對帳查詢）共用；訂單 `expired`／`failed` 只標例外 warning（第 10 波 S2）、`pending`／查無回 0（只給 service_role；見〈告警 severity〉） |
| ~~`referral_tree`~~ | 已於 20261110000002 移除(無呼叫者,且曾以真名暴露三代下線;三代樹由 Edge Function 組出並遮罩) |
| `validate_referral_code` | 註冊頁推薦碼驗證（排除停權推薦人；只給 service_role，經 `GET /referrals/validate/:code`） |
| `find_auth_user_by_email` | 以 email 精確查 auth.users 的帳號狀態（只給 service_role；由 `/auth/check-email` 與 Email 邀請的 `/referrals/invites`、`/auth/invite/accept` 呼叫） |
| `bump_rate_limit` / `prune_rate_limits` | 固定窗口限流計數（fail-open）／清理過期計數列（pg_cron 排程 `prune-rate-limits`） |
| `refund_rate_limit` | 把 bump 過的計數原子退一格（`count > 0` 守衛；Email 邀請沒寄出時退推薦人額度；只給 service_role） |
| `purge_stale_referral_invites` | 刪除 Email 邀請建立、逾期未驗證的空殼帳號（pg_cron 排程 `purge-stale-referral-invites`；帶 `p_email` 給客服立即刪除；只給 service_role） |
| `begin_scheduled_run` / `finish_scheduled_run` | 排程租約：partial unique `(job) where status='running'`，同一 job 同時只跑一個，其餘落 `skipped`；15 分鐘前的 `running` 改 `abandoned`（只給 service_role） |
| `invoke_internal_endpoint(p_job, p_trigger default 'pg_cron')` | pg_cron 呼叫對帳／清理端點：讀 Vault 兩筆、經 pg_net 送 POST；Vault 缺值寫 `skipped/vault_missing`。人工驗證帶 `'manual'`，帳本不冒充 pg_cron（不開放任何 API 角色） |
| `scheduler_health` | `GET /internal/scheduler-health` 的資料來源（帳本、`cron.job`、`net._http_response`）；形狀由 `scripts/fixtures/scheduler-health/shape.json` 釘住。reconcile 另回 `healFailedStreak`／`healSkippedStreak`（最近連續幾輪 pg_cron 的 heal 有失敗／被跳過；`skippedLocked` 與舊版同樣混計「被換線鎖跳過」與「重讀時已被他處完成」，可能偶爾虛高；金額不符不計；只供人看、不推 LINE） |
| `prune_scheduled_job_runs` / `pause_scheduled_jobs` / `resume_scheduled_jobs` | 帳本 90 天清理（pg_cron 排程 `prune-scheduled-job-runs`）／一鍵停與恢復（只切 `cron.job.active`） |
| `prune_payment_checkout_events` | 付款頁事件 90 天清理（pg_cron 排程 `prune-payment-checkout-events`；只給 service_role） |
| `delete_auth_audit_for_users` | 刪除指向指定使用者的 GoTrue 稽核列（purge 同交易呼叫；補償路徑在 GoTrue `deleteUser` 之後呼叫；只給 service_role） |
| `referral_invite_issued_at` | 從 `app_metadata.referral_invite` 取出寄出時間；壞值回 null 讓 purge 跳過該列而不中斷整批（purge 內部用；不開放任何角色） |
| `has_active_subscription` | 會籍有效判斷（公開瀏覽用） |
| `effective_registration_step` | 註冊進度即時推導(只給 service_role) |
| `tw_day` / `tw_start_of_day` / `tw_end_of_day` | 台灣時區日界（月份 key、單日限額都靠它） |

**慣例**：業務函數一律 `security definer` + `set search_path = public`，
並 `revoke execute ... from anon, authenticated, public`——只由 Edge Function
以 service_role 呼叫。金流相關函數的每個副作用各包一層 `begin…exception`
（warning-only），單一步驟失敗只寫 `system_alerts`，不整筆回滾。例外是 statement_timeout（57014）：PL/pgSQL 的
`others` 不含它；接住後同語句內 statement_timeout 不再觸發，只剩 lock_timeout（經 PostgREST 每次等鎖最多 8 秒、可逐次疊加；
純執行時間與沒設 lock_timeout 的直連無上限），所以只有「之後只剩短告警」的段落接（付款第 3、4 段）；其餘照整筆回滾、重試
（盤點與理由見 `20261222000001` 檔頭）。

**告警寫不進去時**（第 11 波 S1）：`log_system_alert` 吞掉 INSERT 例外（告警不得讓呼叫端失敗），改為 `raise warning`
進 postgres log，訊息以 `log_system_alert：告警寫入失敗` 開頭、帶 source／severity／sqlstate、單號（`trade_no=`，沒有則 `-`）與截斷後的 context。
Edge 端寫不進去時留在 Edge Function log：`[logSystemAlert]`／`[logSystemAlertOnce] 告警寫入失敗`，帶 source、單號與錯誤碼（不含 context）。
查法兩個入口語法不同（第 11 波 develop 實跑可跑）——Dashboard Logs Explorer：
`select timestamp, event_message from postgres_logs where event_message like '%告警寫入失敗%' order by timestamp desc limit 50`；
Supabase MCP `query_logs`：`select timestamp, event_message from logs where source = 'postgres_logs' and event_message like '%告警寫入失敗%' order by timestamp desc limit 50`。
WARNING 進 log 的前提是 `log_min_messages` ≤ warning（PG 預設值；本機 Supabase 映像同為 warning；兩站設定未實證）。

**告警 severity**：`system_alerts` 分 info／warning／error，**只有 error 會推 LINE**（`reconcile-payments.yml` 的看門狗
每小時呼叫 `/internal/system-alerts/recent` 撈 error），warning 只在後台「系統告警」頁看得到。
- **error**：錢或會籍需要人確認的——已付款但收斂失敗、找不到訂單、金額不符、查詢層失敗下將標 expired、PayUni 查詢正控失敗、notify／return
  驗章失敗、SQL 側 `repair_*` 失敗、首次發獎被閘門擋下（【獎金未發・請開 Claude 判定】）、自癒後仍缺推薦碼（【推薦碼未建立・請開 Claude 補建】）、付款周邊整段逾時（【獎金可能未發・請開 Claude 核對】，見〈補發漏發獎金〉「發獎逾時」）、付款周邊寫入失敗（預設推薦人、推薦連結、任務進度——`apply_referral_side_effects` 的 `default_referrer`／`referral_edge`／`task_king`）、Email 邀請寄送失敗、同一會員 30 分鐘內第 3 次建單都沒有付款結果（【付款頁多次沒結果・請開 Claude 處理】，見〈會員說付款頁打不開〉），以及 PayUni 拒絕中「每個人都付不了」的兩種：商店級
  （`payuni-merchant`：`DEF01006`、`UPP02085`、或非 SUCCESS 且無 `ResCode`，碼表在 `payuni-rejection.ts` 檔頭）與
  一小時內 ≥3 位不同使用者連續失敗（`payuni-failure-burst`）。
  排程類：對帳查詢**擲錯**全滅（`checked ≥ 2`，502）或過半（`checked ≥ 3`）——`query_all_failed`／`query_majority_failed`，
  加 UTC 小時桶；PayUni 回了判讀不了的 TradeStatus（`unknown_trade_status`：8＝訂單待確認、碼表外、缺欄位、查不到同號交易、同號多列狀態衝突、`DataSource=B` 持續超過 4 天；
  按訂單號去重，該單永不自動標 expired，`payment_orders.reconcile_unknown_at` 記時間、掃描排到後段）；pg_cron 觸發的照片清理失敗（斷路器、`sweep_failed`，加 UTC 日期桶）。
  碼表出處是 PayUni 官方「API／交易查詢／單筆交易查詢 Ver 2.0」（TradeStatus）與「錯誤代碼／交易查詢」（查詢層 Status），2026-11 查證：
  查詢回應解密後是 http_build_query 的 query string，結果列是 `Result[i][欄位]` 鍵名（官方「回傳資料統一為 Result 陣列（由 0 開始）」；
  解析在 `payuni-query-result.ts`，另接 JSON 字串 `Result` 與平鋪欄位；付款時間欄位叫 `PaymentDay`，交給收斂前補成 `PayTime`）。
  同號多列：任一列已付款就取那列，狀態互相衝突且無已付款 → unknown `multiple_matching_trades`；查詢回已付款但缺 `TradeAmt` → unknown `missing_field`（不開通）。
  TradeStatus 0／9／4＝未付款（建單滿 4 天標 expired）、1＝已付款、2／3＝失敗／取消、8 與碼表外＝unknown；`DataSource=B` 一律本輪不下結論，
  持續超過 4 天才轉 unknown。查詢層非 SUCCESS（`QUERY01xxx` 基礎參數、`QUERY02xxx` 解密參數、`QUERY03001`＝查無符合訂單資料、`QUERY04xxx` 異常）
  預設當「查詢層失敗」：`payuni-query` 按 Status＋Message 去重一筆、滿 4 天標 expired 前另寫 `expired_query_failed`（error）。
  **`QUERY03001` 的例外（W6-36、W7-2）**：只有「最近一次正控是 success、且 `checked_at` 在 36 小時內（含）」時，判「確認查無」＝棄單——
  與 TradeStatus 0／9／4 同路徑：不寫 `payuni-query`、滿 4 天直接 expired、不寫 `expired_query_failed`，帳本 summary 另計 `notFound`（不計 `queryFailures`）。
  正控最近一次是 failed／no_sample、超過 36 小時、或紀錄讀不到 → 完全照上一句的預設行為。護欄：已存 `payuni_response`（notify／return 到過）的單
  回 03001 → 不改判、另按單號寫 `not_found_with_response`（error）；標過 `reconcile_unknown_at` 的單回 03001 → 不改判。其他 `QUERY0xxxx` 一律照預設。
- **PayUni 查詢正控**（`payuni-positive-control.ts`、表 `payuni_query_controls`）：併在每小時的 reconcile 端點，最近一次 success 未滿 23 小時
  就不跑，否則（無紀錄、失敗、無樣本、已滿 23 小時）本輪跑一次——成功約每天一次，失敗每小時重試。挑本環境最近一張 `completed`、
  `payuni_response->>Status = 'SUCCESS'`、`completed_at` 早於 1 小時前的單（剛付款的單 PayUni 可能還沒定案；develop 挑的是 sandbox 單；
  沒有就記 `no_sample`，不算成功），斷言查詢回 `Status=SUCCESS`
  且**同號**交易 `TradeStatus=1`（比對帳嚴格：不接受單筆缺 MerTradeNo、DataSource=B）。結果每次一列（時間、單號、outcome、reason），帳本
  summary 帶 `positiveControl`（ran／outcome／fresh／error／sampleCompletedAt）。失敗寫 `payuni-positive-control`／`control_failed`（error，去重到標處理；
  之後某輪正控 success 就自動標處理，本輪沒跑、沿用舊結果不算）；
  讀寫紀錄失敗只寫 warning（`control_read_failed`／`control_record_failed`），本輪一律不改判。樣本的付款完成時間記在
  `sample_completed_at`（summary 的 `positiveControl.sampleCompletedAt`）；**正式站**超過 14 天寫 warning `sample_stale`（不影響改判）——
  一直挑不到新樣本，代表新單可能都卡在 pending（例如送出的 MerTradeNo 與存的 `transaction_id` 不一致）。挑到 14 天內的樣本就自動標處理。
  sandbox（`PAYUNI_SANDBOX=true`，即 develop）不寫 `sample_stale`、既有的自動標掉：develop 沒有真實付款，樣本必然變舊，這則只會永久掛著。
  **收到「【PayUni查詢正控失敗・請開Claude查查詢層】」時**：開 Claude Code session，看告警 context 的 `failReason`——`query_status:QUERY01/02xxx`＝商店代號／金鑰／
  加解密或單號格式（查 Edge Secrets 的 `PAYUNI_*` 與 `PAYUNI_SANDBOX`、最近改過的建單／查詢程式）；`query_status:QUERY03001`＝已付款的單查不到，
  正是 03001 改判的前提失效，**先查單號格式**（`payment_orders.transaction_id` 與 PayUni 後台的商店訂單編號是否一致）；`trade_status:*`／
  `no_matching_trade`＝PayUni 回了別的狀態或別張單；`query_threw`＝HTTP／網路。修好後下一輪自動重試，成功了再把告警標已處理。
  確認第一個成功樣本：`select checked_at, outcome, trade_no, reason from payuni_query_controls order by checked_at desc limit 5;`
- **開通失敗告警自動收斂**（`resolve_order_open_alerts`）：同一張單「付了錢、沒開通」最多在三處各寫一則 error——
  notify／對帳查詢的 RPC 擲錯（`resolveOrderFromPayUni`「付款處理失敗，需人工介入」，`kind=process_failed`）、對帳收斂失敗
  （`reconcile-pending-payments`／`resolve_failed`）、heal 開通擲錯（`complete_paid_pending_orders`／`open_failed`）。之後不論由哪條路徑開通
  （heal、notify 重送、對帳查詢），訂單一變 `completed` 這些同單開通相關告警一起自動標處理；只標同單、訂單非 completed 不動。金額不符、找不到訂單、
  `unknown_trade_status` 不在此列，仍要人工標。對帳單筆例外的 warning（`reconcile-pending-payments`／`kind=reconcile_exception`）
  同樣在同單開通後自動標處理（第 9 波 S5）；同單轉 `expired`／`failed` 時也標（第 10 波 S2，只標這一種）；整批失敗告警與 reconcile_unknown_at／expired 寫入失敗不在此列。
- **持卡人級拒絕**（帶 `ResCode` 的 `CREDIT*`）單筆不告警：使用者自己看得到、可以重試。
- **warning**：對帳的單筆例外（標 expired 失敗、單筆查詢例外）——下一輪排程會自行重試，沒有持久後果。
  pg_cron 觸發的照片清理有物件刪不掉（`not_removed`）也是 warning。
- 「該不該寫告警」的三條件判準與去重規則（`logSystemAlertOnce`：鍵要含實體識別碼；商店級加 UTC 日期桶、burst 加小時鍵，
  沒人 resolve 時隔天／下一小時會再推）寫在 `supabase/functions/api/index.ts` 的 `logSystemAlert` 上方註解，這裡不重複。

## 補發漏發獎金

收到「【獎金未發】」告警時，開一個 Claude Code session 照本段處理（W6-23；以 service_role 在 SQL Editor 執行，目前沒有後台工具）。
兩種：【獎金未發・請開 Claude **補發**】＝系統發放失敗（錯誤、互鎖）；【獎金未發・請開 Claude **判定**】＝首次發獎被閘門擋下
（`context.kind=reward_gated`，第 9 波 S9；任務續約第 10 波 S1）——付款（或任務續約領取）後推薦關係有變動（`reason=changed_after`）、
推薦人資料兩處不一致（`referrer_mismatch`）或閘門判定出錯（`gate_error`），三代一筆都沒發，**一律走第 2 步交業主裁**。
資料維持原狀時自癒不會補；但暫時性的 `gate_error` 消失、或推薦資料修好（例如補回推薦連結）後，會員下次載入個人頁時自癒依現況重判，
可判定就**自動補發**（業主已裁「不補」並照〈裁「不補」〉記下的除外，第 11 波 S4），告警不會自行消失——補發後照第 4 步核銷（W10-6；業主 2026-12-19 Q4 維持）。`gate_error` 在後台沒有對應標籤（查帳依現況重判，
可能顯示「缺漏」），以告警為準，不要因後台寫「缺漏」就直接補。該事件若當初已發過部分代數（例如只補了第 1 代），之後被擋時其餘各代
**不另告警**，以後台推薦樹為準。

另有第三種：【獎金**可能**未發・請開 Claude **核對**】＝付款周邊整段逾時（第 11 波 S1），可能已自動補好，**先走下面「發獎逾時」**，不要直接從第 2 步補。

**已知限制（W9-24）**：某位有推薦碼的會員 R 的「會員資料推薦人」與推薦邊不一致時（`reason=referrer_mismatch`），R 推薦的會員（R 為第 1 代）
與其推薦的會員（R 為第 2 代）**每一筆付款（含續約）都會被擋、逐筆推一則**，直到把 R 修成一致——依〈補寫推薦連結〉以會員資料為準補寫
推薦邊（或依業主裁示改會員資料）。修好後自癒會重判，通過才自動補發；仍被時間條件擋住的不會補；已裁不補的不會補發。裁決逐筆記，
沒裁到的那幾筆修好後照舊自動補。預設推薦人帳號若處於此狀態，每筆首購補綁都會被擋，優先處理。
他們領取推薦王 credit（任務續約）的三代獎金同樣會被擋（第 10 波 S1）。
**已知限制（第 10 波 S1）**：任務續約的閘門與發獎是兩個語句、不鎖領取者的會員資料列（付款路徑先鎖會員資料再鎖訂閱，領取已先鎖訂閱，
再鎖會員資料會反序互鎖）。毫秒級視窗內若有人同時改推薦人，判定與發放可能看到不同快照（同付款路徑的已知限制，W9-15）。

**會員詢問（客服口徑，W9-21）**：被擋的事件推薦人看不到這筆獎金（任務進度照常會動）。裁決前回「這筆獎金審核中」；
原因涉及其他會員的推薦關係變動，**僅供內部、不對會員說**。業主裁補並補完後回「審核完成，獎金已入帳」；裁不補要**先照〈裁「不補」〉記進系統**，
再回「審核完成，這筆付款不符合發放條件」——只標處理沒記裁決，資料修好後點數仍會入帳，與這句矛盾。
任務續約（告警寫「任務續約 <8 碼>」）改用「這筆任務獎勵還在確認，確認後會通知您」，與提領「審核中」無關、不要混用；收尾回「確認完成，獎金已入帳」
或「確認完成，這筆不符合發放條件」（業主 2026-12-19 Q5）。

1. 找告警（`context` 有 `referee`、`generation`、`beneficiary`、`amount`、`subscription_id`／`claim_id`、`trade_no`、
   `sqlstate`、`sqlerrm`；訊息裡的任務續約只寫 `claim_id` 前 8 碼，完整值看 context——只有 8 碼時以
   `context->>'claim_id' like '<8碼>%'` 反查）：

   ```sql
   select id, created_at, message, context from public.system_alerts
    where (source in ('pay_referral_generations', 'apply_referral_side_effects', 'claim_referral_king_reward')
           and message like '【獎金未發%'   -- 同 source 的周邊寫入失敗另有手冊（見下面〈補寫推薦連結〉〈補計任務進度〉〈補綁預設推薦人〉〈補建推薦碼〉）
           or source = 'process_successful_payment' and severity = 'error')   -- 發獎逾時，走本節末「發獎逾時」
      and resolved_at is null
    order by created_at desc;
   ```

2. 先在後台推薦樹打開這位付款人（`referee`；任務續約為領取者），看該筆付款（或該筆任務續約）三代的判定：**「無法判定」**（付款後推薦人或推薦連結變過、
   含晚到開通（推薦人在付款後才實際寫入）、或付款單找不到訂閱）就停下回報業主——現況推薦關係已不是付款當下的樣子，照現況補可能補給換線後的新推薦人。
   資料維持原狀時，自癒對「無法判定」的事件同樣不補（同一閘門）；資料修好後自癒可能已自動補發（見本節開頭）。兩種情形告警都不會自行消失：業主裁「不補」就照下面〈裁「不補」〉記下裁決（會一併標處理），**不要只標處理**；
   任務續約的 `gate_error` 告警若 `context.recipients` 為 null，代表當時收獎人查詢本身出錯（閘門一律擋）：先以 `referral_award_chain` 重查，第 1 代為 null（領取者沒有推薦人）就無錢可補，直接第 4 步核銷；
   裁「照現況補」才走第 3 步。
   **`reason=gate_error` 的【判定】告警一律視同「無法判定」停下回報業主**——後台此時可能顯示「缺漏」而非「無法判定」，不要依後台字面直接補（見本節開頭）。
   顯示**「已裁不補」**的是業主裁過的，停手，不補。
   不是無法判定，才以 `referral_award_chain` 回的收獎人為準（`beneficiary` 只是第 1 代；第 2、3 代不要自己沿
   `referral_edges` 找——chain 與發獎函式同一套讀法與成環停發條件）：

   ```sql
   select generation, recipient_id, stop_reason from public.referral_award_chain('<referee>');
   ```

   再查這一代是否已補上（會員載入個人頁的自癒、或他人先處理）。`generation` 為 null 的是三代整批失敗
   （`source` 為 `apply_referral_side_effects`，或任務續約的 `claim_referral_king_reward`），三代都要查：

   ```sql
   select generation, user_id, amount from public.reward_transactions
    where referee_user_id = '<referee>' and type = 'referral_reward'
      and subscription_id is not distinct from '<subscription_id>'::uuid
      and source_claim_id is not distinct from '<claim_id>'::uuid;
   ```

3. 沒有就依同一冪等鍵補一列（點數取 context 的 `amount`）。冪等唯一索引保證自癒與人工任一方先寫，另一方撞索引、
   不會重複發。**整段一次貼上執行**：先鎖付款人（與裁決同一把鎖）再檢查，裁決正在進行時才不會兩邊都成立；鎖與插入不可併成同一句。
   INSERT 最後一行是前置條件：**插入 0 列＝業主已裁不補**，停手；業主改裁要補，先照〈裁「不補」〉撤回再跑。
   報 `55P03`（等鎖逾時）或 `40P01`（互鎖）＝沒寫入，`rollback;` 後整段重跑：

   ```sql
   begin isolation level read committed;
   set local lock_timeout = '3s';
   select id from public.profiles where id = '<referee>' for update;
   insert into public.reward_transactions
     (user_id, type, amount, generation, referee_user_id, subscription_id, source_claim_id,
      description, referee_name, referee_referrer_name)
   select '<beneficiary>', 'referral_reward', <amount>, <generation>, '<referee>',
           '<subscription_id>', null, '推薦獎勵（第 <generation> 代，人工補發）',
           (select name from public.profiles where id = '<referee>'),
           <第 1 代填 null；第 2、3 代填第 1 代推薦人的姓名>
    where not public.referral_reward_ruled_no_pay('<subscription_id>', null);
   commit;
   -- 補好了沒，看這段結果
   select r.ruled_no_pay, rt.generation, rt.user_id, rt.amount
     from (select public.referral_reward_ruled_no_pay('<subscription_id>', null) as ruled_no_pay) r
     left join public.reward_transactions rt
       on rt.referee_user_id = '<referee>' and rt.type = 'referral_reward' and rt.subscription_id = '<subscription_id>'
    order by rt.generation;
   ```

   **最後的查詢看到該代的列才算補好**，不要只看 INSERT 的回報（有些工具不顯示插入幾列）。`ruled_no_pay` 為 true 又沒有該代的列＝已裁不補，沒有入帳。

   任務續約路徑改成 `subscription_id` 填 null、`source_claim_id` 填 context 的 `claim_id`，INSERT 最後一行與查詢裡的裁決判斷都改
   `(null, '<claim_id>')`，查詢的 `rt.subscription_id = '<subscription_id>'` 改 `rt.source_claim_id = '<claim_id>'`。
   被擋告警（`kind=reward_gated`）的 context 沒有 `amount`／`generation`／`beneficiary`：點數取
   `select referral_reward_amount from public.reward_config where id = true`，收獎人與代數取第 2 步 `referral_award_chain`。

4. 標成已處理：`update public.system_alerts set resolved_at = now() where id = '<告警 id>';`
   這只表示告警看過了，**不等於裁「不補」**。

### 裁「不補」

業主裁不補時照這裡做（第 11 波 S4；W10-15）。系統以事件為單位記下裁決，之後推薦資料怎麼變，自癒都不發這筆的三代獎金；
推薦碼、推薦連結、任務計數、推薦王照常補，同一會員的其他付款與任務續約不受影響。只收兩種告警：【獎金未發・請開 Claude **判定**】，
以及「發獎逾時」中閘門目前仍不放行的。【獎金未發・請開 Claude **補發**】是系統發放失敗、屬於應發，會被拒絕。

**已知限制**：已有部分代數入帳的事件不能裁不補；推薦資料修好後，其餘各代仍會自動補。遇到就停下回報業主。

**執行前提**：確認正式站 migration、Edge、前端都已換到含 `20261225000002` 的版本，後台先重新整理，才可執行 `rule_reward_no_pay`。
舊版後台不認得「已裁不補」，打開該會員的付款明細會壞掉。

1. 先預覽（唯讀），把會員、付款時間、金額、被擋原因、已發獎金回報業主：

   ```sql
   select * from public.reward_ruling_preview('<告警 id>');
   ```

   0 列＝不是可裁的告警。`gated_reason` 是當時原因，`gate_now` 是現況（null＝已放行，會員下次載入個人頁就會補，要裁得快）；
   `existing_rewards` 不是 `[]` 就停下回報業主；`active_ruling_id` 有值＝已裁過。
2. 業主同意後執行；第二個參數照抄預覽的 `identifier`（付款＝單號、任務續約＝完整 `claim_id`、查無單號＝訂閱 id），第三個寫原因：

   ```sql
   select public.rule_reward_no_pay('<告警 id>', '<identifier>', '<業主裁決日期與原因>');
   ```

   對不上、已有獎金入帳、或不是可裁的告警都會報錯，**什麼都不寫**。「正被其他作業使用」（`55P03`）＝付款、自癒或標處理正在跑，同樣沒寫入，稍後重跑。
   成功時同事件的【判定】告警一併標處理；重複執行回 `already_ruled: true`。「發獎逾時」告警**不會**被標掉，任務、推薦碼、推薦連結核對完再照第 4 步核銷。
   以前只標處理、沒記裁決的，用同一則告警 id 補記即可。

**撤回**（業主改裁要補）：

```sql
select public.revoke_reward_no_pay(
  (select id from public.referral_reward_rulings where identifier = '<identifier>' and revoked_at is null),
  '<identifier>', '<改裁日期與原因>');
```

回傳的 `gate_now` 為 null＝會員下次載入個人頁自癒就會補；有值＝仍被擋，要補走上面第 3 步。裁決紀錄保留（`revoked_at`、`revoke_note`）。

### 發獎逾時（【獎金可能未發・請開 Claude 核對】）

`source=process_successful_payment`、`severity=error`（第 11 波 S1；W11-9）。付款開通後，周邊整段（三代獎金、任務進度、首購推薦碼，以及
首購或換推薦人時的推薦連結）因資料庫逾時一起回滾，付款與會籍不受影響。同 source 的 warning 是其他錯誤，不走這裡。`context` 有 `user_id`（付款人）、
`subscription_id`、`trade_no`、`sqlstate`、`sqlerrm`（`due to statement timeout`＝逾時；`due to user request`＝有人手動取消查詢，處理相同）。

1. 先查是否已補齊（notify／對帳開通後會立刻自癒一次；會員載入個人頁也會）：

   ```sql
   select public.referral_heal_gate_ok('<user_id>',
            (select completed_at from public.payment_orders where transaction_id = '<trade_no>')) as gate_ok,
          (select referred_by_user_id from public.profiles where id = '<user_id>') as referrer_id,
          exists (select 1 from public.referral_codes where user_id = '<user_id>' and status = 'active') as has_code;
   select generation, recipient_id, stop_reason from public.referral_award_chain('<user_id>');
   select generation, user_id, amount from public.reward_transactions
    where referee_user_id = '<user_id>' and type = 'referral_reward' and subscription_id = '<subscription_id>';
   select referrer_user_id from public.referral_edges where referee_user_id = '<user_id>';   -- 推薦連結
   select h.first_month_key from public.referral_pair_history h
    where h.referee_user_id = '<user_id>'
      and h.referrer_user_id = (select referred_by_user_id from public.profiles where id = '<user_id>');
   ```

   **已補齊**＝有推薦碼、`referral_award_chain` 每一代有收獎人（`stop_reason='none'`）的都有獎金列（或已裁不補：`referral_reward_ruled_no_pay('<subscription_id>', null)` 為 true）、任務有配對紀錄、
   推薦連結等於 `referrer_id`（查無列或指向別人都算缺）。`referrer_id` 為 null（沒有推薦人）時本來就沒有獎金、任務與推薦連結，只看推薦碼。已補齊 → 照上面主流程第 4 步核銷（告警不會自動消失）。
2. **沒補齊、`gate_ok` 為 false**＝這筆會被首次發獎閘門擋下（原本的【獎金未發・請開 Claude 判定】已隨逾時回滾，所以只看得到這則）：
   自癒不會補，重新載入個人頁也沒用。**不要直接補發**，照主流程第 2 步的「無法判定」停下回報業主；裁補才走主流程第 3 步，
   裁不補照〈裁「不補」〉記下（這則告警要等下面幾項也核對完才標處理）。
   缺推薦碼看〈補建推薦碼〉、缺任務看〈補計任務進度〉、**缺推薦連結看〈補寫推薦連結〉**（只被閘門擋時連結照寫，逾時才會一起沒寫；
   漏補的話，這位會員推薦的人之後每筆付款都會被閘門擋下）。
3. **沒補齊、`gate_ok` 為 true**：請付款人重新載入個人頁；等不到人時，回報業主同意後手動跑同一支自癒
   `select public.repair_orphaned_payments('<user_id>');`（冪等，不會重複發）。再跑一次本小節第 1 項確認補齊才核銷；仍缺的照主流程第 2、3 步、
   〈補建推薦碼〉〈補計任務進度〉〈補寫推薦連結〉補。

以下五節同一格式：何時看到 → 先讀哪些 context 鍵 → 步驟 → 完成後怎麼確認。**動資料的步驟（insert／update）先把要執行的 SQL
與查到的現況回報業主，同意後才執行**；只查詢、標處理不必等。告警去重只留第一次的 `sqlerrm`，要看當下錯誤就請會員重新載入
個人頁（觸發自癒）後看資料庫 log 的 warning。

## 補寫推薦連結

**何時看到**：LINE「【推薦連結未寫入・請開 Claude 補寫】單號 …：之後二代三代獎金會漏發。」（`source=apply_referral_side_effects`、
`context.step=referral_edge`）。這位會員付款時推薦人已在，但 `referral_edges` 沒寫成；之後**以這位會員為第 1 代推薦人**的付款，
第 2、3 代都會查不到人而靜默不發。這不會自癒（`repair_orphaned_payments` 沿推薦邊找第 2、3 代缺漏，這位會員的邊缺列就找不到）；而且推薦邊缺列時，以這位會員為第 1、2 代的付款在自癒與後台都判「無法判定」、整筆不補，補寫連結後才恢復。

**context**：`user_id`（會員）、`referrer_id`（付款當下的推薦人）、`subscription_id`、`trade_no`、`sqlstate`、`sqlerrm`。

1. 確認推薦人沒再變：`select referred_by_user_id from public.profiles where id = '<user_id>';` 不等於 `referrer_id` 就停下回報業主。
   再查連結現值：`select referrer_user_id from public.referral_edges where referee_user_id = '<user_id>';`——**已有一列且指向別人**
   （舊推薦人，換線沒寫成）就停下回報業主：這時之後的二代三代不是「沒發」而是**發錯人**，第 3 步的「缺幾代」查詢抓不到，要改逐筆比
   `reward_transactions` 的收獎人與 `referral_award_chain`。查無列才往下。
2. 補寫連結（與 `apply_referral_side_effects` 3b 同一句；先回報業主）：

   ```sql
   insert into public.referral_edges (referee_user_id, referrer_user_id, referral_code_id)
   values ('<user_id>', '<referrer_id>',
           (select id from public.referral_codes where user_id = '<user_id>' and status = 'active' limit 1))
   on conflict (referee_user_id) do update
     set referrer_user_id = excluded.referrer_user_id, referral_code_id = excluded.referral_code_id
     where referral_edges.referrer_user_id is distinct from excluded.referrer_user_id;
   ```

3. 找出告警之後、以這位會員為第 1 代推薦人的付款有沒有缺第 2、3 代（後台推薦樹這位會員的下游節點標「付款未發獎」，或逐位查）：

   ```sql
   select p.id as referee, s.id as subscription_id, rt.generation,
          public.referral_reward_ruled_no_pay(s.id, null) as ruled_no_pay
     from public.profiles p
     join public.subscriptions s on s.user_id = p.id and s.created_at >= '<告警 created_at>'
     left join public.reward_transactions rt
       on rt.referee_user_id = p.id and rt.subscription_id = s.id and rt.type = 'referral_reward'
    where p.referred_by_user_id = '<user_id>'
    order by s.created_at, rt.generation;
   ```

   判讀：每組 `(referee, subscription_id)` 應有 generation 1～3；缺的那代再以 `referral_award_chain('<referee>')` 確認該代
   有收獎人（`stop_reason='none'`）才算漏發——該代本來就沒人（`no_referrer`）或成環停發（`cycle`）不補；
   `ruled_no_pay` 為 true 的是業主已裁不補，也不補。
4. 缺的照〈補發漏發獎金〉第 2、3 步補（收獎人以 `referral_award_chain` 為準）。
5. **確認**：`select referrer_user_id from public.referral_edges where referee_user_id = '<user_id>';` 等於 `referrer_id`；標告警處理。

## 補計任務進度

**何時看到**：LINE「【任務進度未計・請開 Claude 核對】單號 …：推薦人任務少計一位。」（`context.step=task_king`）。
付款時「新推薦人數 +1」與推薦王對帳整段沒寫成（`referral_pair_history`、`task_progress`、推薦王 credit 一起回滾）。
**多數情況核對後只需標處理、不動資料**：推薦王由同一推薦人之後任何一筆付款的對帳補上；新推薦人數會在**這位會員下一次付款**時
被當成第一次而補計（月份記在那次付款的月份，可能晚一個月以上）。

**context**：`user_id`（會員）、`referrer_id`（推薦人）、`subscription_id`、`trade_no`。

**首次發獎被閘門擋下的事件（第 9 波 S9，業主 Q2「只擋錢」）**：三代不發，但新推薦人數 +1 與推薦王對帳**照做**，記給**現況**第 1 代。
付款人本人在付款後被別的路徑改了推薦人時，這筆會記給現況推薦人而不是付款當下那位。業主裁「記錯人」時的撤銷：刪該配對
（`delete from public.referral_pair_history where referrer_user_id = '<現況推薦人>' and referee_user_id = '<user_id>'`）、
把 `task_progress` 該月桶移除這位會員並 `total_referrals - 1`、作廢因此多發且**尚未領取**的推薦王 credit（已領取者另報業主）；
再依第 2 步以付款當下那位推薦人手動補。每一步先回報業主、同意才執行。

1. 查是否已補計：

   ```sql
   select first_month_key from public.referral_pair_history
    where referrer_user_id = '<referrer_id>' and referee_user_id = '<user_id>';
   select key as month_key from public.task_progress, jsonb_each(monthly_referrals)
    where user_id = '<referrer_id>' and value ? '<user_id>';
   ```

   任一有結果＝已補計（之後的付款補上了）→ 直接到第 4 步。
2. 都沒有：回報業主兩個選項——等這位會員下次付款自動補計（月份記在那次），或現在以原付款月份手動補。業主選等就到第 4 步；
   選手動補，月份＝付款時點的台北月（`to_char(<付款 completed_at> at time zone 'Asia/Taipei', 'YYYY-MM')`），
   執行（與 `apply_referral_side_effects` 3d 同一段寫法：**只有 pair-history 插得進去才 +1**——第 1 步查完到執行前若已被
   下次付款補計，`on conflict do nothing` 後不會再 +1）：

   ```sql
   do $$
   begin
     insert into public.referral_pair_history (referrer_user_id, referee_user_id, first_month_key)
     values ('<referrer_id>', '<user_id>', '<YYYY-MM>') on conflict do nothing;
     if found then
       insert into public.task_progress (user_id, total_referrals, monthly_referrals)
       values ('<referrer_id>', 1, jsonb_build_object('<YYYY-MM>', jsonb_build_array('<user_id>')))
       on conflict (user_id) do update set
         total_referrals   = task_progress.total_referrals + 1,
         monthly_referrals = jsonb_set(task_progress.monthly_referrals, array['<YYYY-MM>'],
           coalesce(task_progress.monthly_referrals -> '<YYYY-MM>', '[]'::jsonb) || to_jsonb('<user_id>'::text)),
         updated_at = now();
     end if;
   end $$;
   ```

3. 手動補了才做：對帳推薦王（會補發推薦王 credit，與第 2 步一起回報；門檻讀設定，不寫死）：

   ```sql
   select public.reconcile_king_credits('<referrer_id>', '<YYYY-MM>',
     (select referral_king_monthly_threshold from public.reward_config where id = true));
   ```

4. **確認**：第 1 步查得到列；標告警處理。

## 補綁預設推薦人

**何時看到**：LINE「【預設推薦人未套用・請開 Claude 補綁】單號 …：會員無推薦人、不發獎金。」（`context.step=default_referrer`）。
首購沒填推薦碼、應自動綁定預設推薦人（規格書 §7.4），但寫入失敗；這位會員目前沒有推薦人，這筆與之後的付款都不發三代獎金。
一般續約不會再套預設推薦人，要到他下一次選新約才可能補上。

**context**：`user_id`、`subscription_id`、`trade_no`、`sqlstate`、`sqlerrm`。

1. 確認仍沒有推薦人：`select referred_by_user_id from public.profiles where id = '<user_id>';` 已有值就到第 4 步。
2. 確認預設推薦碼現況（是付款當下那個碼、推薦人未停權、不是會員自己）：

   ```sql
   select default_referrer_code from public.reward_config where id = true;
   select * from public.validate_referral_code('<預設碼>');   -- 有效才回推薦人；停權或無此碼回空
   ```

   推薦人就是 `<user_id>` 本人（自我推薦）就停下回報業主。
3. 回報業主（補綁後該筆付款的三代獎金也要補），同意後：以付款時點補綁（`referred_by_changed_at` 記付款時點，自癒才補得到那筆）。
   **`set_config` 與 `update` 必須在同一個交易**（第三參數 `true`＝只在本交易有效；分開執行或用 `false` 會讓時點沒生效、
   或殘留到同連線之後的推薦人變更）——

   ```sql
   begin;
   -- 時點用子查詢取，不要手貼：Dashboard 顯示的精度可能少於微秒，貼錯會讓本人那筆在推薦樹查帳變「無法判定」
   select set_config('uknow.referred_by_changed_at',
     (select completed_at::text from public.payment_orders where transaction_id = '<trade_no>'), true);
   update public.profiles
      set referred_by_user_id = (select referrer_user_id from public.validate_referral_code('<預設碼>')),
          referred_by_code = '<預設碼>', referred_by_is_default = true
    where id = '<user_id>' and referred_by_user_id is null
      and exists (select 1 from public.validate_referral_code('<預設碼>'))   -- 碼在第 2 步後被停用就不寫出空推薦人
      and (select referrer_user_id from public.validate_referral_code('<預設碼>')) <> '<user_id>';
   commit;
   ```

   再請會員重新載入個人頁（`repair_orphaned_payments` 會補推薦連結、三代獎金與任務進度），或依〈補發漏發獎金〉手動補。
   以付款時點補綁時，本人這筆仍照補；但若第 1、2 代在這筆付款之後才換過推薦人，自癒同樣不補（見〈補發漏發獎金〉第 2 步）。
4. **確認**：`referred_by_user_id` 有值、該筆付款三代依 `referral_award_chain` 已發（後台推薦樹這筆付款照常判定，
   不是「無法判定」——`referred_by_written_at` 記補綁當下，但推薦人變動時點等於這筆付款時點，閘門視為本人這筆寫的）；標告警處理。

## 補建推薦碼

**何時看到**：兩種來源。(1) 付款時建推薦碼失敗的 warning（`source=apply_referral_side_effects`、`context.step=referral_code`，**不推 LINE**）。
平常 `repair_orphaned_payments` 會在會員載入個人頁時補建；但付款人或第 1、2 代的推薦人在該筆付款後變動過時，自癒閘門會整筆擋下，
連推薦碼也不補（第 9 波 S4，W9-13）。(2) 因此 repair 跑完仍缺碼時寫 **error**（推 LINE）「【推薦碼未建立・請開 Claude 補建】單號 …」
（`source=repair_orphaned_payments`、`context.kind=referral_code_missing`、`referee`、`trade_no`，第 9 波 S9）。同會員寫過一次、且其後沒有新開通的
訂閱就不再寫——**不論是否已標處理**，所以標處理前先把碼補好或確認業主裁定不補；同一次 repair 若補發本身失敗，會與
`repair_orphaned_payments` 的失敗告警並存。

**context**：warning 為 `user_id`、`subscription_id`、`step`；error 為 `kind=referral_code_missing`、`referee`（會員）、`trade_no`（最新一筆已完成單）。

1. 找告警：

   ```sql
   select id, created_at, context from public.system_alerts
    where ((source = 'apply_referral_side_effects' and context->>'step' = 'referral_code')
        or (source = 'repair_orphaned_payments' and context->>'kind' = 'referral_code_missing'))
      and resolved_at is null
    order by created_at desc;
   ```

2. 確認仍缺：`select id, code, status from public.referral_codes where user_id = '<user_id>';` 已有 active 碼就跳到第 4 步。
   仍缺時，回報業主要一併說明：這通常是自癒閘門擋下的情形（後台推薦樹該會員的付款多半判「無法判定」），三代獎金也不會自動補，
   要另依〈補發漏發獎金〉第 2 步處理。
3. 回報業主，同意後補建：

   ```sql
   insert into public.referral_codes (user_id, code, status, subscription_id)
   values ('<user_id>', public.generate_referral_code(), 'active', '<subscription_id>');
   ```

4. **確認**：該會員有一筆 active 推薦碼、會員端推薦頁看得到；標告警處理。

## 已付款未開通

**何時看到**：LINE「【已付款未開通・請開 Claude 處理】單號 …：會員已付款但自動開通失敗。」（`source=complete_paid_pending_orders`、
`context.kind=open_failed`）。PayUni 已回 SUCCESS，但自動開通（`complete_paid_pending_order`）擲錯；每小時的對帳與會員載入
個人頁都會自動重試，**之後不論由哪條路徑開通（heal、notify、對帳查詢），這則與同單的「付款處理失敗」、`resolve_failed`
會一起自動標處理**（`resolve_order_open_alerts`）——還沒標，代表仍在失敗。

**context**：`order_id`、`trade_no`、`sqlstate`、`sqlerrm`。

1. 查訂單現況：`select status, completed_at from public.payment_orders where id = '<order_id>';` 已 `completed` 就跑
   `select public.resolve_order_open_alerts('<order_id>');`（同單開通相關告警一起標掉，回傳標掉的列數；單是 `pending`／查無時回 0、
   不動任何列；`expired`／`failed` 只標對帳例外 warning），不要手寫 `update system_alerts`。自癒寫告警後已會再收斂一次（第 9 波 S1），仍看到的多半是毫秒級殘餘窗口留下的誤報。
2. 依 `sqlerrm` 判斷原因（資料錯誤、約束、函式錯誤）；`40P01`／`40001` 是暫時性，等下一輪；`57014` 是逾時或被取消（開通已整段回滾；告警「原因」只寫事實，後續看這裡），偶發等下一輪，反覆出現就查開通途中等的鎖或慢查詢。Edge 經 PostgREST 呼叫 RPC，實際的 `statement_timeout` 是 **8 秒**（2026-12-19 兩站 `pg_roles` 實測：`service_role` 無自身設定、`authenticator`＝8s，`authenticated`＝8s、`anon`＝3s；**8s 是推論**——PostgreSQL 的角色設定只在登入角色生效，`SET ROLE service_role` 不套用其 rolconfig，所以沿用 `authenticator` 的）；SQL Editor／postgres 直連是 2min，在那裡重跑不會逾時、不代表 Edge 路徑沒問題。查法：`select rolname, rolconfig from pg_roles where rolname in ('service_role','authenticator','authenticated','anon');`連續幾輪失敗看
   `GET /internal/scheduler-health` 的 reconcile `healFailedStreak`。
3. 修好原因後（動資料或程式都先回報業主；重跑會開通訂閱並發獎，也要先回報）可立即重跑一次：`select public.complete_paid_pending_order('<order_id>');`
   回 `completed` 即成功；`amount_mismatch` 改走金額不符的人工裁決。
4. **確認**：訂單 `completed`、`subscriptions` 有一列 `source_payment_order_id = '<order_id>'`；告警已自動標處理（或手動標）。

## 排程

| 排程（`cron.job`） | 時間（UTC） | 做什麼 | 來源 |
|---|---|---|---|
| `reconcile-pending-payments` | `7 * * * *` | `invoke_internal_endpoint('reconcile')` → `POST /internal/reconcile-pending-payments`（先跑 heal：逐筆自癒待開通單，結果寫進帳本 `summary.heal`） | `20261112000001`、`20261115000001` |
| `purge-orphan-listing-photos` | `17 19 * * *` | `invoke_internal_endpoint('purge-photos')` → `POST /internal/purge-orphan-listing-photos`；實刪看 Edge secret `PHOTO_PURGE_LIVE` | `20261112000001` |
| `prune-scheduled-job-runs` | `41 4 * * *` | 帳本 90 天清理 | `20261112000001` |
| `prune-payment-checkout-events` | `53 4 * * *` | 付款頁事件 90 天清理 | `20261224000001` |
| `prune-rate-limits` | `17 * * * *` | 限流計數清理 | `20261017000001` |
| `purge-stale-referral-invites` | `23 3 * * *` | Email 邀請空殼帳號清理 | `20261025000011` |

- **為什麼對帳與照片清理不用 GitHub 排程觸發**：GitHub 會大量跳過整點排程，對帳 24 小時只跑 3 次。pg_cron 在同一個 DB 上 48/48 準時，啟動延遲最大 0.23 秒（2026-11-04 正式站實測）。
- **pg_net 是非同步的**：`cron.job_run_details` 只記「請求排進佇列」，端點有沒有做完要看帳本 `scheduled_job_runs`。pg_net 的 `timeout_milliseconds` 設 150000，不會重試。
- **憑證**：URL 與 `x-internal-secret` 放在 Vault 的 `uknow_api_base_url`、`uknow_internal_secret` 兩筆，各環境由人建立，不寫進 migration。設定順序見 `docs/supabase-setup-checklist.md`〈步驟 8：pg_cron 排程的 Vault 憑證〉。
- **Vault 缺值**：寫一列 `skipped/vault_missing`，不送請求。拋棄式分支就是這樣空轉。
- **pg_net 權限**（W5-31，接受平台預設）：
  - anon／authenticated 在 SQL 層有 `net` 的權限，postgres 角色收不回來。
  - PostgREST 不暴露 `net`，經 REST 碰不到。
  - 本案函式都已 revoke，vault 不可讀。
  - 由 `scheduled-job-runs.test.ts` 釘住。
- **GitHub 看門狗兼後備觸發**：`reconcile-payments.yml` 每小時一次，`purge-listing-photos.yml` 每日一次。
  - 判準在 `scripts/scheduler-watchdog.py`：
    - pg_cron 對帳的完成列超過 90 分鐘就由 GitHub 補跑；超過 150 分鐘（連漏兩輪，W5-45）才推 LINE；
    - 照片清理的 pg_cron 完成列超過 26 小時，就由 GitHub 補跑並推 LINE；
    - 停擺告警以 6 小時節流；
    - 人為停用每日推一則；
    - 照片清理的開關不一致推 LINE P2。
  - 業務失敗（例如 `query_all_failed`）也算完成，不會觸發補跑。
- **一鍵停／恢復**（正式站 SQL Editor）：

  ```sql
  select public.pause_scheduled_jobs();   -- 只切 active=false，排程列保留；看門狗接手並每日提醒「人為停用中」
  select public.resume_scheduled_jobs();
  ```

  函式壞掉時的備援：

  ```sql
  select cron.alter_job(job_id := jobid, active := false)
    from cron.job where jobname in ('reconcile-pending-payments', 'purge-orphan-listing-photos');
  ```

  直接 `cron.unschedule` 也可以，但看門狗會判成「排程不存在」並推 P1。要補回時重跑 `20261112000001` 檔尾的三段 `cron.schedule`。
- **準時度量測**（W4-26，晉升後 24～48 小時由主 session 跑）：
  - `cron.job_run_details` join `cron.job`：pg_cron 有沒有準時排進請求。
  - `scheduled_job_runs`：端點有沒有做完。判準以這張為準：pg_cron 完成列 24 小時 ≥ 23 列，相鄰間隔 ≤ 70 分鐘，`trigger='github'` 補跑為 0，`abandoned` 為 0。
  - `net._http_response`：非 200 為 0（只保留約 6 小時）。

## 會員說付款頁打不開

**何時看這裡**：會員反映按了付款卻打不開，或收到 LINE「【付款頁多次沒結果・請開 Claude 處理】單號末 6 碼 …」
（`source=checkout_repeated_no_result`）：同一會員 30 分鐘內第 3 次建單，都沒有付款結果。銀行拒絕不算。
一人一天（台灣日）最多一則，標處理後同日也不再推；會員付款成功後自動標處理。
推播沿用 GitHub 排程，通常 1～2 小時、最久 6 小時多。

**先看後台「系統告警」這則是否已標處理**：已標就是會員後來付成了，不用再聯絡。
LINE 撈告警不看是否已處理，會員付成後仍可能收到這則推播。

### 1. 先問會員四件事

1. **截圖**：卡住的畫面，要看得到網址列。
2. **時間**：大約幾點幾分按的付款。
3. **網路**：行動網路（哪一家電信）還是 Wi-Fi。
4. **有沒有輸入過卡號，或收到刷卡通知**。有的話先請會員**不要再付**，用第 3 步查這張單有沒有付成。

畫面是統一金流的「發生錯誤，請稍後再試」時：付款網址不帶訂單資料開啟（載入途中改用 Safari 開、直接貼網址）就會出現，
**不等於付款系統故障**。請會員回 Uknow 重新按付款。

### 2. 給會員的訊息

> 您好，付款頁打不開可能和當下的網路有關，請試試：
> 1. 換一個網路：用行動網路的請改連 Wi-Fi，用 Wi-Fi 的請改用行動網路。
> 2. 重新開啟 Uknow，登入後再按一次「前往統一金流付款」。
> 3. 如果您輸入過卡號，或收到刷卡通知，請先不要再付，把通知畫面傳給我們，我們先確認有沒有扣款。
>
> 還是打不開的話，請傳：卡住的畫面截圖、大約時間、用的是哪一家電信或 Wi-Fi。

依據：2026-12-23 一位會員 7 分鐘內建單 5 次都沒付成，同一支手機改連 Wi-Fi 後付款成功。
最可能是當時的行動網路連不到統一金流（推論，未證實）。

### 3. 查卡在哪一步

單號從告警的 context（`tradeNo`）拿；會員反映的，用 Email 找：

```sql
select o.transaction_id as 單號, o.status, o.created_at at time zone 'Asia/Taipei' as 建單時間
from public.payment_orders o join auth.users u on u.id = o.user_id
where u.email = '<會員 Email>' order by o.created_at desc limit 10;
```

把 `<單號>` 換掉再跑，會列出該會員前後 24 小時內的每一張單：

```sql
with target as (
  select user_id, created_at from public.payment_orders where transaction_id = '<單號>'
), o as (
  select p.id, p.transaction_id, p.status, p.created_at,
    exists (
      select 1 from public.payment_orders n
      where n.user_id = p.user_id and n.created_at > p.created_at
        and n.created_at < p.created_at + interval '24 hours'
    ) as reordered
  from public.payment_orders p join target t on t.user_id = p.user_id
  where p.created_at between t.created_at - interval '24 hours' and t.created_at + interval '24 hours'
), e as (
  select o.id,
    min(c.created_at) filter (where c.step = 'submit') as submit_at,
    min(c.created_at) filter (where c.step = 'leave') as leave_at,
    min(c.created_at) filter (where c.step = 'back') as back_at,
    max(c.user_agent) as user_agent
  from o left join public.payment_checkout_events c on c.order_id = o.id
  group by o.id
)
select o.transaction_id as 單號, o.status as 訂單狀態,
  o.created_at at time zone 'Asia/Taipei' as 建單時間,
  case
    when coalesce(e.submit_at, e.leave_at, e.back_at) is null
      then '無法判斷：紀錄沒送到，或頁面是舊版'
    when e.leave_at is null and e.back_at is null then '多半卡在開啟統一金流頁'
    when e.leave_at <= e.submit_at + interval '10 seconds' and e.back_at is null and not o.reordered
      then '多半已到統一金流頁'
    else '無法區分：可能等不到而關掉，也可能到了又回來'
  end as 判讀,
  round(extract(epoch from e.leave_at - e.submit_at)::numeric, 1) as 離開距送出秒數,
  e.back_at is not null as 有回到結帳頁, o.reordered as 之後又建新單, e.user_agent as 裝置與瀏覽器
from o join e on e.id = o.id
order by o.created_at;
```

- **先看訂單狀態**：`completed` 就是付成了，不用看判讀。會員說刷過卡但不是 `completed`：不要請會員再付，
  先等每小時的對帳，或開 Claude 查〈已付款未開通〉。
- 判讀只是推測，不能當成「沒扣款」的依據。iPhone 換頁時 `leave` 是否一定送得出來還沒驗證，
  所以 iPhone 的「多半卡在開啟統一金流頁」要再打折扣。
- 連線很快失敗、瀏覽器跳出自己的錯誤頁（例如「無法連上這個網站」）時，結帳頁一樣算離開，會被判成「多半已到統一金流頁」。
  以會員截圖為準。
- 事件只留 90 天。

### 4. 查會員用哪一家電信

會員說不清楚時才查。事件表不記 IP，要看 Edge 的執行紀錄（`function_edge_logs`），保存期約 7 天（2026-12-23 實查），**盡早查**。
請 Claude 用 Supabase MCP `query_logs` 跑（唯讀；第 11 波正式站實跑可跑）。每次時間窗最多 24 小時，用 `iso_timestamp_start`／`iso_timestamp_end`（UTC）指定，
拿第 3 步的建單時間對 `timestamp`（相差約 0.1 秒）：

```sql
select timestamp,
       log_attributes['request.cf.asOrganization'] as network,
       log_attributes['request.headers.user_agent'] as ua,
       cityHash64(log_attributes['request.headers.cf_connecting_ip']) as ip_hash
from logs
where source = 'function_edge_logs'
  and event_message like 'POST%payuni/prepare%'
order by timestamp
```

- `network` 是 IP 所屬網路業者的英文名（例 Taiwan Mobile、Chunghwa Telecom），**看不出是 Wi-Fi 還是行動網路**，這點仍要問會員。
- `ip_hash` 相同＝同一個 IP。只比對雜湊，不要印出 IP，也不要寫進 repo、告警或給統一金流的訊息。
- `ua` 有 `Line/` 是 LINE 內建瀏覽器，有 `GSA/` 是 Google App。
- Dashboard 的 Logs Explorer 語法不同，這段沒在那裡試過。

### 5. 給統一金流的範本

同一時段有**兩位以上**會員、或換網路也打不開時才需要問。不要附姓名、Email、電話、身分證字號。

> 您好，我們是 Uknow（商店代號：＿＿＿）。會員從我們網站開啟整合式支付頁時打不開，請協助查詢是否有收到請求。
> - 商店訂單編號：＿＿＿（可列多筆）
> - 時間：＿＿＿年＿月＿日＿時＿分（台灣時間）
> - 裝置與瀏覽器：＿＿＿（例：iPhone／Safari）
> - 網路：＿＿＿（例：某電信行動網路；換 Wi-Fi 後正常／仍打不開）
> - 現象：＿＿＿（例：一直停在載入中，沒有出現付款頁）
>
> 想請教：這幾筆貴公司有沒有收到開啟付款頁的請求？當時該網路或貴公司服務有沒有異常？

### 6. 收尾

會員付成後告警會自動標處理。少數情況不會自動標（告警寫入的同時剛好付成），查到訂單已 `completed` 就手動標。
會員決定不付，或已聯絡完：在後台「系統告警」把這則標處理。

## 付款頁探測

`.github/workflows/checkout-probe.yml`＋`scripts/probe-checkout.py`：用專用測試帳號在正式站走
「登入 → 結帳頁 → 按付款 → 統一金流付款頁有打開」。觸發：正式站 Edge 部署後、每天 09:17（台北）、手動。

- **永遠不付款**：到付款頁就停，不填卡號、不送出。測試帳號也**永遠不要手動付款**。
- **綠燈的意思**：只代表「登入到付款頁這條路徑沒壞」。GitHub 的機器在美國，**抓不到單一會員的網路問題**
  （例如某家行動網路連不到統一金流）。
- **訂單副作用**：每次建一筆不付款的訂單，4 天後對帳標過期。兩次探測相隔至少 31 分鐘、每次最多 2 筆，
  所以不會觸發「同一會員 30 分鐘 3 單」告警；手動用同一帳號測試仍可能觸發，測試帳號只給探測用。
- **啟用**（手機瀏覽器可做）：
  1. 準備專用帳號：完成 Email 驗證與基本資料、不付款；密碼不與別處共用。
  2. repo → Settings → Secrets and variables → Actions → 新增 secrets `CHECKOUT_PROBE_EMAIL`、`CHECKOUT_PROBE_PASSWORD`。
  3. Actions → Checkout Probe → Run workflow 手動跑一次，看摘要。
  4. **摘要要同時有「✅ 付款頁有打開」和 `card_field=True`** 才在同一頁的 Variables 新增
     `CHECKOUT_PROBE_ENABLED` = `true`；否則不要開，把摘要那幾行貼給 Claude
     （`amount`／`product` 只是診斷用，不代表通過）。
- **停用**：把 `CHECKOUT_PROBE_ENABLED` 改成 `false`（手動觸發仍可用）。

| LINE 標題 | 意思 | 做什麼 |
|---|---|---|
| 付款頁探測無法執行（P2） | 帳密或測試帳號狀態有問題 | 照訊息修測試帳號或 Secrets |
| 正式站登入或結帳頁失敗（P1） | 網站、登入、結帳頁或建單有問題 | 開 Claude Code 查 |
| 正式站按付款後統一金流頁沒打開（P1） | 已重試一次仍失敗；`gateway_rejected`＝統一金流拒單 | 拒單查商店狀態／憑證；其他先用手機自己開一次付款頁，打得開多半是 GitHub 的機器被擋，打不開請開 Claude Code |
| 正式站前端版本不是這次部署的版本（P1） | 部署後前端沒換版（付款頁仍照常探測） | 開 Claude Code 查 Pages 部署 |

手動觸發不推 LINE。探測逾時或被取消會推「付款頁探測無法執行」。GitHub 排程可能延遲或被丟棄；
排隊中的探測被較新的一次取代時**不會**執行、也不推（例如部署後那次被每日那次取代，版本就沒比對到）。

## Edge Function

單一函數 `functions/api/index.ts`（Deno + Hono，掛在 `/api` basePath）。

- **`verify_jwt` 必須為 `false`**：PayUni 的付款回調不帶 Supabase JWT，
  gateway 層驗 JWT 會直接擋掉。函數內以 `requireAuth()` 逐路由自行驗證，
  公開端點（`/health`、webhook）刻意不驗。設定來源是部署指令的 `--no-verify-jwt`；
  `config.toml` **刻意不宣告** `[functions.api]`（下一點）。本機 `supabase functions serve` 也要帶 `--no-verify-jwt`。
- 部署由 `.github/workflows/deploy-supabase.yml` 在**該分支 CI 綠之後**觸發
  （`workflow_run`，不是 push）；部署前先確認目標環境的
  `supabase_migrations.schema_migrations` 已有 repo 內每一支 migration
  （`scripts/check-remote-migrations.py`，未套齊最多等 10 分鐘、讀不到即失敗，不部署），
  部署後打 `/api/health` 比對 `sha`，確認線上跑的就是這個 commit。
- **Edge 只由上述 workflow 部署**（第 8 波 S1；W7-24、R7 P1-1）：Supabase GitHub 整合的 deploy 步驟會部署
  `config.toml` 宣告的函式（push／merge／開 PR 都觸發，不經 CI、不經 `production` 核准——第 7 波正式站 Edge
  早於核准 25 小時換版）。所以 config 不宣告 functions，整合只套 migration，deploy 步驟以 warning 結束、不部署。
  `scripts/check-workflows.py` 規則 15 把關。`/health` 另回報 `edgeVersion`／`edgeDeploymentId`（平台注入的
  `DENO_DEPLOYMENT_ID`，與 `function_edge_logs` 的 `log_attributes['version']` 同號）：`sha` 只有 workflow 會寫，
  版本不論誰部署都會變——「sha 沒變、版本變了」＝有 workflow 以外的部署（Dashboard、手動 CLI）。
- Migration 由 Supabase 整合先套（main／develop push 時、核准前）、Edge 在 workflow 核准後才換：**drop 舊 Edge 仍在呼叫的函式要等那版 Edge
  在正式站上線之後的下一次晉升**（`prepare_payment_order` 三參數版已於 20261117000002 移除）。

工作守則（格式、lint、測試分層）見 `.claude/rules/supabase-functions.md`。

## Migrations

migration 的檔名即時序（`YYYYMMDDNNNNNN_描述.sql`，版本號唯一由
`scripts/check-migration-versions.py` 把關）。**每個檔頭都寫了
「為什麼這樣改」**——改動金流函數前請先讀對應檔頭，那裡記錄了歷次踩過的坑。

幾個影響全域的轉折點：

| Migration | 轉折 |
|---|---|
| `20260620000007_business_rule_revision` | 改即時一次發清、移除 `reward_schedules` 與「連續推薦達人」任務 |
| `20260716000008_renewal_modes` | 續約雙模式（extend / fresh） |
| `20260718000101_withdrawal_lifecycle` | 提領狀態機統一為 `pending → awaiting_collection → completed/rejected` |
| `20260719000002_reward_config` | 業務常數收斂為單列表 |
| `20260720000001_wave4_guards` | 停權守衛、付款時間錨定 |
| `20260721000001_remove_grace_status` | 移除寬限期，會籍改兩態 |
| `20260724000003_pay_referral_generations` | 三代發獎收斂為單一函數 |
| `20260724000004_..._pair_history` | 「新下線」判準改 pair-history |
| `20260725000002_reward_source_lifecycle` | 獎勵來源分類改「拉新／續約」軸 |
| `20260726000001_scope_own_policies_to_authenticated` | 「自己的資料」policy 收斂到 authenticated——訪客查詢路徑不再碰 `is_admin()` |
| `20260726000002_name_write_paths` | `profiles.name` 寫入收斂到 Edge Function:撤銷 authenticated 的 `update (name)`、`handle_new_user` 不再從 metadata 帶入姓名 |
| `20261017000003_revoke_profile_self_update_grants` | authenticated 對 `profiles` 的 UPDATE 全數撤銷——個人資料只能經 Edge Function 寫入 |
| `20261017000004_register_profile_payment_lock` | Step 2 資料寫入改走 `register_profile`:與付款完成共用 profiles 列鎖,註冊完成後拒寫 |
| `20261112000001_scheduled_job_runs` | 對帳與照片清理改由 pg_cron 經 pg_net 觸發；排程帳本兼租約、`scheduler_health`、Vault 憑證（見〈排程〉） |
| `20261115000001_batch_heal_lock_split` | 自癒改逐筆一個交易（拆掉批次 heal 與線上付款的 profiles 互鎖）；三代獎金失敗改 error 告警；帳本 summary 記 heal 計數與 `unknownByReason`；`invoke_internal_endpoint` 加 `p_trigger` |
| `20261124000001_payuni_query_controls` | PayUni 查詢正控紀錄表（W6-36、W7-2）；純新增，新舊 Edge／DB 任意組合都不 500 |
| `20261130000004_alert_auto_resolve` | 開通失敗三種告警由共用函式 `resolve_order_open_alerts` 自動收斂（heal／notify／查詢三條路徑）；未處理告警依 `source` 的部分索引 |
| `20261208000001_alert_gaps_reconcile_timeout` | `resolve_order_open_alerts` 多認對帳單筆例外 warning（`kind=reconcile_exception`）；`complete_paid_pending_order` 的 handler 多接 `query_canceled`（57014）寫 `open_failed` |
| `20261209000001_referral_first_award_gate` | 首次發獎閘門（另：PayUni 只回 AuthDay 時事件時點取 greatest(當日 00:00, 建單)）：`apply_referral_side_effects` 發三代前過 `referral_event_gate`（放在補綁預設推薦人、寫推薦邊之後），被擋只不發三代並寫 `log_referral_reward_gated`；`repair_orphaned_payments` 跑完仍缺推薦碼寫 `referral_code_missing` error |
| `20261210000001_alert_sqlstate_timeout_reconcile_terminal` | `classify_alert_sqlstate` 多 57014「逾時或被取消」中性事實句（共用分類表，不含後續）；`resolve_order_open_alerts` 對 `expired`／`failed` 單也標對帳例外 warning |
| `20261211000001_referral_king_claim_gate` | 任務續約領獎閘門：`claim_referral_king_reward` 發三代前過 `referral_event_gate`（事件時點＝本次領取），被擋只不發三代（續約照完成）並寫告警；`log_referral_reward_gated` 改 5 參數（`p_claim_id`），付款口徑不變 |
| `20261212000001_payment_gated_alert_fallback` | 付款被擋告警收尾：`log_referral_reward_gated` 付款分支與 `apply_referral_side_effects` 精簡版退路改直接 insert（`log_system_alert` 吞錯，退路原本失效）；付款結尾改與任務續約同句（Q4）；`gate_error` 括號句改「可能顯示『缺漏』」 |
| `20261222000001_payment_timeout_alert_lastline` | 金流路徑出錯時看得見：`log_system_alert` 寫不進去時 `raise warning`（不再無聲、仍不擲錯；見〈告警寫不進去時〉）；`process_successful_payment` 第 3、4 段多接 57014（付款照完成、周邊交自癒，W11-5；第 3 段逾時寫 error＋行動句，W11-9） |
| `20261224000001_payment_checkout_events` | 付款頁事件表與 90 天清理；`resolve_order_open_alerts` 的 `completed` 分支多標該會員的 `checkout_repeated_no_result` |
| `20261225000001_reward_no_pay_ruling` | 業主裁「不補」由系統記住（W10-15）：`referral_reward_rulings` 與裁決／撤回／預覽函式；`pay_referral_generations`、`log_referral_reward_gated`、兩支自癒遇裁決不發三代、其餘照補 |
| `20261225000002_admin_reward_ruled_no_pay` | 後台推薦樹對已裁不補的事件回 `ruled_no_pay`（顯示「已裁不補」），不計入獎金缺漏；撤回後恢復原判定（W11-18） |
| `20261225000003_reward_ruling_lock_message` | `rule_reward_no_pay` 等鎖逾時的訊息改成「會員或告警的資料」，行為不變 |

> **不要編輯已套用的 migration。** 修正一律新增一個 migration，並在檔頭寫明
> 基準版本與唯一差異——這是本專案覆寫金流函數時的既定寫法。

## RLS 結構守衛（`api/rls-policies.test.ts`）

`public.listings` 的四條 policy 由這支測試每個 PR 釘住。它抓不到「policy 寫得
對不對」，但抓得到**被刪掉、角色被放寬、條件被改寬、多出第 5 條 permissive、
或整張表的 RLS 被關掉**——那才是實際會發生的迴歸。行為驗證在 journey 的
hosted 分支（`45_listing_rls.feature`，理由見 `docs/e2e-journey-test-design.md` §14）。

**這一層只能斷言環境無關的事實。** policy 的存在／角色／表達式／欄位集合全部
來自 migration，每個環境相同；`listings` 的 `anon`／`authenticated` GRANT 自
`20260914000002` 起有了 migration 宣告的**下限**，因此也釘得起來——但只釘下限
與「`anon` 不可寫」，**不釘精確集合**：平台的 default privileges 會在宣告之外
多給，各環境多給的還不一樣（見下）。取 golden 的手法是直接問 `pg_policy`／
`pg_get_expr`，中間不隔 PostgREST（同 `name-write-paths.test.ts` 的理由）。

⚠️ `pg_get_expr` 是把運算式**樹**反編譯回文字，不同 Postgres 大版本的間距可能
有差異，而 `supabase/config.toml` **沒有 pin `[db] major_version`**——所以比對前
先做空白正規化，失敗訊息帶上 `version()`。「條件被改寬」必然改變 token，
正規化不會產生假陰性。

### 突變驗證（2026-08-08，PostgreSQL 17.6）

七支斷言全是 characterization——寫的當下就是綠的，所以「綠」本身不證明它們
擋得住什麼。逐一打壞不變式跑過一輪，每一發都紅，且各自被預期的那條抓到：

| 打壞什麼 | 紅的斷言 |
|---|---|
| `disable row level security` | 資料表已啟用 RLS |
| `drop policy listings_select_own` | policy 集合、own policy 角色 |
| `alter policy listings_select_own to public` | own policy 角色、PUBLIC 範圍 |
| 新增一條 `for select to public using (true)` | policy 集合、PUBLIC 範圍、條件 golden |
| 把 `listings_update_own` 改成 restrictive（2026-10-31 重驗） | 四條全是 permissive |
| `listings_select_public` 條件加 `or true` | 條件 golden |
| `listings` 加欄位但沒同步 view | 欄位集合與 `public_listings` 相同 |

一個值得記住的分工:**「條件 golden」那支抓不到 policy 被刪掉**——它只走訪
現存的列，被刪的那條根本不會被迭代。擋刪除的是「policy 集合恰好是這四條」。
兩支都在，才是完整的。

跑法（`supabase start` 起不來的環境也可用）:只起一顆 `supabase/postgres`
容器、以 `supabase_admin` 依序套用 `migrations/` 全部 SQL、把 `SUPABASE_DB_URL`
指過去即可——這支測試只問 `pg_policy` 與 `information_schema`，不需要 PostgREST
／Kong／gotrue。若 `storage.buckets` 不存在（那張表平常由 storage 容器建立），
先補一張同形狀的空表，`20260716000003` 才過得去。

### GRANT 現況（查證於 2026-08-07 的 develop 分支，PostgreSQL 17.6）

這是**當時查證的歷史記錄**，用來解釋 0726 事故的成因類型，不是保證不變的現況：

| 檢查 | 結果 |
|---|---|
| `authenticated` 對 `is_admin()` 的 EXECUTE | **true** |
| `anon` 對 `is_admin()` 的 EXECUTE | false |
| `anon` 對 `listings` 的 SELECT / INSERT | **true / true**（⚠️ INSERT 已於 2026-09-14 實測為 false，見下） |
| `authenticated` 對 `listings` 的 S/I/U/D | 全部 true |

兩件事因此成立:(a)`20260620000004` 的 `revoke ... from anon, public` 移除的是
**隱含**的 PUBLIC 授權，而 hosted 的 default privileges 另給了 `authenticated`
一份**明確**授權，revoke 動不到它——這正好解釋 0726 那次為何只有 anon 中招;
(b)GRANT 層對 `listings` 放行，**RLS 是該表唯一的列級授權邊界**。

**2026-09-14 更新**:「依賴平台 default privileges」這件事本身已經不可靠。
晉升 PR #317 的 journey-full 在 hosted 的**拋棄式分支**上,18 條情境全數以
42501 `permission denied for table listings` 失敗（同一套 journey 在 9/02 的
晉升是綠的,檔案與 migration 都沒變）。`20260914000002` 因此把 `listings` 的
`anon` SELECT 與 `authenticated` S/I/U/D 明確寫進 migration——值逐項取自正式站
實測、不放寬,並維持 `20260717000001` 的「不做 blanket grant」原則。

三個環境的實測值（2026-09-14）說明為什麼只能釘下限:

| 環境 | `anon` | `authenticated` |
|---|---|---|
| 本地 `supabase start` | REFERENCES, SELECT, TRIGGER, TRUNCATE | 上列 + DELETE, INSERT, UPDATE |
| 正式站 | SELECT | SELECT, INSERT, UPDATE, DELETE |
| hosted 拋棄式分支 | **（空）** | **（空）** |

平台在 migration 宣告之外**多給**的那些（REFERENCES／TRIGGER／TRUNCATE）
不影響資料存取,也各環境不同;釘精確集合等於把某一個環境寫進測試。
`rls-policies.test.ts` 第 7 節因此只釘「至少有哪些」與「`anon` 不可寫」。

**連帶更正上表一格**:2026-08-07 記的 `anon` 對 `listings` 的 INSERT = true,
2026-09-14 實測已是 **false**（只剩 SELECT）。這一格撐著 journey
`45_listing_rls.feature` 的一條斷言——「訪客不能建立刊登」原本釘死
`denied_by_rls`,理由正是「anon 有 INSERT GRANT 所以必然走到 RLS 才被拒」。
事實變了,該情境因此改釘 `denied_by_grant`（更早、更強,而且現在由
`20260914000002` 保證,不再是環境偶然）。已登入路徑維持 `denied_by_rls` 不變。

**同一節還有一支函數授權**:`is_admin()` 的 `authenticated` EXECUTE 同樣只存在於
平台預設,`20260914000003` 補上宣告;`anon` 維持 false（`20260726000001` 的不變式）。

## 環境與部署

兩個 Supabase 環境，由 CI 依分支對應。**部署目標的 ref 讀 git 內的檔案**，
不讀儀表板變數——那兩個檔本來就是前端建置決定「打哪個後端」的依據，讓部署
與建置用同一份，兩邊就不可能各自漂移（`vars.*` 降為可選覆蓋，若與 git 不一致
會硬失敗；見 `deploy-supabase.yml` 的「解析目標 project ref」）：

| 分支 | Supabase 形態 | ref 來源 | 用途 |
|---|---|---|---|
| `develop` | 正式專案的 **persistent branch**（`develop`） | `config/supabaseTarget.ts` | 可安全驗證的真後端 |
| `main` | **正式專案** | `src/utils/supabase/info.tsx` | 正式站（部署需人工核准） |

> develop 是 Supabase Branching 長出來的分支，不是另一個獨立 project：
> 有自己的 DB／金鑰／Secrets，但掛在正式專案底下（同組織、同帳單）。
> **Secrets 逐分支獨立、不從母專案繼承**，所以 develop 的那套（PayUni sandbox
> 憑證與 `FRONTEND_URL`）要單獨設一次。見 `docs/supabase-setup-checklist.md`。

Dashboard 端的手動設定（Secrets、Email OTP 模板、PayUni 後台）
見 `docs/supabase-setup-checklist.md`。

### 本地開發

```bash
supabase login
supabase link --project-ref <目標 project ref>

supabase start            # 啟動本地 Postgres
supabase db reset         # 套用所有 migrations 到本地

cd supabase/functions
deno task check           # 型別檢查
deno task test:unit       # 純函式測試（不需資料庫）
deno task test:db         # 整合測試（需 supabase start）
```

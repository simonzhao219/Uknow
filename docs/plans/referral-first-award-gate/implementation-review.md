# 首次發獎閘門 實作審查報告

<!-- plans-keep: 第 9 波 S9 實作審查；退場條件＝實作 PR 收尾時與 plan.md 一起刪除（結論貼進 PR 內文） -->

四視角 fresh-context subagent 審 `git diff origin/develop...HEAD`（head 7078827e）對照 plan r3。聚合只去重、排序，不改判。
三位 reviewer 環境無 shell，改以直接讀檔逐段比對基準 migration（各自註明）。

## 審查結論

| 視角 | P0 | P1 | P2 | nit | 無缺口面向 |
|---|---|---|---|---|---|
| 系統 | 0 | 1 | 3 | 1 | 基準差異只有宣稱的三處／兩處、fail-closed、本人豁免、鎖序、ACL、缺碼告警誤報（無改 status 路徑）、自動收斂不誤標 |
| 架構 | 0 | 1 | 3 | 0 | 基準與唯一差異、版本號、單一規則、測試落點與命名（11 案）、文件清單、架構邊界 |
| UI/UX | 0 | 1 | 2 | 0 | 前 60 字（49／60）、用語、原因句與 referralAudit.ts 逐字一致、客服口徑四項齊全 |
| 需求 | 0 | 0 | 2 | 2 | Q1～Q5 與客服口徑忠實、驗收 A～H 斷言對得上、文件同步齊全 |

## 發現清單

### P1
1. （系統＋架構＋UI/UX＋需求 P2）**未記錄偏離**：被擋告警降級版（完整版寫入失敗時）沒有單號，plan §2-1 寫「前綴＋單號＋referee」；LINE 上無法對應付款。
   → **已修**：降級路徑以自己的子交易查單號，查不到寫「（查無單號）」，context 加 `trade_no`。

### P2
2. （UI/UX）原因句後固定接「現況推薦關係已不是付款當下的樣子」，對 `gate_error`／`referrer_mismatch` 不準 → **已修**：只在 `changed_after` 附。
3. （系統）缺碼告警段在無候選時不取鎖，同一人雙分頁並行 repair 可能各推一則 → **已修**：告警段前 `for update` 付款人 profiles（同一人既有鎖，不引入新鎖序）。
4. （系統）缺碼告警去重以 `max(completed_at)`（付款時點，晚到開通會早於舊告警）比 → **已修**：改以 `max(subscriptions.created_at)`（開通時點）比；README 同步。
5. （系統）〔需人工裁決→已查〕被擋告警標處理後若 notify 重送再進 apply 會重推？→ 不會：`process_successful_payment` 對已 completed 的單第 0 步即回 idempotent，不進 apply；repair 有候選閘門。無需改。
6. （需求）「已發過不告警」多了 `source_claim_id is null`（排除任務續約獎金列）→ 刻意：被擋事件是付款事件；PR 偏離說明記一句。
7. （架構＋UI/UX）plan §4 前端核對未記錄 → 已核：`RewardHistory.tsx`、`ReferralStats.tsx` 無「處理中／審核中／pending」類顯示（grep 無命中），記入 PR。
8. （架構）fixture 盤點漏列 `heal-lock-split.test.ts`，CI 紅燈後補（progress Blockers 已記、業主核准）→ PR 內文補「盤點事後補列」；該檔與 `self-heal-upstream-gate` 只動時點，斷言未改（後者另加循環 B 的告警斷言）。
9. （UI/UX）缺碼告警內文多了括號說明（多半是…也可能是…）→ 正向補充，PR 偏離說明記一句。

### nit
10. （需求）README〈補建推薦碼〉context 說明只描述舊 warning → **已修**。
11. （系統）`log_system_alert` 內部自吞例外，最外層 `raise warning` 在 insert 失敗時不會觸發——既有行為，不屬本 PR。
12. （架構）progress.md 階段 3／5 待 CI → 收尾更新並清理規劃檔。

## 需人工裁決

- plan §3「推薦王 credit 依現況計」：業主 W9-23 已裁 1A 接受（README 撤銷法），實作照做——無待裁。

## 處置

- [x] P0：無。P1 #1 已修；P2 #2～#4、nit #10 已修；#5 查證不需改；#6～#9 記入 PR「偏離規劃說明」。修正以 `fix:` commit 提交、CI 重跑驗證。

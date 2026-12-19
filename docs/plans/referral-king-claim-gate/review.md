<!-- plans-keep: 第 10 波 S1 規劃審查紀錄（人審與 /tdd-implement 開工檢查依此）；退場條件＝/tdd-implement 收尾、PR 合併前與 plan.md 一併刪除 -->

# 推薦王任務續約領獎閘門 規劃書審查報告（r1）

審查對象：`plan.md` r1。四個 fresh-context reviewer（系統／架構／UIUX／需求）平行審查，主 session 只彙整、去重、排序，不改判。

## 審查結論

| 視角 | P0 | P1 | P2 | nit | 無缺口面向 |
|---|---|---|---|---|---|
| 系統 | 0 | 0 | 4 | 0 | 4 參數呼叫相容、ACL、發錢路徑（只三個呼叫者）、鎖序 |
| 架構 | 0 | 2 | 3 | 1 | 模組邊界／單一事實來源、appShell、鎖序、回滾、migration 邊界 |
| UI/UX | 0 | 3 | 3 | 0 | 用語規範、三態、a11y、導覽、行動版 |
| 需求 | 0 | 2 | 5 | 1 | 需求溯源、同類掃描、changed_after 推理與 claimed_at 一致、業務規則 |
| **合計** | **0** | **7** | **15** | **2** | |

## 發現清單（依嚴重度排序）

### P1

- **A-P1-1**〔§5／§3 回歸網〕回歸清單漏列呼叫 claim RPC 的既有測試：`referral-king-reward.test.ts`、`default-referrer.test.ts`、
  `referral-reward-failure-alert.test.ts`（後者以 raw SQL 只改 `profiles.referred_by_user_id`、不寫 `referral_edges`，手工鏈可能觸發
  `referrer_mismatch`，原本預期「發獎／發獎失敗告警」的斷言改走被擋）→ 階段 2 列入全部呼叫 claim RPC 的測試檔，開工前逐一確認上游鏈兩處一致。
- **A-P1-2**〔§5 階段 2〕階段 2 沒有自己的紅燈，不是一個 TDD 循環 → 「被擋後 repair／後台／不重寫告警」併入階段 1 新測試檔；
  階段 2 只留既有測試回歸並標明「回歸、非紅綠」。
- **U-P1-1**〔§2.2／§4 客服口徑〕「這筆獎金審核中」與提領「審核中」撞詞（`PaymentCheckout.tsx:1183`、後台 `pending`），上游 App 內也找不到
  對應畫面；任務續約沒有單號可對 → 手冊補任務續約專用口徑（例「這筆任務獎勵還在確認，確認後會通知」），寫明與提領審核無關。
- **U-P1-2**〔§2.3 前 60 字〕claim_id 前 8 碼對業主無意義；只驗 `referrer_mismatch` 不夠，`gate_error`／`changed_after` 原因句長度不同 →
  階段 1 驗收加「三種 reason 的前 60 字都含『判定』『任務續約』」；手冊補以 `context->>'claim_id' like '<8碼>%'` 反查的範例。
- **U-P1-3**〔§2.2／§4〕沒盤點「無 UI 變更」依賴的前端現況；上游看到的是「沒有這一列」而非「待審」→ 規劃明寫這是刻意的靜默並指向客服口徑；
  驗收加「被擋時 claim 端點回應不多帶欄位」的不洩漏斷言。
- **R-P1-1**〔§2.5 SQL〕(a)(b) 只回彙總計數，回答不了「多少人、多少錢、是誰」，Q3 無資料可裁 → reason 非 null 另跑明細版
  （`rkr.id`、`user_id`、`claimed_at`、`reason`、已發 `sum(amount)`、第 1、2 代）；(c) 補「有 active 推薦碼」過濾，與 W9-24 同口徑。
- **R-P1-2**〔§1／§2.2〕缺「被擋後怎麼收尾」：手冊第 3 步「點數取 context 的 `amount`」，但 gated 告警 context 沒有 `amount`／`generation`／`beneficiary`
  → 驗收加「裁補後依手冊以 `source_claim_id` 補發、後台顯示已發」；README 第 3 步註明 gated 告警金額取 `reward_config` 現值，或 context 帶 `amount`。

### P2

- **S-P2-1**〔§2.1〕「p_at=now() 下 changed_after 實務不成立」說過頭：claim 的 `now()` 是交易開始時點，等完 reward／subscription 的 for update 才讀閘門；
  其間另一交易提交的換線，written_at > p_at → changed_after（fail-closed，不多發）→ 改寫成「極窄視窗可成立」，測試不斷言其不可能。
- **S-P2-2**〔§2.1／驗收 5〕無推薦人時 `array_agg` 得 `{NULL,NULL,NULL}`，閘門仍判領取者本人 changed_after，競態下會無錢可擋卻推 LINE →
  被擋分支加 `v_recipients[1] is not null` 守衛，與 `pay_referral_generations` 無推薦人直接 return 一致。
- **S-P2-3**〔§2.5 (c)〕`with_downlines` 只看推薦邊會低估（第 1 代取自 `profiles.referred_by_user_id`）→ 條件加 `or exists(profiles.referred_by_user_id = pr.id)`；
  (b) 另分出 `claimed_at is null` 的計數（null 會被判 changed_after）。
- **S-P2-4／A-P2-2**（合併）〔§2.3〕source `claim_referral_king_reward` 與 `log_referral_reward_failure` 共用：去重鍵須帶 `source`＋`kind='reward_gated'`＋
  `claim_id`；既有 `referral-reward-failure-alert.test.ts:266` 以 source＋referee 取最新一筆會誤撈 → 新舊測試篩選帶 `context->>'kind'`，§3 明寫共用 source
  刻意、以 kind 區分。另：revoke 簽章要寫 5 參數；claim 口徑的「已有獎金列」判斷是死碼（保留無害，不當去重主力）。
- **A-P2-1**〔§2.3〕「基準＋唯一差異」對告警函式名不副實（三處分支＋文案共用＝重構）；既有測試不鎖付款口徑訊息全文 → 檔頭寫「差異＝三處分支＋文案共用」；
  新增斷言鎖死付款口徑 message 全文與 context 鍵集合。
- **A-P2-3／R-nit**（合併）〔§5 階段 3〕spec-drift 只抽常數／路由／狀態機，散文同步無機械防線 → 驗證寫成可核對清單：§8.3 首次發獎段寫明
  「任務續約事件時點＝領取時點」「告警 source＝claim_referral_king_reward」、告警文案「單號 …」處；README〈補發漏發獎金〉導言與第 2 步的付款口徑措辭。
- **U-P2-4**〔§2.5／手冊〕缺業主處理完畢後的客服收尾句 → 沿用 W9-21「審核完成，獎金已入帳」／「這筆不符合發放條件」，註明任務續約同用。
- **U-P2-5**〔後台文案〕`referralAudit.ts:76` 的 changed_after 文案寫「付款後」，任務續約卡會措辭不符；`REASON_TEXT` 無 `gate_error` 鍵（後台重判不回 gate_error，
  與告警說法可能不同；付款路徑同此，README 已註明以告警為準）〔需人工裁決：是否本題處理；改前端撞預算〕。
- **U-P2-6**〔§2.2〕提醒實作者盤點任務中心對推薦人顯示推薦王進度／已領的既有連動文案（既有行為，不必改）。
- **R-P2-1**〔§1 驗收 1〕「三代各 100 P」是字面量 → 改「依 `reward_config` 現值」。
- **R-P2-2**〔§1 驗收 7〕缺「事後改正」情境：修 R 的推薦資料若寫入 changed_at／written_at，會轉為 changed_after，自癒仍不補 → 情境 7 補一句或記進 README 已知限制。
- **R-P2-3**〔§6 Q1、Q2〕兩題與 W9-13／W9-21 Q2 重疊 → 註明承接關係、降低 B 權重。
- **R-P2-4**〔§3〕TOCTOU 不修屬工程裁量 → §6 備註「沿用 W9-15 nit-2」。
- **R-P2-5**〔§1 不做〕排除清單補 W9-15 P2-2／W9-16（已由 #564 處理，非本題）。

### nit

- **A-nit**〔§5〕gate_error 注入沿用 `referral-first-award-gate.test.ts:512–565` 範本（`sql.begin` 內 create or replace、保留參數名、throw rollback）；測試名用「主體：情境 → 預期」。

## 需人工裁決

1. **S-需裁**〔驗收 7〕被擋後若只修推薦邊（不動 `referred_by_*` 時間戳），`repair_orphaned_claim_rewards` 會在領取者下次載入個人頁時**自動補發**，
   reward_gated 告警卻仍未結案。付款路徑同此。維持（手冊補「修好資料後會自動補發，請核銷告警」）或另外處理？→ 列入 plan §6 Q4。
2. **A-需裁**〔§2.1〕changed_after 不成立的論述依賴不會寫出未來時點——與 S-P2-1 合併處理（改寫為「極窄視窗可成立」）。
3. **U-需裁**〔U-P2-5〕後台任務續約卡的 changed_after 文案寫「付款後」——動前端（撞預算、本波預期不動前端），建議不在本題處理、列候選。
4. **U-需裁**〔用語〕客服口徑若日後做成會員端文案，須過用語閘門——記錄即可。

主 session（規劃者）未降級或剔除任何發現。

## 處置（人審後填寫）

- [x] 人審完成，裁決：☑ 通過（r2） □ 修訂後通過 □ 退回重規劃
  - 業主 2026-12-19 12:35（台北）於本 session 互動選項、並親打 `/tdd-implement referral-king-claim-gate`：
    人審「通過，Q1 要修」；Q2「續約照完成，只擋獎金」；Q4「維持自動補發」；Q5「推薦王另用『確認中』」。
  - Q3（歷史已照現況發出、現在判無法判定的筆）待主 session 代跑 plan §2.5 (b')；為 0 免裁，非 0 時另交業主（不影響本次施工）。

規劃者附註：r1 無 P0。P1／P2 屬補齊型缺口，規劃者已依各發現修成 r2（見 plan.md 檔尾〈r2 修訂紀錄〉逐條對照）；
是否接受 r2 的修法由人審決定，未經人審不開工。

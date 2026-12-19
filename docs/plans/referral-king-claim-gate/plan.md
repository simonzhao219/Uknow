<!-- plans-keep: 第 10 波 S1 三段式施工鷹架（動錢，跨 session：規劃→業主人審→/tdd-implement→獨立審查）；退場條件＝/tdd-implement 收尾、PR 合併前刪除本目錄（決策升級進規格書 §8.3／§9.3 與 supabase/README） -->

# 推薦王任務續約領獎閘門（referral-king-claim-gate）規劃書

第 10 波 S1（W10-1、W10-3）；題目＝W9-24 P2-3（#564 獨立審查同類掃描）。
上游裁決：W9-13（自癒與後台同一規則、單一實作）、W9-21 Q1（被擋＝三代不發＋error 告警）／Q2（只擋錢、計數照做）、
W9-23 2A（告警前綴沿用【獎金未發・請開 Claude 判定】）、W9-24（mismatch 已知限制）。

## 0. 一句話

推薦王「免費續約 1 年」credit 被領取時，對領取者上游發三代 100 P 之前，過與付款路徑同一道首次發獎閘門
（`referral_event_gate`）；被擋時續約照完成、三代不發、寫 error 告警交人工——因為現在付款、自癒、後台查帳三條路
都把「推薦人兩處不一致」當「無法判定」，只有任務續約照現況直接發，錢可能發給不該拿的人，且事後自癒與後台都不認這筆。

## 1. 使用者需求

- 對照規格書：§8.2 最後一列（任務成功續約 → 三代 100 P）、§8.3「首次發獎同一閘門」段、§9.3 領取、§13.2「無法判定」。
- 現況（codebase 為據）：
  - `claim_referral_king_reward` 最新定義在 `20261115000001_batch_heal_lock_split.sql`（之後無重定義），延展訂閱、標
    `claimed`、`claimed_at = now()` 後直接 `pay_referral_generations(p_user_id, amount, null, p_reward_id, '・任務續約')`，沒過閘門。
  - 同一事件在 `repair_orphaned_claim_rewards`（`20261207000001`）與 `admin_referral_evaluate_event`（後台查帳）都以
    `referral_event_gate(claimer, claimed_at, chain)` 判；不一致就「不補／無法判定」。
  - `pay_referral_generations` 的呼叫者只有三個：`apply_referral_side_effects`（#564 已過閘門）、`repair_orphaned_claim_rewards`
    （已過閘門）、`claim_referral_king_reward`（**本題**）。
- 驗收情境（可驗證行為）：
  1. **正常領取**（領取者第 1、2 代推薦人兩處一致）：行為完全不變——續約延展一年、三代各 100 P（`source_claim_id` = 這筆 credit）、無告警。
  2. **第 1 代不一致**（領取者的推薦人 R1，其會員資料推薦人 ≠ R1 的推薦邊，含缺邊）：續約照延展、credit 照標 `claimed`、
     RPC 回 `success: true`（回應形狀不變）；三代**一筆都不發**；寫 1 則 error 告警，前 60 字為
     「【獎金未發・請開 Claude 判定】任務續約 <claim_id 前 8 碼> 三代獎金未發：…」。
  3. **第 2 代不一致**：同 2。
  4. **閘門自己擲錯**：視同被擋（fail-closed，`reason = gate_error`），同 2。
  5. **領取者沒有推薦人**：沒有第 1 代就不判、不告警（明確守衛 `v_recipients[1] is not null`，r2／S-P2-2），與 `pay_referral_generations` 無推薦人直接 return 一致。
  6. **重複點領取**（已 `claimed`）：冪等早退，不重判、不重寫告警（現況早退點在閘門之前）。
  7. **被擋之後會員載入個人頁**（資料未修）：`repair_orphaned_claim_rewards` 照樣不補（同一閘門）；後台推薦樹這筆任務續約三代顯示「無法判定」。
  8. **裁補後收尾**（r2／R-P1-2）：依手冊第 3 步以 `source_claim_id`＝這筆 credit 補發（gated 告警 context 沒有 `amount`／`generation`／`beneficiary`——付款口徑亦然；README 第 3 步註明此類告警點數取 `reward_config.referral_reward_amount` 現值、收獎人取 `referral_award_chain`，不改 context 鍵集合），
     補完後後台三代判定不再是「缺漏」；同鍵重補撞冪等索引不重複。
  9. **事後改正資料**（r2／R-P2-2、S-需裁）：(a) 只補寫推薦邊、不動 `referred_by_*` → 閘門轉可，自癒在領取者下次載入個人頁時**自動補發**，告警需人工核銷
     （見 §6 Q4）；(b) 改會員資料推薦人（寫入 changed_at／written_at 晚於 claimed_at）→ 轉 changed_after，自癒仍不補，只能人工補。
  10. **回應不洩漏**（r2／U-P1-3）：被擋時 `claim_referral_king_reward` 回傳鍵集合與正常領取相同，Edge `POST /tasks/claim-reward/:id` 回應不變。
- 金額一律指 `reward_config.referral_reward_amount` 現值（現行 100），測試不寫死（r2／R-P2-1）。
- 不做：
  - 不改規則本體 `referral_event_gate`（W9-13 單一實作；改它會同時動付款、自癒、後台）。
  - 不擋「續約延展」與「credit 標 claimed」——那是領取者本人的權益，與他人推薦資料無關（W9-21 Q2 只擋錢的同一精神；見開放問題 Q2）。
  - 不動前端、Edge 端點與回應形狀（`POST /tasks/claim-reward/:id` 不變）。
  - 不處理 W9-25 nit (b)（PayTime＋AuthDay 無 AuthTime）、W9-14 缺碼通知等其他第 10 波候選；W9-15 P2-2／W9-16 已由 #564 處理，非本題（r2／R-P2-5）。
  - 不改後台推薦樹文案（`referralAudit.ts` 的 changed_after 寫「付款後」、無 `gate_error` 鍵）——動前端撞預算，列候選（review U-P2-5）。

## 2. 系統設計

### 2.1 何時該擋（回答題目 (1)）

- **事件時點＝本次領取的 `claimed_at`**（主 session 12/19 指示）：實作取 `p_at = now()`，即領取當下，與同交易寫入的 `claimed_at` 為同一值，與 `20261207000001` 自癒 claim 段「事件時間＝claimed_at」一致（`now()` 在交易內固定）→ 後台與自癒事後以 `claimed_at`
  重判時，判定輸入相同。
- 在 `p_at = now()` 下，**主要的擋法是 `referrer_mismatch`（第 1、2 代會員資料推薦人與推薦邊不一致）與 `gate_error`**。
  `changed_after` 只在極窄視窗成立（r2／S-P2-1）：`now()` 是交易開始時點，claim 要等完 reward 列與訂閱的 for update 才讀閘門，
  其間另一交易提交的換線（written_at 由觸發器以寫入交易的 `now()` 維護）會晚於 p_at → 被擋（fail-closed，不多發），測試不斷言其不可能。
  仍呼叫完整的 `referral_event_gate`，不另寫「只判 mismatch」的分支——規則只在一處（W9-13），日後規則調整自動跟上。
- 與 #564 首次發獎閘門一致：同一函式、同一收獎人取法（`referral_award_chain`）、同一 fail-closed。
- 與 W9-21 Q2「任務 +1／推薦王照常計數、只擋錢」一致：claim 路徑本來就不 +1 task（§8.2）；本題只擋三代錢，
  credit 的領取（延展訂閱）照做。

### 2.2 被擋時怎麼處理（回答題目 (2)）

- 三代不發；寫 error 告警（推 LINE），前綴沿用【獎金未發・請開 Claude 判定】（W9-23 2A），由手冊〈補發漏發獎金〉第 2 步交業主裁。
- 會員端：
  - 領取者：與正常領取無差別（成功訊息、效期延一年）——錢本來就不是發給他。
  - 上游推薦人：獎勵明細**沒有這一列**（不是「待審」列）——刻意靜默，不向會員揭露他人推薦資料問題（README「僅供內部、不對會員說」）；
    唯一看得到的訊號是「推薦王進度有動、100 P 沒到」。客服口徑見 §4（r2／U-P1-1、U-P1-3）。
- 無 UI 變更、無 Edge 變更。

### 2.3 告警：擴充 `log_referral_reward_gated`（不另開新函式）

- 現況簽章 `(p_referee, p_subscription_id, p_reason, p_recipients)`，去重鍵與「已有獎金列」判斷都寫死付款口徑
  （`source = 'apply_referral_side_effects'`、`source_claim_id is null`），訊息寫「單號」。
- 改法：`drop` 4 參數版、重建為 5 參數 `(…, p_claim_id uuid default null)`：
  - `p_claim_id is null` → 行為逐字同現況（付款路徑；`apply_referral_side_effects` 以 4 個位置參數呼叫，解析到新版、預設 null，
    plpgsql 函式本體不建相依，drop 不受阻；**不必重定義 `apply_referral_side_effects`**）。
  - `p_claim_id is not null` → `source = 'claim_referral_king_reward'`；去重鍵 `source + kind='reward_gated' + referee + claim_id`
    （r2／S-P2-4：此 source 與 `log_referral_reward_failure` 的任務續約失敗告警共用，去重不帶 kind 會被失敗告警吞掉；共用 source 是刻意的，
    手冊第 1 步 SQL 已涵蓋，以 `kind` 區分）；「已有獎金列」改判 `source_claim_id = p_claim_id`（claim 口徑實務上是死碼——只有首次領取會走到，
    保留為對稱、不當去重主力）；訊息「任務續約 <claim_id 前 8 碼>」取代「單號」（沿用 `log_referral_reward_failure`
    任務續約只寫前 8 碼的既有慣例）；context `kind = 'reward_gated'`、`claim_id`、`reason`、`recipients`。
  - 原因句依口徑分支（主 session 12/19 指示：任務續約不得出現「付款後換線」）：任務續約 `referrer_mismatch`＝「領取時推薦人資料不一致」、`changed_after`＝「領取時推薦關係正在變動」、`gate_error`＝「閘門判定出錯」，且不接付款版的「現況推薦關係已不是付款當下的樣子」；付款口徑原因句逐字不動。下一步句與 W6-24 前 60 字結構共用同一段，不複製模板（避免兩份文案漂移）。
  - ACL：drop＋create 會丟 ACL，檔尾以 **5 參數簽章** `(uuid, uuid, text, uuid[], uuid)` 重下 `revoke … from public, anon, authenticated`。
  - migration 檔頭**不寫「唯一差異」**，寫「差異＝去重 source／去重鍵／已有獎金列三處依 p_claim_id 分支＋識別字（單號／任務續約）分支，原因句與下一步句共用」（r2／A-P2-1）。
  - 付款口徑等價性：新增斷言鎖死付款口徑 message 全文與 context 鍵集合（既有 `referral-first-award-gate.test.ts` 只斷言筆數與 reason）。
- 呼叫端（claim）同 #564：告警完整版寫不進去 → 退回精簡版（`degraded = true`）；再失敗只 `raise warning`，不得回滾續約。

### 2.4 `claim_referral_king_reward` 重定義

- 基準＝`20261115000001` 的定義（之後無重定義）。**唯一差異**：在包 `pay_referral_generations` 的 begin/exception 之前，新增閘門子交易；
  declare 多 `v_recipients uuid[]`、`v_gate_reason text`。
  ```
  begin  -- 閘門（只讀；出錯只回滾自己）
    select array_agg(c.recipient_id order by c.generation) into v_recipients
    from public.referral_award_chain(p_user_id) c;
    v_gate_reason := public.referral_event_gate(p_user_id, now(), v_recipients);
  exception when others then
    v_gate_reason := 'gate_error';  raise warning …;
  end;
  if v_gate_reason is not null and v_recipients[1] is not null then   -- r2／S-P2-2：沒有第 1 代＝無錢可擋，不告警
    <告警：log_referral_reward_gated(p_user_id, null, v_gate_reason, v_recipients, p_reward_id)；失敗退精簡版>
  else
    <原本的 pay_referral_generations begin/exception 區塊，逐字不動>
  end if;
  ```
- 註：`v_recipients[1] is null`（領取者無推薦人）時走 else，`pay_referral_generations` 本來就直接 return，行為同現況。
- 鎖：閘門只讀、不取列鎖；鎖序（`referral_king_rewards` → `subscriptions`）不變，不新增死鎖環。
- 回傳形狀不變；`revoke execute … from anon, authenticated, public` 照舊重下。

### 2.5 資料面影響（回答題目 (4)）——唯讀 SQL 交主 session 代跑（正式站＋develop）

推薦邊沒有時間戳，**歷史 claim 當下是否 mismatch 無法還原**；只能用現況估：(a) 未領 credit 若現在領會不會被擋（施工後的實際波及面）；
(b) 歷史已領 claim 照現況重判的分布（後台本來就這樣顯示，用來確認沒有「已照現況發、現在判無法判定」的爭議筆）；
(c) mismatch 母體（W9-24 已查正式站＝0，複查一次）。

```sql
-- (a) 未領 credit：若現在領取的閘門結果（彙總；null＝照發）
with x as (
  select rkr.id, rkr.user_id,
         (select array_agg(c.recipient_id order by c.generation)
          from public.referral_award_chain(rkr.user_id) c) as chain
  from public.referral_king_rewards rkr where rkr.status = 'unclaimed')
select case when chain[1] is null then 'no_referrer'
            else coalesce(public.referral_event_gate(user_id, now(), chain), 'ok') end as reason,
       count(*) as credits
from x group by 1;

-- (a') 同上明細：只列會被擋的（r2／R-P1-1）
with x as (
  select rkr.id, rkr.user_id, rkr.created_at,
         (select array_agg(c.recipient_id order by c.generation)
          from public.referral_award_chain(rkr.user_id) c) as chain
  from public.referral_king_rewards rkr where rkr.status = 'unclaimed')
select id as credit_id, user_id as claimer, created_at, chain[1] as gen1, chain[2] as gen2,
       public.referral_event_gate(user_id, now(), chain) as reason
from x
where chain[1] is not null and public.referral_event_gate(user_id, now(), chain) is not null;

-- (b) 已領 claim：照現況以 claimed_at 重判的分布，及是否已發第 1 代（claimed_at 為 null 另計，r2／S-P2-3）
select case when rkr.claimed_at is null then 'claimed_at_null'
            else coalesce(public.referral_event_gate(rkr.user_id, rkr.claimed_at,
                   (select array_agg(c.recipient_id order by c.generation)
                    from public.referral_award_chain(rkr.user_id) c)), 'ok') end as reason,
       exists (select 1 from public.reward_transactions rt
               where rt.source_claim_id = rkr.id and rt.generation = 1) as gen1_paid,
       count(*) as claims
from public.referral_king_rewards rkr
where rkr.status = 'claimed'
group by 1, 2;

-- (b') 同上明細：reason 非 ok 的已領 claim 與已發金額（r2／R-P1-1；供 Q3 裁決）
select rkr.id as claim_id, rkr.user_id as claimer, rkr.claimed_at,
       public.referral_event_gate(rkr.user_id, rkr.claimed_at,
         (select array_agg(c.recipient_id order by c.generation)
          from public.referral_award_chain(rkr.user_id) c)) as reason,
       (select coalesce(sum(rt.amount), 0) from public.reward_transactions rt
         where rt.source_claim_id = rkr.id and rt.type = 'referral_reward') as paid_amount,
       (select array_agg(rt.user_id order by rt.generation) from public.reward_transactions rt
         where rt.source_claim_id = rkr.id and rt.type = 'referral_reward') as paid_to
from public.referral_king_rewards rkr
where rkr.status = 'claimed' and rkr.claimed_at is not null
  and public.referral_event_gate(rkr.user_id, rkr.claimed_at,
        (select array_agg(c.recipient_id order by c.generation)
         from public.referral_award_chain(rkr.user_id) c)) is not null;

-- (c) mismatch 母體：會員資料推薦人與推薦邊不一致者；有 active 推薦碼（與 W9-24 同口徑）、
--     以及有被推薦人（邊或會員資料任一指向他，r2／S-P2-3）的人數
select count(*) as total,
       count(*) filter (where exists (select 1 from public.referral_codes rc
                                      where rc.user_id = pr.id and rc.status = 'active')) as with_active_code,
       count(*) filter (where exists (select 1 from public.referral_edges d where d.referrer_user_id = pr.id)
                           or exists (select 1 from public.profiles p2 where p2.referred_by_user_id = pr.id)) as with_referees
from public.profiles pr
left join public.referral_edges e on e.referee_user_id = pr.id
where pr.referred_by_user_id is distinct from e.referrer_user_id;
```

判讀：(a) 非 ok／no_referrer 的筆數＝施工後會進人工的筆數，(a') 給名單；(b) `reason` 非 ok 且 `gen1_paid = true` 的是
「已照現況發、現在後台判無法判定」的歷史筆，(b') 給 claim、已發金額與收獎人，供 §6 Q3 裁決；(c) 預期正式站 `with_active_code = 0`（W9-24）。
`referral_event_gate` 為 security definer、revoke 了 public，SQL Editor 以 postgres／service_role 執行。

### 2.6 資料庫變更

- 新 migration 一支（版本號施工時取，須晚於 `20261209000001` 且與 S2 不撞號；rebase 後必跑 `check-migration-versions.py`）：
  1. `log_referral_reward_gated`：drop 4 參數版 → create 5 參數版（基準＝`20261209000001`，唯一差異見 2.3）。
  2. `claim_referral_king_reward`：基準＝`20261115000001`，唯一差異見 2.4。
- 無新表、無 RLS 變更、無資料回填。

## 3. 架構影響

- 只動 SQL 兩支函式；不動 Edge（`index.ts` 的 claim 端點、`repairOrphanedPaymentsBestEffort`）、不動前端 → 前端預算 0 影響。
- 單一規則：claim 路徑改呼叫既有 `referral_event_gate`；付款、自癒、後台、任務續約四處同一判定。
- 告警函式從「付款專用」變成「付款＋任務續約」共用：付款口徑 `p_claim_id is null` 分支須與現況等價——以新增的 message 全文／context
  鍵集合斷言＋既有 `referral-first-award-gate.test.ts`（不改其斷言）為回歸網。
- 告警 source `claim_referral_king_reward` 與 `log_referral_reward_failure` 的任務續約失敗告警共用（刻意：手冊第 1 步一支 SQL 撈得到），
  以 `context->>'kind'` 區分；新舊測試撈告警一律帶 kind 篩選（`referral-reward-failure-alert.test.ts:266` 目前以 source＋referee 取最新一筆，須補 kind）。
- 效能：每次領取多一次 `referral_award_chain`（3 次主鍵查詢）＋一次閘門查詢；領取是低頻操作，可忽略。
- 安全：新／改函式皆 security definer，不授權 anon／authenticated；claim 函式 ACL 照舊。
- 已知限制（記入 README，不修）：閘門與 `pay_referral_generations` 是兩個語句、claim 路徑不鎖領取者 `profiles`，
  毫秒級視窗內若有人同時改線，判與發可能看到不同快照（同 W9-15 nit-2 付款路徑的 TOCTOU）。不補鎖的理由：
  付款路徑鎖序是 `profiles → subscriptions`，claim 已先鎖 `subscriptions`，再鎖 `profiles` 會反序、引入死鎖環。沿用 W9-15 nit-2 先例，屬工程裁量（r2／R-P2-4）。

## 4. UI/UX

- 無頁面／元件／Edge 變更；前端預算 0 影響。
- 領取者：成功訊息不變；`claimRewardConfig.tsx` 全程只談延長會員到期日、不提三代獎金，被擋時無文案矛盾。
- 推薦人：獎勵明細沒有這一列（刻意靜默，見 §2.2）；任務中心推薦王進度照動屬既有行為，實作時盤點一次、不改（review U-P2-6）。
- 客服口徑（寫進 README〈補發漏發獎金〉，r2／U-P1-1、U-P2-4）：W9-21 的「這筆獎金審核中」與提領「審核中」撞詞、任務續約也無單號可對，
  建議任務續約另用「這筆任務獎勵還在確認，確認後會通知您」，並註明與提領審核無關；收尾沿用「確認完成，獎金已入帳」／「確認完成，這筆不符合發放條件」。
  是否也把付款路徑口徑一起改，交業主（§6 Q5）。
- 業主可讀性（r2／U-P1-2）：LINE 前 60 字＝「【獎金未發・請開 Claude 判定】任務續約 <8 碼> 三代獎金未發：<原因句>」；8 碼是給 Claude 反查用，
  手冊第 1 步補 `context->>'claim_id' like '<8碼>%'` 範例。

## 5. 階段切分（每階段＝一個 TDD 紅綠循環）

| # | 階段 | 測試落點 | 驗證標準 |
|---|---|---|---|
| 1 | 任務續約過閘門＋被擋後的一致性（r2／A-P1-2 併入） | `supabase/functions/api/referral-king-claim-gate.test.ts`（Deno DB 測試，新檔） | **紅**：情境 2／3／4 斷言紅（舊碼照發、無告警）；被擋後「repair 仍不補」「後台三代 undeterminable」「同一 claim 不重寫告警」在舊碼上因已照發而紅；情境 1／5／6 正向對照紅燈期即綠。**綠**：全綠；三種 reason（mismatch／gate_error；changed_after 以注入觸發）的告警前 60 字皆含「判定」「任務續約」「claim_id 前 8 碼」「三代獎金未發」；被擋情境續約延展、`success: true`、回傳鍵集合同正常（情境 10）；裁補後手冊第 3 步補發可寫入且後台判已發（情境 8）；只補推薦邊後 repair 自動補發（情境 9a，依 Q4 結果調整）；5 參數 ACL 斷言 |
| 2 | 付款口徑等價＋既有 claim 測試回歸（**回歸，非紅綠**；r2／A-P1-1） | 新增付款口徑 message 全文＋context 鍵集合斷言（併入新檔，綠燈期即綠）；既有 `referral-first-award-gate`、`claim-cascade-reward`、`claim-cascade-repair`、`referral-king-reward`、`default-referrer`、`referral-reward-failure-alert` 全數不改斷言照綠 | 開工前逐一確認上述既有測試的上游鏈「會員資料推薦人＝推薦邊」（手工只改 `profiles.referred_by_user_id` 的 fixture 會觸發 mismatch）；需要補 fixture 時只補資料、不放寬斷言，PR 內文逐檔說明；`referral-reward-failure-alert.test.ts` 撈告警補 kind 篩選 |
| 3 | 規格書與 README 同步（spec-drift 不抽散文，以下清單人審核對；r2／A-P2-3） | `check-spec-drift.py`、`check-migration-versions.py`、`npm run check:full`、CI api-tests | 規格書：§8.3「首次發獎同一閘門」段寫明「任務續約事件時點＝領取時點」、告警 source、識別字「任務續約 <8 碼>」（現文案只寫「單號 …」）；§9.3 領取補「發三代前過同一閘門，被擋續約照完成」。README：函式表 `log_referral_reward_gated`（5 參數、source 依口徑）與 `claim_referral_king_reward`；〈補發漏發獎金〉導言與第 2 步的付款口徑措辭擴及任務續約、第 1 步 8 碼反查、第 3 步 gated 告警點數取 `reward_config`、客服口徑（依 Q5）、只補推薦邊會自動補發（依 Q4）、**改正「自癒也不會補」這句**（W10-6：暫時性 `gate_error` 消失、或資料修好後，repair 依現況重判會補發；不論 Q4 選 A 或 B 都改，付款與任務續約兩條一起）；已知限制 TOCTOU；migration 表 |

- 測試命名照 `.claude/rules/test-naming.md`（「主體：情境 → 預期」；新增後跑 `check-test-names.py`）。
- gate_error 注入沿用 `referral-first-award-gate.test.ts` 的 `sql.begin` 內 `create or replace function public.referral_event_gate`
  （**保留原參數名**——#564 紅燈第 5 案的教訓）、throw rollback 還原。

## 6. 開放問題（需業主裁）

- [ ] **Q1 要不要修**（承接 W9-13，此處確認適用於任務續約）：(A，建議) 任務續約過同一閘門，被擋三代不發＋告警；
  (B) 不修，README 記「任務續約不過閘門」為已知不一致——違背 W9-13「同一事件同一規則」。
- [ ] **Q2 被擋時 credit 怎麼辦**（承接 W9-21 Q2）：(A，建議) 續約照延展、credit 照標已領，只擋三代錢；
  (B) 整筆領取失敗、credit 留未領、請會員聯繫客服——牴觸「只擋錢」，且拿他人資料問題懲罰領取者，還要改前端錯誤態（撞預算）。
- [ ] **Q3 歷史已領、照現況發出、現在判無法判定的筆**（待 §2.5 (b') 資料；為 0 則免裁）：(A，建議) 不追回、只回報知悉；(B) 逐筆交業主判定是否沖銷。
  建議 A：推薦邊無時間戳，無法證明領取當下即不一致。
- [ ] **Q4 被擋後只補推薦邊（或暫時性 gate_error 消失），自癒會自動補發**（review S-需裁；付款路徑同此；併入主 session W10-6——README「自癒也不會補」與實際不符，施工時不論選哪個都改正）：(A，建議) 維持——修好資料即等同「可依現況判定」，自癒補發屬預期；
  手冊寫明「修好資料後請會員重新載入個人頁或等其自然載入，補發後核銷告警」；(B) 被擋事件一律只准人工補（自癒排除有未結 reward_gated 告警的事件）——
  要改 `repair_orphaned_*` 兩支，範圍擴大。
- [ ] **Q5 客服口徑**（review U-P1-1）：(A，建議) 任務續約用「這筆任務獎勵還在確認，確認後會通知您」，付款路徑維持 W9-21「審核中」不動；
  (B) 兩條路徑一起改成「確認中」系列，避免與提領「審核中」撞詞；(C) 沿用「審核中」不改。
- 工程裁量（不需業主裁，記錄供人審）：TOCTOU 不補鎖（沿用 W9-15 nit-2）；後台 `referralAudit.ts` 文案不改、列候選（review U-P2-5）。

## 7. 風險與回滾

- 最壞情況：閘門誤判讓正常領取的三代不發（多擋）——錢可由手冊補發（冪等鍵 `source_claim_id`），不會多發；
  反向（誤放）不比現況差。fail-closed 的 `gate_error` 同此。
- 告警函式 drop＋create 若漏下 ACL → 檔尾 revoke 由測試斷言 `has_function_privilege` 釘住（沿用 `admin-referral-tree-db.test.ts` 等既有權限斷言寫法）。
- 回滾：新 migration 重下前一版兩支函式（`claim_referral_king_reward` 取 `20261115000001`、`log_referral_reward_gated`
  取 `20261209000001` 的 4 參數版並 drop 5 參數版）；無資料結構變更，不需資料回滾。被擋期間產生的告警照手冊處理。

## r2 修訂紀錄（對照 review.md r1）

- A-P1-1 → §5 階段 2 列全部呼叫 claim RPC 的既有測試＋開工前 fixture 盤點。A-P1-2 → 被擋後一致性併入階段 1，階段 2 標回歸。
- U-P1-1／U-P2-4 → §4 客服口徑＋§6 Q5。U-P1-2 → §4 業主可讀性、§5 三種 reason 前 60 字。U-P1-3 → §2.2 刻意靜默、§1 情境 10。
- R-P1-1 → §2.5 (a')(b') 明細、(c) 有推薦碼口徑。R-P1-2 → §1 情境 8、README 第 3 步點數來源。
- S-P2-1 → §2.1 改寫。S-P2-2 → §2.4 `v_recipients[1] is not null` 守衛、§1 情境 5。S-P2-3 → §2.5 (c)(b)。S-P2-4／A-P2-2 → §2.3 去重鍵、§3 共用 source。
- A-P2-1 → §2.3 檔頭寫法、付款口徑全文斷言。A-P2-3 → §5 階段 3 核對清單。R-P2-1 → §1 金額現值。R-P2-2／S-需裁 → §1 情境 9、§6 Q4。
- R-P2-3 → §6 Q1／Q2 承接註記。R-P2-4 → §3、§6 工程裁量。R-P2-5 → §1 不做。U-P2-5 → §1 不做、§6 工程裁量。U-P2-6 → §4。
- 主 session 12/19：W10-6 併入 Q4＋階段 3 README 改正；§2.1 事件時點明寫＝claimed_at；§2.3 任務續約原因句改「領取時…」，不用付款版措辭。

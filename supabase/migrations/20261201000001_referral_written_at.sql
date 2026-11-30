-- ============================================================
-- 後台推薦樹：換線實際寫入時點（第 8 波 S5；R6 P2-4；裁決 W8-12～17）
-- ============================================================
--
-- 為什麼：referred_by_changed_at 在付款交易內寫推薦人時刻意記付款時點（W5-52，給 §8.3 自癒閘門用）。
--   晚到開通（notify 遺失、T3 才 heal）時，changed_at＝T1、實際寫入在 T3；後台查帳閘門只看 changed_at，
--   會把 T1～T3 之間下游的付款判「可判定」，鏈上的新推薦人與實發的舊推薦人不同 → 標紅「收獎人不符」。
-- ============================================================

-- 第 1 段 add column 取 profiles 的 ACCESS EXCLUSIVE，持有到整支 migration commit（讀寫都排隊）。
-- 正式站若有長交易握著 profiles，等不到鎖就 5 秒逾時、整支 rollback，重跑即可（W8-19，獨立審查 P2-2）。
set lock_timeout = '5s';

-- ------------------------------------------------------------
-- 1. 欄位
-- ------------------------------------------------------------
alter table public.profiles
  add column if not exists referred_by_written_at timestamptz;

comment on column public.profiles.referred_by_written_at is
  '推薦人欄最近一次實質變動「實際寫入」的交易開始時點（觸發器以 now() 維護，不讀 uknow.referred_by_changed_at）。'
  '與 referred_by_changed_at 的差＝晚到開通延遲；後台推薦樹查帳閘門用，§8.3 自癒不看。'
  'null＝本欄上線前的 legacy 列（回填後仍為 null 者），閘門視為不晚於。';

-- ------------------------------------------------------------
-- 2. track_referred_by_change（基準＝20261113000002，之後無重定義；觸發器本身不變）
--    唯一差異＝INSERT 與推薦人變更兩處另記 referred_by_written_at := now()。
-- ------------------------------------------------------------
create or replace function public.track_referred_by_change()
returns trigger
language plpgsql
as $$
declare
  -- S6（W5-52）：付款交易內寫推薦人時，呼叫端以交易層設定帶入付款時點；其餘寫入點
  -- 沒設 → now()。設定值以 set_config(..., true) 寫入，交易結束即失效。
  v_at timestamptz := coalesce(
    nullif(current_setting('uknow.referred_by_changed_at', true), '')::timestamptz, now());
begin
  if tg_op = 'INSERT' then
    if new.referred_by_user_id is not null then
      new.referred_by_changed_at := v_at;
      new.referred_by_written_at := now();
    end if;
  elsif new.referred_by_user_id is distinct from old.referred_by_user_id then
    new.referred_by_changed_at := v_at;
    new.referred_by_written_at := now();
  end if;
  return new;
end;
$$;

-- ------------------------------------------------------------
-- 3. 回填（只填 written_at 為 null 的列；冪等）
--    a. changed_at 恰等於本人某張 completed 單的 completed_at ＝ 付款交易內寫入（0d／3a-bis，W5-52）
--       → 實際寫入＝處理那張單的交易＝其訂閱的 created_at（取法同 admin_referral_payment_events：
--         order by created_at, id limit 1）；同一時點多張單取最晚者；不早於 changed_at；查無訂閱 → changed_at。
--    b. 其餘有 changed_at → changed_at（註冊與 W5-52 前的寫入都是 now()，即實際時點）。
--    c. changed_at 為 null（20260807000001 前的 legacy）→ 維持 null（W8-15）。
--    已知偏不保守（W8-15 業主接受）：repair 事後補 3a-bis、手動補綁的列歸 a 類，回填值比實際寫入早。
--
--    一次性回填，不留函式（W8-19，獨立審查 P2-1：留下來就可能被照名字重跑而沒先暫停 updated_at 觸發器）。
--    回填 UPDATE 會觸發 trg_profiles_updated（20260620000003:23，無條件 now()）→ 暫停它，讓 updated_at 保持
--    「會員資料最後一次被業務異動」的語意（app 端無讀取 profiles.updated_at，屬語意保全）。
--    不用 session_replication_role：需超級使用者，且會連帶停掉推薦人觸發器。
--    整支 migration 期間 profiles 讀寫都被第 1 段的 ACCESS EXCLUSIVE 擋住；失敗整支 rollback，不留停用狀態。
--    referral-written-at.test.ts 直接讀下方 backfill:begin～end 之間的 SQL 執行，改這段就是改測試對象。
-- ------------------------------------------------------------
-- backfill:begin
alter table public.profiles disable trigger trg_profiles_updated;
update public.profiles p
set referred_by_written_at = greatest(
      p.referred_by_changed_at,
      coalesce(
        (select max(s.created_at)
         from public.payment_orders po
         cross join lateral (
           select s.created_at from public.subscriptions s
           where s.source_payment_order_id = po.id
           order by s.created_at, s.id
           limit 1
         ) s
         where po.user_id = p.id
           and po.status = 'completed'
           and po.completed_at = p.referred_by_changed_at),
        p.referred_by_changed_at))
where p.referred_by_written_at is null
  and p.referred_by_changed_at is not null;
alter table public.profiles enable trigger trg_profiles_updated;
-- backfill:end

-- ------------------------------------------------------------
-- 4. admin_referral_evaluate_event（基準＝20261116000004，之後無重定義；簽章不變、create or replace 保留 ACL）
--    唯一差異＝changed_after 條件另看 referred_by_written_at：第 1、2 代實際寫入晚於被審付款即無法判定
--    （晚到開通窗口內一律無法判定，W8-13）；付款人本人另需 changed_at ≠ 付款時點（W8-12 A1）。
--    第 1、2 代與付款人同一人時 chain 已成環停發（recipient 為 null），不會走到第三分支。
-- ------------------------------------------------------------
create or replace function public.admin_referral_evaluate_event(
  p_user       uuid,
  p_kind       text,
  p_at         timestamptz,
  p_sub        uuid,
  p_claim      uuid,
  p_recipients uuid[],
  p_reasons    text[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_gate_ok  boolean;
  v_reason   text;
  v_out      jsonb := '[]'::jsonb;
  v_actual   record;
  v_result   text;
  v_expected uuid;
begin
  if p_kind = 'payment' and p_sub is null then
    v_gate_ok := false;
    v_reason := 'no_subscription';
  else
    -- S5（W8-12）：另看實際寫入時點。付款人本人 changed_at＝p_at＝這筆付款自己寫的換線
    -- （0d 晚到 heal、3a-bis 由 repair 事後補、手動補綁都記該單 completed_at），不讓自己無法判定。
    v_gate_ok := p_at is not null and not exists (
      select 1 from public.profiles pr
      where pr.id = any(array_remove(array[p_user, p_recipients[1], p_recipients[2]], null))
        and (pr.referred_by_changed_at > p_at
          or (pr.id = p_user and pr.referred_by_written_at > p_at
              and pr.referred_by_changed_at is distinct from p_at)
          or (pr.id <> p_user and pr.referred_by_written_at > p_at)));
    v_reason := case when v_gate_ok then null else 'changed_after' end;
    if exists (
      select 1 from public.profiles pr
      left join public.referral_edges e on e.referee_user_id = pr.id
      where pr.id = any(array_remove(array[p_recipients[1], p_recipients[2]], null))
        and pr.referred_by_user_id is distinct from e.referrer_user_id) then
      v_gate_ok := false;
      v_reason := 'referrer_mismatch';
    end if;
  end if;

  for g in 1..3 loop
    v_expected := p_recipients[g];
    select rt.user_id, rt.amount, pr.name as name into v_actual
    from public.reward_transactions rt
    left join public.profiles pr on pr.id = rt.user_id
    where rt.type = 'referral_reward'
      and rt.referee_user_id = p_user
      and rt.generation = g
      and ((p_kind = 'payment' and p_sub is not null and rt.subscription_id = p_sub)
        or (p_kind = 'claim' and rt.source_claim_id = p_claim))
    order by rt.created_at, rt.id
    limit 1;

    v_result := case
      when not v_gate_ok then 'undeterminable'
      when p_reasons[g] = 'cycle' then 'cycle_stopped'
      when p_reasons[g] = 'no_referrer' then 'not_applicable'
      when v_actual.user_id is null then 'missing'
      when v_actual.user_id <> v_expected then 'recipient_mismatch'
      else 'paid'
    end;

    v_out := v_out || jsonb_build_object(
      'generation', g,
      'result', v_result,
      'reason', case when v_result = 'undeterminable' then v_reason end,
      'expected_id', v_expected,
      'expected_name', (select name from public.profiles where id = v_expected),
      'actual_id', v_actual.user_id,
      'actual_name', v_actual.name,
      'actual_amount', v_actual.amount);
  end loop;
  return v_out;
end;
$$;

-- 只作用於本檔（同一連線後續的 migration 不受影響）
reset lock_timeout;

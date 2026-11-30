-- ============================================================
-- 後台推薦樹：換線實際寫入時點（第 8 波 S5；R6 P2-4；裁決 W8-12～17）
-- ============================================================
--
-- 為什麼：referred_by_changed_at 在付款交易內寫推薦人時刻意記付款時點（W5-52，給 §8.3 自癒閘門用）。
--   晚到開通（notify 遺失、T3 才 heal）時，changed_at＝T1、實際寫入在 T3；後台查帳閘門只看 changed_at，
--   會把 T1～T3 之間下游的付款判「可判定」，鏈上的新推薦人與實發的舊推薦人不同 → 標紅「收獎人不符」。
-- ============================================================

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
-- 3. 回填（階段 2 stub）
-- ------------------------------------------------------------
create or replace function public.backfill_referred_by_written_at()
returns integer
language plpgsql
security definer
set search_path = public
as $$
begin
  return 0;
end;
$$;

revoke execute on function public.backfill_referred_by_written_at() from public, anon, authenticated;
grant execute on function public.backfill_referred_by_written_at() to service_role;

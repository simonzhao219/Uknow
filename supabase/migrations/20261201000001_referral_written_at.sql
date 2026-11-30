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
-- 3. 回填（只填 written_at 為 null 的列；冪等）
--    a. changed_at 恰等於本人某張 completed 單的 completed_at ＝ 付款交易內寫入（0d／3a-bis，W5-52）
--       → 實際寫入＝處理那張單的交易＝其訂閱的 created_at（取法同 admin_referral_payment_events：
--         order by created_at, id limit 1）；同一時點多張單取最晚者；不早於 changed_at；查無訂閱 → changed_at。
--    b. 其餘有 changed_at → changed_at（註冊與 W5-52 前的寫入都是 now()，即實際時點）。
--    c. changed_at 為 null（20260807000001 前的 legacy）→ 維持 null（W8-15）。
--    已知偏不保守（W8-15 業主接受）：repair 事後補 3a-bis、手動補綁的列歸 a 類，回填值比實際寫入早。
--    函式本身只做 UPDATE、不碰觸發器；暫停 trg_profiles_updated 由下方 migration 呼叫處負責。
-- ------------------------------------------------------------
create or replace function public.backfill_referred_by_written_at()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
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
  get diagnostics v_updated = row_count;
  return v_updated;
end;
$$;

revoke execute on function public.backfill_referred_by_written_at() from public, anon, authenticated;
grant execute on function public.backfill_referred_by_written_at() to service_role;

-- 回填 UPDATE 會觸發 trg_profiles_updated（20260620000003:23，無條件 now()）→ 暫停它，讓 updated_at 保持
-- 「會員資料最後一次被業務異動」的語意（app 端無讀取 profiles.updated_at，屬語意保全）。
-- 不用 session_replication_role：需超級使用者，且會連帶停掉推薦人觸發器。
-- disable trigger 取 SHARE ROW EXCLUSIVE（擋寫不擋讀）持有到 migration commit；失敗整支 rollback，不留停用狀態。
alter table public.profiles disable trigger trg_profiles_updated;
select public.backfill_referred_by_written_at();
alter table public.profiles enable trigger trg_profiles_updated;

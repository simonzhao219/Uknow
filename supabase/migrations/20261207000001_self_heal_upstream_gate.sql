-- ============================================================
-- 自癒閘門與後台查帳閘門同一規則（第 9 波 S4；W8-16、W9-10、W9-12、W9-13）
-- ============================================================
-- 階段 1 紅燈 stub：函式存在、行為留空（一律可判定），綠燈階段填入本體。
-- ============================================================

create or replace function public.referral_event_gate(
  p_user       uuid,
  p_at         timestamptz,
  p_recipients uuid[]
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return null;
end;
$$;

revoke execute on function public.referral_event_gate(uuid, timestamptz, uuid[])
  from public, anon, authenticated;

create or replace function public.referral_heal_gate_ok(p_user uuid, p_at timestamptz)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return true;
end;
$$;

revoke execute on function public.referral_heal_gate_ok(uuid, timestamptz)
  from public, anon, authenticated;

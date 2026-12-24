-- ============================================================
-- 裁「不補」等鎖逾時的訊息字面改準（第 11 波 S4；#582 獨立審查 nit 3）
-- ============================================================
--
-- rule_reward_no_pay：基準＝20261225000001（之後無重定義）。唯一差異＝55P03 的訊息由「這位會員的資料」改成
--   「這位會員或告警的資料」：等的也可能是告警列（有人正在標處理），不只會員列。行為不變，仍整筆回滾、什麼都不寫。
-- ============================================================

create or replace function public.rule_reward_no_pay(p_alert_id uuid, p_identifier text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
set lock_timeout = '3s'
as $$
declare
  v_ev       record;
  v_id       uuid;
  v_already  boolean := false;
  v_resolved int;
begin
  if coalesce(trim(p_note), '') = '' then
    raise exception using errcode = 'U11R1', message = '裁決原因必填，沒有寫入任何資料';
  end if;

  select * into v_ev from public.reward_ruling_preview(p_alert_id);
  if v_ev.alert_kind is null then
    raise exception using errcode = 'U11R1',
      message = '查無告警，或這則不是「首次發獎被擋」／「發獎逾時」告警（發放失敗屬於應發，不能裁不補），沒有寫入任何資料';
  end if;
  if v_ev.event_at is null or v_ev.identifier is distinct from trim(p_identifier) then
    raise exception using errcode = 'U11R1',
      message = '單號（任務續約為完整 claim_id）與這則告警的事件不符，沒有寫入任何資料；請先跑 reward_ruling_preview 核對';
  end if;

  -- 與自癒、付款開通同一把鎖；取到後重讀，才看得到對方剛提交的獎金或裁決。
  perform 1 from public.profiles where id = v_ev.referee_user_id for update;
  select * into v_ev from public.reward_ruling_preview(p_alert_id);

  if v_ev.active_ruling_id is not null then
    v_id := v_ev.active_ruling_id;
    v_already := true;
  else
    if v_ev.existing_rewards <> '[]'::jsonb then
      raise exception using errcode = 'U11R1',
        message = '這筆已有獎金入帳，不能裁不補，沒有寫入任何資料；請停下回報業主';
    end if;
    -- 發獎逾時本身不是「被擋」：只有閘門目前明確不放行才收，判定出錯也拒收。
    if v_ev.alert_kind = 'payout_timeout'
       and (v_ev.gate_now is null or v_ev.gate_now = 'gate_error') then
      raise exception using errcode = 'U11R1',
        message = '這筆發獎逾時目前沒有被閘門擋下（或閘門判定出錯），不能裁不補，沒有寫入任何資料；請照「發獎逾時」處理';
    end if;
    insert into public.referral_reward_rulings
      (referee_user_id, subscription_id, claim_id, identifier, note, alert_id)
    values (v_ev.referee_user_id, v_ev.subscription_id, v_ev.claim_id, v_ev.identifier, trim(p_note), p_alert_id)
    returning id into v_id;
  end if;

  -- 同事件的被擋告警一併標處理。發獎逾時告警不動：它還涵蓋任務、推薦碼與推薦連結，要人核對完才核銷。
  update public.system_alerts
  set resolved_at = now()
  where resolved_at is null
    and source in ('apply_referral_side_effects', 'claim_referral_king_reward')
    and context->>'kind' = 'reward_gated'
    and context->>'referee' = v_ev.referee_user_id::text
    and (context->>'subscription_id' = v_ev.subscription_id::text
      or context->>'claim_id' = v_ev.claim_id::text);
  get diagnostics v_resolved = row_count;

  return jsonb_build_object(
    'ruling_id', v_id, 'already_ruled', v_already,
    'referee_name', v_ev.referee_name, 'identifier', v_ev.identifier, 'event_at', v_ev.event_at,
    'alerts_resolved', v_resolved);
exception when lock_not_available then
  raise exception using errcode = '55P03',
    message = '這位會員或告警的資料正被其他作業使用（付款開通、自癒或標處理），沒有寫入任何資料，請稍後重跑';
end;
$$;

revoke execute on function public.rule_reward_no_pay(uuid, text, text) from public, anon, authenticated;
grant execute on function public.rule_reward_no_pay(uuid, text, text) to service_role;

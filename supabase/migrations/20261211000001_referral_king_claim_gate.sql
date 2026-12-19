-- ============================================================
-- 推薦王任務續約領獎閘門（第 10 波 S1；W9-24 P2-3；業主 2026-12-19 人審 Q1／Q2／Q4／Q5）
-- ============================================================
--
-- 為什麼：三代獎金的發放入口有三個（pay_referral_generations 的呼叫者）：付款開通 apply_referral_side_effects
--   （20261209000001 已過首次發獎閘門）、自癒 repair_orphaned_claim_rewards（20261207000001 已過）、任務續約
--   claim_referral_king_reward（本檔）。任務續約照現況直接發，第 1、2 代推薦人資料兩處不一致時，錢可能發給
--   不該拿的人；同一事件自癒與後台查帳（§13.2）卻判「無法判定」、不補。業主裁同一事件同一規則（W9-13），
--   被擋只擋錢、續約照完成（W9-21 Q2、本次 Q2）。
--
-- 1. log_referral_reward_gated：基準＝20261209000001（之後無重定義）。drop 4 參數版、建 5 參數版
--    （新增 p_claim_id uuid default null）。差異＝依 p_claim_id 分支四處——告警 source、去重鍵（任務續約多帶
--    kind 與 claim_id）、「已有獎金列」判斷、識別字（單號／任務續約 <claim_id 前 8 碼>）與原因句；
--    下一步句與 W6-24 前 60 字結構共用。p_claim_id is null（付款口徑）時訊息、context、去重與基準逐字等價。
--    任務續約分支另有兩處不同（#573 審查）：直接 insert system_alerts（log_system_alert 吞 INSERT 錯誤，呼叫端精簡版
--    退路會失效）；結尾寫「目前不發放；推薦資料修好後自癒可能自動補發，告警仍須人工核銷」（業主 Q4），不寫「系統不自動補發」。
--    apply_referral_side_effects 以 4 個位置參數呼叫，執行時解析到本版（plpgsql 本體不建相依），不必重定義。
-- 2. claim_referral_king_reward：基準＝20261115000001（之後無重定義）。唯一差異＝包 pay_referral_generations
--    的 begin/exception 之前新增閘門子交易，原發獎區塊移入 else；被擋時改寫告警、不發三代——gate_error 一律擋
--    （收獎人查詢擲錯時 v_recipients 為 null，不能據此判沒有第 1 代），其他原因須有第 1 代才擋；declare 多
--    v_recipients、v_gate_reason。其餘（鎖序、守衛、延展、回傳形狀）逐字不動。
-- 規則本體 referral_event_gate（20261207000001）不動。新函式只由 security definer 函式內部呼叫；
-- 不授權 anon／authenticated，service_role 依 default privileges（20260717000001）持有 EXECUTE。
-- ============================================================

-- ------------------------------------------------------------
-- 1. log_referral_reward_gated（基準＝20261209000001）
-- ------------------------------------------------------------
drop function if exists public.log_referral_reward_gated(uuid, uuid, text, uuid[]);

create or replace function public.log_referral_reward_gated(
  p_referee         uuid,
  p_subscription_id uuid,
  p_reason          text,     -- referral_event_gate 的原因，或 gate_error
  p_recipients      uuid[],   -- 判定當下的第 1～3 代（referral_award_chain）
  p_claim_id        uuid default null   -- 任務續約（推薦王 credit）；null＝付款
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source   text := case when p_claim_id is null then 'apply_referral_side_effects'
                          else 'claim_referral_king_reward' end;
  v_trade_no text;
  v_why      text;
  v_head     text;
begin
  -- 已有任一代獎金列＝這筆當初發過（之後才換線）：不是待判定的事件，不告警。
  -- 任務續約只有首次領取會走到這裡（已領早退），實務上不成立，保留為對稱。
  if exists (
    select 1 from public.reward_transactions
    where type = 'referral_reward' and referee_user_id = p_referee
      and ((p_claim_id is null and subscription_id is not distinct from p_subscription_id
            and source_claim_id is null)
        or (p_claim_id is not null and source_claim_id = p_claim_id))
  ) then
    return;
  end if;
  -- 同一事件未處理的被擋告警已在 → 不重寫。任務續約的 source 與 log_referral_reward_failure 共用，
  -- 去重必帶 kind，否則會被同 source 的發獎失敗告警吞掉。
  if exists (
    select 1 from public.system_alerts
    where source = v_source
      and resolved_at is null
      and context->>'kind' = 'reward_gated'
      and context->>'referee' = p_referee::text
      and ((p_claim_id is null
            and (context->>'subscription_id') is not distinct from p_subscription_id::text)
        or (p_claim_id is not null and context->>'claim_id' = p_claim_id::text))
  ) then
    return;
  end if;

  if p_claim_id is null then
    if p_subscription_id is not null then
      begin
        select po.transaction_id into v_trade_no
        from public.subscriptions s
        join public.payment_orders po on po.id = s.source_payment_order_id
        where s.id = p_subscription_id;
      exception when others then
        v_trade_no := null;
      end;
    end if;
    -- 原因句與後台推薦樹同一組文案（src/components/admin/referral-tree/referralAudit.ts）。
    v_head := '單號 ' || coalesce(v_trade_no, '（查無單號）');
    v_why := case p_reason
      when 'changed_after'     then '推薦關係在付款後才寫入或有變動（含晚到開通）'
      when 'referrer_mismatch' then '推薦人資料兩處不一致'
      else '閘門判定出錯'
    end || case when p_reason = 'changed_after' then '，現況推薦關係已不是付款當下的樣子' else '' end;
  else
    -- 任務續約：識別字沿用 log_referral_reward_failure 的「任務續約 <claim_id 前 8 碼>」；事件時點＝本次領取。
    v_head := '任務續約 ' || left(p_claim_id::text, 8);
    v_why := case p_reason
      when 'changed_after'     then '領取時推薦關係正在變動'
      when 'referrer_mismatch' then '領取時推薦人資料不一致'
      else '閘門判定出錯'
    end;
  end if;

  -- W6-24：LINE 推播只取 message 前 60 字——行動＋識別字＋後果放最前面；沿用「獎金未發」家族，
  -- 手冊〈補發漏發獎金〉的查詢（message like '【獎金未發%'）照樣撈得到。
  if p_claim_id is null then
    perform public.log_system_alert(v_source, 'error',
      '【獎金未發・請開 Claude 判定】' || v_head || ' 三代獎金未發：'
        || v_why
        || '，系統不自動補發。'
        || '下一步：開一個 Claude Code session，請它依 supabase/README〈補發漏發獎金〉第 2 步判定是否補發'
        || '（後台推薦樹此筆為「無法判定」）。',
      jsonb_build_object(
        'kind', 'reward_gated',
        'referee', p_referee,
        'subscription_id', p_subscription_id,
        'trade_no', v_trade_no,
        'reason', p_reason,
        'recipients', to_jsonb(p_recipients)));
  else
    -- 任務續約直接 insert（不經 log_system_alert：它吞 INSERT 錯誤，呼叫端的精簡版退路會失效；#573 審查）。
    -- 措辭依業主 Q4：資料修好或暫時性 gate_error 消失後，自癒可能自動補發，告警仍須人工核銷。
    insert into public.system_alerts (source, severity, message, context)
    values (v_source, 'error',
      '【獎金未發・請開 Claude 判定】' || v_head || ' 三代獎金未發：'
        || v_why
        || '，目前不發放；推薦資料修好後自癒可能自動補發，告警仍須人工核銷。'
        || '下一步：開一個 Claude Code session，請它依 supabase/README〈補發漏發獎金〉第 2 步判定是否補發'
        || '（後台推薦樹此筆為「無法判定」）。',
      jsonb_build_object(
        'kind', 'reward_gated',
        'referee', p_referee,
        'claim_id', p_claim_id,
        'reason', p_reason,
        'recipients', to_jsonb(p_recipients)));
  end if;
end;
$$;

revoke execute on function public.log_referral_reward_gated(uuid, uuid, text, uuid[], uuid)
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- 2. claim_referral_king_reward（基準＝20261115000001）
-- ------------------------------------------------------------
create or replace function public.claim_referral_king_reward(
  p_user_id   uuid,
  p_reward_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reward_user_id uuid;
  v_reward_status  text;
  v_suspended      timestamptz;
  v_sub_id         uuid;
  v_old_end        timestamptz;
  v_new_last_day   date;
  v_new_end        timestamptz;
  v_new_grace      timestamptz;
  v_reward_amount  int;
  v_recipients     uuid[];  -- 閘門判定當下的第 1～3 代（referral_award_chain）
  v_gate_reason    text;    -- referral_event_gate 的原因；null＝可發
begin
  -- 鎖定這筆 reward，防止雙擊/併發請求同時處理同一筆。
  select user_id, status into v_reward_user_id, v_reward_status
  from public.referral_king_rewards
  where id = p_reward_id
  for update;

  if v_reward_user_id is null then
    return jsonb_build_object('success', false, 'error_code', 'not_found', 'message', '找不到這筆獎勵紀錄');
  end if;

  if v_reward_user_id <> p_user_id then
    return jsonb_build_object('success', false, 'error_code', 'forbidden', 'message', '這筆獎勵不屬於你');
  end if;

  if v_reward_status = 'claimed' then
    -- 已領取：冪等回傳成功，不重複延展、不重複發獎。刻意放在守衛之前。
    return jsonb_build_object('success', true, 'idempotent', true, 'status', 'claimed');
  end if;

  -- 鎖定該用戶「目前」訂閱（依 end_date 排序取最新一筆）。
  select id, end_date into v_sub_id, v_old_end
  from public.subscriptions
  where user_id = p_user_id
  order by end_date desc
  limit 1
  for update;

  if v_sub_id is null then
    return jsonb_build_object('success', false, 'error_code', 'no_subscription', 'message', '找不到可延展的訂閱紀錄，請聯繫客服');
  end if;

  -- 停權優先擋（與 request_withdrawal 一致）。
  select suspended_at into v_suspended from public.profiles where id = p_user_id;
  if v_suspended is not null then
    return jsonb_build_object(
      'success', false,
      'error_code', 'suspended',
      'message', '帳號已停權，無法領取免費續約，請聯繫客服'
    );
  end if;

  -- 到期不得領取（不允許到期會員用 credit 免費復活）。
  if v_old_end is null or now() > v_old_end then
    return jsonb_build_object(
      'success', false,
      'error_code', 'subscription_invalid',
      'message', '會員資格已失效，請先續訂會員後再領取免費續約'
    );
  end if;

  v_new_last_day := (public.tw_day(v_old_end) + interval '1 year')::date;
  v_new_end      := public.tw_end_of_day(v_new_last_day);
  v_new_grace    := public.tw_end_of_day(v_new_last_day + 60);

  update public.subscriptions
  set end_date = v_new_end, grace_period_end = v_new_grace
  where id = v_sub_id;

  update public.referral_king_rewards
  set status = 'claimed', claimed_at = now(), resulting_subscription_id = v_sub_id
  where id = p_reward_id;

  -- 閘門（第 10 波 S1；W9-24 P2-3；業主 2026-12-19 Q1、Q2）：與付款首次發獎、§8.3 自癒、§13.2 查帳同一規則
  --   （referral_event_gate）。事件時點＝本次領取（now() 即上面寫入的 claimed_at，自癒與後台事後以 claimed_at
  --   重判時輸入相同）。被擋只擋三代錢：續約延展與 credit 已領照舊（Q2）。沒有第 1 代＝無錢可擋，走原路徑
  --   （pay_referral_generations 直接 return），不告警。閘門只讀、不取列鎖，鎖序不變；出錯 → gate_error（fail-closed）。
  begin
    select array_agg(c.recipient_id order by c.generation) into v_recipients
    from public.referral_award_chain(p_user_id) c;
    v_gate_reason := public.referral_event_gate(p_user_id, now(), v_recipients);
  exception when others then
    v_gate_reason := 'gate_error';
    raise warning 'claim_referral_king_reward：發獎閘門判定失敗（reward_id=%）: %', p_reward_id, sqlerrm;
  end;

  -- gate_error 一律擋：收獎人查詢本身擲錯時 v_recipients 為 null，不能據此判「沒有第 1 代」而放行。
  if v_gate_reason = 'gate_error' or (v_gate_reason is not null and v_recipients[1] is not null) then
    begin  -- 告警壞掉不得回滾續約
      perform public.log_referral_reward_gated(p_user_id, null, v_gate_reason, v_recipients, p_reward_id);
    exception when others then
      -- 這是「錢沒發」的唯一通知：完整版寫不進去就再試一次最精簡的（不查去重）。
      begin
        -- 直接 insert：寫不進去才會落到下面的 warning（log_system_alert 會吞錯）。
        insert into public.system_alerts (source, severity, message, context)
        values ('claim_referral_king_reward', 'error',
          '【獎金未發・請開 Claude 判定】任務續約 ' || left(p_reward_id::text, 8)
            || ' 三代獎金未發（告警詳情寫入失敗）。請依 supabase/README〈補發漏發獎金〉第 2 步判定。',
          jsonb_build_object('kind', 'reward_gated', 'referee', p_user_id, 'claim_id', p_reward_id,
            'reason', v_gate_reason, 'degraded', true));
      exception when others then
        raise warning 'claim_referral_king_reward：被擋告警寫入失敗（reward_id=%）: %', p_reward_id, sqlerrm;
      end;
    end;
  else
    -- ★ 規則更新：任務續約＝被推薦人續約，對領取者（p_user_id）的推薦鏈發三代
    --   100P。例外隔離：發獎失敗不回滾「訂閱已延展 + credit 已領」，寫 error 告警（第 6 波 S1）。
    --   不 +1 task（續約不計）。冪等鍵綁這次 claim（source_claim_id）。
    begin
      select referral_reward_amount into v_reward_amount from public.reward_config where id = true;
      perform public.pay_referral_generations(
        p_user_id,
        coalesce(v_reward_amount, 100),
        null,          -- p_subscription_id：續約無新訂閱事件
        p_reward_id,   -- p_claim_id：冪等鍵綁這次 claim
        '・任務續約'
      );
    exception when others then
      -- 第 6 波 S1（W6-10）：整批沒發出＝漏發錢，error（推 LINE），格式同 log_referral_reward_failure。
      perform public.log_referral_reward_failure('claim_referral_king_reward', p_user_id, null,
        (select referred_by_user_id from public.profiles where id = p_user_id),
        coalesce(v_reward_amount, 100), null, p_reward_id, sqlstate, sqlerrm);
      raise warning 'claim_referral_king_reward：續約推薦獎勵處理失敗（續約已完成，reward_id=%）: %', p_reward_id, sqlerrm;
    end;
  end if;

  return jsonb_build_object(
    'success',        true,
    'subscriptionId', v_sub_id,
    'activeUntil',    v_new_end,
    'gracePeriodEnd', v_new_grace
  );

exception when others then
  raise exception 'claim_referral_king_reward 失敗: %', sqlerrm;
end;
$$;

revoke execute on function public.claim_referral_king_reward(uuid, uuid) from anon, authenticated, public;

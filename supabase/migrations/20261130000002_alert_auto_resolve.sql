-- ============================================================
-- 告警自動收斂（第 8 波 S2；R7 P2-1、W7-18、W7-19 P2-5；見 alert-auto-resolve.test.ts）
-- ============================================================
--
-- 1. resolve_order_open_alerts(p_order_id)（新）：同一張單已 completed 時，把三種「付了錢、
--    沒開通」告警標 resolved_at，回傳標掉的列數。三條收斂路徑共用這一支：
--      * heal：complete_paid_pending_order（本檔 §2）
--      * notify、對帳查詢：Edge resolveOrderFromPayUni 開通成功（或訂單早已 completed）後以 RPC 呼叫
--    三種告警（只認同單：order_id 或單號 = payment_orders.transaction_id，該欄有部分唯一索引）：
--      a. source='complete_paid_pending_orders'、context.kind='open_failed'、context.order_id
--      b. source='reconcile-pending-payments'、context.reason='resolve_failed'、context.tradeNo
--      c. source='resolveOrderFromPayUni'、context.merTradeNo，且是「付款處理失敗」那一則：
--         新列 context.kind='process_failed'（Edge 本波起寫入）；舊列沒有 kind，以 message
--         「付款處理失敗，需人工介入」且沒有 reason 鍵認（同 source 的 order_not_found／
--         amount_mismatch／missing_mer_trade_no 都帶 reason，不會被誤標）。
--    訂單不是 completed（或查無）→ 回 0、不動任何列：呼叫端傳錯單也不會標掉還在失敗的告警。
--    冪等：只動 resolved_at is null 的列。
--
-- 2. complete_paid_pending_order：基準＝20261125000001（之後無重定義）。唯一差異＝開通成功後的
--    「差異 4」原本只標同單 open_failed，改呼叫 §1（多標 b、c）。仍包子交易：標不掉不影響開通。
--
-- 3. idx_system_alerts_open_by_source（新）：未處理告警依 source 的部分索引。
--    log_referral_side_effect_failure 的去重 exists（W7-19 P2-5）、logSystemAlertOnce 的去重
--    查詢、§1 的 update 都是「某 source 的未處理列」——原本只有 (source, created_at desc)
--    會連已處理列一起掃。未處理列少，(source) 一欄就夠，不為各家 context 鍵另建索引。
-- ============================================================

-- ------------------------------------------------------------
-- 1. resolve_order_open_alerts
-- ------------------------------------------------------------
create or replace function public.resolve_order_open_alerts(p_order_id uuid)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_trade_no text;
  v_n        int;
begin
  select transaction_id into v_trade_no
  from public.payment_orders
  where id = p_order_id and status = 'completed';
  if not found then
    return 0;
  end if;

  update public.system_alerts
  set resolved_at = now()
  where resolved_at is null
    and (
      (source = 'complete_paid_pending_orders'
        and context->>'kind' = 'open_failed'
        and context->>'order_id' = p_order_id::text)
      or (v_trade_no is not null
        and source = 'reconcile-pending-payments'
        and context->>'reason' = 'resolve_failed'
        and context->>'tradeNo' = v_trade_no)
      or (v_trade_no is not null
        and source = 'resolveOrderFromPayUni'
        and context->>'merTradeNo' = v_trade_no
        and (context->>'kind' = 'process_failed'
          or (message = '付款處理失敗，需人工介入' and not context ? 'reason')))
    );
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke execute on function public.resolve_order_open_alerts(uuid) from anon, authenticated, public;
grant execute on function public.resolve_order_open_alerts(uuid) to service_role;

-- ------------------------------------------------------------
-- 2. complete_paid_pending_order（基準 20261125000001）
-- ------------------------------------------------------------
create or replace function public.complete_paid_pending_order(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row       record;
  v_trade_amt numeric;
  v_prev_lt   text;
  v_trade_no  text;
  v_sqlstate  text;
  v_sqlerrm   text;
begin
  -- 本交易內的付款完成改用 try 取換線鎖（見 process_successful_payment 0a′、W5-61）。
  -- 在任何子交易之外設：子交易回滾會還原 GUC。結尾不清（交易層設定，交易結束自然失效）。
  perform set_config('uknow.rewire_try_lock', 'on', true);

  begin
    -- 拿鎖後重讀重驗謂詞（TOCTOU 防禦）：已被 notify／另一次自癒處理完 → 謂詞不成立；
    -- 對方還握著訂單列 → skip locked 拿不到。兩者分不出來，一律記 skipped（同舊版）。
    -- 失敗回應（Status != 'SUCCESS'）永遠過不了這個謂詞，不可能被誤補成 completed。
    select id, user_id, transaction_id, payuni_response
      into v_row
    from public.payment_orders
    where id = p_order_id
      and status = 'pending'
      and payuni_response->>'Status' = 'SUCCESS'
    for update skip locked;

    if v_row.id is null then
      return jsonb_build_object('outcome', 'skipped');
    end if;

    -- 金額重驗（鏡射 resolveOrderFromPayUni：TradeAmt 存在且 != 1200 才算不符；缺欄位寬容）。
    v_trade_amt := null;
    begin
      if coalesce(v_row.payuni_response->>'TradeAmt', '') <> '' then
        v_trade_amt := (v_row.payuni_response->>'TradeAmt')::numeric;
      end if;
    exception when others then
      v_trade_amt := -1;  -- 無法解析一律視同金額不符
    end;

    if v_trade_amt is not null and v_trade_amt <> 1200 then
      -- 錢可能已刷：絕不自動補完、也絕不自動標失敗，維持 pending 交人工。
      -- 告警去重：同一筆訂單已有未解決的告警就不重寫。
      if not exists (
        select 1 from public.system_alerts
        where source = 'complete_paid_pending_orders'
          and resolved_at is null
          and context->>'order_id' = v_row.id::text
          -- 差異 3：只認金額不符（新格式帶 kind；舊格式帶 trade_amt），不被開通失敗告警遮蔽。
          and (context->>'kind' = 'amount_mismatch' or context ? 'trade_amt')
      ) then
        perform public.log_system_alert(
          'complete_paid_pending_orders', 'error',
          'PayUni 回應金額與方案價不符，訂單維持 pending 待人工裁決',
          jsonb_build_object(
            'kind',      'amount_mismatch',
            'order_id',  v_row.id,
            'trade_no',  v_row.transaction_id,
            'user_id',   v_row.user_id,
            'trade_amt', v_row.payuni_response->>'TradeAmt'
          )
        );
      end if;
      return jsonb_build_object('outcome', 'amount_mismatch');
    end if;

    -- 0b 鎖預取：只有這一步帶 lock_timeout（見檔頭 2b）。
    v_prev_lt := current_setting('lock_timeout');
    begin
      perform set_config('lock_timeout', '3s', true);
      perform 1 from public.profiles where id = v_row.user_id for update;
      perform set_config('lock_timeout', v_prev_lt, true);
    exception when lock_not_available then
      perform set_config('lock_timeout', v_prev_lt, true);
      return jsonb_build_object('outcome', 'skipped_locked');
    end;

    -- 委派既有的付款處理函數（profiles 已在手上，0b 重入不等）。
    -- TradeNo 空值時退回 MerTradeNo，與 resolveOrderFromPayUni 一致。
    perform public.process_successful_payment(
      v_row.user_id,
      v_row.transaction_id,
      coalesce(nullif(v_row.payuni_response->>'TradeNo', ''), v_row.transaction_id),
      v_row.payuni_response
    );
    -- 差異 4（W7-9 Q7；第 8 波 S2 改呼叫共用函式）：開通了 → 同單三種開通失敗告警自動標處理
    -- （open_failed＋查詢路徑留下的 resolve_failed／付款處理失敗，R7 P2-1）。
    -- 包子交易：標不掉也不影響已完成的開通。
    begin
      perform public.resolve_order_open_alerts(p_order_id);
    exception when others then
      raise warning 'complete_paid_pending_order：自動標處理失敗（order=%）: %', p_order_id, sqlerrm;
    end;
    return jsonb_build_object('outcome', 'completed');

  exception
    when sqlstate 'U6R01' then
      -- 換線鎖被線上付款持有 → 跳過，下一輪再補；不是錯誤（W5-61）。
      return jsonb_build_object('outcome', 'skipped_locked');
    when others then
      v_sqlstate := sqlstate;
      v_sqlerrm  := sqlerrm;
      -- 差異 1、2：message 是固定行動句（W6-24 前 60 字＝行動＋單號＋後果），sqlerrm 只進 context；
      -- 同單未處理的 open_failed 已有就不重寫。單號一律以 p_order_id 回查——select 本身擲錯時
      -- v_row 未指派，參照會擲 55000。整段包 exception：告警壞掉也要照常回 failed。
      begin
        if not exists (
          select 1 from public.system_alerts
          where source = 'complete_paid_pending_orders'
            and resolved_at is null
            and context->>'order_id' = p_order_id::text
            and context->>'kind' = 'open_failed'
        ) then
          begin
            select transaction_id into v_trade_no from public.payment_orders where id = p_order_id;
          exception when others then
            v_trade_no := null;
          end;
          perform public.log_system_alert('complete_paid_pending_orders', 'error',
            '【已付款未開通・請開 Claude 處理】單號 ' || coalesce(v_trade_no, '（查無單號）')
              || '：會員已付款但自動開通失敗。'
              || '下一步：開一個 Claude Code session，請它依 supabase/README〈已付款未開通〉處理。'
              || '原因：' || public.classify_alert_sqlstate(v_sqlstate)
              || '（' || coalesce(v_sqlstate, '?') || '）',
            jsonb_build_object(
              'kind', 'open_failed', 'order_id', p_order_id, 'trade_no', v_trade_no,
              'sqlstate', v_sqlstate, 'sqlerrm', v_sqlerrm));
        end if;
      exception when others then
        raise warning 'complete_paid_pending_order：告警寫入失敗（order=%）: %', p_order_id, sqlerrm;
      end;
      raise warning 'complete_paid_pending_order：補完訂單 % 失敗: %', p_order_id, v_sqlerrm;
      return jsonb_build_object('outcome', 'failed', 'error', v_sqlerrm);
  end;
end;
$$;

revoke execute on function public.complete_paid_pending_order(uuid) from anon, authenticated, public;
grant execute on function public.complete_paid_pending_order(uuid) to service_role;

-- ------------------------------------------------------------
-- 3. 未處理告警依 source 的部分索引
-- ------------------------------------------------------------
create index if not exists idx_system_alerts_open_by_source
  on public.system_alerts (source)
  where resolved_at is null;

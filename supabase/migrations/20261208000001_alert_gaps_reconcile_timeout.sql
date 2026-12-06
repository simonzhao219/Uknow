-- ============================================================
-- 告警收斂兩處缺口（第 9 波 S5；W9-7、W9-8、W9-17；見 alert-auto-resolve.test.ts、
-- self-heal-open-alert-resolve.test.ts）
-- ============================================================
--
-- 1. resolve_order_open_alerts：基準＝20261130000004_alert_auto_resolve（之後無重定義）。
--    唯一差異＝多認一種告警 d：source='reconcile-pending-payments'、context.kind=
--    'reconcile_exception'、context.tradeNo＝同單單號。
--    來源：Edge reconcilePendingOrders 的 catch(e)（查詢／收斂擲例外，warning）。原本 context
--    只有 { tradeNo, error }，同單之後開通也不收斂、殘留成未處理列。Edge 本波起寫入時帶 kind，
--    寫完再收斂一次（同 W8-10）。
--    不誤標：整批失敗（reason=query_all_failed／query_majority_failed）沒有 tradeNo、也沒有這個
--    kind；同 source 其他按單號的寫入失敗（reconcile_unknown_at、expired 寫入失敗）與舊例外列
--    都沒有 kind——舊列刻意不認：形狀與寫入失敗分不開，且兩站目前未處理告警皆為 0（W9-9）。
--
-- 2. complete_paid_pending_order：基準＝20261206000001_self_heal_open_alert_resolve（之後無
--    重定義）。唯一差異＝外層 handler 由 `when others` 改為 `when query_canceled or others`。
--    PL/pgSQL 的 others 不含 query_canceled（57014）與 assert_failure：statement_timeout（或
--    pg_cancel_backend）落在開通途中時，原本整支 RPC 擲錯、open_failed 不寫，Edge 只把它記進
--    heal 失敗計數（healFailedStreak，依 W6-11 不推 LINE）→ 已付款未開通卻沒有 error 告警。
--    為何接住是安全的：
--      * 開通的工作全在被中止的子交易裡，擲錯即整段回滾；不會「該中止的語句繼續跑」——繼續
--        跑的只有 handler 的記帳（查重 select、查單號、寫一則告警、一次索引收斂 update）。
--      * PG 的 statement_timeout 在同一個頂層語句內只觸發一次（本機 PG16 實測：接住後再
--        pg_sleep 不會再被取消），所以 handler 這幾句不受逾時保護。它們不等使用者層的鎖：
--        insert 不衝突；收斂 update 只在單已 completed 時才鎖同單告警列。可接受。
--      * 「寫告警後 re-raise」不可行：re-raise 會把剛寫的告警一起回滾（RPC 是單一交易）。
--        所以接住後照 when others 的路徑回 failed，由 Edge 記為失敗、下一輪重試（同 deadlock）。
--      * 取消來自人工 pg_cancel_backend 時同樣成立：開通已被中止，只多留一則告警。
--    已知代價：57014 若落在 0b 等 profiles 鎖（lock_timeout 3s）期間，也會寫成 open_failed error
--    推 LINE，實際只是鎖競爭（本質同 skipped_locked）。需 RPC 已跑「statement_timeout − 3s」以上才
--    開始等鎖，罕見；下一輪開通成功後自動收斂。
--    sqlstate 57014 經 classify_alert_sqlstate 的預設分支呈現，訊息仍是行動句。
-- ============================================================

-- ------------------------------------------------------------
-- 1. resolve_order_open_alerts（基準 20261130000004）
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
      -- 差異（第 9 波 S5；W9-7）：對帳迴圈 catch(e) 的例外告警（Edge 本波起帶 kind）。
      or (v_trade_no is not null
        and source = 'reconcile-pending-payments'
        and context->>'kind' = 'reconcile_exception'
        and context->>'tradeNo' = v_trade_no)
    );
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke execute on function public.resolve_order_open_alerts(uuid) from anon, authenticated, public;
grant execute on function public.resolve_order_open_alerts(uuid) to service_role;

-- ------------------------------------------------------------
-- 2. complete_paid_pending_order（基準 20261206000001）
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
    -- 差異（第 9 波 S5；W9-8）：多接 query_canceled（57014，statement_timeout／取消）——
    -- when others 不含它。檔頭 §2。
    when query_canceled or others then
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
        -- 差異（第 9 波 S1；R8 P2-1）：寫告警時同單可能已被 notify 開通並提交（列鎖隨內層子交易
        -- 回滾而釋放）——那條路徑的收斂看不到這則未提交的告警。寫完再收斂一次；單仍未 completed
        -- 時是 no-op。另包子交易：收斂擲錯不回滾上面的告警、也不讓 handler 擲出。
        begin
          perform public.resolve_order_open_alerts(p_order_id);
        exception when others then
          raise warning 'complete_paid_pending_order：寫告警後收斂失敗（order=%）: %', p_order_id, sqlerrm;
        end;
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

-- ============================================================
-- 自癒寫 open_failed 後再收斂（第 9 波 S1；R8 P2-1、W8-24；見 self-heal-open-alert-resolve.test.ts）
-- ============================================================
--
-- complete_paid_pending_order：基準＝20261130000004_alert_auto_resolve（之後無重定義）。
-- 唯一差異＝外層 when others handler 寫完（或確認已有）open_failed 後，同一個 begin／exception
-- 區塊內再 perform public.resolve_order_open_alerts(p_order_id)，自己再包一層子交易。
--
-- 競態（R8 P2-1，與 Edge 端 W8-10 同型）：內層子交易（for update skip locked＋開通）擲錯回滾 →
-- 訂單列鎖隨子交易釋放 → handler 寫 open_failed（尚未提交）。原本等在同一列的 notify 這時開通
-- 並提交，它的收斂看不到這則未提交的告警 → 單已 completed、對帳與 heal 都不再碰它，告警永久
-- 掛著並推 LINE（誤報，非金錢錯誤）。
--
-- 修法：READ COMMITTED 下每句取新快照，resolve_order_open_alerts 的重查看得到已提交的 notify；
-- 單仍不是 completed 時它回 0、不動任何列（真正的失敗照留）。
--   * 收斂另包子交易：它擲錯只回滾自己，不會連剛寫的 open_failed 一起回滾，也不讓 handler 擲出。
--   * 「已有同單 open_failed、這次不重寫」時也收斂：純保險、冪等。那則舊告警早已提交，notify 自己
--     的收斂看得到，那裡沒有窗口。
-- 殘餘窗口：notify 在這次重查「之後」才提交，且它自己的收斂（Edge 開通成功後另一次 RPC 呼叫
-- 同一支）又跑在自癒交易提交「之前」→ 兩邊都看不到對方，告警仍留。窗口＝handler 重查到自癒交易
-- 提交之間（毫秒級），且需「自癒拿鎖後失敗」＋「同單 notify 等鎖」同時發生；R8 判定可接受。
-- 留下的那則**不會自動消失**：notify 已回 SUCCESS，PayUni 不再重送；對帳與 heal 只掃 pending 單。
-- 只能人工依 README〈已付款未開通〉第 1 步（resolve_order_open_alerts）處理。
-- ============================================================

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

-- ============================================================
-- 金流路徑出錯時看得見（第 11 波 S1；W10-6(a) 殘餘、W10-12；見 payment-timeout-alert-lastline.test.ts）
-- ============================================================
--
-- 1. log_system_alert：基準＝20260716000004_system_alerts（之後無重定義）。唯一差異＝handler 由 `null` 改為
--    raise warning（source、severity、sqlstate、單號〔trade_no／tradeNo／merTradeNo，獨立輸出〕、sqlerrm、訊息前 120 字、
--    context 前 500 字）。
--    為什麼：它吞掉 INSERT 例外（告警不得讓呼叫端失敗），沒有退路的告警寫不進去時完全無聲（W10-6(a) 殘餘）。
--    WARNING 達 log_min_messages 預設門檻，進 postgres log（查法見 supabase/README〈告警寫不進去時〉）。
--    呼叫端行為不變：仍不擲錯。
--    刻意仍只接 others、不接 query_canceled（57014）：PL/pgSQL 接住 57014 後，同一頂層語句的後續語句不再受
--    statement_timeout 保護（本機 PG 16.16 實測：接住後再 pg_sleep 1.5s 照跑完）。log_system_alert 也在
--    非 handler 處被呼叫（新約換線告警、成環告警、金額不符），吞掉 57014 會讓呼叫端在無逾時下續跑；穿透則
--    由呼叫端照既有路徑整筆失敗、看得見（Edge process_failed／自癒 open_failed）。
-- ============================================================

-- ------------------------------------------------------------
-- 1. log_system_alert（基準 20260716000004）
-- ------------------------------------------------------------
create or replace function public.log_system_alert(
  p_source   text,
  p_severity text,
  p_message  text,
  p_context  jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.system_alerts (source, severity, message, context)
  values (p_source, p_severity, p_message, p_context);
exception when others then
  -- 差異（第 11 波 S1）：最後防線——寫不進去時留在 postgres log，不再完全無聲。仍不擲錯。
  -- 單號獨立輸出：jsonb 依鍵長再字典序排列，trade_no（8 字）排在 rewards 等短鍵之後，context 截斷會切掉它
  -- （#579 Copilot：duplicate_payment 的 rewards 陣列）。
  raise warning 'log_system_alert：告警寫入失敗（source=%, severity=%, sqlstate=%, trade_no=%）: % | message=% | context=%',
    p_source, p_severity, sqlstate,
    coalesce(p_context->>'trade_no', p_context->>'tradeNo', p_context->>'merTradeNo', '-'),
    sqlerrm, left(p_message, 120), left(p_context::text, 500);
end;
$$;

revoke execute on function public.log_system_alert(text, text, text, jsonb) from anon, authenticated, public;

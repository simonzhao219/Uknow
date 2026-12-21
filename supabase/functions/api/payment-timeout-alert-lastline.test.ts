// ============================================================
// 金流路徑出錯時看得見（第 11 波 S1；W10-6(a) 殘餘、W10-12）
//
// 1. log_system_alert 的最後防線：它吞掉 INSERT 例外（告警不得讓呼叫端失敗），原本完全無聲。
//    寫不進去時改 raise warning（source、severity、sqlstate、context），進 postgres log 可被監看；
//    呼叫端仍不擲錯。57014（query_canceled）不在 others 內，照舊穿透（見 migration 檔頭）。
// ============================================================
import { assert, assertEquals } from 'jsr:@std/assert@1';
import postgres from 'npm:postgres@3';

const DB_URL = Deno.env.get('SUPABASE_DB_URL') ??
  'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

type Sql = postgres.Sql;
type Notice = { severity?: string; message?: string };

/** 只存在於呼叫端交易內的 before-insert 故障注入：source 相符就擲 errcode。 */
async function blockAlertInsert(tx: Sql, source: string, errcode: string) {
  await tx.unsafe(`
    create function pg_temp.s1_block() returns trigger language plpgsql as $$
    begin
      if new.source = '${source}' then
        raise exception 'S1 告警 INSERT 故障注入' using errcode = '${errcode}';
      end if;
      return new;
    end $$`);
  await tx`create trigger s1_block before insert on public.system_alerts
           for each row execute function pg_temp.s1_block()`;
}

/** 在一個會被回滾的交易內跑 fn，收集期間的 notice。 */
async function inRolledBackTx(fn: (tx: Sql) => Promise<void>): Promise<Notice[]> {
  const notices: Notice[] = [];
  const sql = postgres(DB_URL, { max: 1, onnotice: (n) => notices.push(n as Notice) });
  const rollback = new Error('S1 rollback');
  try {
    await sql.begin(async (tx) => {
      await fn(tx as unknown as Sql);
      throw rollback;
    }).catch((e) => {
      if (e !== rollback) throw e;
    });
  } finally {
    await sql.end();
  }
  return notices;
}

// ------------------------------------------------------------
// 1. log_system_alert 最後防線（W10-6(a) 殘餘）
// ------------------------------------------------------------

Deno.test('log_system_alert：INSERT 擲錯 → 不擲錯、raise warning 帶 source／sqlstate／單號', async () => {
  const notices = await inRolledBackTx(async (tx) => {
    await blockAlertInsert(tx, 's1_lastline', '23514');
    await tx`select public.log_system_alert('s1_lastline', 'error', '測試告警',
               jsonb_build_object('trade_no', 'S1TRADE0001'))`;
    const [{ n }] = await tx`select count(*)::int as n from public.system_alerts
                             where source = 's1_lastline'`;
    assertEquals(n, 0, '前置：注入生效、告警確實沒寫進去');
  });
  const w = notices.filter((n) =>
    n.severity === 'WARNING' && n.message?.includes('log_system_alert')
  );
  assertEquals(w.length, 1, JSON.stringify(notices));
  const msg = w[0].message!;
  for (const part of ['source=s1_lastline', 'severity=error', 'sqlstate=23514', 'S1TRADE0001']) {
    assert(msg.includes(part), `warning 缺 ${part}：${msg}`);
  }
});

Deno.test('log_system_alert：INSERT 成功 → 不發 warning', async () => {
  const notices = await inRolledBackTx(async (tx) => {
    await tx`select public.log_system_alert('s1_lastline_ok', 'warning', '測試告警', '{}'::jsonb)`;
    const [{ n }] = await tx`select count(*)::int as n from public.system_alerts
                             where source = 's1_lastline_ok'`;
    assertEquals(n, 1);
  });
  assertEquals(notices.filter((n) => n.message?.includes('log_system_alert')).length, 0);
});

Deno.test('log_system_alert：INSERT 遇 57014 → 照舊穿透給呼叫端（不吞、不續跑）', async () => {
  await inRolledBackTx(async (tx) => {
    await blockAlertInsert(tx, 's1_lastline_qc', '57014');
    const err =
      await tx`select public.log_system_alert('s1_lastline_qc', 'error', '測試告警', '{}'::jsonb)`
        .then(() => null, (e) => e as { code?: string });
    assertEquals(err?.code, '57014');
  });
});

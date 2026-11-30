// ============================================================
// 第 8 波 S5：profiles.referred_by_written_at（推薦人實際寫入的交易時點）。
//
// referred_by_changed_at 在付款交易內寫推薦人時記付款時點（W5-52，給自癒閘門用）；
// written_at 一律記寫入交易的 now()，後台查帳閘門靠它判「晚到開通才寫入」。
// ============================================================
import { assert, assertEquals } from 'jsr:@std/assert@1';
import postgres from 'npm:postgres@3';
import { runWrittenAtBackfill } from './test-helpers.ts';

const DB_URL = Deno.env.get('SUPABASE_DB_URL') ??
  'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

async function insertUser(sql: postgres.Sql, meta: Record<string, string> = {}): Promise<string> {
  const [row] = await sql`
    insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data,
                            raw_app_meta_data, created_at, updated_at)
    values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated',
            'authenticated', 'written-' || gen_random_uuid() || '@example.invalid',
            ${sql.json(meta)}, '{}', now(), now())
    returning id`;
  return row.id as string;
}

async function withSql(fn: (sql: postgres.Sql, track: (ids: string[]) => void) => Promise<void>) {
  const sql = postgres(DB_URL, { max: 1 });
  const ids: string[] = [];
  try {
    await fn(sql, (more) => ids.push(...more));
  } finally {
    if (ids.length > 0) {
      await sql`delete from public.referral_edges
                where referee_user_id = any(${ids}::uuid[]) or referrer_user_id = any(${ids}::uuid[])`;
      await sql`delete from auth.users where id = any(${ids}::uuid[])`;
    }
    await sql.end();
  }
}

type Stamps = { changed: Date | null; written: Date | null; updated: Date };

async function stamps(sql: postgres.Sql, id: string): Promise<Stamps> {
  const [r] = await sql`
    select referred_by_changed_at as changed, referred_by_written_at as written, updated_at as updated
    from public.profiles where id = ${id}`;
  return r as Stamps;
}

const ms = (d: Date | null) => (d ? new Date(d).getTime() : null);

Deno.test('track_referred_by_change：換推薦人 → written_at 記寫入交易的 now()', async () => {
  await withSql(async (sql, track) => {
    const ref = await insertUser(sql);
    const member = await insertUser(sql);
    track([ref, member]);

    const txNow = await sql.begin(async (tx) => {
      await tx`update public.profiles set referred_by_user_id = ${ref} where id = ${member}`;
      const [r] = await tx`select now() as now`;
      return r.now as Date;
    });
    const s = await stamps(sql, member);
    assertEquals(ms(s.written), ms(txNow), 'written_at＝寫入交易的 now()');
    assertEquals(ms(s.changed), ms(txNow), '未設交易層時點時 changed_at 也是 now()');
  });
});

Deno.test('track_referred_by_change：交易內設付款時點 → changed_at 記付款時點、written_at 仍記 now()', async () => {
  await withSql(async (sql, track) => {
    const ref = await insertUser(sql);
    const member = await insertUser(sql);
    track([ref, member]);
    const paidAt = '2026-01-02T03:04:05.123456Z';

    const txNow = await sql.begin(async (tx) => {
      await tx`select set_config('uknow.referred_by_changed_at', ${paidAt}, true)`;
      await tx`update public.profiles set referred_by_user_id = ${ref} where id = ${member}`;
      const [r] = await tx`select now() as now`;
      return r.now as Date;
    });
    const s = await stamps(sql, member);
    assertEquals(ms(s.changed), ms(new Date(paidAt)), 'changed_at＝交易層付款時點（W5-52 不變）');
    assertEquals(ms(s.written), ms(txNow), 'written_at 不讀交易層設定');
    assert(ms(s.written)! > ms(s.changed)!, '晚到開通：實際寫入晚於付款時點');
  });
});

Deno.test('track_referred_by_change：推薦人未變的 UPDATE → changed_at 與 written_at 都不動', async () => {
  await withSql(async (sql, track) => {
    const ref = await insertUser(sql);
    const member = await insertUser(sql);
    track([ref, member]);
    await sql`update public.profiles set referred_by_user_id = ${ref} where id = ${member}`;
    const before = await stamps(sql, member);
    assert(before.written !== null, '前置：第一次寫入已記 written_at');

    await sql`update public.profiles set referred_by_user_id = ${ref}, name = '同值重寫' where id = ${member}`;
    const after = await stamps(sql, member);
    assertEquals(ms(after.changed), ms(before.changed));
    assertEquals(ms(after.written), ms(before.written));
  });
});

Deno.test('track_referred_by_change：註冊帶推薦碼 INSERT → written_at 記 now()', async () => {
  await withSql(async (sql, track) => {
    const ref = await insertUser(sql);
    track([ref]);
    const code = `wrt${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
    await sql`insert into public.referral_codes (user_id, code, status) values (${ref}, ${code}, 'active')`;

    const { member, txNow } = await sql.begin(async (tx) => {
      const id = await insertUser(tx as unknown as postgres.Sql, { referred_by_code: code });
      const [r] = await tx`select now() as now`;
      return { member: id, txNow: r.now as Date };
    });
    track([member]);
    const [p] = await sql`select referred_by_user_id from public.profiles where id = ${member}`;
    assertEquals(p.referred_by_user_id, ref, '前置：handle_new_user 解析推薦碼');
    assertEquals(ms((await stamps(sql, member)).written), ms(txNow));
  });
});

// ---------------- 回填 ----------------

/** 種一張 completed 單＋（可選）對應訂閱；訂閱 created_at 可指定（模擬處理時點）。 */
async function seedOrder(
  sql: postgres.Sql,
  userId: string,
  completedAt: string,
  subCreatedAt: string | null,
) {
  const [o] = await sql`
    insert into public.payment_orders (user_id, amount, status, payment_method, transaction_id, completed_at)
    values (${userId}, 1200, 'completed', 'payuni', 'WRT-' || gen_random_uuid(), ${completedAt}::timestamptz)
    returning id`;
  if (subCreatedAt) {
    await sql`
      insert into public.subscriptions (user_id, start_date, end_date, grace_period_end,
                                        source_payment_order_id, created_at)
      values (${userId}, now(), now() + interval '1 year', now() + interval '1 year',
              ${o.id}, ${subCreatedAt}::timestamptz)`;
  }
  return o.id as string;
}

/** 造一位「本欄上線前」的會員：有推薦人、changed_at 指定、written_at 為 null。 */
async function legacyMember(sql: postgres.Sql, ref: string, changedAt: string | null) {
  const id = await insertUser(sql);
  await sql`update public.profiles set referred_by_user_id = ${ref} where id = ${id}`;
  await sql`update public.profiles
            set referred_by_changed_at = ${changedAt}::timestamptz, referred_by_written_at = null
            where id = ${id}`;
  return id;
}

const runBackfill = runWrittenAtBackfill;

const T1 = '2026-03-01T01:00:00.000Z';
const T1_PLUS_10M = '2026-03-01T01:10:00.000Z';

Deno.test('backfill_referred_by_written_at：付款交易內寫入且晚到開通 → 取該單訂閱 created_at', async () => {
  await withSql(async (sql, track) => {
    const ref = await insertUser(sql);
    const m = await legacyMember(sql, ref, T1);
    track([ref, m]);
    await seedOrder(sql, m, T1, T1_PLUS_10M);

    await runBackfill(sql);
    const s = await stamps(sql, m);
    assertEquals(ms(s.written), ms(new Date(T1_PLUS_10M)));
    assertEquals(ms(s.changed), ms(new Date(T1)), '回填不改 changed_at');
  });
});

Deno.test('backfill_referred_by_written_at：訂閱早於付款時點 → 不讓 written 早於 changed', async () => {
  await withSql(async (sql, track) => {
    const ref = await insertUser(sql);
    const m = await legacyMember(sql, ref, T1);
    track([ref, m]);
    await seedOrder(sql, m, T1, '2026-03-01T00:59:00.000Z');

    await runBackfill(sql);
    assertEquals(ms((await stamps(sql, m)).written), ms(new Date(T1)));
  });
});

Deno.test('backfill_referred_by_written_at：同一付款時點兩張單 → 取最晚的處理時點', async () => {
  await withSql(async (sql, track) => {
    const ref = await insertUser(sql);
    const m = await legacyMember(sql, ref, T1);
    track([ref, m]);
    await seedOrder(sql, m, T1, '2026-03-01T01:05:00.000Z');
    await seedOrder(sql, m, T1, T1_PLUS_10M);

    await runBackfill(sql);
    assertEquals(ms((await stamps(sql, m)).written), ms(new Date(T1_PLUS_10M)));
  });
});

Deno.test('backfill_referred_by_written_at：查無訂閱或非付款寫入 → 等於 changed_at', async () => {
  await withSql(async (sql, track) => {
    const ref = await insertUser(sql);
    const noSub = await legacyMember(sql, ref, T1);
    const reg = await legacyMember(sql, ref, '2026-02-01T00:00:00.000Z');
    track([ref, noSub, reg]);
    await seedOrder(sql, noSub, T1, null);
    await seedOrder(sql, reg, T1, T1_PLUS_10M);

    await runBackfill(sql);
    assertEquals(ms((await stamps(sql, noSub)).written), ms(new Date(T1)), '查無訂閱');
    assertEquals(
      ms((await stamps(sql, reg)).written),
      ms(new Date('2026-02-01T00:00:00.000Z')),
      '註冊寫入（changed_at 不等於任何付款時點）',
    );
  });
});

Deno.test('backfill_referred_by_written_at：legacy changed_at 為 null → 維持 null', async () => {
  await withSql(async (sql, track) => {
    const ref = await insertUser(sql);
    const m = await legacyMember(sql, ref, null);
    track([ref, m]);

    await runBackfill(sql);
    const s = await stamps(sql, m);
    assertEquals(s.written, null);
    assertEquals(s.changed, null);
  });
});

Deno.test('backfill_referred_by_written_at：重跑冪等、已有值不覆寫、不推進 updated_at', async () => {
  await withSql(async (sql, track) => {
    const ref = await insertUser(sql);
    const m = await legacyMember(sql, ref, T1);
    const done = await insertUser(sql);
    track([ref, m, done]);
    await sql`update public.profiles set referred_by_user_id = ${ref} where id = ${done}`;
    await seedOrder(sql, m, T1, T1_PLUS_10M);
    const beforeM = await stamps(sql, m);
    const beforeDone = await stamps(sql, done);

    await runBackfill(sql);
    await runBackfill(sql);
    const afterM = await stamps(sql, m);
    assertEquals(ms(afterM.written), ms(new Date(T1_PLUS_10M)));
    assertEquals(ms(afterM.updated), ms(beforeM.updated), '回填不推進 updated_at');
    assertEquals(ms((await stamps(sql, done)).written), ms(beforeDone.written), '已有值不覆寫');

    await sql`update public.profiles set name = '回填後一般更新' where id = ${m}`;
    assert(ms((await stamps(sql, m)).updated)! > ms(beforeM.updated)!, 'updated_at 觸發器已恢復');
  });
});

Deno.test('referred_by_written_at 回填：一次性執行，不在 DB 留下可重跑的回填函式', async () => {
  await withSql(async (sql) => {
    const [r] = await sql`
      select to_regprocedure('public.backfill_referred_by_written_at()') as fn,
             (select tgenabled from pg_trigger
              where tgname = 'trg_profiles_updated' and tgrelid = 'public.profiles'::regclass) as enabled`;
    assertEquals(r.fn, null);
    assertEquals(r.enabled, 'O', 'migration 結束後 updated_at 觸發器已恢復');
  });
});

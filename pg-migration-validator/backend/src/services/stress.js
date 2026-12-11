import crypto from 'node:crypto';
import { onSide, onBoth } from '../db/connections.js';
import { DEPARTMENTS } from '../db/bootstrap.js';
import { createEmployee } from './employees.js';
import { runMigration } from './migration.js';
import { listTables } from './introspect.js';
import { qi, qualified, httpError, median, round2 } from '../util/sql.js';

const FIRST = ['Aarav', 'Maya', 'Liam', 'Sofia', 'Noah', 'Priya', 'Ethan', 'Zara', 'Lucas', 'Aisha', 'Mateo', 'Chloe', 'Kenji', 'Amara', 'Oliver', 'Ines'];
const LAST = ['Sharma', 'Okafor', 'Nguyen', 'Garcia', 'Smith', 'Kowalski', 'Tanaka', 'Haddad', 'Silva', 'Muller', 'Brown', 'Rossi', 'Kim', 'Patel', 'Dubois', 'Larsen'];
const pgArray = (arr) => `ARRAY[${arr.map((v) => `'${v.replace(/'/g, "''")}'`).join(', ')}]`;
const runId = () => crypto.randomBytes(4).toString('hex');

async function employeeCount(side) {
  return onSide(side, async (pool, cfg) => {
    const { rows } = await pool.query(`SELECT count(*)::bigint AS n FROM ${qi(cfg.schema)}.employees`);
    return Number(rows[0].n);
  });
}

// ------------------------------------------------------------ bulk insert
export async function bulkInsert({ count = 100, migrate = true, migrationMode = 'upsert' }) {
  const n = Number(count);
  if (![100, 1000, 10000].includes(n)) throw httpError(400, 'count must be 100, 1000 or 10000');
  const run = runId();
  const stages = [];
  const stage = async (name, fn) => {
    const t0 = performance.now();
    try {
      const data = await fn();
      stages.push({ name, ok: true, ms: Math.round(performance.now() - t0), data });
      return data;
    } catch (e) {
      stages.push({ name, ok: false, ms: Math.round(performance.now() - t0), error: e.message });
      throw e;
    }
  };

  let failed = null;
  try {
    const before = await stage('Count before', async () => {
      const [s, t] = await Promise.all([employeeCount('source'), employeeCount('target')]);
      return { source: s.ok ? s.data : null, target: t.ok ? t.data : null };
    });

    await stage(`Insert ${n.toLocaleString()} rows into source (PG 14)`, async () => {
      const res = await onSide('source', async (pool, cfg) => {
        // All randomness happens server-side in one INSERT ... SELECT for speed.
        const { rowCount } = await pool.query(
          `INSERT INTO ${qi(cfg.schema)}.employees
             (full_name, email, department, hire_date, salary, is_active, notes, created_at, updated_at)
           SELECT f || ' ' || l,
                  lower(f || '.' || l || '.' || $2::text || '.' || g) || '@example.com',
                  (${pgArray(DEPARTMENTS)})[1 + floor(random() * ${DEPARTMENTS.length})::int],
                  date '2005-01-01' + floor(random() * 7300)::int,
                  round((35000 + random() * 165000)::numeric, 2),
                  random() > 0.15,
                  'bulk-load run ' || $2::text,
                  $3::timestamptz, $3::timestamptz
             FROM generate_series(1, $1::int) AS g,
                  LATERAL (SELECT (${pgArray(FIRST)})[1 + floor(random() * ${FIRST.length} + g * 0)::int] AS f,
                                  (${pgArray(LAST)})[1 + floor(random() * ${LAST.length} + g * 0)::int] AS l) names`,
          [n, run, new Date().toISOString()],
        );
        return rowCount;
      });
      if (!res.ok) throw new Error(`source unavailable: ${res.error}`);
      return { inserted: res.data };
    });

    if (migrate) {
      await stage('Migrate employees to target (PG 17)', async () => {
        const r = await runMigration({ tables: ['employees'], mode: migrationMode });
        if (!r.ok) throw new Error(r.tables.find((t) => t.status === 'error')?.error || 'migration failed');
        return { rowsCopied: r.rowsCopied, mode: r.mode };
      });
    }

    const after = await stage('Validate counts', async () => {
      const [s, t] = await Promise.all([employeeCount('source'), employeeCount('target')]);
      return { source: s.ok ? s.data : null, target: t.ok ? t.data : null };
    });

    const sourceDelta = after.source != null && before.source != null ? after.source - before.source : null;
    const match = after.source != null && after.source === after.target;
    return {
      run,
      requested: n,
      migrated: migrate,
      before,
      after,
      sourceDelta,
      match,
      passed: sourceDelta === n && (!migrate || match),
      stages,
    };
  } catch (e) {
    failed = e;
  }
  return { run, requested: n, migrated: migrate, passed: false, error: failed.message, stages };
}

// ------------------------------------------------------------ concurrent writes
export async function concurrentWrites({ writers = 10 }) {
  const w = Math.min(Math.max(Number(writers) || 10, 2), 50);
  const run = runId();
  const t0 = performance.now();
  const attempts = await Promise.all(
    Array.from({ length: w }, async (_, i) => {
      const started = performance.now();
      const res = await createEmployee(
        {
          full_name: `Concurrent Writer ${i + 1}`,
          email: `writer${i + 1}.${run}@concurrency.test`,
          department: DEPARTMENTS[i % DEPARTMENTS.length],
          hire_date: '2024-01-15',
          salary: 50000 + i * 1000,
          is_active: i % 2 === 0,
          notes: `concurrency run ${run}, writer ${i + 1}`,
        },
        ['source', 'target'],
      );
      return {
        writer: i + 1,
        ms: Math.round(performance.now() - started),
        employeeId: res.source?.data?.employee_id ?? res.target?.data?.employee_id ?? null,
        source: res.source.ok ? 'ok' : res.source.error,
        target: res.target.ok ? 'ok' : res.target.error,
      };
    }),
  );
  const totalMs = Math.round(performance.now() - t0);

  // Read back everything this run wrote and compare the two sides row by row.
  const readBack = await onBoth(async (pool, cfg) => {
    const { rows } = await pool.query(
      `SELECT employee_id::text AS id,
              md5(ROW(employee_id, full_name, email, department, hire_date, salary, is_active, notes, created_at, updated_at)::text) AS h
         FROM ${qi(cfg.schema)}.employees WHERE email LIKE $1 ORDER BY employee_id`,
      [`%.${run}@concurrency.test`],
    );
    return rows;
  });
  const src = readBack.source.data || [];
  const tgt = readBack.target.data || [];
  const tgtMap = new Map(tgt.map((r) => [r.id, r.h]));
  const srcMap = new Map(src.map((r) => [r.id, r.h]));
  const missingOnTarget = src.filter((r) => !tgtMap.has(r.id)).map((r) => r.id);
  const missingOnSource = tgt.filter((r) => !srcMap.has(r.id)).map((r) => r.id);
  const contentMismatch = src.filter((r) => tgtMap.has(r.id) && tgtMap.get(r.id) !== r.h).map((r) => r.id);
  const ids = attempts.map((a) => a.employeeId).filter(Boolean);
  const duplicateIds = ids.filter((id, i) => ids.indexOf(id) !== i);

  return {
    run,
    writers: w,
    totalMs,
    attempts,
    sourceRows: readBack.source.ok ? src.length : null,
    targetRows: readBack.target.ok ? tgt.length : null,
    missingOnTarget,
    missingOnSource,
    contentMismatch,
    duplicateIds,
    errors: { source: readBack.source.ok ? null : readBack.source.error, target: readBack.target.ok ? null : readBack.target.error },
    passed:
      readBack.source.ok && readBack.target.ok &&
      src.length === w && tgt.length === w &&
      !missingOnTarget.length && !missingOnSource.length && !contentMismatch.length && !duplicateIds.length,
  };
}

// ------------------------------------------------------------ edge cases
const EDGE_COLUMNS = ['text_val', 'varchar_val', 'int_val', 'bigint_val', 'numeric_val', 'double_val', 'date_val', 'ts_val', 'bool_val', 'json_val', 'bytes_val'];

function edgeCases() {
  const nulls = Object.fromEntries(EDGE_COLUMNS.map((c) => [c, null]));
  return [
    { case_name: 'All NULL values', ...nulls },
    { case_name: 'Empty strings (not NULL)', ...nulls, text_val: '', varchar_val: '', json_val: '{}', bytes_val: Buffer.alloc(0) },
    { case_name: 'Max-length VARCHAR(255) + 1 MB TEXT', ...nulls, varchar_val: 'Ω'.repeat(255), text_val: 'abcdefghij'.repeat(100000) },
    {
      case_name: 'Emoji & multi-script Unicode',
      ...nulls,
      text_val: '👩‍💻🚀🎉 Zoë Ñúñez — 日本語テキスト · 中文 · العربية · עברית · हिन्दी · Ελληνικά · 𝔘𝔫𝔦𝔠𝔬𝔡𝔢 · 🏳️‍🌈 👨‍👩‍👧‍👦',
      varchar_val: '🙂'.repeat(255),
      json_val: JSON.stringify({ emoji: '🎉', rtl: 'مرحبا', combining: 'é', zwj: '👩‍🔬' }),
    },
    {
      case_name: 'Special characters & SQL metacharacters',
      ...nulls,
      text_val: `'; DROP TABLE employees; -- "double" \`back\` \\backslash\\ %_ wildcards <script>alert(1)</script> &amp; tab\there\nnewline\r\ncrlf $1 $$dollar$$  nbsp ​zero-width`,
      varchar_val: `O'Brien "The Boss" \\ / | ? * < > : ;`,
      json_val: JSON.stringify({ quote: '"q"', backslash: '\\', newline: '\n', unicodeEscape: '\u0007', nested: { arr: [1, 2.5, null, true, 'x'] } }),
      bytes_val: Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff, 0x27, 0x5c]),
    },
    {
      case_name: 'Maximum numeric values',
      ...nulls,
      int_val: '2147483647',
      bigint_val: '9223372036854775807',
      numeric_val: '123456789012345678901234567890123456789.123456789012345678901234567890',
      double_val: '1.7976931348623157e308',
    },
    {
      case_name: 'Minimum / tiny numeric values',
      ...nulls,
      int_val: '-2147483648',
      bigint_val: '-9223372036854775808',
      numeric_val: '-0.000000000000000000000000000000000000001',
      double_val: '5e-324',
    },
    { case_name: 'Special floats (NaN / ±Infinity)', ...nulls, numeric_val: 'NaN', double_val: '-Infinity', text_val: 'numeric NaN, double -Infinity' },
    { case_name: 'Numeric Infinity (PG 14+)', ...nulls, numeric_val: 'Infinity', double_val: 'NaN' },
    { case_name: 'Boundary date 0001-01-01', ...nulls, date_val: '0001-01-01', ts_val: '0001-01-01 00:00:00+00', bool_val: false },
    { case_name: 'Boundary date 9999-12-31', ...nulls, date_val: '9999-12-31', ts_val: '9999-12-31 23:59:59.999999+00', bool_val: true },
    { case_name: 'BC date & infinite timestamps', ...nulls, date_val: '4713-01-01 BC', ts_val: 'infinity', text_val: 'date in BC era' },
    { case_name: '-infinity date', ...nulls, date_val: '-infinity', ts_val: '-infinity' },
    { case_name: 'Leap day & DST-ish timestamp', ...nulls, date_val: '2024-02-29', ts_val: '2024-03-10 02:30:00.123456-05' },
    { case_name: 'Large JSONB document', ...nulls, json_val: JSON.stringify({ items: Array.from({ length: 2000 }, (_, i) => ({ i, v: `val-${i}`, f: i / 7 })) }) },
  ];
}

export async function edgeCaseTest({ migrate = true } = {}) {
  const batch = `edge-${runId()}`;
  const cases = edgeCases();
  const cols = ['batch_id', 'case_name', ...EDGE_COLUMNS];

  const inserted = await onSide('source', async (pool, cfg) => {
    const ids = [];
    for (const c of cases) {
      const row = { ...c, batch_id: batch };
      const { rows } = await pool.query(
        `INSERT INTO ${qi(cfg.schema)}.edge_case_samples (${cols.join(', ')})
         VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id::text`,
        cols.map((k) => row[k]),
      );
      ids.push(rows[0].id);
    }
    return ids;
  });
  if (!inserted.ok) throw httpError(503, `Source (PG 14) unavailable: ${inserted.error}`);

  let migration = null;
  if (migrate) migration = await runMigration({ tables: ['edge_case_samples'], mode: 'upsert' });

  const readBack = await onBoth(async (pool, cfg) => {
    const { rows } = await pool.query(
      `SELECT id::text, case_name, ${EDGE_COLUMNS.map((c) => `${qi(c)}::text AS ${qi(c)}`).join(', ')},
              ${EDGE_COLUMNS.map((c) => `md5(${qi(c)}::text) AS ${qi(c + '__md5')}`).join(', ')}
         FROM ${qi(cfg.schema)}.edge_case_samples WHERE batch_id = $1 ORDER BY id`,
      [batch],
    );
    return Object.fromEntries(rows.map((r) => [r.id, r]));
  });

  const results = inserted.data.map((id, i) => {
    const s = readBack.source.data?.[id];
    const t = readBack.target.data?.[id];
    const columns = EDGE_COLUMNS.map((c) => {
      const sv = s?.[c] ?? null;
      const tv = t?.[c] ?? null;
      const match = !!s && !!t && s[c + '__md5'] === t[c + '__md5'] && (sv === null) === (tv === null);
      return { column: c, source: preview(sv), target: t ? preview(tv) : undefined, length: sv?.length ?? null, match };
    }).filter((col) => i === 0 || col.source !== null || col.target != null || !col.match);
    return {
      id,
      case: cases[i].case_name,
      present: { source: !!s, target: !!t },
      columns,
      passed: !!s && !!t && columns.every((c) => c.match),
    };
  });

  return {
    batch,
    migration: migration && { ok: migration.ok, rowsCopied: migration.rowsCopied, ms: migration.ms, tables: migration.tables },
    results,
    errors: { source: readBack.source.ok ? null : readBack.source.error, target: readBack.target.ok ? null : readBack.target.error },
    passed: results.every((r) => r.passed),
  };
}

function preview(v) {
  if (v == null) return null;
  return v.length > 160 ? `${v.slice(0, 120)}… [${v.length.toLocaleString()} chars]` : v;
}

// ------------------------------------------------------------ benchmark
export async function benchmark({ iterations = 3, tables } = {}) {
  const iters = Math.min(Math.max(Number(iterations) || 3, 1), 10);
  const res = await onBoth(async (pool, cfg) => {
    const all = await listTables(pool, cfg.schema);
    const list = tables?.length ? all.filter((t) => tables.includes(t)) : all;
    const out = {};
    for (const t of list) {
      const times = [];
      let rowCount = 0;
      // Warm-up run so the first timed run isn't penalized by cold caches.
      await pool.query({ text: `SELECT * FROM ${qualified(cfg.schema, t)}`, rowMode: 'array' });
      for (let i = 0; i < iters; i++) {
        const t0 = performance.now();
        const r = await pool.query({ text: `SELECT * FROM ${qualified(cfg.schema, t)}`, rowMode: 'array' });
        times.push(performance.now() - t0);
        rowCount = r.rowCount;
      }
      out[t] = { rows: rowCount, median: round2(median(times)), min: round2(Math.min(...times)), max: round2(Math.max(...times)) };
    }
    return out;
  });
  const names = [...new Set([...Object.keys(res.source.data || {}), ...Object.keys(res.target.data || {})])].sort();
  const rows = names.map((t) => {
    const s = res.source.data?.[t] ?? null;
    const g = res.target.data?.[t] ?? null;
    const changePct = s && g && s.median > 0 ? round2(((g.median - s.median) / s.median) * 100) : null;
    return { table: t, source: s, target: g, changePct };
  });
  return {
    iterations: iters,
    rows,
    errors: { source: res.source.ok ? null : res.source.error, target: res.target.ok ? null : res.target.error },
  };
}

// ------------------------------------------------------------ reset
export async function resetTestData({ sides }) {
  const out = {};
  await Promise.all(
    sides.map(async (side) => {
      out[side] = await onSide(side, async (pool, cfg) => {
        const s = qi(cfg.schema);
        await pool.query(`TRUNCATE ${s}.employees, ${s}.edge_case_samples RESTART IDENTITY`);
        return { truncated: ['employees', 'edge_case_samples'] };
      });
    }),
  );
  return out;
}

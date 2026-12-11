// A simple logical data migration from source (PG 14) to target (PG 17), used by
// the stress tests ("insert into source -> migrate -> validate target"). It copies
// rows as text so every type round-trips exactly, then syncs sequences.
import { getPool, getConfig, onSide } from '../db/connections.js';
import { SYSTEM_TABLES } from '../db/bootstrap.js';
import { listTables, listColumns, primaryKey, listSequences } from './introspect.js';
import { qi, qualified, httpError } from '../util/sql.js';

const MAX_PARAMS = 60000;
const MAX_BATCH_ROWS = 1000;

/**
 * @param {object} opts
 * @param {string[]} [opts.tables]  tables to copy (default: all tables present on both sides)
 * @param {'upsert'|'refresh'} [opts.mode]  upsert = insert/update by primary key;
 *        refresh = delete all target rows first, then copy (also removes rows deleted on source)
 * @param {boolean} [opts.syncSequences]
 */
export async function runMigration({ tables, mode = 'upsert', syncSequences = true } = {}) {
  if (!['upsert', 'refresh'].includes(mode)) throw httpError(400, 'mode must be "upsert" or "refresh"');
  const src = getPool('source');
  const tgt = getPool('target');
  const srcSchema = getConfig('source').schema;
  const tgtSchema = getConfig('target').schema;
  const started = performance.now();

  // Touch both pools first so a down database produces one clear error.
  await checkReachable('source');
  await checkReachable('target');

  const [srcTables, tgtTables] = await Promise.all([listTables(src, srcSchema), listTables(tgt, tgtSchema)]);
  const selected = tables?.length ? tables : srcTables;
  const results = [];

  for (const table of selected) {
    if (SYSTEM_TABLES.includes(table)) continue;
    const t0 = performance.now();
    if (!srcTables.includes(table)) {
      results.push({ table, status: 'skipped', reason: 'not found on source' });
      continue;
    }
    if (!tgtTables.includes(table)) {
      results.push({ table, status: 'skipped', reason: 'table does not exist on target (create it first)' });
      continue;
    }
    try {
      const r = await copyTable({ src, tgt, srcSchema, tgtSchema, table, mode });
      results.push({ table, status: 'ok', ...r, ms: Math.round(performance.now() - t0) });
    } catch (e) {
      results.push({ table, status: 'error', error: e.message, ms: Math.round(performance.now() - t0) });
    }
  }

  const sequences = syncSequences ? await syncAllSequences({ src, tgt, srcSchema, tgtSchema, tables: selected }) : [];
  const rowsCopied = results.reduce((n, r) => n + (r.rows || 0), 0);
  return {
    mode,
    tables: results,
    sequences,
    rowsCopied,
    ok: results.every((r) => r.status !== 'error') && sequences.every((s) => s.status !== 'error'),
    ms: Math.round(performance.now() - started),
  };
}

// Also makes sure the tool's tables exist (onSide bootstraps lazily).
async function checkReachable(side) {
  const r = await onSide(side, (pool) => pool.query('SELECT 1'));
  if (!r.ok) {
    throw httpError(503, `${side === 'source' ? 'Source (PG 14)' : 'Target (PG 17)'} is unavailable: ${r.error}`);
  }
}

async function copyTable({ src, tgt, srcSchema, tgtSchema, table, mode }) {
  const [srcCols, tgtCols, pk] = await Promise.all([
    listColumns(src, srcSchema, table),
    listColumns(tgt, tgtSchema, table),
    primaryKey(tgt, tgtSchema, table),
  ]);
  const tgtByName = Object.fromEntries(tgtCols.map((c) => [c.name, c]));
  // Copy columns that exist on both sides and are writable on the target.
  const cols = srcCols.map((c) => c.name).filter((n) => tgtByName[n] && !tgtByName[n].generated);
  const skippedColumns = srcCols.map((c) => c.name).filter((n) => !cols.includes(n));
  if (!cols.length) throw new Error('no common writable columns');
  if (mode === 'upsert' && !pk.length) throw new Error('no primary key on target; use mode "refresh"');
  const overriding = cols.some((n) => tgtByName[n].identity === 'a') ? 'OVERRIDING SYSTEM VALUE' : '';

  const batchSize = Math.max(1, Math.min(MAX_BATCH_ROWS, Math.floor(MAX_PARAMS / cols.length)));
  const selectList = cols.map((c) => `${qi(c)}::text`).join(', ');
  // Stable paging order: primary key, or physical row id (stable inside the snapshot) when there is none.
  const orderBy = pk.length && pk.every((k) => cols.includes(k)) ? `ORDER BY ${pk.map(qi).join(', ')}` : 'ORDER BY ctid';
  const insertCols = cols.map(qi).join(', ');
  const nonPk = cols.filter((c) => !pk.includes(c));
  const conflict =
    mode === 'upsert'
      ? `ON CONFLICT (${pk.map(qi).join(', ')}) DO ${
          nonPk.length ? `UPDATE SET ${nonPk.map((c) => `${qi(c)} = EXCLUDED.${qi(c)}`).join(', ')}` : 'NOTHING'
        }`
      : '';

  // Read from a consistent snapshot of the source.
  const reader = await src.connect();
  const writer = await tgt.connect();
  let rows = 0;
  let deleted = 0;
  try {
    await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await writer.query('BEGIN');
    if (mode === 'refresh') {
      const r = await writer.query(`DELETE FROM ${qualified(tgtSchema, table)}`);
      deleted = r.rowCount;
    }
    for (let offset = 0; ; offset += batchSize) {
      const { rows: batch } = await reader.query({
        text: `SELECT ${selectList} FROM ${qualified(srcSchema, table)} ${orderBy} LIMIT ${batchSize} OFFSET ${offset}`,
        rowMode: 'array',
      });
      if (!batch.length) break;
      // Values are sent as untyped text; Postgres casts them to each target column's type.
      const params = [];
      const tuples = batch.map((row) => {
        const ph = row.map((v) => {
          params.push(v);
          return `$${params.length}`;
        });
        return `(${ph.join(', ')})`;
      });
      await writer.query(
        `INSERT INTO ${qualified(tgtSchema, table)} (${insertCols}) ${overriding} VALUES ${tuples.join(', ')} ${conflict}`,
        params,
      );
      rows += batch.length;
      if (batch.length < batchSize) break;
    }
    await writer.query('COMMIT');
    await reader.query('COMMIT');
  } catch (e) {
    await writer.query('ROLLBACK').catch(() => {});
    await reader.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    reader.release();
    writer.release();
  }
  return { rows, deleted, columns: cols.length, skippedColumns, primaryKey: pk };
}

async function syncAllSequences({ src, tgt, srcSchema, tgtSchema, tables }) {
  const [srcSeqs, tgtSeqs] = await Promise.all([listSequences(src, srcSchema), listSequences(tgt, tgtSchema)]);
  const tgtNames = new Set(tgtSeqs.map((s) => s.name));
  const out = [];
  for (const s of srcSeqs) {
    if (s.owned_table && !tables.includes(s.owned_table)) continue;
    if (!tgtNames.has(s.name)) {
      out.push({ sequence: s.name, status: 'skipped', reason: 'missing on target' });
      continue;
    }
    try {
      const seq = `${qi(tgtSchema)}.${qi(s.name)}`;
      if (s.last_value == null) {
        // Never used on source: reset target so its next value is the start value.
        await tgt.query(`SELECT setval($1::regclass, $2::bigint, false)`, [seq, s.start_value]);
      } else {
        await tgt.query(`SELECT setval($1::regclass, $2::bigint, true)`, [seq, s.last_value]);
      }
      out.push({ sequence: s.name, status: 'ok', value: s.last_value ?? s.start_value });
    } catch (e) {
      out.push({ sequence: s.name, status: 'error', error: e.message });
    }
  }
  return out;
}

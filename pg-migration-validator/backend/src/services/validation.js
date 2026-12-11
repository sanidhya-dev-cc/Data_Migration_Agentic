// Post-migration validation checks comparing source (PG 14) with target (PG 17).
import { onBoth, onSide } from '../db/connections.js';
import { listTables, listColumns, primaryKey, describeSchema, listSequences } from './introspect.js';
import { qi, qualified, httpError } from '../util/sql.js';

function sideErrors(res) {
  const errors = {};
  if (!res.source.ok) errors.source = res.source.error;
  if (!res.target.ok) errors.target = res.target.error;
  return errors;
}

export async function tableList() {
  const res = await onBoth((pool, cfg) => listTables(pool, cfg.schema));
  const all = new Set([...(res.source.data || []), ...(res.target.data || [])]);
  return {
    tables: [...all].sort().map((t) => ({
      name: t,
      inSource: res.source.data?.includes(t) ?? null,
      inTarget: res.target.data?.includes(t) ?? null,
    })),
    errors: sideErrors(res),
  };
}

// ---------------------------------------------------------------- row counts
export async function rowCounts() {
  const res = await onBoth(async (pool, cfg) => {
    const tables = await listTables(pool, cfg.schema);
    const counts = {};
    for (const t of tables) {
      const { rows } = await pool.query(`SELECT count(*)::bigint AS n FROM ${qualified(cfg.schema, t)}`);
      counts[t] = Number(rows[0].n);
    }
    return counts;
  });
  const src = res.source.data || {};
  const tgt = res.target.data || {};
  const names = [...new Set([...Object.keys(src), ...Object.keys(tgt)])].sort();
  const rows = names.map((table) => {
    const s = res.source.ok ? src[table] ?? null : undefined;
    const t = res.target.ok ? tgt[table] ?? null : undefined;
    let status;
    if (s === undefined || t === undefined) status = 'unknown';
    else if (s === null) status = 'missing_source';
    else if (t === null) status = 'missing_target';
    else status = s === t ? 'match' : 'mismatch';
    return { table, source: s ?? null, target: t ?? null, diff: s != null && t != null ? t - s : null, status };
  });
  return { rows, summary: summarize(rows), errors: sideErrors(res) };
}

function summarize(rows) {
  const by = (st) => rows.filter((r) => r.status === st).length;
  return { total: rows.length, match: by('match'), mismatch: rows.length - by('match') - by('unknown'), unknown: by('unknown') };
}

// ---------------------------------------------------------------- schema diff
export async function schemaDiff() {
  const res = await onBoth((pool, cfg) => describeSchema(pool, cfg.schema));
  if (!res.source.ok || !res.target.ok) {
    return { tables: [], summary: null, errors: sideErrors(res) };
  }
  const src = res.source.data;
  const tgt = res.target.data;
  const names = [...new Set([...Object.keys(src), ...Object.keys(tgt)])].sort();
  const tables = names.map((name) => {
    if (!src[name]) return { table: name, status: 'added', sections: sectionsFor(null, tgt[name]) };
    if (!tgt[name]) return { table: name, status: 'removed', sections: sectionsFor(src[name], null) };
    const sections = sectionsFor(src[name], tgt[name]);
    const changed = sections.some((s) => s.lines.some((l) => l.op !== 'same'));
    return { table: name, status: changed ? 'changed' : 'same', sections };
  });
  const count = (st) => tables.filter((t) => t.status === st).length;
  return {
    tables,
    summary: { total: tables.length, same: count('same'), changed: count('changed'), added: count('added'), removed: count('removed') },
    errors: {},
  };
}

function sectionsFor(a, b) {
  return ['columns', 'constraints', 'indexes'].map((section) => ({
    section,
    lines: diffMaps(a?.[section] || {}, b?.[section] || {}),
  }));
}

/** Diff two {name: definition} maps into code-diff style lines. */
function diffMaps(a, b) {
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  const order = (n) => (n in a ? Object.keys(a).indexOf(n) : 1000 + Object.keys(b).indexOf(n));
  names.sort((x, y) => order(x) - order(y));
  return names.map((name) => {
    if (!(name in b)) return { op: 'removed', name, source: a[name] };
    if (!(name in a)) return { op: 'added', name, target: b[name] };
    if (a[name] !== b[name]) return { op: 'changed', name, source: a[name], target: b[name] };
    return { op: 'same', name, source: a[name], target: b[name] };
  });
}

// ---------------------------------------------------------------- checksums
export async function checksums({ table } = {}) {
  // Use the same, name-sorted column list on both sides so column order
  // differences do not cause false mismatches.
  const cols = await onBoth(async (pool, cfg) => {
    const tables = table ? [table] : await listTables(pool, cfg.schema);
    const out = {};
    for (const t of tables) out[t] = (await listColumns(pool, cfg.schema, t)).map((c) => c.name);
    return out;
  });
  const srcCols = cols.source.data || {};
  const tgtCols = cols.target.data || {};
  const names = [...new Set([...Object.keys(srcCols), ...Object.keys(tgtCols)])].sort();

  const plan = {};
  for (const t of names) {
    const a = srcCols[t];
    const b = tgtCols[t];
    const common = a && b ? a.filter((c) => b.includes(c)).sort() : (a || b || []).slice().sort();
    const same = !!a && !!b && a.length === b.length && common.length === a.length;
    plan[t] = { columns: common, columnsDiffer: !!a && !!b && !same, inSource: !!a, inTarget: !!b };
  }

  const res = await onBoth(async (pool, cfg, side) => {
    const out = {};
    for (const t of names) {
      const p = plan[t];
      if (side === 'source' ? !p.inSource : !p.inTarget) continue;
      if (!p.columns.length) continue;
      const rowExpr = `ROW(${p.columns.map((c) => `x.${qi(c)}`).join(', ')})::text`;
      const started = performance.now();
      const { rows } = await pool.query(
        `SELECT count(*)::bigint AS n,
                md5(coalesce(string_agg(h, '' ORDER BY h), '')) AS checksum
           FROM (SELECT md5(${rowExpr}) AS h FROM ${qualified(cfg.schema, t)} x) s`,
      );
      out[t] = { rows: Number(rows[0].n), checksum: rows[0].checksum, ms: Math.round(performance.now() - started) };
    }
    return out;
  });

  const rows = names.map((t) => {
    const s = res.source.ok ? res.source.data[t] ?? null : undefined;
    const g = res.target.ok ? res.target.data[t] ?? null : undefined;
    let status;
    if (s === undefined || g === undefined) status = 'unknown';
    else if (!s) status = 'missing_source';
    else if (!g) status = 'missing_target';
    else status = s.checksum === g.checksum ? 'match' : 'mismatch';
    return { table: t, source: s ?? null, target: g ?? null, status, columnsCompared: plan[t].columns.length, columnsDiffer: plan[t].columnsDiffer };
  });
  return { rows, summary: summarize(rows), errors: sideErrors(res) };
}

// ---------------------------------------------------------------- spot check
export async function spotCheck({ table, n = 10 }) {
  if (!table) throw httpError(400, 'table is required');
  const limit = Math.min(Math.max(Number(n) || 10, 1), 200);

  const meta = await onBoth(async (pool, cfg) => {
    const tables = await listTables(pool, cfg.schema);
    if (!tables.includes(table)) return null;
    return { columns: (await listColumns(pool, cfg.schema, table)).map((c) => c.name), pk: await primaryKey(pool, cfg.schema, table) };
  });
  // Sample from the source when it is up; otherwise from the target.
  const sampleSide = meta.source.ok && meta.source.data ? 'source' : meta.target.ok && meta.target.data ? 'target' : null;
  if (!sampleSide) {
    const errs = sideErrors(meta);
    throw httpError(Object.keys(errs).length === 2 ? 503 : 404, Object.keys(errs).length ? `No database available: ${Object.values(errs).join('; ')}` : `Table "${table}" not found`);
  }
  const pk = meta[sampleSide].data.pk;
  if (!pk.length) throw httpError(400, `Table "${table}" has no primary key, so rows cannot be matched across databases`);
  const srcCols = meta.source.data?.columns || [];
  const tgtCols = meta.target.data?.columns || [];
  const columns = [...new Set([...srcCols, ...tgtCols])];

  const keyExpr = `ROW(${pk.map(qi).join(', ')})::text`;
  const sample = await onSide(sampleSide, async (pool, cfg) => {
    const { rows } = await pool.query(
      `SELECT ${keyExpr} AS k FROM ${qualified(cfg.schema, table)} ORDER BY random() LIMIT ${limit}`,
    );
    return rows.map((r) => r.k);
  });
  if (!sample.ok) throw httpError(503, sample.error);
  const keys = sample.data;

  const fetched = await onBoth(async (pool, cfg, side) => {
    const cols = side === 'source' ? srcCols : tgtCols;
    if (!cols.length || !keys.length) return {};
    const { rows } = await pool.query(
      `SELECT ${keyExpr} AS __key, ${cols.map((c) => `${qi(c)}::text AS ${qi(c)}`).join(', ')}
         FROM ${qualified(cfg.schema, table)} WHERE ${keyExpr} = ANY($1::text[])`,
      [keys],
    );
    return Object.fromEntries(rows.map(({ __key, ...r }) => [__key, r]));
  });

  const rows = keys.map((key) => {
    const s = fetched.source.ok ? fetched.source.data[key] ?? null : undefined;
    const t = fetched.target.ok ? fetched.target.data[key] ?? null : undefined;
    let status;
    let diffColumns = [];
    if (s === undefined || t === undefined) status = 'unknown';
    else if (!s) status = 'missing_source';
    else if (!t) status = 'missing_target';
    else {
      diffColumns = columns.filter((c) => s[c] !== t[c]);
      status = diffColumns.length ? 'mismatch' : 'match';
    }
    return { key, source: s ?? null, target: t ?? null, status, diffColumns };
  });
  return { table, primaryKey: pk, columns, sampledFrom: sampleSide, rows, summary: summarize(rows), errors: sideErrors(fetched) };
}

// ---------------------------------------------------------------- sequences
export async function sequenceCheck() {
  const res = await onBoth(async (pool, cfg) => {
    const seqs = await listSequences(pool, cfg.schema);
    for (const s of seqs) {
      s.column_max = null;
      if (s.owned_table && s.owned_column) {
        try {
          const { rows } = await pool.query(
            `SELECT max(${qi(s.owned_column)})::text AS m FROM ${qualified(cfg.schema, s.owned_table)}`,
          );
          s.column_max = rows[0].m;
        } catch {
          /* owned column not numeric-comparable; leave null */
        }
      }
    }
    return Object.fromEntries(seqs.map((s) => [s.name, s]));
  });
  const src = res.source.data || {};
  const tgt = res.target.data || {};
  const names = [...new Set([...Object.keys(src), ...Object.keys(tgt)])].sort();
  const big = (v) => (v == null ? null : BigInt(v));
  const rows = names.map((name) => {
    const s = res.source.ok ? src[name] ?? null : undefined;
    const t = res.target.ok ? tgt[name] ?? null : undefined;
    const issues = [];
    let status;
    if (s === undefined || t === undefined) status = 'unknown';
    else if (!s) status = 'missing_source';
    else if (!t) status = 'missing_target';
    else {
      if ((s.last_value ?? null) !== (t.last_value ?? null)) issues.push('last_value differs');
      if (s.increment_by !== t.increment_by) issues.push('increment differs');
      if (s.data_type !== t.data_type) issues.push('data type differs');
      status = issues.length ? 'mismatch' : 'match';
    }
    // The dangerous case: the target's next value would collide with existing rows.
    if (t && t.column_max != null) {
      const effective = t.last_value == null ? big(t.start_value) - 1n : big(t.last_value);
      if (effective < big(t.column_max)) {
        issues.push(`target sequence (${t.last_value ?? 'unused'}) is behind max(${t.owned_column}) = ${t.column_max}; next insert will collide`);
        status = 'behind';
      }
    }
    const pick = (x) =>
      x && { last_value: x.last_value, start_value: x.start_value, increment_by: x.increment_by, data_type: x.data_type, column_max: x.column_max };
    return {
      sequence: name,
      ownedBy: (s || t)?.owned_table ? `${(s || t).owned_table}.${(s || t).owned_column}` : null,
      source: pick(s),
      target: pick(t),
      status,
      issues,
    };
  });
  return { rows, summary: summarize(rows), errors: sideErrors(res) };
}


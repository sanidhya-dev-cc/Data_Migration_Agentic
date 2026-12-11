import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { httpError, errorMessage } from '../util/sql.js';
import { BACKEND_ROOT } from '../env.js';

// Return date/time/bigint/numeric values as the exact text Postgres sends, so
// values such as 0001-01-01, 9999-12-31, 'infinity' and huge numerics survive
// the round trip through JavaScript unchanged.
for (const oid of [1082, 1083, 1114, 1184, 1266, 20, 1700]) {
  pg.types.setTypeParser(oid, (v) => v);
}

export const SIDES = ['source', 'target'];
export const SIDE_LABEL = { source: 'PG 14 (source)', target: 'PG 17 (target)' };

const CONFIG_PATH = path.resolve(BACKEND_ROOT, process.env.CONFIG_PATH || 'config/connections.json');

function envDefaults(prefix, port) {
  const e = process.env;
  return {
    host: e[`${prefix}_HOST`] || 'localhost',
    port: Number(e[`${prefix}_PORT`] || port),
    database: e[`${prefix}_DB`] || 'migration_test',
    schema: e[`${prefix}_SCHEMA`] || 'public',
    user: e[`${prefix}_USER`] || 'postgres',
    password: e[`${prefix}_PASSWORD`] ?? 'postgres',
  };
}

let configs = {
  source: envDefaults('SOURCE', 5432),
  target: envDefaults('TARGET', 5433),
};

try {
  if (fs.existsSync(CONFIG_PATH)) {
    const saved = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    for (const side of SIDES) if (saved[side]) configs[side] = { ...configs[side], ...saved[side] };
    console.log(`[config] loaded saved connections from ${CONFIG_PATH}`);
  }
} catch (e) {
  console.warn(`[config] could not read ${CONFIG_PATH}: ${e.message}`);
}

const pools = {};
const status = {
  source: { state: 'untested', checkedAt: null, error: null, version: null },
  target: { state: 'untested', checkedAt: null, error: null, version: null },
};
const bootstrapped = {};

export function assertSide(side) {
  if (!SIDES.includes(side)) throw httpError(400, `Unknown side "${side}" (use source or target)`);
}

export function getConfig(side) {
  assertSide(side);
  return configs[side];
}

export function publicConfig(side) {
  const { password, ...rest } = getConfig(side);
  return { ...rest, hasPassword: Boolean(password) };
}

export function normalizeConfig(input, existing = {}) {
  const cfg = {
    host: String(input.host ?? existing.host ?? '').trim(),
    port: Number(input.port ?? existing.port),
    database: String(input.database ?? existing.database ?? '').trim(),
    schema: String(input.schema ?? existing.schema ?? 'public').trim() || 'public',
    user: String(input.user ?? existing.user ?? '').trim(),
    // An omitted/empty password keeps the stored one, so the UI never needs to see it.
    password: input.password ? String(input.password) : existing.password ?? '',
  };
  const missing = ['host', 'database', 'user'].filter((k) => !cfg[k]);
  if (missing.length) throw httpError(400, `Missing required field(s): ${missing.join(', ')}`);
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) throw httpError(400, 'Port must be 1-65535');
  if (cfg.schema.length > 63) throw httpError(400, 'Schema name too long');
  return cfg;
}

export function saveConfig(side, input) {
  assertSide(side);
  const cfg = normalizeConfig(input, configs[side]);
  configs[side] = cfg;
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(configs, null, 2));
  resetPool(side);
  status[side] = { state: 'untested', checkedAt: null, error: null, version: null };
  return cfg;
}

function poolOptions(cfg) {
  return {
    host: cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
    max: 25,
    connectionTimeoutMillis: 4000,
    idleTimeoutMillis: 30000,
    // Identical session settings on both servers so text renderings (used for
    // checksums and comparisons) are deterministic.
    options: '-c TimeZone=UTC -c DateStyle=ISO,MDY -c bytea_output=hex -c IntervalStyle=postgres',
    application_name: 'pg-migration-validator',
  };
}

function resetPool(side) {
  const p = pools[side];
  delete pools[side];
  delete bootstrapped[side];
  if (p) p.end().catch(() => {});
}

export function getPool(side) {
  assertSide(side);
  if (!pools[side]) {
    const pool = new pg.Pool(poolOptions(configs[side]));
    // Idle-client errors (server restart, network drop) must not crash the API.
    pool.on('error', (err) => markFailed(side, err));
    pools[side] = pool;
  }
  return pools[side];
}

function markFailed(side, err) {
  status[side] = { ...status[side], state: 'failed', checkedAt: new Date().toISOString(), error: errorMessage(err) };
}

function markConnected(side, version) {
  status[side] = { state: 'connected', checkedAt: new Date().toISOString(), error: null, version };
}

export function getStatus(side) {
  return status[side];
}

/** Open a one-off client with the given (possibly unsaved) config and report details. */
export async function testConnection(side, override) {
  assertSide(side);
  const cfg = override ? normalizeConfig(override, configs[side]) : configs[side];
  const client = new pg.Client(poolOptions(cfg));
  const started = Date.now();
  try {
    await client.connect();
    const { rows } = await client.query(
      `SELECT current_setting('server_version') AS version,
              current_setting('server_version_num')::int AS version_num,
              current_database() AS database,
              current_user AS "user",
              EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = $1) AS schema_exists`,
      [cfg.schema],
    );
    const info = { ...rows[0], latencyMs: Date.now() - started };
    if (!override) markConnected(side, info.version);
    return { ok: true, ...info };
  } catch (e) {
    if (!override) markFailed(side, e);
    return { ok: false, error: errorMessage(e), code: e.code || e.errors?.[0]?.code, latencyMs: Date.now() - started };
  } finally {
    client.end().catch(() => {});
  }
}

/** Lightweight health check through the pool; used by the top-bar status dots. */
export async function ping(side) {
  try {
    const { rows } = await getPool(side).query(`SELECT current_setting('server_version') AS v`);
    markConnected(side, rows[0].v);
  } catch (e) {
    markFailed(side, e);
  }
  return status[side];
}

/**
 * Run fn(pool, cfg) against one side; never throws. Lets every endpoint return
 * a per-database result so one database being down does not break the other.
 */
export async function onSide(side, fn) {
  const cfg = getConfig(side);
  const started = Date.now();
  try {
    const pool = getPool(side);
    await ensureBootstrapped(side, pool, cfg);
    const data = await fn(pool, cfg);
    if (status[side].state !== 'connected') markConnected(side, status[side].version);
    return { ok: true, data, ms: Date.now() - started };
  } catch (e) {
    if (isConnectionError(e)) markFailed(side, e);
    return { ok: false, error: errorMessage(e), code: e.code || e.errors?.[0]?.code, unavailable: isConnectionError(e), ms: Date.now() - started };
  }
}

export async function onBoth(fn) {
  const [source, target] = await Promise.all(SIDES.map((s) => onSide(s, (pool, cfg) => fn(pool, cfg, s))));
  return { source, target };
}

export function isConnectionError(e) {
  if (!e) return false;
  const codes = ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', '57P01', '57P03', '3D000', '28P01', '28000'];
  const code = e.code || e.errors?.[0]?.code;
  return codes.includes(code) || /timeout|terminated|Connection/i.test(errorMessage(e));
}

// Bootstrap is installed lazily to avoid a circular import.
let bootstrapFn = null;
export function setBootstrap(fn) {
  bootstrapFn = fn;
}
async function ensureBootstrapped(side, pool, cfg) {
  if (bootstrapped[side] || !bootstrapFn) return;
  if (!bootstrapped[side + ':pending']) {
    bootstrapped[side + ':pending'] = bootstrapFn(side, pool, cfg).finally(() => {
      delete bootstrapped[side + ':pending'];
    });
  }
  await bootstrapped[side + ':pending'];
  bootstrapped[side] = true;
}

export async function closeAll() {
  await Promise.all(Object.values(pools).map((p) => p.end().catch(() => {})));
}

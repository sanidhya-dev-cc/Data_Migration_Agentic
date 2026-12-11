import os from 'node:os';
import { onSide, getConfig } from '../db/connections.js';
import { LOG_TABLE } from '../db/bootstrap.js';
import { qi } from '../util/sql.js';

export const currentUser = () => process.env.APP_USER || safeUsername();

function safeUsername() {
  try {
    return os.userInfo().username;
  } catch {
    return 'unknown';
  }
}

// If the target DB is down, logs are kept here (newest first) so nothing is lost
// from the UI's point of view, and flushed when the target comes back.
const pending = [];
const MAX_PENDING = 500;

/**
 * Persist a test result to migration_test_logs on the target (PG 17).
 * Never throws: logging must not break the test it describes.
 */
export async function logTest(testType, result, summary, details = {}, durationMs = null) {
  const entry = {
    logged_at: new Date().toISOString(),
    test_type: testType,
    result,
    summary,
    details,
    duration_ms: durationMs == null ? null : Math.round(durationMs),
    run_by: currentUser(),
  };
  const res = await writeEntries([entry]);
  if (!res.ok) {
    pending.unshift({ ...entry, unsaved: true });
    pending.length = Math.min(pending.length, MAX_PENDING);
  } else if (pending.length) {
    const batch = pending.splice(0).reverse();
    const flushed = await writeEntries(batch);
    if (!flushed.ok) pending.push(...batch.reverse());
  }
  return { saved: res.ok, error: res.error };
}

async function writeEntries(entries) {
  return onSide('target', async (pool) => {
    const { schema } = getConfig('target');
    for (const e of entries) {
      await pool.query(
        `INSERT INTO ${qi(schema)}.${qi(LOG_TABLE)}
           (logged_at, test_type, result, summary, details, duration_ms, run_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [e.logged_at, e.test_type, e.result, e.summary, JSON.stringify(e.details ?? {}), e.duration_ms, e.run_by],
      );
    }
  });
}

export async function readLogs({ limit = 100, testType } = {}) {
  const res = await onSide('target', async (pool, cfg) => {
    const params = [Math.min(Math.max(Number(limit) || 100, 1), 1000)];
    let where = '';
    if (testType) {
      params.push(testType);
      where = 'WHERE test_type = $2';
    }
    const { rows } = await pool.query(
      `SELECT log_id, logged_at, test_type, result, summary, details, duration_ms, run_by
         FROM ${qi(cfg.schema)}.${qi(LOG_TABLE)} ${where}
        ORDER BY logged_at DESC, log_id DESC LIMIT $1`,
      params,
    );
    return rows;
  });
  return { ...res, pending: pending.filter((p) => !testType || p.test_type === testType) };
}

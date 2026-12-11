import { Router } from 'express';
import {
  SIDES, publicConfig, saveConfig, testConnection, ping, getStatus, assertSide,
} from '../db/connections.js';
import { DEPARTMENTS } from '../db/bootstrap.js';
import * as employees from '../services/employees.js';
import * as validation from '../services/validation.js';
import * as stress from '../services/stress.js';
import { runMigration } from '../services/migration.js';
import { logTest, readLogs, currentUser } from '../services/testLog.js';

// Wrap async handlers so errors reach the error middleware.
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Run a test, log its outcome to migration_test_logs, and attach the log status. */
async function logged(type, fn, { summarize, result }) {
  const t0 = performance.now();
  try {
    const out = await fn();
    const ms = performance.now() - t0;
    const log = await logTest(type, result(out), summarize(out), compact(out), ms);
    return { ...out, durationMs: Math.round(ms), log };
  } catch (e) {
    await logTest(type, 'ERROR', e.message, { error: e.message }, performance.now() - t0);
    throw e;
  }
}

// Keep stored details reasonably small (no 1 MB text previews etc.).
function compact(obj) {
  const s = JSON.stringify(obj);
  return s.length > 200_000 ? { truncated: true, preview: s.slice(0, 200_000) } : obj;
}

const passFail = (ok) => (ok ? 'PASS' : 'FAIL');
const sideSummary = (r) =>
  Object.entries(r)
    .map(([side, v]) => `${side}: ${v.ok ? 'ok' : v.error}`)
    .join('; ');

export function apiRouter() {
  const api = Router();

  // ------------------------------------------------------------ meta
  api.get('/me', (req, res) => res.json({ username: currentUser() }));
  api.get('/meta', (req, res) => res.json({ departments: DEPARTMENTS }));

  // ------------------------------------------------------------ connections
  api.get('/connections', (req, res) => {
    res.json(Object.fromEntries(SIDES.map((s) => [s, { config: publicConfig(s), status: getStatus(s) }])));
  });

  api.get('/connections/status', h(async (req, res) => {
    const [source, target] = await Promise.all(SIDES.map(ping));
    res.json({ source, target });
  }));

  api.get('/connections/:side', (req, res) => {
    assertSide(req.params.side);
    res.json({ config: publicConfig(req.params.side), status: getStatus(req.params.side) });
  });

  api.put('/connections/:side', h(async (req, res) => {
    const { side } = req.params;
    saveConfig(side, req.body || {});
    const test = await testConnection(side);
    res.json({ config: publicConfig(side), status: getStatus(side), test });
  }));

  // Body is optional: with fields, tests those (unsaved) values; without, tests the saved config.
  api.post('/connections/:side/test', h(async (req, res) => {
    const { side } = req.params;
    assertSide(side);
    const override = req.body && Object.keys(req.body).length ? req.body : null;
    const result = await testConnection(side, override);
    await logTest('connection_test', result.ok ? 'PASS' : 'FAIL',
      `${side}: ${result.ok ? `connected (PostgreSQL ${result.version})` : result.error}`,
      { side, ...result });
    res.json({ ...result, status: getStatus(side) });
  }));

  // ------------------------------------------------------------ employees
  api.get('/employees', h(async (req, res) => {
    const sides = employees.parseSides(req.query.side);
    res.json(await employees.listEmployees({ sides, limit: req.query.limit, offset: req.query.offset, search: req.query.search }));
  }));

  api.get('/employees/:id', h(async (req, res) => {
    res.json(await employees.getEmployee(req.params.id, employees.parseSides(req.query.side)));
  }));

  api.post('/employees', h(async (req, res) => {
    const sides = employees.parseSides(req.query.side || req.body?.side);
    const result = await employees.createEmployee(req.body || {}, sides);
    const ok = Object.values(result).every((r) => r.ok);
    const id = result.source?.data?.employee_id ?? result.target?.data?.employee_id;
    const log = await logTest('employee_create', ok ? 'PASS' : 'PARTIAL', `Create employee ${id ?? ''} → ${sideSummary(result)}`, { sides, result });
    res.status(Object.values(result).some((r) => r.ok) ? 201 : 502).json({ ...result, log });
  }));

  api.put('/employees/:id', h(async (req, res) => {
    const sides = employees.parseSides(req.query.side || req.body?.side);
    const result = await employees.updateEmployee(req.params.id, req.body || {}, sides);
    const ok = Object.values(result).every((r) => r.ok);
    const log = await logTest('employee_update', ok ? 'PASS' : 'PARTIAL', `Update employee ${req.params.id} → ${sideSummary(result)}`, { sides, result });
    res.status(Object.values(result).some((r) => r.ok) ? 200 : 502).json({ ...result, log });
  }));

  api.delete('/employees/:id', h(async (req, res) => {
    const sides = employees.parseSides(req.query.side);
    const result = await employees.deleteEmployee(req.params.id, sides);
    const ok = Object.values(result).every((r) => r.ok);
    const log = await logTest('employee_delete', ok ? 'PASS' : 'PARTIAL', `Delete employee ${req.params.id} → ${sideSummary(result)}`, { sides, result });
    res.status(Object.values(result).some((r) => r.ok) ? 200 : 502).json({ ...result, log });
  }));

  // ------------------------------------------------------------ validation
  const allMatch = (out) => (out.summary && out.summary.total > 0 && out.summary.match === out.summary.total ? 'PASS' : Object.keys(out.errors || {}).length ? 'ERROR' : 'FAIL');
  const countSummary = (label) => (out) =>
    out.summary ? `${label}: ${out.summary.match}/${out.summary.total} match` : `${label}: ${Object.entries(out.errors).map(([k, v]) => `${k} ${v}`).join('; ')}`;

  api.get('/validate/tables', h(async (req, res) => res.json(await validation.tableList())));

  api.get('/validate/row-counts', h(async (req, res) => {
    res.json(await logged('row_count', () => validation.rowCounts(), { result: allMatch, summarize: countSummary('Row counts') }));
  }));

  api.get('/validate/schema-diff', h(async (req, res) => {
    res.json(await logged('schema_diff', () => validation.schemaDiff(), {
      result: (o) => (!o.summary ? 'ERROR' : o.summary.same === o.summary.total ? 'PASS' : 'FAIL'),
      summarize: (o) => (o.summary ? `Schema diff: ${o.summary.same}/${o.summary.total} identical, ${o.summary.changed} changed, ${o.summary.added} added, ${o.summary.removed} removed` : 'Schema diff: a database is unavailable'),
    }));
  }));

  api.get('/validate/checksums', h(async (req, res) => {
    res.json(await logged('checksum', () => validation.checksums({ table: req.query.table }), { result: allMatch, summarize: countSummary('Checksums') }));
  }));

  api.get('/validate/spot-check', h(async (req, res) => {
    res.json(await logged('spot_check', () => validation.spotCheck({ table: req.query.table, n: req.query.n }), {
      result: allMatch,
      summarize: (o) => `Spot check ${o.table}: ${o.summary.match}/${o.summary.total} rows identical`,
    }));
  }));

  api.get('/validate/sequences', h(async (req, res) => {
    res.json(await logged('sequence_check', () => validation.sequenceCheck(), { result: allMatch, summarize: countSummary('Sequences') }));
  }));

  // ------------------------------------------------------------ migration
  api.post('/migration/run', h(async (req, res) => {
    const { tables, mode, syncSequences } = req.body || {};
    res.json(await logged('migration_run', () => runMigration({ tables, mode, syncSequences: syncSequences !== false }), {
      result: (o) => passFail(o.ok),
      summarize: (o) => `Migration (${o.mode}): ${o.rowsCopied} rows across ${o.tables.filter((t) => t.status === 'ok').length} tables in ${o.ms} ms`,
    }));
  }));

  // ------------------------------------------------------------ stress tests
  api.post('/stress-test/bulk-insert', h(async (req, res) => {
    const { count, migrate, migrationMode } = req.body || {};
    res.json(await logged('stress_bulk_insert', () => stress.bulkInsert({ count, migrate: migrate !== false, migrationMode }), {
      result: (o) => passFail(o.passed),
      summarize: (o) => o.error
        ? `Bulk insert ${o.requested}: ${o.error}`
        : `Bulk insert ${o.requested}: source ${o.after.source}, target ${o.after.target} (${o.match ? 'match' : 'MISMATCH'})`,
    }));
  }));

  api.post('/stress-test/concurrent', h(async (req, res) => {
    res.json(await logged('stress_concurrent', () => stress.concurrentWrites({ writers: req.body?.writers }), {
      result: (o) => passFail(o.passed),
      summarize: (o) => `${o.writers} concurrent dual-writes: source ${o.sourceRows ?? 'n/a'}, target ${o.targetRows ?? 'n/a'}, missing ${o.missingOnTarget.length + o.missingOnSource.length}, mismatched ${o.contentMismatch.length}`,
    }));
  }));

  api.post('/stress-test/edge-cases', h(async (req, res) => {
    res.json(await logged('stress_edge_cases', () => stress.edgeCaseTest({ migrate: req.body?.migrate !== false }), {
      result: (o) => passFail(o.passed),
      summarize: (o) => `Edge cases: ${o.results.filter((r) => r.passed).length}/${o.results.length} survived migration intact`,
    }));
  }));

  api.post('/stress-test/benchmark', h(async (req, res) => {
    res.json(await logged('stress_benchmark', () => stress.benchmark({ iterations: req.body?.iterations, tables: req.body?.tables }), {
      result: (o) => (o.errors.source || o.errors.target ? 'ERROR' : 'INFO'),
      summarize: (o) => `Benchmark (${o.iterations}x): ${o.rows.map((r) => `${r.table} ${r.source?.median ?? '-'} vs ${r.target?.median ?? '-'} ms`).join(', ')}`,
    }));
  }));

  api.post('/stress-test/reset', h(async (req, res) => {
    const sides = employees.parseSides(req.body?.side);
    const result = await stress.resetTestData({ sides });
    await logTest('reset_test_data', Object.values(result).every((r) => r.ok) ? 'INFO' : 'PARTIAL', `Reset test data → ${sideSummary(result)}`, { sides });
    res.json(result);
  }));

  // ------------------------------------------------------------ logs
  api.get('/logs', h(async (req, res) => res.json(await readLogs({ limit: req.query.limit, testType: req.query.type }))));

  return api;
}

import { useState } from 'react';
import { Database, Zap, FlaskConical, Timer, CheckCircle2, XCircle, Trash2, ChevronDown, ChevronRight } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { api, SIDE_META } from '../api.js';
import { Alert, Button, Card, Segmented, SideErrors, StatusBadge, Toggle, fmt, useToast } from '../components/ui.jsx';
import { MigrateButton } from './ValidationPage.jsx';

// Validated series pair (blue / teal) — matches --src / --tgt in styles.css.
const COLOR = { source: '#1d4ed8', target: '#0f9f8f' };

export default function StressTestPage() {
  return (
    <>
      <div className="page-head">
        <div>
          <h2>Migration Stress Test</h2>
          <p>
            Put load on the migration path and check nothing is lost: bulk loads, concurrent dual-writes, edge-case data
            types, and read performance on PG 14 vs PG 17. Results are logged to <code>migration_test_logs</code>.
          </p>
        </div>
        <MigrateButton />
      </div>
      <div className="tool-grid">
        <BulkInsert />
        <Concurrent />
      </div>
      <div className="stack" style={{ marginTop: 20 }}>
        <EdgeCases />
        <Benchmark />
        <ResetData />
      </div>
    </>
  );
}

function useRun(fn) {
  const toast = useToast();
  const [state, setState] = useState({ loading: false, data: null, error: null });
  const run = async (...args) => {
    setState({ loading: true, data: null, error: null });
    try {
      setState({ loading: false, data: await fn(...args), error: null });
    } catch (e) {
      setState({ loading: false, data: null, error: e.message });
      toast(e.message, 'bad');
    }
  };
  return [state, run];
}

function Verdict({ passed, children }) {
  return (
    <Alert kind={passed ? 'ok' : 'bad'}>
      <strong>{passed ? 'PASS' : 'FAIL'}</strong> — {children}
    </Alert>
  );
}

// ---------------------------------------------------------------- bulk insert
function BulkInsert() {
  const [count, setCount] = useState(1000);
  const [migrate, setMigrate] = useState(true);
  const [s, run] = useRun(api.bulkInsert);
  const d = s.data;
  return (
    <Card icon={Database} title="Bulk Insert Generator" sub="Insert random employees into PG 14 → migrate → validate counts on PG 17">
      <div className="row wrap" style={{ marginBottom: 16 }}>
        <Segmented value={count} onChange={setCount} options={[100, 1000, 10000].map((n) => ({ value: n, label: n.toLocaleString() }))} />
        <Toggle checked={migrate} onChange={setMigrate} label="Run migration after insert" />
        <Button className="primary right" loading={s.loading} onClick={() => run(count, migrate)}>Run</Button>
      </div>
      {d && (
        <div className="stack" style={{ gap: 14 }}>
          <div className="stages">
            {d.stages.map((st) => (
              <div className="stage" key={st.name}>
                {st.ok ? <CheckCircle2 size={17} color="var(--ok)" /> : <XCircle size={17} color="var(--bad)" />}
                <div>
                  {st.name}
                  {st.error && <div className="small" style={{ color: 'var(--bad)' }}>{st.error}</div>}
                  {st.data?.inserted != null && <div className="small faint">{fmt.num(st.data.inserted)} rows inserted</div>}
                  {st.data?.rowsCopied != null && <div className="small faint">{fmt.num(st.data.rowsCopied)} rows copied ({st.data.mode})</div>}
                </div>
                <span className="small faint">{fmt.ms(st.ms)}</span>
              </div>
            ))}
          </div>
          {d.after && (
            <dl className="kv">
              <dt>PG 14 employees</dt><dd>{fmt.num(d.before.source)} → <strong>{fmt.num(d.after.source)}</strong> (+{fmt.num(d.sourceDelta)})</dd>
              <dt>PG 17 employees</dt><dd>{fmt.num(d.before.target)} → <strong>{fmt.num(d.after.target)}</strong></dd>
            </dl>
          )}
          <Verdict passed={d.passed}>
            {d.error
              ? d.error
              : d.migrated
                ? d.match ? `Counts match on both databases after migrating ${fmt.num(d.requested)} new rows.` : 'Row counts differ after migration.'
                : `Inserted ${fmt.num(d.sourceDelta)} rows into PG 14 (migration skipped; run it, then check Validation).`}
          </Verdict>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- concurrent
function Concurrent() {
  const [writers, setWriters] = useState(10);
  const [s, run] = useRun(api.concurrent);
  const d = s.data;
  return (
    <Card icon={Zap} title="Concurrent Write Test" sub="Simultaneous dual-writes to PG 14 + PG 17; checks for lost or mismatched rows">
      <div className="row wrap" style={{ marginBottom: 16 }}>
        <Segmented value={writers} onChange={setWriters} options={[10, 25, 50].map((n) => ({ value: n, label: `${n} writers` }))} />
        <Button className="primary right" loading={s.loading} onClick={() => run(writers)}>Run</Button>
      </div>
      {d && (
        <div className="stack" style={{ gap: 14 }}>
          <SideErrors errors={d.errors} />
          <dl className="kv">
            <dt>Wall time</dt><dd>{fmt.ms(d.totalMs)} for {d.writers} parallel inserts</dd>
            <dt>Rows on PG 14 / PG 17</dt><dd>{d.sourceRows ?? '—'} / {d.targetRows ?? '—'} (expected {d.writers} each)</dd>
            <dt>Missing on PG 17</dt><dd>{d.missingOnTarget.length ? d.missingOnTarget.join(', ') : 'none'}</dd>
            <dt>Missing on PG 14</dt><dd>{d.missingOnSource.length ? d.missingOnSource.join(', ') : 'none'}</dd>
            <dt>Content mismatches</dt><dd>{d.contentMismatch.length ? d.contentMismatch.join(', ') : 'none'}</dd>
            <dt>Duplicate IDs</dt><dd>{d.duplicateIds.length ? d.duplicateIds.join(', ') : 'none'}</dd>
          </dl>
          <div className="table-wrap" style={{ maxHeight: 220, border: '1px solid var(--border)', borderRadius: 6 }}>
            <table className="data">
              <thead><tr><th>Writer</th><th className="num">Employee ID</th><th>PG 14</th><th>PG 17</th><th className="num">Latency</th></tr></thead>
              <tbody>
                {d.attempts.map((a) => (
                  <tr key={a.writer}>
                    <td>#{a.writer}</td>
                    <td className="num mono">{a.employeeId ?? '—'}</td>
                    <td>{a.source === 'ok' ? <span className="badge ok">ok</span> : <span className="badge bad" title={a.source}>error</span>}</td>
                    <td>{a.target === 'ok' ? <span className="badge ok">ok</span> : <span className="badge bad" title={a.target}>error</span>}</td>
                    <td className="num">{fmt.ms(a.ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Verdict passed={d.passed}>
            {d.passed ? `All ${d.writers} concurrent writes landed on both databases with identical content.` : 'Data loss or divergence detected. See the details above.'}
          </Verdict>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- edge cases
function EdgeCases() {
  const [migrate, setMigrate] = useState(true);
  const [open, setOpen] = useState({});
  const [s, run] = useRun(api.edgeCases);
  const d = s.data;
  return (
    <Card
      icon={FlaskConical}
      title="Data Type Edge Cases"
      sub="NULLs, max-length strings, emoji/unicode, extreme numbers, NaN/Infinity, 0001-01-01 & 9999-12-31, BC dates, bytea, JSONB"
      actions={
        <>
          <Toggle checked={migrate} onChange={setMigrate} label="Migrate to PG 17" />
          <Button className="primary" loading={s.loading} onClick={() => run(migrate)}>Insert &amp; verify</Button>
        </>
      }
      bodyClass={d ? '' : 'card-body'}
    >
      {!d && <div className="small muted">Inserts a batch of edge-case rows into <code>edge_case_samples</code> on PG 14, migrates them, then compares every value on PG 17 byte for byte (MD5 of the text form).</div>}
      {d && (
        <>
          <div style={{ padding: '14px 18px 0' }}>
            <SideErrors errors={d.errors} />
            <Verdict passed={d.passed}>
              {d.results.filter((r) => r.passed).length}/{d.results.length} edge cases survived intact
              {d.migration ? ` · migration copied ${fmt.num(d.migration.rowsCopied)} rows in ${fmt.ms(d.migration.ms)}` : ' · migration skipped'} · batch <code>{d.batch}</code>
            </Verdict>
          </div>
          <div className="table-wrap" style={{ marginTop: 14 }}>
            <table className="data">
              <thead><tr><th style={{ width: 28 }} /><th>Case</th><th>Columns checked</th><th>On PG 14 / PG 17</th><th>Result</th></tr></thead>
              <tbody>
                {d.results.map((r) => (
                  <FragmentRows key={r.id} r={r} open={!!open[r.id] || !r.passed} toggle={() => setOpen((o) => ({ ...o, [r.id]: !o[r.id] }))} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}

function FragmentRows({ r, open, toggle }) {
  return (
    <>
      <tr onClick={toggle} style={{ cursor: 'pointer' }}>
        <td>{open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</td>
        <td><strong>{r.case}</strong> <span className="faint small mono">id {r.id}</span></td>
        <td className="small mono">{r.columns.map((c) => c.column).join(', ')}</td>
        <td>{r.present.source ? '✓' : '✗'} / {r.present.target ? '✓' : '✗'}</td>
        <td><StatusBadge status={r.passed ? 'PASS' : 'FAIL'} /></td>
      </tr>
      {open && (
        <tr>
          <td />
          <td colSpan={4} style={{ background: 'var(--surface-2)' }}>
            <table className="data" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
              <thead><tr><th>Column</th><th>PG 14 value</th><th>PG 17 value</th><th className="num">Length</th><th /></tr></thead>
              <tbody>
                {r.columns.map((c) => (
                  <tr key={c.column}>
                    <td className="mono small">{c.column}</td>
                    <td className="mono small" style={{ maxWidth: 420, wordBreak: 'break-all' }}>{c.source ?? <span className="faint">NULL</span>}</td>
                    <td className={`mono small ${c.match ? '' : 'cell-diff'}`} style={{ maxWidth: 420, wordBreak: 'break-all' }}>{c.target === undefined ? <span className="faint">— row missing —</span> : c.target ?? <span className="faint">NULL</span>}</td>
                    <td className="num small">{c.length == null ? '—' : fmt.num(c.length)}</td>
                    <td>{c.match ? <CheckCircle2 size={15} color="var(--ok)" /> : <XCircle size={15} color="var(--bad)" />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </td>
        </tr>
      )}
    </>
  );
}

// ---------------------------------------------------------------- benchmark
function Benchmark() {
  const [iterations, setIterations] = useState(3);
  const [s, run] = useRun(api.benchmark);
  const d = s.data;
  const chart = (d?.rows || []).map((r) => ({ table: r.table, source: r.source?.median ?? null, target: r.target?.median ?? null }));
  return (
    <Card
      icon={Timer}
      title="Performance Benchmark"
      sub="Median time to run SELECT * on each table (after one warm-up run)"
      actions={
        <>
          <Segmented value={iterations} onChange={setIterations} options={[1, 3, 5, 10].map((n) => ({ value: n, label: `${n}×` }))} />
          <Button className="primary" loading={s.loading} onClick={() => run(iterations)}>Run benchmark</Button>
        </>
      }
    >
      {!d && <div className="small muted">Times the full read of each table on both servers. Lower is better.</div>}
      {d && (
        <div className="stack">
          <SideErrors errors={d.errors} />
          <div style={{ width: '100%', height: 320 }} role="img" aria-label="Bar chart of median SELECT * time per table, PG 14 vs PG 17">
            <ResponsiveContainer>
              <BarChart data={chart} margin={{ top: 8, right: 16, left: 8, bottom: 8 }} barGap={2} barCategoryGap="28%">
                <CartesianGrid vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="table" tick={{ fontSize: 12, fill: '#475569', fontFamily: 'JetBrains Mono, monospace' }} axisLine={{ stroke: '#cbd5e1' }} tickLine={false} />
                <YAxis tick={{ fontSize: 12, fill: '#475569' }} axisLine={false} tickLine={false} unit=" ms" width={70} />
                <Tooltip
                  cursor={{ fill: 'rgba(15,23,42,0.04)' }}
                  formatter={(v, name) => [fmt.ms(v), name]}
                  contentStyle={{ borderRadius: 8, border: '1px solid #e2e8f0', fontSize: 12.5, boxShadow: '0 4px 12px rgba(15,23,42,.08)' }}
                  labelStyle={{ fontWeight: 600, color: '#0f172a' }}
                />
                <Legend iconType="square" iconSize={10} wrapperStyle={{ fontSize: 12.5, color: '#475569' }} />
                <Bar dataKey="source" name={SIDE_META.source.label} fill={COLOR.source} radius={[4, 4, 0, 0]} maxBarSize={44} />
                <Bar dataKey="target" name={SIDE_META.target.label} fill={COLOR.target} radius={[4, 4, 0, 0]} maxBarSize={44} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="table-wrap" style={{ border: '1px solid var(--border)', borderRadius: 6 }}>
            <table className="data">
              <thead>
                <tr><th>Table</th><th className="num">Rows</th><th className="num">PG 14 median</th><th className="num">PG 14 min–max</th><th className="num">PG 17 median</th><th className="num">PG 17 min–max</th><th className="num">PG 17 vs PG 14</th></tr>
              </thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.table}>
                    <td className="mono">{r.table}</td>
                    <td className="num">{fmt.num(r.source?.rows ?? r.target?.rows)}</td>
                    <td className="num">{fmt.ms(r.source?.median)}</td>
                    <td className="num faint">{r.source ? `${r.source.min}–${r.source.max}` : '—'}</td>
                    <td className="num">{fmt.ms(r.target?.median)}</td>
                    <td className="num faint">{r.target ? `${r.target.min}–${r.target.max}` : '—'}</td>
                    <td className="num">
                      {r.changePct == null ? '—' : (
                        <span className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                          {r.changePct <= 0 ? <CheckCircle2 size={14} color="var(--ok)" /> : <XCircle size={14} color={r.changePct > 25 ? 'var(--bad)' : 'var(--text-3)'} />}
                          {r.changePct > 0 ? '+' : ''}{r.changePct}% {r.changePct <= 0 ? 'faster' : 'slower'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- reset
function ResetData() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const reset = async (side) => {
    const label = side === 'both' ? 'PG 14 and PG 17' : SIDE_META[side].short;
    if (!window.confirm(`Delete ALL rows from employees and edge_case_samples on ${label}? This cannot be undone.`)) return;
    setBusy(true);
    try {
      const r = await api.resetData(side);
      const failed = Object.entries(r).filter(([, v]) => !v.ok);
      if (failed.length) toast(failed.map(([k, v]) => `${SIDE_META[k].short}: ${v.error}`).join(' · '), 'warn');
      else toast(`Test data cleared on ${label}`, 'ok');
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card icon={Trash2} title="Reset test data" sub="Truncate the tool's employees and edge_case_samples tables (sequences restart at 1). The test log is kept.">
      <div className="row wrap">
        <Button className="danger" loading={busy} onClick={() => reset('source')}>Reset PG 14</Button>
        <Button className="danger" loading={busy} onClick={() => reset('target')}>Reset PG 17</Button>
        <Button className="danger" loading={busy} onClick={() => reset('both')}>Reset both</Button>
      </div>
    </Card>
  );
}

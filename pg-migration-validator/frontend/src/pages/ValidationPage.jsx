import { useEffect, useState } from 'react';
import { Rows3, GitCompare, Fingerprint, Shuffle, ListOrdered, Play, ArrowRightLeft } from 'lucide-react';
import { api, SIDES, SIDE_META } from '../api.js';
import { Alert, Button, Card, SideErrors, SideLabel, Stat, StatusBadge, Segmented, fmt, useToast } from '../components/ui.jsx';

const TABS = [
  { id: 'counts', label: 'Row Counts', icon: Rows3 },
  { id: 'schema', label: 'Schema Diff', icon: GitCompare },
  { id: 'checksums', label: 'Checksums', icon: Fingerprint },
  { id: 'spot', label: 'Spot Check', icon: Shuffle },
  { id: 'sequences', label: 'Sequences', icon: ListOrdered },
];

export default function ValidationPage() {
  const [tab, setTab] = useState('counts');
  return (
    <>
      <div className="page-head">
        <div>
          <h2>Data Comparison &amp; Validation</h2>
          <p>
            Check that the migration worked by comparing PostgreSQL 14 with PostgreSQL 17: row counts, table
            structure, content checksums, sampled rows and sequence positions. Each run is logged to{' '}
            <code>migration_test_logs</code>.
          </p>
        </div>
        <MigrateButton />
      </div>
      <div className="tabs" role="tablist">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            <Icon size={15} /> {label}
          </button>
        ))}
      </div>
      {tab === 'counts' && <RowCounts />}
      {tab === 'schema' && <SchemaDiff />}
      {tab === 'checksums' && <Checksums />}
      {tab === 'spot' && <SpotCheck />}
      {tab === 'sequences' && <Sequences />}
    </>
  );
}

/** Copies data source → target so validations can be re-run immediately. */
export function MigrateButton({ onDone }) {
  const toast = useToast();
  const [mode, setMode] = useState('upsert');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (mode === 'refresh' && !window.confirm('Full refresh deletes all rows in the target tables before copying. Continue?')) return;
    setBusy(true);
    try {
      const r = await api.runMigration({ mode });
      const bad = r.tables.filter((t) => t.status !== 'ok');
      toast(
        `Migration ${r.ok ? 'complete' : 'finished with errors'}: ${fmt.num(r.rowsCopied)} rows in ${fmt.ms(r.ms)}` +
          (bad.length ? ` · ${bad.map((t) => `${t.table}: ${t.error || t.reason}`).join('; ')}` : ''),
        r.ok ? 'ok' : 'warn',
      );
      onDone?.(r);
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="row">
      <Segmented
        value={mode}
        onChange={setMode}
        options={[
          { value: 'upsert', label: 'Upsert' },
          { value: 'refresh', label: 'Full refresh' },
        ]}
      />
      <Button className="primary" icon={ArrowRightLeft} loading={busy} onClick={run} title="Copy all tables from PG 14 to PG 17 and sync sequences">
        Run migration 14 → 17
      </Button>
    </div>
  );
}

function useRunner(fn) {
  const [state, setState] = useState({ loading: false, data: null, error: null });
  const run = async (...args) => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      setState({ loading: false, data: await fn(...args), error: null });
    } catch (e) {
      setState({ loading: false, data: null, error: e.message });
    }
  };
  return [state, run];
}

function Summary({ summary, labels = ['Tables', 'Match', 'Mismatch', 'Unavailable'] }) {
  if (!summary) return null;
  return (
    <div className="grid-4" style={{ marginBottom: 20 }}>
      <Stat label={labels[0]} value={fmt.num(summary.total)} />
      <Stat label={labels[1]} value={fmt.num(summary.match)} tone={summary.match === summary.total && summary.total ? 'ok' : ''} />
      <Stat label={labels[2]} value={fmt.num(summary.mismatch)} tone={summary.mismatch ? 'bad' : ''} />
      <Stat label={labels[3]} value={fmt.num(summary.unknown)} />
    </div>
  );
}

function RunBar({ label, loading, onRun, children, data }) {
  return (
    <div className="row wrap" style={{ marginBottom: 16 }}>
      {children}
      <Button className="primary" icon={Play} loading={loading} onClick={onRun}>{label}</Button>
      {data?.durationMs != null && <span className="small faint">Completed in {fmt.ms(data.durationMs)}{data.log && !data.log.saved ? ' · log queued (target unavailable)' : ' · logged'}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- row counts
function RowCounts() {
  const [s, run] = useRunner(api.rowCounts);
  useEffect(() => { run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const d = s.data;
  return (
    <>
      <RunBar label="Compare row counts" loading={s.loading} onRun={run} data={d} />
      {s.error && <Alert kind="bad">{s.error}</Alert>}
      {d && (
        <>
          <SideErrors errors={d.errors} />
          <Summary summary={d.summary} />
          <Card bodyClass="table-wrap">
            <table className="data">
              <thead>
                <tr><th>Table</th><th className="num">PG 14 rows</th><th className="num">PG 17 rows</th><th className="num">Difference</th><th>Status</th></tr>
              </thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.table}>
                    <td className="mono">{r.table}</td>
                    <td className="num">{fmt.num(r.source)}</td>
                    <td className="num">{fmt.num(r.target)}</td>
                    <td className="num" style={{ color: r.diff ? 'var(--bad)' : undefined }}>{r.diff == null ? '—' : r.diff > 0 ? `+${fmt.num(r.diff)}` : fmt.num(r.diff)}</td>
                    <td><StatusBadge status={r.status} /></td>
                  </tr>
                ))}
                {!d.rows.length && <tr><td colSpan={5} className="empty">No tables found.</td></tr>}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- schema diff
function SchemaDiff() {
  const [s, run] = useRunner(api.schemaDiff);
  const [selected, setSelected] = useState(null);
  const [onlyDiffs, setOnlyDiffs] = useState(false);
  useEffect(() => { run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const d = s.data;
  const tables = d?.tables || [];
  const current = tables.find((t) => t.table === selected) || tables.find((t) => t.status !== 'same') || tables[0];

  return (
    <>
      <RunBar label="Compare schemas" loading={s.loading} onRun={run} data={d}>
        <div className="diff-legend right" style={{ order: 2 }}>
          <span className="l-add">Added in PG 17</span>
          <span className="l-rem">Removed (only in PG 14)</span>
          <span className="l-chg">Changed</span>
        </div>
      </RunBar>
      {s.error && <Alert kind="bad">{s.error}</Alert>}
      {d && <SideErrors errors={d.errors} />}
      {d?.summary && (
        <div className="grid-4" style={{ marginBottom: 20 }}>
          <Stat label="Tables" value={d.summary.total} />
          <Stat label="Identical" value={d.summary.same} tone={d.summary.same === d.summary.total ? 'ok' : ''} />
          <Stat label="Changed" value={d.summary.changed} tone={d.summary.changed ? 'bad' : ''} />
          <Stat label="Only on one side" value={d.summary.added + d.summary.removed} tone={d.summary.added + d.summary.removed ? 'bad' : ''} />
        </div>
      )}
      {current && (
        <Card bodyClass="" title="Table structure" sub="Columns, constraints and indexes" actions={
          <label className="row small muted" style={{ gap: 6 }}>
            <input type="checkbox" checked={onlyDiffs} onChange={(e) => setOnlyDiffs(e.target.checked)} /> Only show differences
          </label>
        }>
          <div style={{ display: 'flex', minHeight: 300 }}>
            <div className="table-list">
              {tables.map((t) => (
                <button key={t.table} className={t.table === current.table ? 'on' : ''} onClick={() => setSelected(t.table)}>
                  <span>{t.table}</span>
                  <StatusBadge status={t.status} label={t.status === 'same' ? '=' : undefined} />
                </button>
              ))}
            </div>
            <div style={{ flex: 1, padding: 18, minWidth: 0 }}>
              <div className="row" style={{ marginBottom: 12 }}>
                <h3 className="mono" style={{ fontSize: 15 }}>{current.table}</h3>
                <StatusBadge status={current.status} />
              </div>
              <div className="diff">
                {current.sections.map((sec) => {
                  const lines = onlyDiffs ? sec.lines.filter((l) => l.op !== 'same') : sec.lines;
                  return (
                    <div key={sec.section}>
                      <div className="diff-section">{sec.section} ({sec.lines.length})</div>
                      {!lines.length && <div className="diff-line"><span className="sign" /> <span className="faint">{sec.lines.length ? 'no differences' : 'none'}</span></div>}
                      {lines.map((l) => <DiffLine key={l.name} l={l} />)}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </Card>
      )}
    </>
  );
}

function DiffLine({ l }) {
  const sign = { added: '+', removed: '−', changed: '~', same: ' ' }[l.op];
  return (
    <div className={`diff-line ${l.op}`}>
      <span className="sign">{sign}</span>
      <span>
        <strong>{l.name}</strong>{'  '}
        {l.op === 'changed' ? (
          <>
            <span style={{ textDecoration: 'line-through', opacity: 0.7 }}>{l.source}</span>
            <span className="arrow">→</span>
            {l.target}
          </>
        ) : (
          l.source ?? l.target
        )}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- checksums
function Checksums() {
  const [s, run] = useRunner(() => api.checksums());
  const d = s.data;
  return (
    <>
      <RunBar label="Run MD5 checksums" loading={s.loading} onRun={run} data={d}>
        <span className="small muted">
          Hashes every row (columns sorted by name) and combines them into one order-independent MD5 per table. This can take a while on large tables.
        </span>
      </RunBar>
      {s.error && <Alert kind="bad">{s.error}</Alert>}
      {!d && !s.loading && !s.error && <Card><div className="empty">Run the checksum to compare table contents.</div></Card>}
      {d && (
        <>
          <SideErrors errors={d.errors} />
          <Summary summary={d.summary} />
          <Card bodyClass="table-wrap">
            <table className="data">
              <thead>
                <tr><th>Table</th><th className="num">Rows (14 / 17)</th><th>PG 14 MD5</th><th>PG 17 MD5</th><th className="num">Time (14 / 17)</th><th>Status</th></tr>
              </thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.table}>
                    <td className="mono">
                      {r.table}
                      {r.columnsDiffer && <div className="small" style={{ color: 'var(--warn)' }}>column sets differ; compared {r.columnsCompared} common columns</div>}
                    </td>
                    <td className="num">{fmt.num(r.source?.rows)} / {fmt.num(r.target?.rows)}</td>
                    <td className="mono small">{r.source?.checksum ?? '—'}</td>
                    <td className="mono small" style={{ color: r.status === 'mismatch' ? 'var(--bad)' : undefined }}>{r.target?.checksum ?? '—'}</td>
                    <td className="num small">{fmt.ms(r.source?.ms)} / {fmt.ms(r.target?.ms)}</td>
                    <td><StatusBadge status={r.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- spot check
function SpotCheck() {
  const [tables, setTables] = useState([]);
  const [table, setTable] = useState('employees');
  const [n, setN] = useState(10);
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [s, run] = useRunner(api.spotCheck);
  useEffect(() => {
    api.tables().then((r) => setTables(r.tables)).catch(() => {});
  }, []);
  const d = s.data;
  const cols = d?.columns || [];

  return (
    <>
      <RunBar label="Sample & compare" loading={s.loading} onRun={() => run(table, n)} data={d}>
        <div className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <label>Table</label>
          <select className="input" style={{ width: 220 }} value={table} onChange={(e) => setTable(e.target.value)}>
            {!tables.some((t) => t.name === table) && <option>{table}</option>}
            {tables.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
          </select>
        </div>
        <div className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <label>Rows</label>
          <select className="input" style={{ width: 90 }} value={n} onChange={(e) => setN(Number(e.target.value))}>
            {[5, 10, 25, 50, 100].map((x) => <option key={x}>{x}</option>)}
          </select>
        </div>
      </RunBar>
      {s.error && <Alert kind="bad">{s.error}</Alert>}
      {!d && !s.loading && !s.error && <Card><div className="empty">Pick a table and how many random rows to compare.</div></Card>}
      {d && (
        <>
          <SideErrors errors={d.errors} />
          <Summary summary={d.summary} labels={['Rows sampled', 'Identical', 'Different / missing', 'Unavailable']} />
          <Card bodyClass="table-wrap" title={`${d.table} — ${d.rows.length} random rows`} sub={`Matched by primary key (${d.primaryKey.join(', ')}); sampled from ${SIDE_META[d.sampledFrom].short}. Differing cells highlighted.`}
            actions={<label className="row small muted" style={{ gap: 6 }}><input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} /> Only mismatches</label>}>
            <table className="data">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>DB</th>
                  {cols.map((c) => <th key={c}>{c}</th>)}
                </tr>
              </thead>
              <tbody>
                {d.rows.filter((r) => !onlyDiff || r.status !== 'match').map((r) =>
                  SIDES.map((side, i) => (
                    <tr key={r.key + side} style={i === 1 ? { borderBottom: '2px solid var(--border-strong)' } : undefined}>
                      {i === 0 && <td rowSpan={2} style={{ verticalAlign: 'middle', borderBottom: '2px solid var(--border-strong)' }}><StatusBadge status={r.status} /></td>}
                      <td style={i === 1 ? { borderBottom: '2px solid var(--border-strong)' } : undefined}><SideLabel side={side}>{SIDE_META[side].short}</SideLabel></td>
                      {cols.map((c) => {
                        const v = r[side]?.[c];
                        return (
                          <td key={c} className={`mono small ${r.diffColumns.includes(c) ? 'cell-diff' : ''}`} style={i === 1 ? { borderBottom: '2px solid var(--border-strong)' } : undefined}>
                            <div className="truncate" title={v ?? 'NULL'}>{r[side] ? (v == null ? <span className="faint">NULL</span> : v) : <span className="faint">— missing —</span>}</div>
                          </td>
                        );
                      })}
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- sequences
function Sequences() {
  const [s, run] = useRunner(api.sequences);
  useEffect(() => { run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const d = s.data;
  return (
    <>
      <RunBar label="Compare sequences" loading={s.loading} onRun={run} data={d}>
        <span className="small muted">Also checks that each target sequence is ahead of the data in its owning column, so new inserts on PG 17 won&apos;t collide.</span>
      </RunBar>
      {s.error && <Alert kind="bad">{s.error}</Alert>}
      {d && (
        <>
          <SideErrors errors={d.errors} />
          <Summary summary={d.summary} labels={['Sequences', 'In sync', 'Out of sync', 'Unavailable']} />
          <Card bodyClass="table-wrap">
            <table className="data">
              <thead>
                <tr><th>Sequence</th><th>Owned by</th><th className="num">PG 14 last value</th><th className="num">PG 14 max(col)</th><th className="num">PG 17 last value</th><th className="num">PG 17 max(col)</th><th>Status</th><th>Issues</th></tr>
              </thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.sequence}>
                    <td className="mono">{r.sequence}</td>
                    <td className="mono small">{r.ownedBy || '—'}</td>
                    <td className="num">{r.source ? r.source.last_value ?? <span className="faint">unused</span> : '—'}</td>
                    <td className="num faint">{r.source?.column_max ?? '—'}</td>
                    <td className="num">{r.target ? r.target.last_value ?? <span className="faint">unused</span> : '—'}</td>
                    <td className="num faint">{r.target?.column_max ?? '—'}</td>
                    <td><StatusBadge status={r.status} /></td>
                    <td className="small">{r.issues.join('; ') || <span className="faint">—</span>}</td>
                  </tr>
                ))}
                {!d.rows.length && <tr><td colSpan={8} className="empty">No sequences found.</td></tr>}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </>
  );
}

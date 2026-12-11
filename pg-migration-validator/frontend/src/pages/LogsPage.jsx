import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../api.js';
import { Alert, Button, Card, StatusBadge, fmt } from '../components/ui.jsx';

const TYPES = [
  'connection_test', 'employee_create', 'employee_update', 'employee_delete', 'row_count', 'schema_diff', 'checksum',
  'spot_check', 'sequence_check', 'migration_run', 'stress_bulk_insert', 'stress_concurrent', 'stress_edge_cases',
  'stress_benchmark', 'reset_test_data',
];

export default function LogsPage() {
  const [type, setType] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(null);

  const load = async (t = type) => {
    setLoading(true);
    try {
      setData(await api.logs({ limit: 200, type: t || undefined }));
    } catch (e) {
      setData({ ok: false, error: e.message, pending: [] });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = [...(data?.pending || []), ...(data?.ok ? data.data : [])];

  return (
    <>
      <div className="page-head">
        <div>
          <h2>Test Logs</h2>
          <p>Every form submission and test result, stored in <code>migration_test_logs</code> on the PostgreSQL 17 target.</p>
        </div>
        <div className="row">
          <select className="input" style={{ width: 210 }} value={type} onChange={(e) => { setType(e.target.value); load(e.target.value); }}>
            <option value="">All test types</option>
            {TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
          <Button icon={RefreshCw} loading={loading} onClick={() => load()}>Refresh</Button>
        </div>
      </div>
      {data && !data.ok && (
        <div style={{ marginBottom: 16 }}>
          <Alert kind="warn">Target (PG 17) unavailable: {data.error}. Showing entries queued in memory; they will be written when the target is reachable.</Alert>
        </div>
      )}
      <Card bodyClass="table-wrap">
        <table className="data">
          <thead>
            <tr><th>Time</th><th>Test type</th><th>Result</th><th>Summary</th><th className="num">Duration</th><th>Run by</th></tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const key = r.log_id ?? `p${i}`;
              return [
                <tr key={key} onClick={() => setOpen(open === key ? null : key)} style={{ cursor: 'pointer' }}>
                  <td className="small" style={{ whiteSpace: 'nowrap' }}>{fmt.date(r.logged_at)}{r.unsaved && <div><span className="badge warn">queued</span></div>}</td>
                  <td className="mono small">{r.test_type}</td>
                  <td><StatusBadge status={r.result} /></td>
                  <td>{r.summary}</td>
                  <td className="num small">{fmt.ms(r.duration_ms)}</td>
                  <td className="small">{r.run_by}</td>
                </tr>,
                open === key && (
                  <tr key={key + '-d'}>
                    <td colSpan={6} style={{ background: 'var(--surface-2)' }}>
                      <pre className="mono" style={{ margin: 0, maxHeight: 360, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                        {JSON.stringify(r.details, null, 2)}
                      </pre>
                    </td>
                  </tr>
                ),
              ];
            })}
            {!rows.length && <tr><td colSpan={6} className="empty">{loading ? 'Loading…' : 'No log entries yet.'}</td></tr>}
          </tbody>
        </table>
      </Card>
    </>
  );
}

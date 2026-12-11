import { useEffect, useState } from 'react';
import { Database, Plug, Save } from 'lucide-react';
import { api, SIDES, SIDE_META } from '../api.js';
import { useConnections } from '../components/ConnectionContext.jsx';
import { Alert, Button, Card, StatusDot, useToast, fmt } from '../components/ui.jsx';

const FIELDS = [
  { key: 'host', label: 'Host', span: 2 },
  { key: 'port', label: 'Port', type: 'number' },
  { key: 'database', label: 'Database name' },
  { key: 'schema', label: 'Schema' },
  { key: 'user', label: 'Username' },
  { key: 'password', label: 'Password', type: 'password', span: 2 },
];

export default function ConnectionsPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    api.connections().then(setData).catch((e) => setError(e.message));
  }, []);

  return (
    <>
      <div className="page-head">
        <div>
          <h2>Connection Setup</h2>
          <p>
            Configure the PostgreSQL 14 source and PostgreSQL 17 target. Settings are saved on the API server and kept
            across sessions. The tool creates its test tables (<code>employees</code>, <code>edge_case_samples</code>,
            and <code>migration_test_logs</code> on the target) in the chosen schema on first use.
          </p>
        </div>
      </div>
      {error && <Alert kind="bad">{error}</Alert>}
      {data && (
        <div className="grid-2">
          {SIDES.map((side) => (
            <ConnectionPanel key={side} side={side} initial={data[side]} />
          ))}
        </div>
      )}
    </>
  );
}

function ConnectionPanel({ side, initial }) {
  const meta = SIDE_META[side];
  const { setSide, status: liveStatus } = useConnections();
  const toast = useToast();
  const [form, setForm] = useState({ ...initial.config, password: '' });
  const [dirty, setDirty] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [testedState, setTestedState] = useState(initial.status.state);

  // Reflect background status changes (top-bar polling) when the form hasn't been edited.
  const state = testing ? 'testing' : dirty ? testedState : liveStatus[side]?.state || testedState;

  const set = (k, v) => {
    setForm((f) => ({ ...f, [k]: v }));
    setDirty(true);
    setTestedState('untested');
    setResult(null);
  };

  const payload = () => ({ ...form, port: Number(form.port), password: form.password || undefined });

  const test = async () => {
    setTesting(true);
    try {
      // When edited, test the unsaved values; otherwise test the saved config.
      const r = await api.testConnection(side, dirty ? payload() : undefined);
      setResult(r);
      setTestedState(r.ok ? 'connected' : 'failed');
      if (!dirty) setSide(side, r.status);
    } catch (e) {
      setResult({ ok: false, error: e.message });
      setTestedState('failed');
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const r = await api.saveConnection(side, payload());
      setForm({ ...r.config, password: '' });
      setDirty(false);
      setResult(r.test);
      setTestedState(r.test.ok ? 'connected' : 'failed');
      setSide(side, r.status);
      toast(`${meta.short} connection saved${r.test.ok ? ' and connected' : ' (connection test failed)'}`, r.test.ok ? 'ok' : 'warn');
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setSaving(false);
    }
  };

  const stateText = { connected: 'Connected', failed: 'Connection failed', untested: 'Not tested', testing: 'Testing…' }[state];

  return (
    <Card
      className={meta.cls}
      icon={Database}
      title={meta.label}
      sub={side === 'source' ? 'Migrating from (default port 5432)' : 'Migrating to (default port 5433)'}
      actions={
        <span className="row small" style={{ gap: 8 }}>
          <StatusDot state={state} /> <span className="muted">{stateText}</span>
        </span>
      }
    >
      <form
        className="form-grid"
        style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        {FIELDS.map((f) => (
          <div key={f.key} className={`field ${f.span === 2 ? 'span-2' : ''}`}>
            <label htmlFor={`${side}-${f.key}`}>{f.label}</label>
            <input
              id={`${side}-${f.key}`}
              className="input"
              type={f.type || 'text'}
              value={form[f.key] ?? ''}
              autoComplete={f.key === 'password' ? 'new-password' : 'off'}
              placeholder={f.key === 'password' && initial.config.hasPassword ? '•••••••• (saved, leave blank to keep)' : ''}
              onChange={(e) => set(f.key, e.target.value)}
            />
          </div>
        ))}
        <div className="span-4 row" style={{ marginTop: 4 }}>
          <Button type="button" icon={Plug} loading={testing} onClick={test}>
            Test Connection
          </Button>
          <Button type="submit" className="primary" icon={Save} loading={saving}>
            Save
          </Button>
          {dirty && <span className="small faint">Unsaved changes</span>}
        </div>
      </form>

      {result && (
        <div style={{ marginTop: 16 }}>
          {result.ok ? (
            <Alert kind="ok">
              <strong>Connected</strong> in {fmt.ms(result.latencyMs)} — PostgreSQL {result.version} · database{' '}
              <code>{result.database}</code> as <code>{result.user}</code>
              {!result.schema_exists && (
                <div className="small" style={{ marginTop: 4 }}>
                  Schema <code>{form.schema}</code> doesn&apos;t exist yet; it will be created on first use.
                </div>
              )}
              {side === 'source' && result.version_num >= 150000 && <Warn>Expected PostgreSQL 14 on the source.</Warn>}
              {side === 'target' && result.version_num < 170000 && <Warn>Expected PostgreSQL 17 on the target.</Warn>}
            </Alert>
          ) : (
            <Alert kind="bad">
              <strong>Connection failed:</strong> {result.error}
              {result.code && <span className="faint"> ({result.code})</span>}
            </Alert>
          )}
        </div>
      )}
    </Card>
  );
}

const Warn = ({ children }) => (
  <div className="small" style={{ marginTop: 4, color: 'var(--warn)' }}>
    ⚠ {children}
  </div>
);

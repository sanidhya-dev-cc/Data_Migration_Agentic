import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Cable, Users, ShieldCheck, Gauge, ScrollText, ArrowRightLeft, RefreshCw } from 'lucide-react';
import { api } from './api.js';
import { ConnectionProvider, useConnections } from './components/ConnectionContext.jsx';
import { StatusDot, ToastProvider, Alert } from './components/ui.jsx';
import ConnectionsPage from './pages/ConnectionsPage.jsx';
import EmployeesPage from './pages/EmployeesPage.jsx';
import ValidationPage from './pages/ValidationPage.jsx';
import StressTestPage from './pages/StressTestPage.jsx';
import LogsPage from './pages/LogsPage.jsx';

const NAV = [
  { to: '/connections', label: 'Connections', icon: Cable, step: '1', title: 'Connection Setup' },
  { to: '/employees', label: 'Migration Test Form', icon: Users, step: '2', title: 'Migration Test Form' },
  { to: '/validation', label: 'Validation', icon: ShieldCheck, step: '3', title: 'Data Comparison & Validation' },
  { to: '/stress', label: 'Stress Test', icon: Gauge, step: '4', title: 'Migration Stress Test' },
];

export default function App() {
  return (
    <ToastProvider>
      <ConnectionProvider>
        <div className="shell">
          <Sidebar />
          <div className="main">
            <TopBar />
            <ApiDownBanner />
            <main className="content">
              <Routes>
                <Route path="/" element={<Navigate to="/connections" replace />} />
                <Route path="/connections" element={<ConnectionsPage />} />
                <Route path="/employees" element={<EmployeesPage />} />
                <Route path="/validation" element={<ValidationPage />} />
                <Route path="/stress" element={<StressTestPage />} />
                <Route path="/logs" element={<LogsPage />} />
                <Route path="*" element={<Navigate to="/connections" replace />} />
              </Routes>
            </main>
          </div>
        </div>
      </ConnectionProvider>
    </ToastProvider>
  );
}

function Sidebar() {
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">
          <ArrowRightLeft size={16} />
        </div>
        <div className="brand-text">
          PG Migration Validator
          <small>PostgreSQL 14 → 17</small>
        </div>
      </div>
      <nav className="nav">
        <div className="nav-section">Workflow</div>
        {NAV.map(({ to, label, icon: Icon, step }) => (
          <NavLink key={to} to={to} title={label}>
            <Icon size={18} />
            <span>{label}</span>
            <em className="step">{step}</em>
          </NavLink>
        ))}
        <div className="nav-section">Audit</div>
        <NavLink to="/logs" title="Test Logs">
          <ScrollText size={18} />
          <span>Test Logs</span>
        </NavLink>
      </nav>
      <div className="sidebar-foot">Results are logged to migration_test_logs on the target.</div>
    </aside>
  );
}

function TopBar() {
  const { status, refresh } = useConnections();
  const [user, setUser] = useState('');
  const [spinning, setSpinning] = useState(false);
  const { pathname } = useLocation();
  const title = [...NAV, { to: '/logs', title: 'Test Logs' }].find((n) => pathname.startsWith(n.to))?.title;

  useEffect(() => {
    api.me().then((r) => setUser(r.username)).catch(() => setUser(''));
  }, []);

  const doRefresh = async () => {
    setSpinning(true);
    await refresh();
    setSpinning(false);
  };

  return (
    <header className="topbar">
      <h1>{title}</h1>
      <div className="spacer" />
      <ConnPill side="source" label="PG 14" status={status.source} />
      <ConnPill side="target" label="PG 17" status={status.target} />
      <button className="icon-btn" onClick={doRefresh} title="Re-check connections" aria-label="Re-check connections">
        <RefreshCw size={16} className={spinning ? 'spin' : ''} style={spinning ? { animation: 'spin .8s linear infinite' } : undefined} />
      </button>
      <div className="user-chip" title="Current user">
        <div className="avatar">{(user || '?').slice(0, 2).toUpperCase()}</div>
        <span>{user || '—'}</span>
      </div>
    </header>
  );
}

function ConnPill({ label, status }) {
  const text = { connected: 'Connected', failed: 'Unavailable', untested: 'Untested' }[status?.state] || 'Untested';
  const tip = status?.state === 'failed' ? status.error : status?.version ? `PostgreSQL ${status.version}` : text;
  return (
    <NavLink to="/connections" className="conn-pill" title={tip}>
      <StatusDot state={status?.state} />
      <strong>{label}</strong>
      <span className="label">{text}</span>
    </NavLink>
  );
}

function ApiDownBanner() {
  const { apiDown } = useConnections();
  if (!apiDown) return null;
  return (
    <div style={{ padding: '14px 28px 0' }}>
      <Alert kind="bad">
        The API server is not reachable. Start it with <code>npm run dev</code> in <code>backend/</code> (port 4000).
      </Alert>
    </div>
  );
}

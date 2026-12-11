import { createContext, useCallback, useContext, useState } from 'react';
import { CheckCircle2, XCircle, AlertTriangle, HelpCircle, Info } from 'lucide-react';
import { SIDE_META } from '../api.js';

export function StatusDot({ state, title }) {
  return <span className={`dot ${state || 'untested'}`} title={title || state} aria-label={state} />;
}

export function Spinner() {
  return <span className="spinner" aria-hidden />;
}

export function Button({ loading, children, icon: Icon, className = '', ...props }) {
  return (
    <button className={`btn ${className}`} disabled={loading || props.disabled} {...props}>
      {loading ? <Spinner /> : Icon ? <Icon size={15} /> : null}
      {children}
    </button>
  );
}

export function Card({ title, sub, actions, children, className = '', bodyClass = 'card-body', icon: Icon }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <header className="card-head">
          {Icon && <Icon size={17} className="muted" />}
          <div>
            <h3>{title}</h3>
            {sub && <div className="sub">{sub}</div>}
          </div>
          {actions && <div className="actions">{actions}</div>}
        </header>
      )}
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

const STATUS_BADGE = {
  match: ['ok', 'Match', CheckCircle2],
  same: ['ok', 'Identical', CheckCircle2],
  PASS: ['ok', 'Pass', CheckCircle2],
  pass: ['ok', 'Pass', CheckCircle2],
  mismatch: ['bad', 'Mismatch', XCircle],
  FAIL: ['bad', 'Fail', XCircle],
  fail: ['bad', 'Fail', XCircle],
  changed: ['warn', 'Changed', AlertTriangle],
  behind: ['bad', 'Behind data', XCircle],
  added: ['ok', 'Only in target', Info],
  removed: ['bad', 'Only in source', XCircle],
  missing_target: ['bad', 'Missing in target', XCircle],
  missing_source: ['warn', 'Missing in source', AlertTriangle],
  unknown: ['muted', 'Unavailable', HelpCircle],
  ERROR: ['bad', 'Error', XCircle],
  PARTIAL: ['warn', 'Partial', AlertTriangle],
  INFO: ['muted', 'Info', Info],
};

export function StatusBadge({ status, label }) {
  const [cls, text, Icon] = STATUS_BADGE[status] || ['muted', status, Info];
  return (
    <span className={`badge ${cls}`}>
      <Icon size={12} /> {label || text}
    </span>
  );
}

export function SideBadge({ side }) {
  const m = SIDE_META[side];
  return <span className={`badge ${m.cls}`}>{m.short}</span>;
}

export function SideLabel({ side, children }) {
  const m = SIDE_META[side];
  return (
    <span className={`side-label ${m.cls}`}>
      <span className="swatch" />
      {children || m.label}
    </span>
  );
}

export function Alert({ kind = 'info', children }) {
  const Icon = { bad: XCircle, warn: AlertTriangle, ok: CheckCircle2, info: Info }[kind];
  return (
    <div className={`alert ${kind}`}>
      <Icon size={16} style={{ flexShrink: 0, marginTop: 1 }} />
      <div>{children}</div>
    </div>
  );
}

/** Shows which database(s) could not be reached for a result payload. */
export function SideErrors({ errors }) {
  const entries = Object.entries(errors || {}).filter(([, v]) => v);
  if (!entries.length) return null;
  return (
    <div className="stack" style={{ gap: 8, marginBottom: 16 }}>
      {entries.map(([side, msg]) => (
        <Alert key={side} kind="warn">
          <strong>{SIDE_META[side]?.label || side} unavailable:</strong> {msg}. Results below only reflect the reachable database.
        </Alert>
      ))}
    </div>
  );
}

export function Stat({ label, value, tone }) {
  return (
    <div className="card stat">
      <div className="label">{label}</div>
      <div className={`value ${tone || ''}`}>{value}</div>
    </div>
  );
}

export function Toggle({ checked, onChange, label }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="track" />
      <span>{label}</span>
    </label>
  );
}

export function Segmented({ value, options, onChange }) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map((o) => (
        <button key={o.value} type="button" className={value === o.value ? 'on' : ''} disabled={o.disabled} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const fmt = {
  num: (n) => (n == null ? '—' : Number(n).toLocaleString()),
  ms: (n) => (n == null ? '—' : `${Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 })} ms`),
  date: (iso) => (iso ? new Date(iso).toLocaleString() : '—'),
  money: (n) => (n == null ? '—' : Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })),
};

// ---------------------------------------------------------------- toasts
const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const push = useCallback((message, kind = 'ok') => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t, { id, message, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'bad' ? 7000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.message}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

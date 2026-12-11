import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pencil, Trash2, Plus, RefreshCw, Search, X, Save, CheckCircle2, AlertTriangle, MinusCircle } from 'lucide-react';
import { api, SIDES, SIDE_META } from '../api.js';
import { useConnections } from '../components/ConnectionContext.jsx';
import { Alert, Button, Card, SideBadge, SideLabel, Segmented, Toggle, fmt, useToast } from '../components/ui.jsx';

const DEPARTMENTS = ['Engineering', 'Sales', 'HR', 'Finance', 'Operations'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const COMPARE = ['full_name', 'email', 'department', 'hire_date', 'salary', 'is_active', 'notes'];
const EMPTY = { full_name: '', email: '', department: 'Engineering', hire_date: new Date().toISOString().slice(0, 10), salary: '', is_active: true, notes: '' };
const PAGE = 200;

function validate(f) {
  const e = {};
  if (!f.full_name.trim()) e.full_name = 'Full name is required';
  else if (f.full_name.length > 150) e.full_name = 'Max 150 characters';
  if (!EMAIL_RE.test(f.email.trim())) e.email = 'Enter a valid email address';
  if (!DEPARTMENTS.includes(f.department)) e.department = 'Choose a department';
  if (!f.hire_date) e.hire_date = 'Hire date is required';
  if (f.salary === '' || !Number.isFinite(Number(f.salary))) e.salary = 'Salary must be a number';
  else if (Number(f.salary) < 0) e.salary = 'Salary cannot be negative';
  else if (Number(f.salary) >= 1e10) e.salary = 'Too large';
  if (f.notes && f.notes.length > 5000) e.notes = 'Max 5000 characters';
  return e;
}

export default function EmployeesPage() {
  const toast = useToast();
  const { refresh: refreshStatus } = useConnections();
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [editing, setEditing] = useState(null); // { id, side }
  const [writeTo, setWriteTo] = useState('both');
  const [saving, setSaving] = useState(false);
  const [lastResult, setLastResult] = useState(null);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(null);

  const load = useCallback(async (q = search) => {
    setLoading(true);
    try {
      setData(await api.employees({ side: 'both', limit: PAGE, search: q || undefined }));
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setLoading(false);
    }
  }, [search, toast]);

  useEffect(() => {
    load('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (k, v) => {
    setForm((f) => ({ ...f, [k]: v }));
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }));
  };

  const reset = () => {
    setForm(EMPTY);
    setErrors({});
    setEditing(null);
    setWriteTo('both');
  };

  const submit = async (ev) => {
    ev.preventDefault();
    const e = validate(form);
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    try {
      const payload = { ...form, salary: Number(form.salary) };
      const r = editing ? await api.updateEmployee(editing.id, payload, writeTo) : await api.createEmployee(payload, writeTo);
      if (r.fields) setErrors(r.fields);
      setLastResult({ action: editing ? 'update' : 'insert', id: editing?.id ?? r.source?.data?.employee_id ?? r.target?.data?.employee_id, result: r });
      const sides = SIDES.filter((s) => r[s]);
      const okSides = sides.filter((s) => r[s].ok);
      if (okSides.length === sides.length) {
        toast(`${editing ? 'Updated' : 'Inserted'} in ${okSides.map((s) => SIDE_META[s].short).join(' + ')}`, 'ok');
        reset();
      } else if (okSides.length) {
        toast(`Saved to ${okSides.map((s) => SIDE_META[s].short).join(', ')} only — see details`, 'warn');
      } else {
        toast('Write failed on all databases', 'bad');
      }
      load();
      if (sides.some((s) => r[s]?.unavailable)) refreshStatus();
    } catch (err) {
      if (err.fields) setErrors(err.fields);
      toast(err.message, 'bad');
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (row) => {
    setEditing({ id: row.employee_id, side: row._db });
    setWriteTo(row._db);
    setForm({
      full_name: row.full_name,
      email: row.email,
      department: row.department,
      hire_date: row.hire_date,
      salary: row.salary,
      is_active: row.is_active,
      notes: row.notes ?? '',
    });
    setErrors({});
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const doDelete = async (row, side) => {
    setConfirmDelete(null);
    try {
      const r = await api.deleteEmployee(row.employee_id, side);
      const failed = SIDES.filter((s) => r[s] && !r[s].ok);
      if (failed.length) toast(failed.map((s) => `${SIDE_META[s].short}: ${r[s].error}`).join(' · '), 'warn');
      else toast(`Deleted employee ${row.employee_id} from ${side === 'both' ? 'PG 14 + PG 17' : SIDE_META[side].short}`, 'ok');
      if (editing?.id === row.employee_id) reset();
      load();
    } catch (e) {
      toast(e.message, 'bad');
    }
  };

  // Cross-side comparison for each loaded row.
  const sync = useMemo(() => {
    if (!data) return {};
    const maps = {};
    for (const s of SIDES) maps[s] = new Map((data[s]?.data?.rows || []).map((r) => [r.employee_id, r]));
    const complete = (s) => data[s]?.ok && data[s].data.total <= PAGE;
    const out = {};
    for (const s of SIDES) {
      const other = s === 'source' ? 'target' : 'source';
      for (const [id, row] of maps[s]) {
        const twin = maps[other].get(id);
        let state;
        if (!data[other]?.ok) state = 'unknown';
        else if (!twin) state = complete(other) ? 'missing' : 'unknown';
        else state = COMPARE.every((k) => String(row[k] ?? '') === String(twin[k] ?? '')) ? 'same' : 'diff';
        out[`${s}:${id}`] = state;
      }
    }
    return out;
  }, [data]);

  const writeOptions = editing
    ? [
        { value: editing.side, label: `${SIDE_META[editing.side].short} only` },
        { value: 'both', label: 'Both databases' },
      ]
    : [
        { value: 'both', label: 'Both (PG 14 + PG 17)' },
        { value: 'source', label: 'PG 14 only' },
        { value: 'target', label: 'PG 17 only' },
      ];

  return (
    <>
      <div className="page-head">
        <div>
          <h2>Migration Test Form — Employee Directory</h2>
          <p>
            Every save writes to the PostgreSQL 14 source and the PostgreSQL 17 target at the same time, using the same
            employee ID, so you can check that the data lands the same way on both sides.
          </p>
        </div>
      </div>

      <div className="stack">
        <Card
          title={editing ? `Edit employee #${editing.id}` : 'New employee'}
          sub={editing ? `Loaded from ${SIDE_META[editing.side].label}` : 'Inserted into both databases simultaneously'}
          actions={
            <>
              <span className="small muted">Write to</span>
              <Segmented value={writeTo} onChange={setWriteTo} options={writeOptions} />
            </>
          }
        >
          <form className="form-grid" onSubmit={submit} noValidate>
            <Field label="Employee ID" hint="Auto-generated by PG 14 and reused on PG 17">
              <input className="input mono" readOnly value={editing ? editing.id : 'Auto'} />
            </Field>
            <Field label="Full name" error={errors.full_name} span>
              <input className={`input ${errors.full_name ? 'invalid' : ''}`} value={form.full_name} maxLength={150} onChange={(e) => set('full_name', e.target.value)} placeholder="Jane Doe" />
            </Field>
            <Field label="Email" error={errors.email}>
              <input className={`input ${errors.email ? 'invalid' : ''}`} type="email" value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="jane.doe@company.com" />
            </Field>
            <Field label="Department" error={errors.department}>
              <select className="input" value={form.department} onChange={(e) => set('department', e.target.value)}>
                {DEPARTMENTS.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </Field>
            <Field label="Hire date" error={errors.hire_date}>
              <input className={`input ${errors.hire_date ? 'invalid' : ''}`} type="date" value={form.hire_date} onChange={(e) => set('hire_date', e.target.value)} />
            </Field>
            <Field label="Salary" error={errors.salary}>
              <input className={`input ${errors.salary ? 'invalid' : ''}`} type="number" min="0" step="0.01" value={form.salary} onChange={(e) => set('salary', e.target.value)} placeholder="85000.00" />
            </Field>
            <Field label="Status">
              <Toggle checked={form.is_active} onChange={(v) => set('is_active', v)} label={form.is_active ? 'Active' : 'Inactive'} />
            </Field>
            <Field label="Notes" error={errors.notes} full>
              <textarea className="input" value={form.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Optional. Try unicode or emoji to test encoding 🚀" />
            </Field>
            <div className="span-4 row">
              <Button type="submit" className="primary" icon={editing ? Save : Plus} loading={saving}>
                {editing ? 'Save changes' : writeTo === 'both' ? 'Insert into both databases' : `Insert into ${SIDE_META[writeTo].short}`}
              </Button>
              {(editing || form !== EMPTY) && (
                <Button type="button" icon={X} onClick={reset}>
                  {editing ? 'Cancel edit' : 'Clear'}
                </Button>
              )}
            </div>
          </form>
          {lastResult && <WriteResult r={lastResult} />}
        </Card>

        <div className="row wrap">
          <div className="row" style={{ position: 'relative', flex: '0 1 360px' }}>
            <Search size={15} className="faint" style={{ position: 'absolute', left: 11 }} />
            <input
              className="input"
              style={{ paddingLeft: 32 }}
              placeholder="Search name, email, department or ID"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && load(search)}
            />
          </div>
          <Button icon={Search} onClick={() => load(search)}>Search</Button>
          <Button icon={RefreshCw} loading={loading} onClick={() => load(search)}>Refresh</Button>
          <div className="right row small muted" style={{ gap: 14 }}>
            <span className="row" style={{ gap: 5 }}><CheckCircle2 size={14} color="var(--ok)" /> identical on both</span>
            <span className="row" style={{ gap: 5 }}><AlertTriangle size={14} color="var(--warn)" /> values differ</span>
            <span className="row" style={{ gap: 5 }}><MinusCircle size={14} color="var(--bad)" /> missing on other side</span>
          </div>
        </div>

        <div className="split">
          {SIDES.map((side) => (
            <SideTable key={side} side={side} res={data?.[side]} sync={sync} editing={editing} onEdit={startEdit} onDelete={(row) => setConfirmDelete(row)} />
          ))}
        </div>
      </div>

      {confirmDelete && <DeleteDialog row={confirmDelete} onCancel={() => setConfirmDelete(null)} onConfirm={doDelete} />}
    </>
  );
}

function Field({ label, error, hint, children, span, full }) {
  return (
    <div className={`field ${span ? 'span-2' : ''} ${full ? 'span-4' : ''}`}>
      <label>{label}</label>
      {children}
      {error ? <span className="err">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}

function WriteResult({ r }) {
  return (
    <div className="row wrap" style={{ marginTop: 16, gap: 10 }}>
      <span className="small muted">Last {r.action}{r.id ? ` (#${r.id})` : ''}:</span>
      {SIDES.filter((s) => r.result[s]).map((s) => (
        <span key={s} className={`badge ${r.result[s].ok ? 'ok' : 'bad'}`} title={r.result[s].error || ''}>
          {SIDE_META[s].short}: {r.result[s].ok ? `ok · ${r.result[s].ms} ms` : r.result[s].error}
        </span>
      ))}
      {r.result.log && !r.result.log.saved && <span className="badge warn">log queued (target unavailable)</span>}
    </div>
  );
}

function SyncIcon({ state }) {
  if (state === 'same') return <CheckCircle2 size={15} color="var(--ok)" aria-label="identical" />;
  if (state === 'diff') return <AlertTriangle size={15} color="var(--warn)" aria-label="values differ" />;
  if (state === 'missing') return <MinusCircle size={15} color="var(--bad)" aria-label="missing on other side" />;
  return <span className="faint">–</span>;
}

function SideTable({ side, res, sync, editing, onEdit, onDelete }) {
  const meta = SIDE_META[side];
  const rows = res?.data?.rows || [];
  return (
    <Card
      className={meta.cls}
      bodyClass=""
      title={<SideLabel side={side} />}
      sub={res?.ok ? `${fmt.num(res.data.total)} rows${res.data.total > rows.length ? ` · showing latest ${rows.length}` : ''} · ${res.ms} ms` : null}
    >
      {!res ? (
        <div className="empty">Loading…</div>
      ) : !res.ok ? (
        <div style={{ padding: 16 }}>
          <Alert kind="bad">
            <strong>{meta.label} unavailable.</strong> {res.error}
          </Alert>
        </div>
      ) : !rows.length ? (
        <div className="empty">No employees yet. Add one above.</div>
      ) : (
        <div className="table-wrap" style={{ maxHeight: 560 }}>
          <table className="data">
            <thead>
              <tr>
                <th title="Matches the other database?">Sync</th>
                <th className="num">ID</th>
                <th>Name / Email</th>
                <th>Dept</th>
                <th>Hired</th>
                <th className="num">Salary</th>
                <th>Active</th>
                <th>Read from</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.employee_id} className={editing?.id === r.employee_id && editing.side === side ? 'selected' : ''}>
                  <td><SyncIcon state={sync[`${side}:${r.employee_id}`]} /></td>
                  <td className="num mono">{r.employee_id}</td>
                  <td>
                    <div className="truncate" title={r.full_name}>{r.full_name}</div>
                    <div className="truncate small faint" title={r.email}>{r.email}</div>
                  </td>
                  <td>{r.department}</td>
                  <td className="mono">{r.hire_date}</td>
                  <td className="num">{fmt.money(r.salary)}</td>
                  <td>{r.is_active ? <span className="badge ok">Yes</span> : <span className="badge muted">No</span>}</td>
                  <td><SideBadge side={r._db} /></td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button className="icon-btn" title={`Edit in ${meta.short}`} onClick={() => onEdit(r)}><Pencil size={15} /></button>
                    <button className="icon-btn danger" title="Delete" onClick={() => onDelete(r)}><Trash2 size={15} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function DeleteDialog({ row, onCancel, onConfirm }) {
  const own = SIDE_META[row._db].short;
  return (
    <div className="modal-back" onClick={onCancel}>
      <div className="card modal" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="card-head">
          <Trash2 size={17} color="var(--bad)" />
          <h3>Delete employee #{row.employee_id}?</h3>
        </div>
        <div className="card-body stack" style={{ gap: 14 }}>
          <div>
            <strong>{row.full_name}</strong> <span className="muted">· {row.email}</span>
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            Delete from this database only to simulate drift between source and target, or from both to keep them in sync.
          </p>
          <div className="row wrap">
            <Button className="danger" onClick={() => onConfirm(row, row._db)}>Delete from {own} only</Button>
            <Button className="danger" onClick={() => onConfirm(row, 'both')}>Delete from both</Button>
            <Button className="right" onClick={onCancel}>Cancel</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

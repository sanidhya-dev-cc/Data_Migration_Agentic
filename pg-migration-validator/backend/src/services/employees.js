// Employee CRUD that can target the source, the target, or both databases.
import { onSide, SIDES } from '../db/connections.js';
import { DEPARTMENTS } from '../db/bootstrap.js';
import { qi, httpError } from '../util/sql.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const FIELDS = ['full_name', 'email', 'department', 'hire_date', 'salary', 'is_active', 'notes'];

export function parseSides(value) {
  if (!value || value === 'both') return [...SIDES];
  const list = String(value).split(',').map((s) => s.trim());
  for (const s of list) if (!SIDES.includes(s)) throw httpError(400, `Invalid side "${s}" (source, target or both)`);
  return [...new Set(list)];
}

/** Validate and normalize a payload. partial=true for PATCH-like updates. */
export function validateEmployee(input, { partial = false } = {}) {
  const errors = {};
  const out = {};
  const has = (k) => input[k] !== undefined;

  if (!partial || has('full_name')) {
    const v = String(input.full_name ?? '').trim();
    if (!v) errors.full_name = 'Full name is required';
    else if (v.length > 150) errors.full_name = 'Max 150 characters';
    out.full_name = v;
  }
  if (!partial || has('email')) {
    const v = String(input.email ?? '').trim();
    if (!EMAIL_RE.test(v)) errors.email = 'Enter a valid email address';
    else if (v.length > 255) errors.email = 'Max 255 characters';
    out.email = v;
  }
  if (!partial || has('department')) {
    if (!DEPARTMENTS.includes(input.department)) errors.department = `Choose one of: ${DEPARTMENTS.join(', ')}`;
    out.department = input.department;
  }
  if (!partial || has('hire_date')) {
    const v = String(input.hire_date ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) errors.hire_date = 'Use a valid date (YYYY-MM-DD)';
    out.hire_date = v;
  }
  if (!partial || has('salary')) {
    const raw = input.salary;
    const n = Number(raw);
    if (raw === '' || raw == null || !Number.isFinite(n)) errors.salary = 'Salary must be a number';
    else if (n < 0) errors.salary = 'Salary cannot be negative';
    else if (n >= 1e10) errors.salary = 'Salary must be below 10,000,000,000';
    out.salary = Number.isFinite(n) ? n.toFixed(2) : raw;
  }
  if (!partial || has('is_active')) {
    out.is_active = input.is_active === true || input.is_active === 'true' || input.is_active === 1;
  }
  if (!partial || has('notes')) {
    const v = input.notes == null ? null : String(input.notes);
    if (v && v.length > 5000) errors.notes = 'Max 5000 characters';
    out.notes = v === '' ? null : v;
  }
  if (Object.keys(errors).length) throw httpError(422, 'Validation failed', { fields: errors });
  if (partial && !Object.keys(out).length) throw httpError(400, 'No fields to update');
  return out;
}

const table = (cfg) => `${qi(cfg.schema)}.employees`;

export async function listEmployees({ sides, limit = 200, offset = 0, search }) {
  const lim = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const off = Math.max(Number(offset) || 0, 0);
  const results = {};
  await Promise.all(
    SIDES.map(async (side) => {
      if (!sides.includes(side)) return;
      results[side] = await onSide(side, async (pool, cfg) => {
        const params = [];
        let where = '';
        if (search) {
          params.push(`%${search}%`);
          where = `WHERE full_name ILIKE $1 OR email ILIKE $1 OR department ILIKE $1 OR employee_id::text = $${params.push(search)}`;
        }
        const countQ = pool.query(`SELECT count(*)::int AS n FROM ${table(cfg)} ${where}`, params);
        const rowsQ = pool.query(
          `SELECT * FROM ${table(cfg)} ${where} ORDER BY employee_id DESC LIMIT ${lim} OFFSET ${off}`,
          params,
        );
        const [c, r] = await Promise.all([countQ, rowsQ]);
        return { total: c.rows[0].n, rows: r.rows.map((row) => ({ ...row, _db: side })) };
      });
    }),
  );
  return results;
}

/**
 * Insert into the requested sides. When writing to both, the source generates the
 * id and the target receives the same id explicitly (then its sequence is advanced),
 * so the two copies are directly comparable.
 */
export async function createEmployee(input, sides) {
  const data = validateEmployee(input);
  const now = new Date().toISOString();
  const row = { ...data, created_at: now, updated_at: now };
  const result = {};
  let id = input.employee_id ? String(input.employee_id) : null;
  if (id && !/^[1-9]\d{0,17}$/.test(id)) throw httpError(422, 'Validation failed', { fields: { employee_id: 'Must be a positive integer' } });

  if (sides.includes('source')) {
    result.source = await onSide('source', (pool, cfg) => insertRow(pool, cfg, row, id));
    if (result.source.ok) id = result.source.data.employee_id;
  }
  if (sides.includes('target')) {
    result.target = await onSide('target', (pool, cfg) => insertRow(pool, cfg, row, id));
  }
  return result;
}

async function insertRow(pool, cfg, row, id) {
  const cols = [...FIELDS, 'created_at', 'updated_at'];
  const values = cols.map((c) => row[c]);
  if (!id) {
    const { rows } = await pool.query(
      `INSERT INTO ${table(cfg)} (${cols.join(', ')})
       VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
      values,
    );
    return rows[0];
  }
  // Explicit id: insert and advance the sequence past it atomically. The advisory
  // lock serializes concurrent writers so setval can never move the sequence back.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${cfg.schema}.employees.seq`]);
    const { rows } = await client.query(
      `INSERT INTO ${table(cfg)} (employee_id, ${cols.join(', ')})
       VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING *`,
      [id, ...values],
    );
    await client.query(
      `SELECT setval(pg_get_serial_sequence($1, 'employee_id'),
                     GREATEST((SELECT max(employee_id) FROM ${table(cfg)}), 1))`,
      [`${qi(cfg.schema)}.employees`],
    );
    await client.query('COMMIT');
    return rows[0];
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (e.code === '23505') e.message = `Employee ID ${id} already exists in this database`;
    throw e;
  } finally {
    client.release();
  }
}

export async function updateEmployee(id, input, sides) {
  const data = validateEmployee(input, { partial: true });
  data.updated_at = new Date().toISOString();
  const cols = Object.keys(data);
  const result = {};
  await Promise.all(
    sides.map(async (side) => {
      result[side] = await onSide(side, async (pool, cfg) => {
        const { rows } = await pool.query(
          `UPDATE ${table(cfg)} SET ${cols.map((c, i) => `${qi(c)} = $${i + 2}`).join(', ')}
            WHERE employee_id = $1 RETURNING *`,
          [id, ...cols.map((c) => data[c])],
        );
        if (!rows.length) throw httpError(404, `Employee ${id} not found`);
        return rows[0];
      });
    }),
  );
  return result;
}

export async function deleteEmployee(id, sides) {
  const result = {};
  await Promise.all(
    sides.map(async (side) => {
      result[side] = await onSide(side, async (pool, cfg) => {
        const { rowCount } = await pool.query(`DELETE FROM ${table(cfg)} WHERE employee_id = $1`, [id]);
        if (!rowCount) throw httpError(404, `Employee ${id} not found`);
        return { deleted: id };
      });
    }),
  );
  return result;
}

export async function getEmployee(id, sides) {
  const result = {};
  await Promise.all(
    sides.map(async (side) => {
      result[side] = await onSide(side, async (pool, cfg) => {
        const { rows } = await pool.query(`SELECT * FROM ${table(cfg)} WHERE employee_id = $1`, [id]);
        return rows[0] ? { ...rows[0], _db: side } : null;
      });
    }),
  );
  return result;
}

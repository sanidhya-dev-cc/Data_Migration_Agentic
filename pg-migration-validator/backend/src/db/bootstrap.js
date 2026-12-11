import { qi } from '../util/sql.js';

export const DEPARTMENTS = ['Engineering', 'Sales', 'HR', 'Finance', 'Operations'];
export const LOG_TABLE = 'migration_test_logs';
// Tables owned by the tool itself that only exist on one side; excluded from comparisons.
export const SYSTEM_TABLES = [LOG_TABLE];

/**
 * Create the tool's tables if they don't exist. Runs once per pool.
 * Both sides get employees + edge_case_samples; the target also gets the log table.
 */
export async function bootstrap(side, pool, cfg) {
  const s = qi(cfg.schema);
  const deptList = DEPARTMENTS.map((d) => `'${d}'`).join(', ');
  const statements = [
    `CREATE SCHEMA IF NOT EXISTS ${s}`,
    `CREATE TABLE IF NOT EXISTS ${s}.employees (
       employee_id  BIGSERIAL PRIMARY KEY,
       full_name    VARCHAR(150) NOT NULL,
       email        VARCHAR(255) NOT NULL,
       department   VARCHAR(30)  NOT NULL CONSTRAINT employees_department_check CHECK (department IN (${deptList})),
       hire_date    DATE NOT NULL,
       salary       NUMERIC(12,2) NOT NULL CONSTRAINT employees_salary_check CHECK (salary >= 0),
       is_active    BOOLEAN NOT NULL DEFAULT TRUE,
       notes        TEXT,
       created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
       updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
     )`,
    `CREATE INDEX IF NOT EXISTS idx_employees_department ON ${s}.employees (department)`,
    `CREATE INDEX IF NOT EXISTS idx_employees_email ON ${s}.employees (email)`,
    `CREATE TABLE IF NOT EXISTS ${s}.edge_case_samples (
       id           BIGSERIAL PRIMARY KEY,
       batch_id     VARCHAR(40)  NOT NULL,
       case_name    VARCHAR(100) NOT NULL,
       text_val     TEXT,
       varchar_val  VARCHAR(255),
       int_val      INTEGER,
       bigint_val   BIGINT,
       numeric_val  NUMERIC,
       double_val   DOUBLE PRECISION,
       date_val     DATE,
       ts_val       TIMESTAMPTZ,
       bool_val     BOOLEAN,
       json_val     JSONB,
       bytes_val    BYTEA
     )`,
    `CREATE INDEX IF NOT EXISTS idx_edge_case_batch ON ${s}.edge_case_samples (batch_id)`,
  ];
  if (side === 'target') {
    statements.push(
      `CREATE TABLE IF NOT EXISTS ${s}.${qi(LOG_TABLE)} (
         log_id       BIGSERIAL PRIMARY KEY,
         logged_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
         test_type    VARCHAR(60) NOT NULL,
         result       VARCHAR(10) NOT NULL,
         summary      TEXT,
         details      JSONB,
         duration_ms  INTEGER,
         run_by       VARCHAR(100)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_mtl_logged_at ON ${s}.${qi(LOG_TABLE)} (logged_at DESC)`,
    );
  }
  const client = await pool.connect();
  try {
    // Serialize concurrent bootstraps (e.g. several API servers) on the same DB.
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('pg-migration-validator-bootstrap'))`);
    for (const sql of statements) await client.query(sql);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

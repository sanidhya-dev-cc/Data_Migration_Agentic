# PG Migration Validator

A full-stack test harness for **PostgreSQL 14 → PostgreSQL 17** migrations. It writes test data to both
databases, migrates it, and checks that the result is identical: row counts, schema, checksums, sampled rows,
and sequences. It also runs stress tests: bulk loads, concurrent writes, data-type edge cases, and read benchmarks.

- **Frontend:** React 18 + Vite, react-router, recharts, lucide icons (`frontend/`)
- **Backend:** Node.js + Express + node-postgres (`backend/`)
- **Databases:** PG 14 source on `5432`, PG 17 target on `5433`

## Quick start

```bash
# 1. Databases (or point the app at existing servers)
docker compose up -d

# 2. Install
npm run install:all

# 3. Run (two terminals)
npm run dev:api    # http://localhost:4000
npm run dev:web    # http://localhost:5173  (proxies /api to :4000)
```

Production: `npm run build && npm start`. Express then serves the built UI and the API on port 4000.

Defaults come from `backend/.env` (copy `.env.example`). Connections saved in the UI go to
`backend/config/connections.json`, which is **git-ignored because it contains passwords**.

On first contact with each database, the app creates its own tables in the configured schema:

| Table | Where | Purpose |
|---|---|---|
| `employees` | both | Employee Directory test form |
| `edge_case_samples` | both | Data-type edge-case test rows |
| `migration_test_logs` | target (PG 17) | Every form submission and test result (timestamp, test type, result, details) |

## Screens

1. **Connections**: host/port/db/schema/user/password for each side, *Test Connection* with live status
   (green = connected, red = failed, gray = untested), and persisted settings.
2. **Migration Test Form**: Employee Directory CRUD. A create writes to PG 14 first; PG 14 generates the ID and
   the same ID is written to PG 17. The split view shows both sides, with a sync icon per row (identical /
   values differ / missing on other side). You can edit or delete on one side (to simulate drift) or on both.
3. **Validation**: row counts, schema diff (columns, constraints, indexes; green added / red removed /
   yellow changed), MD5 checksums, random-row spot check side by side, and sequence check (including
   "target sequence is behind its column's max", which would cause duplicate-key errors after cutover).
4. **Stress Test**: bulk insert of 100/1k/10k rows → migrate → validate; 10/25/50 concurrent dual-writes;
   edge cases (NULLs, max-length, emoji/unicode, int/bigint/numeric extremes, NaN/±Infinity, 0001-01-01,
   9999-12-31, BC and infinite dates, bytea, JSONB); `SELECT *` benchmark chart; reset test data.
5. **Test Logs**: browse `migration_test_logs`.

The **Run migration 14 → 17** button (Validation and Stress Test pages) is a built-in logical copy. It reads
each table from a consistent snapshot on the source, upserts it into the same table on the target (or does a
full refresh), then syncs sequences. To test your *real* migration process (pg_upgrade, pg_dump/restore,
logical replication), run that process instead and use the Validation screen to check the result.

## API

| Method | Path | |
|---|---|---|
| GET | `/api/connections` · `/api/connections/status` · `/api/connections/:side` | config (password masked) and status |
| PUT | `/api/connections/:side` | save config (blank password keeps the stored one) and test it |
| POST | `/api/connections/:side/test` | test the saved config, or unsaved values in the body |
| GET/POST | `/api/employees?side=both\|source\|target` | list / create |
| GET/PUT/DELETE | `/api/employees/:id?side=…` | read / update / delete |
| GET | `/api/validate/tables` · `row-counts` · `schema-diff` · `checksums[?table=]` · `spot-check?table=&n=` · `sequences` | validation |
| POST | `/api/migration/run` `{ mode: "upsert"\|"refresh", tables?: [] }` | source → target copy |
| POST | `/api/stress-test/bulk-insert` `{count, migrate}` · `concurrent` `{writers}` · `edge-cases` `{migrate}` · `benchmark` `{iterations}` · `reset` `{side}` | stress tests |
| GET | `/api/logs?limit=&type=` | test log |
| GET | `/api/me` | current user (`APP_USER` or the OS user) |

### When one database is down

Each database has its own connection pool. Endpoints that touch both return a separate result for each side
(`{ source: { ok, data | error }, target: {…} }`), so the other side still works, and the UI shows which
database is unavailable. If PG 17 is down, log entries are queued in memory and written once it's back.

### Notes

- Sessions use `TimeZone=UTC`, `DateStyle=ISO` and `bytea_output=hex` on both servers, so text output (used by
  checksums and comparisons) is the same on both sides.
- Checksums hash `ROW(columns sorted by name)::text` per row and combine the hashes in sorted order. The result
  doesn't depend on physical row order or column order. A full checksum scans each table, so it's slow on very
  large tables.
- Spot checks need a primary key to match rows across the two databases.
- Dual-writes are not distributed transactions. If PG 14 succeeds and PG 17 fails, the result shows that, and
  it is logged as `PARTIAL`.

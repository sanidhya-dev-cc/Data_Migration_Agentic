// Thin fetch wrapper around the REST API.
export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
    this.fields = body?.fields;
  }
}

async function request(method, url, body) {
  let res;
  try {
    res = await fetch(`/api${url}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new ApiError('Cannot reach the API server. Is the backend running on port 4000?', 0);
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok && res.status !== 502) throw new ApiError(data?.error || `Request failed (${res.status})`, res.status, data);
  return data;
}

const qs = (params) => {
  const p = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return p.length ? `?${new URLSearchParams(p)}` : '';
};

export const api = {
  me: () => request('GET', '/me'),
  meta: () => request('GET', '/meta'),

  connections: () => request('GET', '/connections'),
  connectionStatus: () => request('GET', '/connections/status'),
  saveConnection: (side, cfg) => request('PUT', `/connections/${side}`, cfg),
  testConnection: (side, cfg) => request('POST', `/connections/${side}/test`, cfg),

  employees: (params = {}) => request('GET', `/employees${qs(params)}`),
  createEmployee: (data, side = 'both') => request('POST', `/employees${qs({ side })}`, data),
  updateEmployee: (id, data, side) => request('PUT', `/employees/${id}${qs({ side })}`, data),
  deleteEmployee: (id, side) => request('DELETE', `/employees/${id}${qs({ side })}`),

  tables: () => request('GET', '/validate/tables'),
  rowCounts: () => request('GET', '/validate/row-counts'),
  schemaDiff: () => request('GET', '/validate/schema-diff'),
  checksums: (table) => request('GET', `/validate/checksums${qs({ table })}`),
  spotCheck: (table, n) => request('GET', `/validate/spot-check${qs({ table, n })}`),
  sequences: () => request('GET', '/validate/sequences'),

  runMigration: (body) => request('POST', '/migration/run', body),

  bulkInsert: (count, migrate) => request('POST', '/stress-test/bulk-insert', { count, migrate }),
  concurrent: (writers) => request('POST', '/stress-test/concurrent', { writers }),
  edgeCases: (migrate) => request('POST', '/stress-test/edge-cases', { migrate }),
  benchmark: (iterations) => request('POST', '/stress-test/benchmark', { iterations }),
  resetData: (side) => request('POST', '/stress-test/reset', { side }),

  logs: (params = {}) => request('GET', `/logs${qs(params)}`),
};

export const SIDES = ['source', 'target'];
export const SIDE_META = {
  source: { short: 'PG 14', label: 'Source · PostgreSQL 14', cls: 'src' },
  target: { short: 'PG 17', label: 'Target · PostgreSQL 17', cls: 'tgt' },
};

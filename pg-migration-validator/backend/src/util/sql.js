// Small SQL helpers. Identifiers coming from users are always checked against
// the catalog before use, and quoted here as a second line of defence.

export function qi(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 63) {
    throw httpError(400, `Invalid identifier: ${name}`);
  }
  return '"' + name.replace(/"/g, '""') + '"';
}

export function qualified(schema, table) {
  return `${qi(schema)}.${qi(table)}`;
}

export function httpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

// Remove "schema." qualifiers so definitions from two databases that use
// different schema names can be compared textually.
export function stripSchema(text, schema) {
  if (!text) return text;
  const esc = schema.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text
    .replace(new RegExp(`"${esc}"\\.`, 'g'), '')
    .replace(new RegExp(`\\b${esc}\\.`, 'g'), '');
}

export function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export const round2 = (n) => Math.round(n * 100) / 100;

/** Human-readable message for any error, including Node's AggregateError (IPv4+IPv6 ECONNREFUSED). */
export function errorMessage(e) {
  if (!e) return 'Unknown error';
  if (e.message) return e.message;
  if (Array.isArray(e.errors) && e.errors.length) {
    const first = e.errors[0];
    const addrs = e.errors.map((x) => (x.address ? `${x.address}:${x.port}` : null)).filter(Boolean);
    return `${first.code || 'Error'}: connection failed${addrs.length ? ` (${[...new Set(addrs)].join(', ')})` : ''}`;
  }
  return e.code ? `${e.code}: connection failed` : String(e);
}

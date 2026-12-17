'use strict';
// Dashboard Anästhesie: zero-dependency Node server with built-in SQLite.
// Auth is handled upstream (oauth2-proxy / SSO). Every request must carry the user header;
// all data is scoped per user. DEV_USER fills in a user for local development only.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const BACKUP_KEEP = Number(process.env.BACKUP_KEEP || 30);
const DEV_USER = process.env.DEV_USER || null;
const PUBLIC_DIR = path.join(__dirname, 'public');

// key -> label in CSV export order (matches the original app's export)
const CATEGORIES = [
  ['itn', 'ITN'], ['lm', 'LM'], ['video', 'Video'], ['sono', 'Sono'], ['fiber', 'Fiber'],
  ['pda', 'PDA'], ['spa', 'SPA'], ['nfb', 'NFB'], ['axb', 'AXB'], ['isb', 'ISB'], ['dib', 'DIB'],
  ['sonstige', 'Sonstige'], ['pwb', 'PWB'], ['zvk', 'ZVK'], ['art', 'ART'], ['broncho', 'Broncho'],
  ['pleura', 'Pleura'], ['sectio_itn', 'Sectio ITN'], ['sectio_reg', 'Sectio Reg'],
  ['pda_geburt', 'PDA Geburt'], ['kind', 'Kind'], ['abdomen', 'Abdomen'], ['asa3', 'ASA 3'],
  ['kopf', 'Kopf'], ['kopf_hals', 'Kopf/Hals'], ['thorax', 'Thorax'], ['ambulant', 'Ambulant'],
  ['intensiv', 'Intensiv'], ['niv', 'niv'],
];
const KEYS = new Set(CATEGORIES.map(c => c[0]));
const BY_LABEL = new Map(CATEGORIES.map(([k, l]) => [l.toLowerCase(), k]));

fs.mkdirSync(BACKUP_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'counts.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS counts (
    user TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0 CHECK (n >= 0),
    PRIMARY KEY (user, key)
  );
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY, ts TEXT NOT NULL, user TEXT NOT NULL, key TEXT NOT NULL,
    delta INTEGER, n INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'tap'
  );
  CREATE INDEX IF NOT EXISTS events_user_ts ON events (user, ts);
`);

const getAll = db.prepare('SELECT key, n FROM counts WHERE user = ?');
const ensureRow = db.prepare('INSERT OR IGNORE INTO counts (user, key, n) VALUES (?, ?, 0)');
const bump = db.prepare('UPDATE counts SET n = MAX(0, n + ?) WHERE user = ? AND key = ? RETURNING n');
const setCount = db.prepare(`
  INSERT INTO counts (user, key, n) VALUES (?, ?, ?)
  ON CONFLICT (user, key) DO UPDATE SET n = excluded.n`);
const logEvent = db.prepare('INSERT INTO events (ts, user, key, delta, n, kind) VALUES (?, ?, ?, ?, ?, ?)');

function counts(user) {
  const o = {};
  for (const [k] of CATEGORIES) o[k] = 0;
  for (const r of getAll.all(user)) if (KEYS.has(r.key)) o[r.key] = r.n;
  return o;
}

// Parse the old app's CSV export (",Anzahl" header, "Label,Number" rows). Also accepts ";".
function parseCsv(text) {
  const values = {}; const unknown = [];
  for (const raw of text.replace(/^\ufeff/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [label, val] = line.split(/[;,]/).map(x => (x || '').trim().replace(/^"|"$/g, ''));
    if (!label || !/^\d+$/.test(val || '')) continue; // header or empty rows
    const key = BY_LABEL.get(label.toLowerCase());
    if (key) values[key] = Number(val); else unknown.push(label);
  }
  return { values, unknown };
}

const importTx = (user, values) => {
  db.exec('BEGIN');
  try {
    const ts = new Date().toISOString();
    for (const [k] of CATEGORIES) {
      const n = values[k] || 0;
      setCount.run(user, k, n);
      logEvent.run(ts, user, k, null, n, 'import');
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
};

// Daily snapshot via VACUUM INTO, keep the last BACKUP_KEEP files.
function backup() {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const file = path.join(BACKUP_DIR, `counts-${day}.db`);
    if (!fs.existsSync(file)) {
      db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
      console.log(`backup written: ${file}`);
    }
    const files = fs.readdirSync(BACKUP_DIR).filter(f => /^counts-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - BACKUP_KEEP))) fs.unlinkSync(path.join(BACKUP_DIR, f));
  } catch (e) {
    console.error('backup failed', e);
  }
}
backup();
setInterval(backup, 60 * 60 * 1000).unref();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function userOf(req) {
  const u = req.headers['x-forwarded-email'] || req.headers['x-auth-request-email'] || req.headers['x-forwarded-user'] || DEV_USER;
  return u ? String(u).trim().toLowerCase() : null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1e5) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (p === '/healthz') return send(res, 200, { ok: true });
  const user = userOf(req);
  if (!user) return send(res, 401, { error: 'unauthenticated: request did not pass the SSO proxy' });

  try {
    if (p === '/api/counts' && req.method === 'GET') return send(res, 200, { counts: counts(user), user });

    const m = p.match(/^\/api\/counts\/([a-z0-9_]+)$/);
    if (m && req.method === 'POST') {
      const key = m[1];
      if (!KEYS.has(key)) return send(res, 404, { error: 'unknown category' });
      const { d } = JSON.parse((await readBody(req)) || '{}');
      if (d !== 1 && d !== -1) return send(res, 400, { error: 'd must be 1 or -1' });
      ensureRow.run(user, key);
      const { n } = bump.get(d, user, key);
      logEvent.run(new Date().toISOString(), user, key, d, n, 'tap');
      return send(res, 200, { key, n });
    }

    if (p === '/api/import' && req.method === 'POST') {
      const { values, unknown } = parseCsv(await readBody(req));
      if (Object.keys(values).length === 0) return send(res, 400, { error: 'Keine passenden Zeilen gefunden. Erwartet wird der CSV-Export der alten App.' });
      importTx(user, values);
      return send(res, 200, { imported: Object.keys(values).length, unknown, counts: counts(user) });
    }

    if (p === '/api/export.csv' && req.method === 'GET') {
      const c = counts(user);
      const csv = ',Anzahl\n' + CATEGORIES.map(([k, l]) => `${l},${c[k] || 0}`).join('\n') + '\n';
      const day = new Date().toISOString().slice(0, 10);
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="Zahlen Anaesthesie ${day}.csv"`, 'Cache-Control': 'no-store' });
      return res.end('\ufeff' + csv);
    }

    if (req.method === 'GET') {
      const rel = p === '/' ? 'index.html' : p.slice(1);
      const file = path.join(PUBLIC_DIR, path.normalize(rel));
      if (file.startsWith(PUBLIC_DIR) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
      }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'internal' });
  }
});

server.listen(PORT, () => console.log(`listening on :${PORT}, data in ${DATA_DIR}`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); db.close(); process.exit(0); });

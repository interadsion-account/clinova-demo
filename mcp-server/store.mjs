// Content store on SQLite (built into Node 22, no native modules).
// Two copies of the content: "staging" (what the client edits) and "live" (what the public sees).
// Keys: slot:<id>  col:<collection>  post:<slug>
// Every edit is a row in `changes`, every publish is a row in `publishes` with what live looked like before.
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

const J = (v) => (v === undefined ? null : JSON.stringify(v));
const P = (s) => (s == null ? null : JSON.parse(s));

export class Store {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS kv (env TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (env, key));
      CREATE TABLE IF NOT EXISTS changes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, key TEXT NOT NULL,
        before TEXT, after TEXT, summary TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', publish_id INTEGER);
      CREATE TABLE IF NOT EXISTS publishes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, summary TEXT NOT NULL,
        live_before TEXT NOT NULL, rolled_back INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS trash (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL,
        label TEXT NOT NULL, data TEXT NOT NULL, restored_at TEXT);
      CREATE TABLE IF NOT EXISTS access (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, role TEXT NOT NULL, hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL, revoked_at TEXT, last_used_at TEXT);
      CREATE TABLE IF NOT EXISTS requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, request TEXT NOT NULL, page TEXT, status TEXT NOT NULL DEFAULT 'open');
    `);
  }
  now() { return new Date().toISOString(); }
  tx(fn) { this.db.exec('BEGIN'); try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; } }

  isEmpty() { return !this.db.prepare('SELECT 1 FROM kv LIMIT 1').get(); }
  seed(doc) {
    this.tx(() => {
      for (const env of ['staging', 'live']) for (const [k, v] of Object.entries(flatten(doc))) this.put(env, k, v);
    });
  }
  // Adds keys that new templates introduced, without touching client content
  addMissing(doc) {
    let n = 0;
    this.tx(() => {
      for (const env of ['staging', 'live']) for (const [k, v] of Object.entries(flatten(doc))) {
        if (k.startsWith('post:')) continue;
        if (!this.db.prepare('SELECT 1 FROM kv WHERE env=? AND key=?').get(env, k)) { this.put(env, k, v); n++; }
      }
    });
    return n;
  }

  put(env, key, value) {
    if (value === null || value === undefined) this.db.prepare('DELETE FROM kv WHERE env=? AND key=?').run(env, key);
    else this.db.prepare('INSERT INTO kv(env,key,value) VALUES(?,?,?) ON CONFLICT(env,key) DO UPDATE SET value=excluded.value').run(env, key, J(value));
  }
  get(env, key) { return P(this.db.prepare('SELECT value FROM kv WHERE env=? AND key=?').get(env, key)?.value); }
  rows(env) { return this.db.prepare('SELECT key, value FROM kv WHERE env=?').all(env); }
  doc(env) { return unflatten(this.rows(env)); }

  // One client edit on staging
  set(key, value, actor, summary) {
    return this.tx(() => {
      const before = this.get('staging', key);
      if (J(before) === J(value)) return null;
      this.put('staging', key, value);
      const r = this.db.prepare('INSERT INTO changes(at,actor,key,before,after,summary) VALUES(?,?,?,?,?,?)').run(this.now(), actor, key, J(before), J(value), summary);
      return Number(r.lastInsertRowid);
    });
  }

  // Keys where staging and live differ
  diff() {
    const s = new Map(this.rows('staging').map(r => [r.key, r.value]));
    const l = new Map(this.rows('live').map(r => [r.key, r.value]));
    const out = [];
    for (const k of new Set([...s.keys(), ...l.keys()])) if (s.get(k) !== l.get(k)) out.push({ key: k, live: P(l.get(k)), staging: P(s.get(k)) });
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }
  drafts() { return this.db.prepare("SELECT * FROM changes WHERE status='draft' ORDER BY id").all(); }
  // A short fingerprint of the pending changes. Publishing needs the fingerprint the client reviewed.
  reviewId() {
    const d = this.diff();
    return d.length ? crypto.createHash('sha256').update(JSON.stringify(d)).digest('hex').slice(0, 12) : null;
  }

  publish(actor, summary) {
    return this.tx(() => {
      const d = this.diff();
      if (!d.length) return null;
      const before = Object.fromEntries(d.map(x => [x.key, x.live ?? null]));
      const r = this.db.prepare('INSERT INTO publishes(at,actor,summary,live_before) VALUES(?,?,?,?)').run(this.now(), actor, summary, J(before));
      const id = Number(r.lastInsertRowid);
      for (const x of d) this.put('live', x.key, x.staging ?? null);
      this.db.prepare("UPDATE changes SET status='published', publish_id=? WHERE status='draft'").run(id);
      return { id, keys: d.length };
    });
  }
  discard(actor) {
    return this.tx(() => {
      const d = this.diff();
      if (d.length) this.toTrash(actor, 'discarded-drafts', `${d.length} unpublished change(s)`, { values: d.map(x => ({ key: x.key, staging: x.staging ?? null, live: x.live ?? null })) });
      for (const x of d) this.put('staging', x.key, x.live ?? null);
      this.db.prepare("UPDATE changes SET status='discarded' WHERE status='draft'").run();
      return d.length;
    });
  }
  // Undo one change on staging. Refuses if the same content was changed again afterwards.
  undo(id, actor) {
    return this.tx(() => {
      const c = this.db.prepare('SELECT * FROM changes WHERE id=?').get(id);
      if (!c) return { error: 'No change with that number.' };
      if (c.status === 'undone') return { error: 'That change was already undone.' };
      const later = this.db.prepare("SELECT id FROM changes WHERE key=? AND id>? AND status!='undone' ORDER BY id").all(c.key, id);
      if (later.length) return { error: `The same content was changed again later (change ${later.map(x => '#' + x.id).join(', ')}). Undo those first, newest first.` };
      this.put('staging', c.key, P(c.before));
      if (c.status === 'draft') this.db.prepare("UPDATE changes SET status='undone' WHERE id=?").run(id);
      const r = this.db.prepare('INSERT INTO changes(at,actor,key,before,after,summary) VALUES(?,?,?,?,?,?)').run(this.now(), actor, c.key, c.after, c.before, `Undo #${id}: ${c.summary}`);
      if (c.status === 'draft') this.db.prepare("UPDATE changes SET status='undone' WHERE id=?").run(Number(r.lastInsertRowid));
      return { ok: true, wasPublished: c.status === 'published', change: c };
    });
  }
  // Put live back to how it was before the latest publish. Staging follows, so nothing is re-published by accident.
  rollback(actor) {
    return this.tx(() => {
      const p = this.db.prepare('SELECT * FROM publishes WHERE rolled_back=0 ORDER BY id DESC LIMIT 1').get();
      if (!p) return null;
      if (this.diff().length) return { error: 'There are unpublished changes on staging. Publish or discard them first.' };
      for (const [k, v] of Object.entries(P(p.live_before))) { this.put('live', k, v); this.put('staging', k, v); }
      this.db.prepare('UPDATE publishes SET rolled_back=1 WHERE id=?').run(p.id);
      this.db.prepare('INSERT INTO changes(at,actor,key,before,after,summary,status) VALUES(?,?,?,?,?,?,?)').run(this.now(), actor, '(site)', null, null, `Rolled back publish #${p.id}`, 'published');
      return p;
    });
  }
  // Deleted things are kept so the client can bring them back later
  toTrash(actor, kind, label, data) {
    return Number(this.db.prepare('INSERT INTO trash(at,actor,kind,label,data) VALUES(?,?,?,?,?)').run(this.now(), actor, kind, label, J(data)).lastInsertRowid);
  }
  trash(limit = 30) { return this.db.prepare('SELECT * FROM trash ORDER BY id DESC LIMIT ?').all(limit).map(r => ({ ...r, data: P(r.data) })); }
  trashItem(id) { const r = this.db.prepare('SELECT * FROM trash WHERE id=?').get(id); return r ? { ...r, data: P(r.data) } : null; }
  markRestored(id) { this.db.prepare('UPDATE trash SET restored_at=? WHERE id=?').run(this.now(), id); }
  addRequest(actor, request, page) { return Number(this.db.prepare('INSERT INTO requests(at,actor,request,page) VALUES(?,?,?,?)').run(this.now(), actor, request, page || null).lastInsertRowid); }
  requests(limit = 20) { return this.db.prepare('SELECT * FROM requests ORDER BY id DESC LIMIT ?').all(limit); }
  // Access links: only a hash of each token is stored
  addAccess(name, role, hash) { return Number(this.db.prepare('INSERT INTO access(name,role,hash,created_at) VALUES(?,?,?,?)').run(name, role, hash, this.now()).lastInsertRowid); }
  accessList() { return this.db.prepare('SELECT id,name,role,created_at,revoked_at,last_used_at FROM access ORDER BY id DESC').all(); }
  accessByHash(hash) { return this.db.prepare('SELECT * FROM access WHERE hash=? AND revoked_at IS NULL').get(hash) || null; }
  touchAccess(id) { this.db.prepare('UPDATE access SET last_used_at=? WHERE id=?').run(this.now(), id); }
  revokeAccess(id) { this.db.prepare('UPDATE access SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(this.now(), id); }
  log(limit = 20, key) {
    return key
      ? this.db.prepare('SELECT * FROM changes WHERE key LIKE ? ORDER BY id DESC LIMIT ?').all(key + '%', limit)
      : this.db.prepare('SELECT * FROM changes ORDER BY id DESC LIMIT ?').all(limit);
  }
  publishes(limit = 10) { return this.db.prepare('SELECT id, at, actor, summary, rolled_back FROM publishes ORDER BY id DESC LIMIT ?').all(limit); }
  setting(k, v) {
    if (v === undefined) return this.db.prepare('SELECT v FROM settings WHERE k=?').get(k)?.v ?? null;
    if (v === null) this.db.prepare('DELETE FROM settings WHERE k=?').run(k);
    else this.db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v));
  }
}

export function flatten(doc) {
  const o = {};
  for (const [k, v] of Object.entries(doc.slots || {})) o['slot:' + k] = v;
  for (const [k, v] of Object.entries(doc.collections || {})) o['col:' + k] = v;
  for (const [k, v] of Object.entries(doc.posts || {})) o['post:' + k] = v;
  for (const [k, v] of Object.entries(doc.pages || {})) o['page:' + k] = v;
  for (const [k, v] of Object.entries(doc.site || {})) o['site:' + k] = v;
  return o;
}
export function unflatten(rows) {
  const doc = { slots: {}, collections: {}, posts: {}, pages: {}, site: {} };
  for (const { key, value } of rows) {
    const i = key.indexOf(':');
    const ns = key.slice(0, i), k = key.slice(i + 1), v = JSON.parse(value);
    if (ns === 'slot') doc.slots[k] = v; else if (ns === 'col') doc.collections[k] = v; else if (ns === 'post') doc.posts[k] = v; else if (ns === 'page') doc.pages[k] = v; else if (ns === 'site') doc.site[k] = v;
  }
  return doc;
}

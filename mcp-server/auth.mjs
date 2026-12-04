// Sign in with a username and password instead of a secret link.
// Claude (claude.ai, Claude Desktop, Claude Code) connects to https://<domain>/mcp and is sent to our
// login page the first time. This is standard OAuth 2.1 with PKCE and dynamic client registration,
// using the helpers in the MCP SDK. Only hashes of passwords, codes and tokens are stored.
import crypto from 'node:crypto';
import { esc } from './engine.mjs';
import { InvalidGrantError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const rnd = (n = 32) => crypto.randomBytes(n).toString('base64url');
const now = () => Date.now();
const ACCESS_TTL = 60 * 60 * 1000;            // 1 hour
const REFRESH_TTL = 30 * 24 * 60 * 60 * 1000; // 30 days
const CODE_TTL = 5 * 60 * 1000;

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync(String(pw), salt, 32).toString('hex');
}
export function checkPassword(pw, stored) {
  const [, salt, hash] = String(stored || '').split('$');
  if (!salt || !hash) return false;
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 32);
  return crypto.timingSafeEqual(got, Buffer.from(hash, 'hex'));
}

export class Auth {
  constructor(db, cfg) {
    this.db = db; this.cfg = cfg;
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
        role TEXT NOT NULL, pass TEXT NOT NULL, created_at TEXT NOT NULL, disabled_at TEXT, last_login_at TEXT);
      CREATE TABLE IF NOT EXISTS oauth_clients (client_id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS oauth_codes (hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, user_id INTEGER NOT NULL,
        challenge TEXT NOT NULL, redirect_uri TEXT NOT NULL, scopes TEXT, resource TEXT, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS oauth_tokens (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, client_id TEXT NOT NULL, user_id INTEGER NOT NULL,
        scopes TEXT, resource TEXT, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
    `);
    this.failures = new Map(); // username or ip -> [timestamps]
  }

  // ---------- users ----------
  addUser({ username, name, role, password }) {
    const r = this.db.prepare('INSERT INTO users(username,name,role,pass,created_at) VALUES(?,?,?,?,?)').run(username.trim(), name.trim(), role, hashPassword(password), new Date().toISOString());
    return Number(r.lastInsertRowid);
  }
  users() { return this.db.prepare('SELECT id,username,name,role,created_at,disabled_at,last_login_at FROM users ORDER BY id').all(); }
  user(id) { return this.db.prepare('SELECT * FROM users WHERE id=?').get(id); }
  setPassword(id, password) { this.db.prepare('UPDATE users SET pass=? WHERE id=?').run(hashPassword(password), id); this.signOut(id); }
  disable(id, off = true) { this.db.prepare('UPDATE users SET disabled_at=? WHERE id=?').run(off ? new Date().toISOString() : null, id); if (off) this.signOut(id); }
  setRole(id, role) { this.db.prepare('UPDATE users SET role=? WHERE id=?').run(role, id); }
  removeUser(id) { this.signOut(id); this.db.prepare('DELETE FROM oauth_codes WHERE user_id=?').run(id); this.db.prepare('DELETE FROM users WHERE id=?').run(id); }
  signOut(id) { this.db.prepare('UPDATE oauth_tokens SET revoked=1 WHERE user_id=?').run(id); }

  tooMany(key) {
    const list = (this.failures.get(key) || []).filter(t => now() - t < 15 * 60 * 1000);
    this.failures.set(key, list);
    return list.length >= 8;
  }
  fail(key) { this.failures.set(key, [...(this.failures.get(key) || []), now()]); }
  login(username, password, ip) {
    const u = String(username || '').trim().toLowerCase();
    if (this.tooMany('u:' + u) || this.tooMany('ip:' + ip)) return { error: 'Too many attempts. Please wait 15 minutes and try again.' };
    const row = this.db.prepare('SELECT * FROM users WHERE username=?').get(u);
    if (!row || row.disabled_at || !checkPassword(password, row.pass)) { this.fail('u:' + u); this.fail('ip:' + ip); return { error: 'Wrong username or password.' }; }
    this.failures.delete('u:' + u);
    this.db.prepare('UPDATE users SET last_login_at=? WHERE id=?').run(new Date().toISOString(), row.id);
    return { user: row };
  }

  // ---------- OAuth provider for the MCP SDK ----------
  provider(renderLogin) {
    const self = this, db = this.db;
    const issue = (client_id, user_id, scopes, resource) => {
      const access = rnd(), refresh = rnd();
      const ins = db.prepare('INSERT INTO oauth_tokens(hash,kind,client_id,user_id,scopes,resource,expires) VALUES(?,?,?,?,?,?,?)');
      ins.run(sha(access), 'access', client_id, user_id, scopes || '', resource || '', now() + ACCESS_TTL);
      ins.run(sha(refresh), 'refresh', client_id, user_id, scopes || '', resource || '', now() + REFRESH_TTL);
      return { access_token: access, token_type: 'bearer', expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: scopes || undefined };
    };
    return {
      clientsStore: {
        getClient(id) { const r = db.prepare('SELECT data FROM oauth_clients WHERE client_id=?').get(id); return r ? JSON.parse(r.data) : undefined; },
        registerClient(c) {
          const full = { ...c, client_id: 'c_' + rnd(16), client_id_issued_at: Math.floor(now() / 1000) };
          db.prepare('INSERT INTO oauth_clients(client_id,data,created_at) VALUES(?,?,?)').run(full.client_id, JSON.stringify(full), now());
          return full;
        }
      },
      async authorize(client, params, res) {
        res.set('Cache-Control', 'no-store').send(renderLogin({ client, params }));
      },
      async challengeForAuthorizationCode(client, code) {
        const r = db.prepare('SELECT * FROM oauth_codes WHERE hash=? AND client_id=?').get(sha(code), client.client_id);
        if (!r || r.expires < now()) throw new InvalidGrantError('Invalid or expired authorization code');
        return r.challenge;
      },
      async exchangeAuthorizationCode(client, code, _verifier, redirectUri) {
        const r = db.prepare('SELECT * FROM oauth_codes WHERE hash=? AND client_id=?').get(sha(code), client.client_id);
        db.prepare('DELETE FROM oauth_codes WHERE hash=?').run(sha(code)); // one use only
        if (!r || r.expires < now()) throw new InvalidGrantError('Invalid or expired authorization code');
        if (redirectUri && redirectUri !== r.redirect_uri) throw new InvalidGrantError('redirect_uri does not match');
        const u = self.user(r.user_id); if (!u || u.disabled_at) throw new InvalidGrantError('This user is disabled');
        return issue(client.client_id, r.user_id, r.scopes, r.resource);
      },
      async exchangeRefreshToken(client, refreshToken) {
        const r = db.prepare("SELECT * FROM oauth_tokens WHERE hash=? AND kind='refresh' AND client_id=?").get(sha(refreshToken), client.client_id);
        if (!r || r.revoked || r.expires < now()) throw new InvalidGrantError('Invalid refresh token');
        const u = self.user(r.user_id); if (!u || u.disabled_at) throw new InvalidGrantError('This user is disabled');
        db.prepare('UPDATE oauth_tokens SET revoked=1 WHERE hash=?').run(r.hash); // rotate
        return issue(client.client_id, r.user_id, r.scopes, r.resource);
      },
      async verifyAccessToken(token) {
        const r = db.prepare("SELECT * FROM oauth_tokens WHERE hash=? AND kind='access'").get(sha(token));
        if (!r || r.revoked || r.expires < now()) throw new InvalidTokenError('Invalid or expired token');
        const u = self.user(r.user_id);
        if (!u || u.disabled_at) throw new InvalidTokenError('This user is disabled');
        return { token, clientId: r.client_id, scopes: r.scopes ? r.scopes.split(' ') : [], expiresAt: Math.floor(r.expires / 1000), extra: { userId: u.id, name: u.name, role: u.role } };
      },
      async revokeToken(client, { token }) { db.prepare('UPDATE oauth_tokens SET revoked=1 WHERE hash=? AND client_id=?').run(sha(token), client.client_id); }
    };
  }

  // Called by the login form. Re-checks the client and redirect address, then redirects with a one-time code.
  finishLogin(body, ip) {
    const client = this.provider(() => '').clientsStore.getClient(body.client_id);
    if (!client) return { fatal: 'This sign-in request is not valid any more. Start again from Claude.' };
    if (!(client.redirect_uris || []).includes(body.redirect_uri)) return { fatal: 'This sign-in request is not valid. Start again from Claude.' };
    if (!body.code_challenge) return { fatal: 'This sign-in request is missing its security check. Start again from Claude.' };
    const r = this.login(body.username, body.password, ip);
    if (r.error) return { error: r.error, client };
    const code = rnd();
    this.db.prepare('INSERT INTO oauth_codes(hash,client_id,user_id,challenge,redirect_uri,scopes,resource,expires) VALUES(?,?,?,?,?,?,?,?)')
      .run(sha(code), client.client_id, r.user.id, body.code_challenge, body.redirect_uri, body.scope || '', body.resource || '', now() + CODE_TTL);
    const u = new URL(body.redirect_uri);
    u.searchParams.set('code', code);
    if (body.state) u.searchParams.set('state', body.state);
    return { redirect: u.toString() };
  }
  cleanup() {
    this.db.prepare('DELETE FROM oauth_codes WHERE expires < ?').run(now());
    this.db.prepare('DELETE FROM oauth_tokens WHERE expires < ?').run(now() - 24 * 3600 * 1000);
  }
}

export function loginPage({ siteName, client, params, error, username }) {
  const hidden = (k, v) => (v ? `<input type="hidden" name="${k}" value="${esc(v)}">` : '');
  const app = client?.client_name ? esc(client.client_name) : 'Claude';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Sign in · ${esc(siteName)}</title>
<style>body{font-family:system-ui,sans-serif;background:#FFFEF3;color:#050D09;display:grid;place-items:center;min-height:100vh;margin:0}
main{background:#fff;border-radius:20px;padding:36px;max-width:400px;width:calc(100% - 32px);box-shadow:0 10px 40px rgba(0,0,0,.06)}
h1{font-weight:500;margin:0 0 6px;font-size:26px}p{margin:0 0 18px}label{display:block;font-size:14px;margin-bottom:12px}
input[type=text],input[type=password]{display:block;width:100%;box-sizing:border-box;margin-top:6px;padding:12px;border:1px solid #ccc;border-radius:10px;font:inherit}
button{width:100%;background:#2E513E;color:#fff;border:0;border-radius:99px;padding:13px 22px;font-size:16px;cursor:pointer;margin-top:6px}
.err{color:#B42318;background:#FEF3F2;border-radius:10px;padding:10px 12px}.small{font-size:13px;opacity:.65;margin-top:18px}</style></head>
<body><main><h1>Sign in</h1><p>${app} wants to edit <b>${esc(siteName)}</b> for you.</p>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/oauth/login">
${hidden('client_id', client?.client_id)}${hidden('redirect_uri', params.redirectUri)}${hidden('state', params.state)}${hidden('code_challenge', params.codeChallenge)}${hidden('scope', (params.scopes || []).join(' '))}${hidden('resource', params.resource?.toString())}
<label>Username<input type="text" name="username" autocomplete="username" autocapitalize="none" required value="${esc(username || '')}"></label>
<label>Password<input type="password" name="password" autocomplete="current-password" required></label>
<button>Sign in</button></form>
<p class="small">Your login is from Interadsion Studio. Forgot it? Ask them to reset it.</p></main></body></html>`;
}

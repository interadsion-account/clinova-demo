// Interadsion Site server
// One process serves the live site, the staging site, the MCP endpoint Claude connects to,
// the private image upload page and the Interadsion admin page. Content lives in SQLite,
// so publishing is instant: no build pipeline, no GitHub round trip.
//
//   https://<domain>/                 live site
//   https://<domain>/staging/         staging site (drafts, noindex)
//   https://<domain>/mcp/<token>      MCP endpoint for Claude
//   https://<domain>/admin/<token>    Interadsion admin (stock photo key, update, history)
import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import matter from 'gray-matter';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Site, publishDir, esc } from './engine.mjs';
import { Store } from './store.mjs';
import { Stock } from './stock.mjs';
import { ImageStore, uploadPage } from './images.mjs';
import { registerTools } from './tools.mjs';
import { adminPage } from './admin.mjs';
import { Auth, loginPage } from './auth.mjs';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';

const run = promisify(execFile);
const here = path.dirname(new URL(import.meta.url).pathname);
try {
  for (const line of fs.readFileSync(path.join(here, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
} catch {}
const env = (k, d) => { const v = process.env[k] ?? d; if (v === undefined) { console.error(`Missing env ${k}`); process.exit(1); } return v; };

const cfg = {
  port: +env('PORT', '3300'),
  publicUrl: env('PUBLIC_URL').replace(/\/$/, ''),
  siteName: env('SITE_NAME'),
  siteDir: path.resolve(here, env('SITE_DIR', '../site')),
  seedBlogDir: path.resolve(here, env('SEED_BLOG_DIR', '../content/seed/blog')),
  dataDir: path.resolve(here, env('DATA_DIR', '.data')),
  noindexLive: env('NOINDEX_LIVE', 'true') === 'true',
  adminToken: env('ADMIN_TOKEN'),
  // Who the client contacts for anything outside chat editing. "Name|https://url" pairs, comma separated.
  support: env('SUPPORT_CONTACTS', 'Interadsion Studio|https://interadsion.com,Edge Point Solutions|https://edgepoint.agency')
    .split(',').map(x => x.trim()).filter(Boolean).map(x => { const [name, url] = x.split('|'); return { name: name.trim(), url: (url || '').trim() }; })
};
// Tokens can be stored as plain text or as "sha256:<hex of sha256(token)>", so the server never needs the real token on disk.
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const parseTok = (t) => (t.startsWith('sha256:') ? t.slice(7).toLowerCase() : sha(t));
const clients = new Map(env('CLIENT_TOKENS').split(',').map(s => s.trim()).filter(Boolean).map(s => {
  const i = s.lastIndexOf(':'); const tok = s.slice(0, i);
  if (!tok.startsWith('sha256:') && tok.length < 24) { console.error('Client tokens must be at least 24 characters.'); process.exit(1); }
  return [parseTok(tok), { name: s.slice(i + 1), role: 'client' }];
}));
const adminHash = parseTok(cfg.adminToken);
if (!cfg.adminToken.startsWith('sha256:') && cfg.adminToken.length < 24) { console.error('ADMIN_TOKEN must be at least 24 characters.'); process.exit(1); }

fs.mkdirSync(path.join(cfg.dataDir, 'www'), { recursive: true });
const site = new Site(cfg.siteDir, { siteName: cfg.siteName });
const store = new Store(path.join(cfg.dataDir, 'site.db'));
const stock = new Stock(store);
const auth = new Auth(store.db, cfg);
const images = new ImageStore(path.join(cfg.dataDir, 'uploads'), path.join(cfg.dataDir, 'media'), env('UPLOAD_SECRET', '') || sha('upload:' + cfg.adminToken));
await images.init();

function seedPosts() {
  const posts = {};
  if (!fs.existsSync(cfg.seedBlogDir)) return posts;
  for (const f of fs.readdirSync(cfg.seedBlogDir).filter(f => f.endsWith('.md'))) {
    const { data, content } = matter(fs.readFileSync(path.join(cfg.seedBlogDir, f), 'utf8'));
    posts[f.replace(/\.md$/, '')] = {
      title: data.title, date: (data.date instanceof Date ? data.date.toISOString() : String(data.date)).slice(0, 10),
      category: data.category || 'General', author: data.author || cfg.siteName, excerpt: data.excerpt || '',
      meta_description: data.meta_description || '', image: { src: data.image, alt: data.image_alt || '' }, body: content.trim()
    };
  }
  return posts;
}
if (store.isEmpty()) {
  const doc = site.defaults(seedPosts());
  // Content already approved on an earlier version of the site
  const f = path.join(cfg.seedBlogDir, '..', 'slots.json');
  if (fs.existsSync(f)) for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(f, 'utf8')))) if (site.slots.has(k)) doc.slots[k] = v;
  store.seed(doc); console.log('Seeded content from templates');
}
else { const n = store.addMissing(site.defaults()); if (n) console.log(`Added ${n} new content keys from templates`); }

let liveRedirects = new Map();
let liveIndexing = !cfg.noindexLive;
const www = { live: path.join(cfg.dataDir, 'www', 'live'), staging: path.join(cfg.dataDir, 'www', 'staging') };
function render(which) {
  const t = Date.now();
  const files = site.render(store.doc(which), which === 'live'
    ? { base: '/', staging: false, noindex: cfg.noindexLive, siteUrl: cfg.publicUrl + '/' }
    : { base: '/staging/', staging: true, siteUrl: cfg.publicUrl + '/staging/' });
  publishDir(files, www[which]);
  if (which === 'live') {
    const doc = store.doc('live');
    liveRedirects = new Map(site.redirects(doc).map(r => [r.from.replace(/\/$/, '') || '/', r]));
    liveIndexing = doc.site?.seo?.allow_indexing ?? !cfg.noindexLive;
  }
  console.log(`Rendered ${which}: ${files.size} files in ${Date.now() - t} ms`);
}
render('live'); render('staging');

function findToken(token, list) {
  if (!token) return null;
  const a = Buffer.from(sha(token), 'hex');
  for (const [h, v] of list) { const b = Buffer.from(h, 'hex'); if (a.length === b.length && crypto.timingSafeEqual(a, b)) return v; }
  return null;
}
const usage = new Map();
function allow(name) {
  const now = Date.now(), list = (usage.get(name) || []).filter(t => now - t < 3600_000);
  if (list.length >= 150) return false;
  list.push(now); usage.set(name, list); return true;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// ---------- MCP ----------
const instructions = () => `You help the owner of "${cfg.siteName}" update their website by chatting. Call get_site_overview first.
Rules:
- Edits save to the staging site straight away as drafts. You do not need permission for each edit, but use the client's words and do not invent facts, prices or medical claims.
- After an edit, share the staging preview link.
- The live site changes only when the client approves. When they are done or ask to publish, call review_changes. The card has Approve and publish, Discard and Keep editing buttons. If the host shows no buttons, list the changes, ask for a clear yes, then call publish_to_live with the review_id.
- When you need the client to choose (which page, which wording, yes or no), call ask_client so they can click instead of typing, then wait.
- For a new or replaced photo, offer search_stock_photos by default unless the client has their own photo (get_image_upload_link). Never use stock photos to show real staff, patients or the premises.
- Suggested text lengths are advice. If a tool warns that text is long, tell the client it may wrap and suggest a shorter version.
- The client cannot change layout, design, sections, pages, menus, forms, SEO titles or meta descriptions. When they ask for anything like that, or anything these tools cannot do, call request_design_change to log it and tell them to contact ${cfg.support.map(c => `${c.name} (${c.url})`).join(' or ')}. Always include the links.
- Deleting anything (a list item, a blog post, unpublished drafts, a publish) needs the client's explicit yes. The delete tools return a confirm_code on the first call: ask with ask_client buttons, and only call again with the code if they say yes. Deleted things are kept: list_deleted_items and restore_deleted_item bring them back.`;

// The original secret link from the server setup still works. Everyone else signs in with a username and password.
const findClient = (token) => findToken(token, clients);
const partnerInstructions = () => `You help the SEO partner work on the website "${cfg.siteName}". Call get_site_overview first.
Rules:
- You work only through these tools. There is no file, server or code access.
- Pages are built from the section library (list_section_library). Use get_page_structure before changing a page. Never imitate a design that is not in the library; a new kind of section, a new feature (shop, booking, forms) or a design change is a request: call request_design_change and point them to ${cfg.support[0].name} (${cfg.support[0].url}).
- For SEO work use set_page_seo, set_schema, set_heading_level, audit_page_seo, add_text_link, edit_text_link, set_image_link, add_redirect and set_robots_and_sitemap. Keep one H1 per page and no skipped heading levels. Keep meta descriptions under 160 characters.
- Every edit lands on staging first. Publish with review_changes and publish_to_live when the partner says so.
- Anything that deletes (sections, pages, redirects, list items, posts, drafts, indexing off) needs an explicit yes: the tool returns a confirm_code, ask with ask_client, then call again with the code. Deleted things can be restored with restore_deleted_item.`;

async function handleMcp(req, res, token, signedIn) {
  const client = signedIn || findClient(token);
  if (!client) return res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Invalid or missing access token' }, id: null });
  if (req.body?.method === 'tools/call' && !allow(client.name)) return res.status(429).json({ jsonrpc: '2.0', error: { code: -32002, message: 'Too many changes in the last hour. Please try again later.' }, id: req.body?.id ?? null });
  const server = new McpServer({ name: 'interadsion-site', version: '2.1.0' }, { instructions: client.role === 'partner' ? partnerInstructions() : instructions() });
  registerTools(server, { site, store, images, stock, client, cfg, render });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
  catch (e) { console.error('MCP error', e); if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null }); }
}
const bearer = (req) => (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || null;
app.post('/mcp/:token', express.json({ limit: '1mb' }), (req, res) => handleMcp(req, res, req.params.token));

// ---------- sign in (OAuth 2.1, used by Claude when it connects to /mcp) ----------
const mcpUrl = new URL(cfg.publicUrl + '/mcp');
const oauth = auth.provider(({ client, params }) => loginPage({ siteName: cfg.siteName, client, params }));
app.use(mcpAuthRouter({ provider: oauth, issuerUrl: new URL(cfg.publicUrl), resourceServerUrl: mcpUrl, scopesSupported: ['site'], resourceName: cfg.siteName }));
app.post('/oauth/login', express.urlencoded({ extended: false, limit: '20kb' }), (req, res) => {
  const r = auth.finishLogin(req.body, req.ip);
  if (r.redirect) return res.redirect(302, r.redirect);
  const params = { redirectUri: req.body.redirect_uri, state: req.body.state, codeChallenge: req.body.code_challenge, scopes: (req.body.scope || '').split(' ').filter(Boolean), resource: req.body.resource };
  res.status(r.fatal ? 400 : 401).set('Cache-Control', 'no-store').send(loginPage({ siteName: cfg.siteName, client: r.client, params, error: r.fatal || r.error, username: req.body.username }));
});
const signedIn = requireBearerAuth({ verifier: oauth, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) });
app.post('/mcp', express.json({ limit: '1mb' }), (req, res) => {
  if (findClient(bearer(req))) return handleMcp(req, res, bearer(req));
  signedIn(req, res, () => handleMcp(req, res, null, { name: req.auth.extra.name, role: req.auth.extra.role }));
});
setInterval(() => auth.cleanup(), 3600_000).unref();
for (const p of ['/mcp', '/mcp/:token']) {
  app.get(p, (req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed. Use POST.' }, id: null }));
  app.delete(p, (req, res) => res.status(405).set('Allow', 'POST').end());
}
// The MCP Apps client script, served from here so the cards load nothing from third party CDNs
const extApps = path.join(here, 'node_modules/@modelcontextprotocol/ext-apps/dist/src/app-with-deps.js');
app.get('/static/ext-apps.js', (req, res) => { res.set('Access-Control-Allow-Origin', '*').set('Cache-Control', 'public, max-age=86400').type('application/javascript').sendFile(extApps); });

// ---------- uploads ----------
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 1 } });
app.get('/upload/:code', (req, res) => {
  const link = images.checkLink(req.params.code);
  if (!link) return res.status(410).send(uploadPage({ clientName: '', error: 'This upload link has expired. Ask Claude for a new one.' }));
  res.send(uploadPage({ clientName: link.clientName }));
});
app.post('/upload/:code', (req, res) => {
  const link = images.checkLink(req.params.code);
  if (!link) return res.status(410).send(uploadPage({ clientName: '', error: 'This upload link has expired. Ask Claude for a new one.' }));
  upload.single('image')(req, res, async (err) => {
    if (err) return res.status(400).send(uploadPage({ clientName: link.clientName, error: err.code === 'LIMIT_FILE_SIZE' ? 'That file is larger than 12 MB.' : 'Upload failed. Please try again.' }));
    if (!req.file) return res.status(400).send(uploadPage({ clientName: link.clientName, error: 'Please choose an image file.' }));
    try { const r = await images.ingest(req.file.buffer); res.send(uploadPage({ clientName: link.clientName, done: true, imageId: r.id })); }
    catch (e) { res.status(400).send(uploadPage({ clientName: link.clientName, error: e.message })); }
  });
});

// ---------- admin ----------
const admin = (req, res, next) => (findToken(req.params.token, [[adminHash, true]]) ? next() : res.status(404).send('Not found'));
const adminState = () => ({ users: auth.users(), partnerPages: store.setting('partner_can_create_pages') === '1', cfg, stockReady: stock.ready(), stockKeyEnd: (stock.key() || '').slice(-4), stockApp: stock.app(), publishes: store.publishes(10), log: store.log(15), pending: store.diff().length, requests: store.requests(15), trash: store.trash(10), clients: [...clients.values()].map(c => c.name) });
app.get('/admin/:token', admin, (req, res) => res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex').send(adminPage({ ...adminState(), base: '/admin/' + req.params.token }, req.query.msg)));
app.post('/admin/:token/stock', admin, express.urlencoded({ extended: false }), (req, res) => {
  const key = String(req.body.key || '').trim(), appName = String(req.body.app || '').trim();
  if (req.body.clear) store.setting('unsplash_access_key', null);
  else if (key) { if (!/^[A-Za-z0-9_-]{20,100}$/.test(key)) return res.redirect(303, `/admin/${req.params.token}?msg=` + encodeURIComponent('That does not look like an Unsplash Access Key.')); store.setting('unsplash_access_key', key); }
  if (appName) store.setting('unsplash_app_name', appName.replace(/[^a-z0-9_-]/gi, '_'));
  res.redirect(303, `/admin/${req.params.token}?msg=` + encodeURIComponent('Stock photo settings saved.'));
});
const newPassword = () => crypto.randomBytes(9).toString('base64url');
app.post('/admin/:token/users', admin, express.urlencoded({ extended: false }), (req, res) => {
  const base = '/admin/' + req.params.token;
  const back = (m) => res.redirect(303, `${base}?msg=` + encodeURIComponent(m));
  const show = (msg, creds) => res.set('Cache-Control', 'no-store').send(adminPage({ ...adminState(), base, creds }, msg));
  const id = +req.body.id;
  if (req.body.action === 'disable') { auth.disable(id, true); return back('User disabled and signed out.'); }
  if (req.body.action === 'enable') { auth.disable(id, false); return back('User enabled.'); }
  if (req.body.action === 'delete') { auth.removeUser(id); return back('User removed.'); }
  if (req.body.action === 'signout') { auth.signOut(id); return back('User signed out of every Claude connection.'); }
  if (req.body.action === 'role') { auth.setRole(id, req.body.role === 'partner' ? 'partner' : 'client'); auth.signOut(id); return back('Role changed. They need to sign in again.'); }
  if (req.body.action === 'reset') {
    const u = auth.user(id); if (!u) return back('No such user.');
    const pw = newPassword(); auth.setPassword(id, pw);
    return show('Password reset. Copy it now: it is shown only once.', { username: u.username, password: pw });
  }
  const username = String(req.body.username || '').trim().toLowerCase(), name = String(req.body.name || '').trim();
  const role = req.body.role === 'partner' ? 'partner' : 'client';
  if (!/^[a-z0-9._@+-]{3,80}$/.test(username)) return back('Username: 3 to 80 characters, letters, numbers and . _ @ + - only. An email address works well.');
  if (name.length < 2) return back('Give the user a display name, for example "Edge Point SEO team".');
  const pw = String(req.body.password || '') || newPassword();
  if (pw.length < 10) return back('Passwords need at least 10 characters. Leave it empty to generate one.');
  try { auth.addUser({ username, name, role, password: pw }); } catch { return back('That username is already taken.'); }
  show('User created. Copy the password now: it is shown only once.', { username, password: pw });
});
app.post('/admin/:token/settings', admin, express.urlencoded({ extended: false }), (req, res) => {
  store.setting('partner_can_create_pages', req.body.partner_pages ? '1' : '0');
  res.redirect(303, `/admin/${req.params.token}?msg=` + encodeURIComponent('Settings saved.'));
});
app.post('/admin/:token/stock-test', admin, async (req, res) => {
  try { const r = await stock.search('dentist', {}); res.redirect(303, `/admin/${req.params.token}?msg=` + encodeURIComponent(`Key works: ${r.total} photos for "dentist".`)); }
  catch (e) { res.redirect(303, `/admin/${req.params.token}?msg=` + encodeURIComponent(e.message)); }
});
// Pulls the latest templates and server code from GitHub, installs packages, then restarts (pm2 brings it back)
let updating = false;
app.post('/admin/:token/update', admin, async (req, res) => {
  if (updating) return res.redirect(303, `/admin/${req.params.token}?msg=` + encodeURIComponent('An update is already running.'));
  updating = true;
  const repo = path.resolve(here, '..');
  try {
    const pull = await run('git', ['-C', repo, 'pull', '--ff-only'], { timeout: 120000 });
    await run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: here, timeout: 600000 });
    res.redirect(303, `/admin/${req.params.token}?msg=` + encodeURIComponent('Updated: ' + pull.stdout.trim().split('\n').pop() + '. Restarting now, refresh in 10 seconds.'));
    setTimeout(() => process.exit(0), 500);
  } catch (e) {
    updating = false;
    res.redirect(303, `/admin/${req.params.token}?msg=` + encodeURIComponent('Update failed: ' + String(e.stderr || e.message).slice(0, 300)));
  }
});

// ---------- the websites ----------
app.get('/health', (req, res) => res.json({ ok: true, site: cfg.siteName, version: 2 }));
const statics = { index: 'index.html', redirect: true, fallthrough: true };
const assets = express.static(path.join(cfg.siteDir, 'assets'), { maxAge: '1h' });
const media = express.static(path.join(cfg.dataDir, 'media'), { maxAge: '30d', immutable: true });
app.use('/staging', (req, res, next) => { res.set('X-Robots-Tag', 'noindex, nofollow').set('Cache-Control', 'no-cache'); next(); });
app.use('/staging/assets', assets);
app.use('/staging/media', media);
app.use('/staging', express.static(www.staging, statics));
app.use('/assets', assets);
app.use('/media', media);
app.use((req, res, next) => {
  const r = liveRedirects.get(req.path.replace(/\/$/, '') || '/');
  if (r) return res.redirect(r.code || 301, r.to);
  if (!liveIndexing) res.set('X-Robots-Tag', 'noindex'); res.set('Cache-Control', 'no-cache'); next();
});
app.use(express.static(www.live, statics));
app.use((req, res) => {
  const base = req.path.startsWith('/staging/') ? '/staging/' : '/';
  res.status(404).type('html').send(`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found</title><body style="font-family:system-ui;display:grid;place-items:center;min-height:90vh"><div style="text-align:center"><h1 style="font-weight:500">Page not found</h1><p><a href="${esc(base)}">Go to the home page</a></p></div>`);
});

// Uploaded files that were never used are cleared after 24 hours
setInterval(() => {
  const dir = path.join(cfg.dataDir, 'uploads');
  for (const f of fs.readdirSync(dir)) { const st = fs.statSync(path.join(dir, f), { throwIfNoEntry: false }); if (st && Date.now() - st.mtimeMs > 24 * 3600_000) fs.rmSync(path.join(dir, f), { force: true }); }
}, 3600_000).unref();

app.listen(cfg.port, '127.0.0.1', () => console.log(`${cfg.siteName}: site, staging and MCP on 127.0.0.1:${cfg.port} (${clients.size} client token(s))`));

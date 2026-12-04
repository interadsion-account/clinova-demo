// Interadsion Site MCP server
// Lets a client edit text, images and blog posts of their website by talking to Claude.
// Claude connects to:  https://<your-domain>/mcp/<CLIENT_TOKEN>
import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { SiteRepo } from './repo.mjs';
import { ImageStore, uploadPage } from './images.mjs';
import { registerTools } from './tools.mjs';

// Load .env when the host does not (cPanel and Passenger do not read it)
const here0 = path.dirname(new URL(import.meta.url).pathname);
try {
  for (const line of (await fs.readFile(path.join(here0, '.env'), 'utf8')).split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
} catch {}

const env = (k, d) => { const v = process.env[k] ?? d; if (v === undefined) { console.error(`Missing env ${k}`); process.exit(1); } return v; };
const here = path.dirname(new URL(import.meta.url).pathname);

const cfg = {
  port: +env('PORT', '3300'),
  publicUrl: env('PUBLIC_URL').replace(/\/$/, ''),
  githubRepo: env('GITHUB_REPO'),             // owner/repo
  githubToken: env('GITHUB_TOKEN', ''),         // fine grained token with Contents read/write (and Actions read)
  remoteUrl: process.env.REPO_URL,              // optional override, for example a local path when testing
  siteName: env('SITE_NAME'),
  liveUrl: env('LIVE_URL'),
  stagingUrl: env('STAGING_URL'),
  dataDir: path.resolve(here, env('DATA_DIR', '.data'))
};
cfg.remoteUrl = cfg.remoteUrl || `https://x-access-token:${cfg.githubToken}@github.com/${cfg.githubRepo}.git`;

// CLIENT_TOKENS="longrandomtoken1:Clinova Dental,longrandomtoken2:Clinova Marketing"
const clients = new Map(env('CLIENT_TOKENS').split(',').map(s => s.trim()).filter(Boolean).map(s => {
  const i = s.indexOf(':');
  return [s.slice(0, i), { name: s.slice(i + 1) }];
}));
for (const t of clients.keys()) if (t.length < 24) { console.error('Each client token must be at least 24 characters.'); process.exit(1); }

const repo = new SiteRepo({ remoteUrl: cfg.remoteUrl, dir: path.join(cfg.dataDir, 'repo'), authorName: `${cfg.siteName} (via Claude)`, authorEmail: 'mcp@interadsion.com' });
const images = new ImageStore(path.join(cfg.dataDir, 'images'), process.env.UPLOAD_SECRET || crypto.createHash('sha256').update('upload:' + [...clients.keys()].join(',')).digest('hex'));
await images.init();
await repo.init();

function findClient(token) {
  if (!token) return null;
  const a = Buffer.from(token);
  for (const [t, c] of clients) { const b = Buffer.from(t); if (a.length === b.length && crypto.timingSafeEqual(a, b)) return c; }
  return null;
}

// Simple write budget per client: 120 tool calls per hour
const usage = new Map();
function allow(name) {
  const now = Date.now(), win = 3600_000;
  const list = (usage.get(name) || []).filter(t => now - t < win);
  if (list.length >= 120) return false;
  list.push(now); usage.set(name, list); return true;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use('/mcp', express.json({ limit: '1mb' }));

async function handleMcp(req, res, token) {
  const client = findClient(token);
  if (!client) return res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Invalid or missing access token' }, id: null });
  if (req.body?.method === 'tools/call' && !allow(client.name)) return res.status(429).json({ jsonrpc: '2.0', error: { code: -32002, message: 'Too many changes in the last hour. Please try again later.' }, id: req.body?.id ?? null });

  const server = new McpServer({ name: 'interadsion-site', version: '0.1.0' }, {
    instructions: `You are editing the website "${cfg.siteName}" for its owner. Call get_site_overview first. Clients can only change text in fixed slots, images, and blog posts. Always show the exact new text and get a yes before saving. Every change lands on staging; only publish_to_live after the client explicitly asks. After any change share the staging link, and after publishing share the live link.`
  });
  registerTools(server, { repo, images, client, cfg });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error('MCP error', e);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
  }
}

const bearer = (req) => (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || null;
app.post('/mcp/:token', (req, res) => handleMcp(req, res, req.params.token));
app.post('/mcp', (req, res) => handleMcp(req, res, bearer(req)));
for (const p of ['/mcp', '/mcp/:token']) {
  app.get(p, (req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed. Use POST.' }, id: null }));
  app.delete(p, (req, res) => res.status(405).set('Allow', 'POST').end());
}

// One time image upload page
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
    try {
      const r = await images.ingest(req.file.buffer);
      res.send(uploadPage({ clientName: link.clientName, done: true, imageId: r.id }));
    } catch (e) {
      res.status(400).send(uploadPage({ clientName: link.clientName, error: e.message }));
    }
  });
});

app.get('/health', (req, res) => res.json({ ok: true, site: cfg.siteName }));
app.get('/', (req, res) => res.type('text').send('Interadsion Site MCP server. Connect Claude to /mcp/<your token>.'));

// Clear uploaded images that were never used after 24 hours
setInterval(async () => {
  const dir = path.join(cfg.dataDir, 'images');
  for (const f of await fs.readdir(dir).catch(() => [])) {
    const st = await fs.stat(path.join(dir, f)).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 24 * 3600_000) await fs.rm(path.join(dir, f), { force: true });
  }
}, 3600_000).unref();

app.listen(process.env.PORT || cfg.port, () => console.log(`MCP server for ${cfg.siteName} on :${cfg.port}  (${clients.size} client token(s))`));

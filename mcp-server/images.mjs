// Image intake: one-time upload links, safe URL download, resize and convert to WebP.
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_WIDTH = 2000;

export class ImageStore {
  constructor(dir) { this.dir = dir; this.links = new Map(); }

  async init() { await fs.mkdir(this.dir, { recursive: true }); }

  // One-time upload link valid for 30 minutes
  createUploadLink(clientName) {
    const code = crypto.randomBytes(18).toString('base64url');
    this.links.set(code, { clientName, expires: Date.now() + 30 * 60 * 1000, used: false });
    return code;
  }
  checkLink(code) {
    const l = this.links.get(code);
    if (!l || l.used || l.expires < Date.now()) return null;
    return l;
  }
  useLink(code) { const l = this.links.get(code); if (l) l.used = true; }

  // Processes an image buffer and keeps it until a tool uses it. Returns a short image id.
  async ingest(buffer) {
    if (buffer.length > MAX_BYTES) throw new Error('Image is larger than 12 MB.');
    let img = sharp(buffer, { failOn: 'error' }).rotate();
    const meta = await img.metadata();
    if (!meta.width || !meta.height) throw new Error('That file is not a readable image.');
    if (meta.width < 600) throw new Error(`Image is only ${meta.width}px wide. Please use one at least 600px wide so it stays sharp.`);
    img = img.resize({ width: Math.min(meta.width, MAX_WIDTH), withoutEnlargement: true }).webp({ quality: 80 });
    const out = await img.toBuffer({ resolveWithObject: true });
    const id = 'img_' + crypto.createHash('sha256').update(out.data).digest('hex').slice(0, 10);
    await fs.writeFile(path.join(this.dir, id + '.webp'), out.data);
    await fs.writeFile(path.join(this.dir, id + '.json'), JSON.stringify({ width: out.info.width, height: out.info.height, created: Date.now() }));
    return { id, width: out.info.width, height: out.info.height, bytes: out.data.length };
  }

  async get(id) {
    if (!/^img_[a-f0-9]{10}$/.test(id)) return null;
    try {
      const data = await fs.readFile(path.join(this.dir, id + '.webp'));
      const info = JSON.parse(await fs.readFile(path.join(this.dir, id + '.json'), 'utf8'));
      return { data, ...info };
    } catch { return null; }
  }

  async fromUrl(url) {
    let u;
    try { u = new URL(url); } catch { throw new Error('That is not a valid link.'); }
    if (u.protocol !== 'https:') throw new Error('Image links must start with https://');
    const { address } = await dns.lookup(u.hostname);
    if (isPrivate(address)) throw new Error('That link points to a private address and cannot be used.');
    const res = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`Could not download the image (HTTP ${res.status}).`);
    const type = res.headers.get('content-type') || '';
    if (!type.startsWith('image/')) throw new Error('That link is not a direct link to an image. If it is a Google Drive or Dropbox page, use the upload link instead.');
    const len = +(res.headers.get('content-length') || 0);
    if (len > MAX_BYTES) throw new Error('Image is larger than 12 MB.');
    const buf = Buffer.from(await res.arrayBuffer());
    return this.ingest(buf);
  }
}

function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const l = ip.toLowerCase();
  return l === '::1' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80') || l.startsWith('::ffff:127.') || l.startsWith('::ffff:10.') || l.startsWith('::ffff:192.168.');
}

export function uploadPage({ clientName, done, error, imageId }) {
  const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const body = done
    ? `<h1>Image uploaded</h1><p>Go back to Claude and tell it:</p><div class="code">Use image <b>${esc(imageId)}</b></div><p class="small">You can close this tab. This link works only once.</p>`
    : `<h1>Upload an image</h1><p>For ${esc(clientName)}. JPG, PNG or WebP, at least 600px wide, up to 12 MB.</p>
       ${error ? `<p class="err">${esc(error)}</p>` : ''}
       <form method="post" enctype="multipart/form-data"><input type="file" name="image" accept="image/*" required><button>Upload</button></form>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Upload image</title>
<style>body{font-family:system-ui,sans-serif;background:#FFFEF3;color:#050D09;display:grid;place-items:center;min-height:100vh;margin:0}
main{background:#fff;border-radius:20px;padding:36px;max-width:440px;width:calc(100% - 32px);box-shadow:0 10px 40px rgba(0,0,0,.06)}
h1{font-weight:500;margin:0 0 10px}input{display:block;margin:20px 0;width:100%}button{background:#2E513E;color:#fff;border:0;border-radius:99px;padding:12px 22px;font-size:16px;cursor:pointer}
.code{background:#E9EBDD;border-radius:12px;padding:16px;font-size:20px;margin:14px 0}.err{color:#B42318}.small{font-size:14px;opacity:.7}</style></head>
<body><main>${body}<p class="small">Interadsion Studio</p></main></body></html>`;
}

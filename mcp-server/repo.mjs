// Git working copy of the client's site repo.
// Every write: sync with GitHub, change files, commit with a clear message, push.
// One operation at a time (queue), so two edits can never collide.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';

const run = promisify(execFile);

export class SiteRepo {
  constructor({ remoteUrl, dir, branch = 'main', authorName, authorEmail }) {
    this.remoteUrl = remoteUrl;
    this.dir = dir;
    this.branch = branch;
    this.authorName = authorName;
    this.authorEmail = authorEmail;
    this.queue = Promise.resolve();
  }

  git(args, opts = {}) {
    return run('git', args, { cwd: this.dir, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, ...opts })
      .then(r => r.stdout);
  }

  async init() {
    try { await fs.access(path.join(this.dir, '.git')); }
    catch {
      await fs.mkdir(path.dirname(this.dir), { recursive: true });
      await run('git', ['clone', '--branch', this.branch, this.remoteUrl, this.dir], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    }
    await this.git(['remote', 'set-url', 'origin', this.remoteUrl]);
    await this.git(['config', 'user.name', this.authorName]);
    await this.git(['config', 'user.email', this.authorEmail]);
    await this.sync();
  }

  async sync() {
    await this.git(['fetch', '--quiet', 'origin', this.branch]);
    await this.git(['reset', '--hard', '--quiet', `origin/${this.branch}`]);
    await this.git(['clean', '-fdq']);
  }

  // Run fn exclusively. fn receives helpers and returns { message, files?, result }.
  exclusive(fn) {
    const job = this.queue.then(async () => {
      await this.sync();
      return fn(this);
    });
    this.queue = job.catch(() => {});
    return job;
  }

  // Read helpers (always from a freshly synced copy inside exclusive, or best effort outside)
  async readText(rel) { return fs.readFile(path.join(this.dir, rel), 'utf8'); }
  async readJson(rel) { return JSON.parse(await this.readText(rel)); }
  async exists(rel) { try { await fs.access(path.join(this.dir, rel)); return true; } catch { return false; } }
  async listDir(rel) { try { return await fs.readdir(path.join(this.dir, rel)); } catch { return []; } }
  async writeText(rel, text) { const f = path.join(this.dir, rel); await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, text); }
  async writeJson(rel, obj) { await this.writeText(rel, JSON.stringify(obj, null, 2) + '\n'); }
  async writeBuffer(rel, buf) { const f = path.join(this.dir, rel); await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, buf); }
  async remove(rel) { await fs.rm(path.join(this.dir, rel), { force: true, recursive: true }); }

  async commitAndPush(subject, { by, details = [] } = {}) {
    await this.git(['add', '-A', 'content', 'site/assets/uploads']);
    const status = await this.git(['status', '--porcelain']);
    if (!status.trim()) return null;
    const body = [...details, '', `Changed-By: ${by || 'unknown'}`, 'Via: Interadsion MCP'].join('\n');
    await this.git(['commit', '--quiet', '-m', subject, '-m', body]);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.git(['push', '--quiet', 'origin', `HEAD:${this.branch}`]);
        return (await this.git(['rev-parse', 'HEAD'])).trim();
      } catch (e) {
        // Someone else pushed (for example a template update from the studio). Rebase our commit on top and retry.
        await this.git(['fetch', '--quiet', 'origin', this.branch]);
        await this.git(['rebase', '--quiet', `origin/${this.branch}`]);
      }
    }
    throw new Error('Could not push the change to GitHub after 3 attempts.');
  }

  async log({ limit = 20, paths = ['content'] } = {}) {
    const SEP = '\x1f', END = '\x1e';
    const out = await this.git(['log', `-n${limit}`, `--format=%H${SEP}%h${SEP}%aI${SEP}%s${SEP}%b${END}`, '--', ...paths]);
    return out.split(END).map(s => s.trim()).filter(Boolean).map(line => {
      const [sha, short, date, subject, body] = line.split(SEP);
      const by = (body.match(/^Changed-By: (.*)$/m) || [])[1] || 'Interadsion Studio';
      const details = body.split('\n').filter(l => l && !/^(Changed-By|Via|Co-Authored-By|Claude-Session):/.test(l));
      return { change_id: short, sha, date, summary: subject, by, details };
    });
  }

  async filesInCommit(sha) {
    const out = await this.git(['show', '--name-status', '--format=', sha]);
    return out.split('\n').filter(Boolean).map(l => { const [status, ...p] = l.split('\t'); return { status, path: p[p.length - 1] }; });
  }

  async fileAt(sha, rel) {
    try { return await this.git(['show', `${sha}:${rel}`], { encoding: 'buffer' }); } catch { return null; }
  }

  async resolve(ref) { return (await this.git(['rev-parse', '--verify', `${ref}^{commit}`])).trim(); }
}

import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// Every page template under site/. Files or folders starting with _ are partials, assets is skipped.
export function listPages(dir = '', out = []) {
  for (const e of fs.readdirSync(path.join(root, 'site', dir), { withFileTypes: true })) {
    if (e.name.startsWith('_') || e.name.startsWith('.') || e.name === 'assets') continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) listPages(rel, out);
    else if (e.name.endsWith('.html')) out.push(rel);
  }
  return out.sort();
}

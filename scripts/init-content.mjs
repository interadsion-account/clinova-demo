// Reads every data-slot in the templates and writes:
//  content/schema.json            the list of editable slots (what clients may change)
//  content/<env>/pages.json       starting values (only if the file does not exist yet)
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
import { listPages } from './build-pages.mjs';
const templates = ['_header.html', ...listPages(), '_footer.html'];
const pageUrls = {};
const schema = [];
const values = {};

for (const t of templates) {
  const $ = cheerio.load(fs.readFileSync(path.join(root, 'site', t), 'utf8'));
  const url = t.startsWith('_') ? '' : t.replace(/index\.html$/, '');
  $('[data-slot]').each((_, el) => {
    const id = $(el).attr('data-slot');
    const max = parseInt($(el).attr('data-max') || '200', 10);
    const def = $(el).text().replace(/\s+/g, ' ').trim();
    schema.push({ id, type: 'text', max, page: id.split('.')[0], section: id.split('.')[1], default: def });
    if (!(id.split('.')[0] in pageUrls)) pageUrls[id.split('.')[0]] = url;
    values[id] = def;
  });
  $('[data-slot-img]').each((_, el) => {
    const id = $(el).attr('data-slot-img');
    const v = { src: $(el).attr('src'), alt: $(el).attr('alt') || '' };
    schema.push({ id, type: 'image', page: id.split('.')[0], section: id.split('.')[1], default: v });
    if (!(id.split('.')[0] in pageUrls)) pageUrls[id.split('.')[0]] = url;
    values[id] = v;
  });
}

const ids = schema.map(s => s.id);
const dupes = ids.filter((x, i) => ids.indexOf(x) !== i);
if (dupes.length) { console.error('Duplicate slot ids:', dupes); process.exit(1); }

fs.writeFileSync(path.join(root, 'content/schema.json'), JSON.stringify({ pages: pageUrls, slots: schema }, null, 2) + '\n');
for (const env of ['staging', 'live']) {
  const f = path.join(root, 'content', env, 'pages.json');
  if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(values, null, 2) + '\n');
  else {
    // add any new slots without touching existing client edits
    const cur = JSON.parse(fs.readFileSync(f, 'utf8'));
    let added = 0;
    for (const id of ids) if (!(id in cur)) { cur[id] = values[id]; added++; }
    fs.writeFileSync(f, JSON.stringify(cur, null, 2) + '\n');
    if (added) console.log(env + ': added ' + added + ' new slots');
  }
}
console.log('Schema: ' + schema.length + ' slots (' + schema.filter(s => s.type === 'image').length + ' images)');

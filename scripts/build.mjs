// Builds the static site twice:
//   dist/          live site     (content/live)
//   dist/staging/  staging site  (content/staging), always noindex, with a STAGING badge
// Clients never touch templates. They only change content/staging via the MCP server.
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import matter from 'gray-matter';
import { marked } from 'marked';
import { listPages } from './build-pages.mjs';
import sharp from 'sharp';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'site.config.json'), 'utf8'));
const site = (f) => fs.readFileSync(path.join(root, 'site', f), 'utf8');
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Markdown: no raw HTML allowed, headings start at h2 (h1 is the post title)
marked.use({
  gfm: true,
  renderer: {
    html(token) { return esc(typeof token === 'string' ? token : (token.text || token.raw || '')); },
    heading(text, level) {
      const t = typeof text === 'object' ? text.text : text;
      const l = Math.min(4, Math.max(2, typeof text === 'object' ? text.depth : level));
      return `<h${l}>${t}</h${l}>\n`;
    },
    link(href, title, text) {
      if (typeof href === 'object') { ({ href, title, text } = href); }
      const safe = /^(https?:|mailto:|tel:|\/|#)/i.test(href || '') ? href : '#';
      const ext = /^https?:/i.test(safe);
      return `<a href="${esc(safe)}"${title ? ` title="${esc(title)}"` : ''}${ext ? ' target="_blank" rel="noopener nofollow"' : ''}>${text}</a>`;
    },
    image(href, title, text) {
      if (typeof href === 'object') { ({ href, title, text } = href); }
      if (!/^https?:/i.test(href || '')) return '';
      return `<img src="${esc(href)}" alt="${esc(text)}" loading="lazy">`;
    }
  }
});

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const human = (d) => { const x = new Date(d); return `${MONTHS[x.getUTCMonth()]} ${x.getUTCDate()}, ${x.getUTCFullYear()}`; };
const short = (d) => { const x = new Date(d); return `${MONTHS[x.getUTCMonth()].slice(0,3)} ${x.getUTCDate()}, ${x.getUTCFullYear()}`; };
const resolveSrc = (src, base) => (/^https?:\/\//.test(src) ? src : base + String(src).replace(/^\/+/, ''));

function loadPosts(dir, base) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.md')).map(f => {
    const { data, content } = matter(fs.readFileSync(path.join(dir, f), 'utf8'));
    const slug = f.replace(/\.md$/, '');
    const date = data.date instanceof Date ? data.date.toISOString().slice(0, 10) : String(data.date || '');
    return {
      slug, date,
      title: data.title || slug,
      category: data.category || 'General',
      author: data.author || cfg.siteName,
      excerpt: data.excerpt || '',
      meta: data.meta_description || (data.excerpt || '').slice(0, 155),
      image: resolveSrc(data.image || '', base),
      image_alt: data.image_alt || '',
      body: marked.parse(content)
    };
  }).sort((a, b) => (a.date < b.date ? 1 : -1));
}

function card(p, base) {
  return `<a class="blog-card" data-cat="${esc(p.category)}" href="${base}blog/${p.slug}/">
  <div class="blog-card__img"><img src="${esc(p.image)}" alt="${esc(p.image_alt)}" loading="lazy"></div>
  <div class="blog-card__meta"><span class="cat">${esc(p.category)}</span><span>${short(p.date)}</span></div>
  <h3>${esc(p.title)}</h3>
</a>`;
}

function assemble(file, env) {
  let html = site(file)
    .replace('<!--HEADER-->', site('_header.html'))
    .replace('<!--FOOTER-->', site('_footer.html'));
  const noindex = env.staging || cfg.noindexLive;
  const head = [
    noindex ? '<meta name="robots" content="noindex, nofollow">' : '',
    `<meta property="og:site_name" content="${esc(cfg.siteName)}">`
  ].join('\n  ');
  html = html.replace('<!--HEAD-->', head);
  html = html.replace('<!--BANNER-->', env.staging ? '<div class="staging-bar">STAGING PREVIEW · not live yet</div>' : '');
  return html.split('{{base}}').join(env.base);
}

function fillSlots($, values, base) {
  $('[data-slot]').each((_, el) => {
    const id = $(el).attr('data-slot');
    if (typeof values[id] === 'string') $(el).text(values[id]);
    $(el).removeAttr('data-max');
  });
  $('[data-slot-img]').each((_, el) => {
    const v = values[$(el).attr('data-slot-img')];
    if (v && v.src) { $(el).attr('src', resolveSrc(v.src, base)); $(el).attr('alt', v.alt || ''); }
  });
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name.startsWith('.') || path.join(src, e.name) === path.join(root, 'site/assets/uploads')) continue;
    const s = path.join(src, e.name), d = path.join(dest, e.name);
    e.isDirectory() ? copyDir(s, d) : fs.copyFileSync(s, d);
  }
}

function buildEnv(env) {
  const content = path.join(root, 'content', env.name);
  const values = JSON.parse(fs.readFileSync(path.join(content, 'pages.json'), 'utf8'));
  const posts = loadPosts(path.join(content, 'blog'), env.base);
  const out = env.out;
  fs.mkdirSync(out, { recursive: true });
  copyDir(path.join(root, 'site/assets'), path.join(out, 'assets'));
  const write = (rel, html) => { const f = path.join(out, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, html); };

  // Every page template (files and folders starting with _ are partials)
  for (const rel of listPages()) {
    const $ = cheerio.load(assemble(rel, env));
    fillSlots($, values, env.base);
    $('[data-blog-latest]').each((_, el) => { const n = +$(el).attr('data-blog-latest') || 3; $(el).html(posts.slice(0, n).map(p => card(p, env.base)).join('\n')).removeAttr('data-blog-latest'); });
    const f = posts[0];
    $('[data-blog-featured]').replaceWith(f ? `<a class="featured" href="${env.base}blog/${f.slug}/">
    <div class="featured__img"><img src="${esc(f.image)}" alt="${esc(f.image_alt)}"></div>
    <div class="featured__text"><span class="date">${short(f.date)}</span><h2>${esc(f.title)}</h2><p>${esc(f.excerpt)}</p><span class="more">Read article →</span></div>
  </a>` : '');
    if ($('[data-blog-filters]').length) {
      const cats = {}; posts.forEach(p => { cats[p.category] = (cats[p.category] || 0) + 1; });
      $('[data-blog-filters]').html(`<button class="is-active" data-cat="all">All<sup>[${posts.length}]</sup></button>` +
        Object.entries(cats).map(([c, n]) => `<button data-cat="${esc(c)}">${esc(c)}<sup>[${n}]</sup></button>`).join('')).removeAttr('data-blog-filters');
    }
    $('[data-blog-all]').html(posts.map(p => card(p, env.base)).join('\n')).removeAttr('data-blog-all');
    write(rel, $.html());
  }

  // Posts
  const tpl = assemble('blog/_post.html', env);
  for (const p of posts) {
    let html = tpl
      .split('{{post.title}}').join(esc(p.title))
      .split('{{post.meta}}').join(esc(p.meta))
      .split('{{post.category}}').join(esc(p.category))
      .split('{{post.author}}').join(esc(p.author))
      .split('{{post.date_human}}').join(human(p.date))
      .split('{{post.image}}').join(esc(p.image))
      .split('{{post.image_alt}}').join(esc(p.image_alt))
      .replace('{{post.body}}', p.body);
    const $p = cheerio.load(html);
    fillSlots($p, values, env.base);
    $p('[data-blog-related]').html(posts.filter(x => x.slug !== p.slug).slice(0, 3).map(x => card(x, env.base)).join('\n'));
    write(`blog/${p.slug}/index.html`, $p.html());
  }

  // 404, robots, sitemap
  write('404.html', `<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=${env.base}"><title>Not found</title>`);
  if (!env.staging) {
    const noindex = cfg.noindexLive;
    write('robots.txt', noindex ? 'User-agent: *\nDisallow: /\n' : `User-agent: *\nDisallow: /staging/\nSitemap: ${cfg.siteUrl}sitemap.xml\n`);
    const urls = [...listPages().map(r => r.replace(/index\.html$/, '')), ...posts.map(p => `blog/${p.slug}/`)];
    write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(u => `  <url><loc>${cfg.siteUrl}${u}</loc></url>`).join('\n')}\n</urlset>\n`);
  }
  return posts.length;
}

// Client uploads arrive as the original JPG/PNG/WebP. Resize to max 2000px wide and save as WebP.
async function processUploads(dests) {
  const dir = path.join(root, 'site/assets/uploads');
  if (!fs.existsSync(dir)) return 0;
  let n = 0;
  for (const f of fs.readdirSync(dir)) {
    if (!/\.(jpe?g|png|webp)$/i.test(f)) continue;
    const out = f.replace(/\.(jpe?g|png|webp)$/i, '.webp');
    const buf = await sharp(path.join(dir, f)).rotate().resize({ width: 2000, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
    for (const d of dests) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, out), buf); }
    n++;
  }
  return n;
}

const dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
const live = buildEnv({ name: 'live', base: cfg.basePath, out: dist, staging: false });
const stg = buildEnv({ name: 'staging', base: cfg.basePath + 'staging/', out: path.join(dist, 'staging'), staging: true });
const ups = await processUploads([path.join(dist, 'assets/uploads'), path.join(dist, 'staging/assets/uploads')]);
fs.writeFileSync(path.join(dist, '.nojekyll'), '');
if (ups) console.log(`Processed ${ups} uploaded image(s)`);
console.log(`Built live (${live} posts) and staging (${stg} posts) into dist/`);

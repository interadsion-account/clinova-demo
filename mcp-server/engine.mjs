// Site engine: reads the design templates in site/, works out what clients may edit,
// and renders full HTML pages from a content document.
//
// Template attributes (only Interadsion edits templates):
//   data-slot="page.section.name" data-max="60"   editable text, data-max is the suggested length
//   data-slot-img="page.section.name"            editable image
//   data-slot-link="page.section.name_link"      editable link on an <a>
//   data-list="services" [data-list-limit="3"] [data-list-skip-current]
//       container whose [data-item] children are templates for each item of a collection
//   inside an item:  data-f="field"  data-f-img="field"  data-f-link="field"  data-f-attr="attr:field"
//                    data-f-lines="field" (first child repeated per line)
//                    data-f-list="field"  (nested list, [data-item] children are templates)
//                    {{item.url}} {i} {n} in attributes
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { marked } from 'marked';

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
export const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'item';

// Markdown for blog posts: no raw HTML, headings start at h2
marked.use({
  gfm: true,
  renderer: {
    html(t) { return esc(typeof t === 'string' ? t : (t.text || t.raw || '')); },
    heading(t) { const l = Math.min(4, Math.max(2, t.depth)); return `<h${l}>${this.parser.parseInline(t.tokens)}</h${l}>\n`; },
    link(t) {
      const href = t.href || '';
      const safe = /^(https?:|mailto:|tel:|\/|#)/i.test(href) ? href : '#';
      const ext = /^https?:/i.test(safe);
      return `<a href="${esc(safe)}"${t.title ? ` title="${esc(t.title)}"` : ''}${ext ? ' target="_blank" rel="noopener nofollow"' : ''}>${this.parser.parseInline(t.tokens)}</a>`;
    },
    image(t) { return /^https?:/i.test(t.href || '') ? `<img src="${esc(t.href)}" alt="${esc(t.text)}" loading="lazy">` : ''; }
  }
});

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const human = (d) => { const x = new Date(d); return `${MONTHS[x.getUTCMonth()]} ${x.getUTCDate()}, ${x.getUTCFullYear()}`; };
const short = (d) => { const x = new Date(d); return `${MONTHS[x.getUTCMonth()].slice(0, 3)} ${x.getUTCDate()}, ${x.getUTCFullYear()}`; };

export class Site {
  constructor(siteDir, opts = {}) {
    this.dir = siteDir;
    this.name = opts.siteName || 'Website';
    this.load();
  }
  read(f) { return fs.readFileSync(path.join(this.dir, f), 'utf8'); }

  listPages(dir = '', out = []) {
    for (const e of fs.readdirSync(path.join(this.dir, dir), { withFileTypes: true })) {
      if (e.name.startsWith('_') || e.name.startsWith('.') || e.name === 'assets') continue;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) this.listPages(rel, out);
      else if (e.name.endsWith('.html')) out.push(rel);
    }
    return out.sort();
  }

  // Build the schema from the templates. Called at start and after a template update.
  load() {
    this.pages = this.listPages();
    this.collections = JSON.parse(this.read('collections.json'));
    this.slots = new Map();
    this.pageUrls = {};
    const files = ['_header.html', ...this.pages, '_footer.html', 'blog/_post.html'];
    for (const f of files) {
      const url = f.startsWith('_') ? '(every page)' : f === 'blog/_post.html' ? '(every blog post)' : '/' + f.replace(/index\.html$/, '');
      const $ = cheerio.load(this.read(f));
      const add = (id, s) => {
        if (this.slots.has(id)) throw new Error(`Duplicate slot ${id} in ${f}`);
        const page = id.split('.')[0];
        this.pageUrls[page] ??= url;
        this.slots.set(id, { id, page, section: id.split('.')[1], file: f, ...s });
      };
      $('[data-slot]').each((_, el) => add($(el).attr('data-slot'), { type: 'text', suggest: +($(el).attr('data-max') || 120), default: clean($(el).text()) }));
      $('[data-slot-img]').each((_, el) => add($(el).attr('data-slot-img'), { type: 'image', default: { src: $(el).attr('src'), alt: $(el).attr('alt') || '' } }));
      $('[data-slot-link]').each((_, el) => add($(el).attr('data-slot-link'), { type: 'link', label_slot: $(el).find('[data-slot]').attr('data-slot'), default: this.unbase($(el).attr('href')) }));
    }
  }
  unbase(href) { return String(href || '').replace('{{base}}', '/'); }

  // Starting content for a new site: template defaults plus seed items and posts
  defaults(seedPosts = {}) {
    const doc = { slots: {}, collections: {}, posts: { ...seedPosts } };
    for (const s of this.slots.values()) doc.slots[s.id] = s.default;
    for (const [name, c] of Object.entries(this.collections)) {
      const used = new Set();
      doc.collections[name] = (c.items || []).map((it, i) => {
        const item = structuredClone(it);
        item.id = item.slug || `${name.slice(0, 3)}${i + 1}`;
        if (c.url && !item.slug) item.slug = slugify(item.title || item.name || item.id);
        used.add(item.id);
        return item;
      });
    }
    return doc;
  }

  itemUrl(name, item) { const c = this.collections[name]; return c.url ? '/' + c.url.replace('{slug}', item.slug) : null; }

  // Every internal URL a link may point to
  knownPaths(doc) {
    const set = new Set(this.pages.map(p => '/' + p.replace(/index\.html$/, '')));
    for (const [name, items] of Object.entries(doc.collections)) for (const it of items) { const u = this.itemUrl(name, it); if (u) set.add(u); }
    for (const slug of Object.keys(doc.posts)) set.add(`/blog/${slug}/`);
    return set;
  }

  link(v, base) {
    v = String(v || '');
    if (v.startsWith('/')) return base + v.slice(1);
    return v;
  }
  img(v, base) { const src = v?.src || ''; return /^https?:\/\//.test(src) ? src : base + src.replace(/^\/+/, ''); }

  assemble(file, env) {
    let html = this.read(file)
      .replace('<!--HEADER-->', this.read('_header.html'))
      .replace('<!--FOOTER-->', this.read('_footer.html'));
    const noindex = env.staging || env.noindex;
    html = html.replace('<!--HEAD-->', [noindex ? '<meta name="robots" content="noindex, nofollow">' : '', `<meta property="og:site_name" content="${esc(this.name)}">`].filter(Boolean).join('\n  '));
    html = html.replace('<!--BANNER-->', env.staging ? '<div class="staging-bar">STAGING PREVIEW · not live yet</div>' : '');
    return html.split('{{base}}').join(env.base);
  }

  // Fill one item (or nested item) into an element
  bind($, $root, item, env, ctx) {
    const attrs = (el) => {
      for (const [k, v] of Object.entries(el.attribs || {})) {
        if (!/\{\{item\.|\{i\}|\{n\}/.test(v)) continue;
        el.attribs[k] = v.replace(/\{\{item\.url\}\}/g, ctx.url ? this.link(ctx.url, env.base) : '#').replace(/\{i\}/g, ctx.i).replace(/\{n\}/g, ctx.i + 1);
      }
    };
    // nested lists first, so their fields are not bound to this item
    const nested = $root.find('[data-f-list]').toArray().filter(el => !$(el).parents('[data-f-list]').toArray().some(p => $root.find(p).length));
    for (const el of nested) {
      const $l = $(el);
      const tpls = $l.children('[data-item]').toArray();
      const rows = Array.isArray(item[$l.attr('data-f-list')]) ? item[$l.attr('data-f-list')] : [];
      const out = rows.map((row, i) => {
        const $c = $(tpls[i % tpls.length]).clone().removeAttr('data-item');
        if ($c.is('[data-open-first]')) { $c.removeAttr('data-open-first'); if (i === 0) $c.attr('open', ''); }
        this.bind($, $c, row, env, { i });
        return $c;
      });
      $(tpls).remove();
      out.forEach($c => $l.append($c));
      $l.removeAttr('data-f-list');
    }
    const sel = (s) => $root.find(s).addBack(s);
    sel('[data-f-lines]').each((_, el) => {
      const $l = $(el);
      const tpl = $l.children().first();
      const rows = Array.isArray(item[$l.attr('data-f-lines')]) ? item[$l.attr('data-f-lines')] : [];
      $l.children().remove();
      for (const line of rows) {
        const $c = tpl.clone();
        let leaf = $c; while (leaf.children().length) leaf = leaf.children().first();
        leaf.text(String(line));
        $l.append($c);
      }
      $l.removeAttr('data-f-lines');
    });
    sel('[data-f]').each((_, el) => { const f = $(el).attr('data-f'); $(el).text(String(item[f] ?? '')).removeAttr('data-f'); });
    sel('[data-f-img]').each((_, el) => {
      const v = item[$(el).attr('data-f-img')];
      if (v?.src) $(el).attr('src', this.img(v, env.base)).attr('alt', v.alt || '');
      $(el).removeAttr('data-f-img');
    });
    sel('[data-f-link]').each((_, el) => { const v = item[$(el).attr('data-f-link')]; if (v) $(el).attr('href', this.link(v, env.base)); this.ext($(el)); $(el).removeAttr('data-f-link'); });
    sel('[data-f-attr]').each((_, el) => {
      for (const pair of $(el).attr('data-f-attr').split(',')) { const [a, f] = pair.split(':'); $(el).attr(a.trim(), String(item[f.trim()] ?? '')); }
      $(el).removeAttr('data-f-attr');
    });
    $root.find('*').addBack().each((_, el) => attrs(el));
  }
  ext($a) { if (/^https?:/i.test($a.attr('href') || '')) $a.attr('target', '_blank').attr('rel', 'noopener'); }

  renderLists($, doc, env, current) {
    $('[data-list]').each((_, el) => {
      const $l = $(el);
      const name = $l.attr('data-list');
      let items = doc.collections[name] || [];
      if ($l.is('[data-list-skip-current]') && current) items = items.filter(it => it.id !== current.item.id);
      const lim = +($l.attr('data-list-limit') || 0);
      if (lim) items = items.slice(0, lim);
      const tpls = $l.children('[data-item]').toArray();
      if (!tpls.length) return;
      const clones = items.map((it, i) => {
        const $c = $(tpls[i % tpls.length]).clone().removeAttr('data-item');
        this.bind($, $c, it, env, { i, url: this.itemUrl(name, it) });
        return $c;
      });
      $(tpls[0]).before(clones.map($c => $.html($c)).join('\n'));
      $(tpls).remove();
      $l.removeAttr('data-list').removeAttr('data-list-limit').removeAttr('data-list-skip-current');
    });
  }

  fillSlots($, doc, env) {
    $('[data-slot]').each((_, el) => {
      const v = doc.slots[$(el).attr('data-slot')];
      if (typeof v === 'string') $(el).text(v);
      $(el).removeAttr('data-slot').removeAttr('data-max');
    });
    $('[data-slot-img]').each((_, el) => {
      const v = doc.slots[$(el).attr('data-slot-img')];
      if (v?.src) $(el).attr('src', this.img(v, env.base)).attr('alt', v.alt || '');
      $(el).removeAttr('data-slot-img');
    });
    $('[data-slot-link]').each((_, el) => {
      const v = doc.slots[$(el).attr('data-slot-link')];
      if (v) $(el).attr('href', this.link(v, env.base));
      this.ext($(el));
      $(el).removeAttr('data-slot-link');
    });
  }

  postList(doc) {
    return Object.entries(doc.posts).map(([slug, p]) => ({ slug, ...p })).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }
  card(p, env) {
    return `<a class="blog-card" data-cat="${esc(p.category)}" href="${env.base}blog/${p.slug}/">
  <div class="blog-card__img"><img src="${esc(this.img(p.image, env.base))}" alt="${esc(p.image?.alt)}" loading="lazy"></div>
  <div class="blog-card__meta"><span class="cat">${esc(p.category)}</span><span>${short(p.date)}</span></div>
  <h3>${esc(p.title)}</h3>
</a>`;
  }

  credits(doc) {
    const seen = new Map();
    const add = (v) => { if (v?.credit?.name && v.credit.photo_url && !seen.has(v.credit.photo_url)) seen.set(v.credit.photo_url, v.credit); };
    Object.values(doc.slots).forEach(add);
    const walk = (o) => { if (!o || typeof o !== 'object') return; if (o.src && o.credit) add(o); else Object.values(o).forEach(walk); };
    walk(doc.collections); walk(doc.posts);
    return [...seen.values()];
  }

  blogHooks($, doc, env, posts) {
    $('[data-blog-latest]').each((_, el) => { const n = +$(el).attr('data-blog-latest') || 3; $(el).html(posts.slice(0, n).map(p => this.card(p, env)).join('\n')).removeAttr('data-blog-latest'); });
    const f = posts[0];
    $('[data-blog-featured]').replaceWith(f ? `<a class="featured" href="${env.base}blog/${f.slug}/">
    <div class="featured__img"><img src="${esc(this.img(f.image, env.base))}" alt="${esc(f.image?.alt)}"></div>
    <div class="featured__text"><span class="date">${short(f.date)}</span><h2>${esc(f.title)}</h2><p>${esc(f.excerpt)}</p><span class="more">Read article →</span></div>
  </a>` : '');
    if ($('[data-blog-filters]').length) {
      const cats = {}; posts.forEach(p => { cats[p.category] = (cats[p.category] || 0) + 1; });
      $('[data-blog-filters]').html(`<button class="is-active" data-cat="all">All<sup>[${posts.length}]</sup></button>` +
        Object.entries(cats).map(([c, n]) => `<button data-cat="${esc(c)}">${esc(c)}<sup>[${n}]</sup></button>`).join('')).removeAttr('data-blog-filters');
    }
    $('[data-blog-all]').html(posts.map(p => this.card(p, env)).join('\n')).removeAttr('data-blog-all');
    $('[data-credits]').each((_, el) => {
      const list = this.credits(doc);
      $(el).html(list.length ? list.map(c => `<li>Photo by <a href="${esc(c.profile_url)}" target="_blank" rel="noopener">${esc(c.name)}</a> on <a href="${esc(c.photo_url)}" target="_blank" rel="noopener">Unsplash</a></li>`).join('\n') : '<li>No credited photos yet.</li>').removeAttr('data-credits');
    });
  }

  // Render the whole site. Returns Map(relativePath -> html)
  render(doc, env) {
    const out = new Map();
    const posts = this.postList(doc);
    const page = (file, current) => {
      const $ = cheerio.load(this.assemble(file, env));
      this.renderLists($, doc, env, current);
      if (current) {
        this.bind($, $('html'), current.item, env, { i: 0, url: current.url });
        $('title').text($('title').text().replace('{{item.title}}', current.item.title || ''));
        const meta = clean(current.item.meta_description || current.item.intro || '').slice(0, 155);
        $('meta[name="description"]').attr('content', meta);
      }
      this.fillSlots($, doc, env);
      this.blogHooks($, doc, env, posts);
      return $;
    };
    for (const rel of this.pages) out.set(rel, page(rel).html());
    for (const [name, c] of Object.entries(this.collections)) {
      if (!c.page) continue;
      for (const item of doc.collections[name] || []) {
        const url = this.itemUrl(name, item);
        out.set(url.slice(1) + 'index.html', page(c.page, { name, item, url }).html());
      }
    }
    for (const p of posts) {
      const $ = page('blog/_post.html');
      let html = $.html()
        .split('{{post.title}}').join(esc(p.title))
        .split('{{post.meta}}').join(esc(p.meta_description || clean(p.excerpt).slice(0, 155)))
        .split('{{post.category}}').join(esc(p.category))
        .split('{{post.author}}').join(esc(p.author || this.name))
        .split('{{post.date_human}}').join(human(p.date))
        .split('{{post.image}}').join(esc(this.img(p.image, env.base)))
        .split('{{post.image_alt}}').join(esc(p.image?.alt))
        .replace('{{post.body}}', marked.parse(p.body || ''));
      const $p = cheerio.load(html);
      $p('[data-blog-related]').html(posts.filter(x => x.slug !== p.slug).slice(0, 3).map(x => this.card(x, env)).join('\n'));
      out.set(`blog/${p.slug}/index.html`, $p.html());
    }
    if (!env.staging) {
      const urls = [...this.pages.filter(r => !r.startsWith('credits/')).map(r => r.replace(/index\.html$/, '')),
        ...[...out.keys()].filter(k => k.startsWith('services/') && k !== 'services/index.html').map(k => k.replace(/index\.html$/, '')),
        ...posts.map(p => `blog/${p.slug}/`)];
      out.set('robots.txt', env.noindex ? 'User-agent: *\nDisallow: /\n' : `User-agent: *\nDisallow: /staging/\nSitemap: ${env.siteUrl}sitemap.xml\n`);
      out.set('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[...new Set(urls)].map(u => `  <url><loc>${env.siteUrl}${u}</loc></url>`).join('\n')}\n</urlset>\n`);
    }
    return out;
  }
}

// Writes a render into a fresh folder, then points the public symlink at it in one step.
export function publishDir(files, publicLink) {
  const parent = path.dirname(publicLink);
  const dir = path.join(parent, `.${path.basename(publicLink)}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  for (const [rel, html] of files) {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, html);
  }
  const tmp = publicLink + '.next';
  fs.rmSync(tmp, { force: true });
  fs.symlinkSync(dir, tmp);
  let old = null; try { old = fs.realpathSync(publicLink); } catch {}
  fs.renameSync(tmp, publicLink);
  if (old && old !== dir) setTimeout(() => fs.rmSync(old, { recursive: true, force: true }), 60_000).unref?.();
}

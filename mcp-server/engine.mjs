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
      // The link title can carry options: "newtab nofollow sponsored ugc"
      const words = String(t.title || '').toLowerCase().split(/\s+/).filter(Boolean);
      const isOpt = words.length && words.every(w => LINK_OPTS.has(w));
      const rel = isOpt ? words.filter(w => w !== 'newtab' && w !== 'sametab') : (ext ? ['nofollow'] : []);
      const newTab = isOpt ? (words.includes('newtab') || (ext && !words.includes('sametab'))) : ext;
      if (newTab) rel.push('noopener');
      return `<a href="${esc(safe)}"${t.title && !isOpt ? ` title="${esc(t.title)}"` : ''}${newTab ? ' target="_blank"' : ''}${rel.length ? ` rel="${[...new Set(rel)].join(' ')}"` : ''}>${this.parser.parseInline(t.tokens)}</a>`;
    },
    image(t) { return /^https?:/i.test(t.href || '') ? `<img src="${esc(t.href)}" alt="${esc(t.text)}" loading="lazy">` : ''; }
  }
});

const LINK_OPTS = new Set(['newtab', 'sametab', 'nofollow', 'sponsored', 'ugc', 'noreferrer']);
export const REL_OK = ['nofollow', 'sponsored', 'ugc', 'noopener', 'noreferrer'];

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
    // Section library (designed by Interadsion) and the built-in sections of every page
    this.library = fs.existsSync(path.join(this.dir, '_sections/library.json')) ? JSON.parse(this.read('_sections/library.json')) : {};
    this.own = {};
    for (const f of this.pages) {
      const $ = cheerio.load(this.read(f));
      this.own[f] = $('main').children().toArray().map((el, i) => {
        const h = $(el).find('h1,h2,h3').filter((_, x) => !$(x).parents('[data-list]').length).first();
        const list = $(el).find('[data-list]').attr('data-list');
        const label = (h.text() || (list ? `${list} list` : '') || $(el).attr('class') || 'section').replace(/\s+/g, ' ').trim().slice(0, 80);
        return { id: `${f.replace(/\/?index\.html$/, '') || 'home'}-${i + 1}`, own: i, label, slots: $(el).find('[data-slot],[data-slot-img],[data-slot-link]').toArray().map(x => $(x).attr('data-slot') || $(x).attr('data-slot-img') || $(x).attr('data-slot-link')) };
      });
    }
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
    for (const [p, v] of Object.entries(doc.pages || {})) if (v?.custom) set.add(p);
    return set;
  }

  link(v, base) {
    v = String((v && typeof v === 'object' ? v.href : v) || '');
    if (v.startsWith('/')) return base + v.slice(1);
    return v;
  }
  // Sets href, target and rel on an <a> from a link value: "/contact/" or { href, new_tab, rel: [...] }
  applyLink($a, v, base) {
    if (!v) return;
    $a.attr('href', this.link(v, base));
    const o = typeof v === 'object' ? v : {};
    const ext = /^https?:/i.test(this.link(v, base));
    const newTab = o.new_tab ?? ext;
    const rel = new Set(Array.isArray(o.rel) ? o.rel : []);
    if (newTab) { $a.attr('target', '_blank'); rel.add('noopener'); } else $a.removeAttr('target');
    if (rel.size) $a.attr('rel', [...rel].join(' ')); else $a.removeAttr('rel');
  }
  // Text values are plain strings, or { html } with inline links (already cleaned when saved)
  put($el, v) {
    if (v && typeof v === 'object' && typeof v.html === 'string') $el.html(v.html);
    else $el.text(String(v ?? ''));
  }
  putImg($, $el, v, base) {
    if (!v?.src) return;
    $el.attr('src', this.img(v, base)).attr('alt', v.alt || '');
    if (v.link && !$el.closest('a').length) { const $a = $('<a class="img-link"></a>'); this.applyLink($a, v.link, base); $el.wrap($a); }
  }
  img(v, base) { const src = v?.src || ''; return /^https?:\/\//.test(src) ? src : base + src.replace(/^\/+/, ''); }

  assemble(file, env) {
    let html = this.read(file)
      .replace('<!--HEADER-->', this.read('_header.html'))
      .replace('<!--FOOTER-->', this.read('_footer.html'));
    const noindex = env.staging;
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
        this.put(leaf, line);
        $l.append($c);
      }
      $l.removeAttr('data-f-lines');
    });
    sel('[data-f]').each((_, el) => { const f = $(el).attr('data-f'); this.put($(el), item[f]); $(el).removeAttr('data-f'); });
    sel('[data-f-img]').each((_, el) => { const v = item[$(el).attr('data-f-img')]; $(el).removeAttr('data-f-img'); this.putImg($, $(el), v, env.base); });
    sel('[data-f-link]').each((_, el) => { const v = item[$(el).attr('data-f-link')]; if (v) this.applyLink($(el), v, env.base); else this.ext($(el)); $(el).removeAttr('data-f-link'); });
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
      $(tpls).find('h1,h2,h3,h4,h5,h6').each((_, h) => { const f = $(h).find('[data-f]').addBack('[data-f]').first().attr('data-f'); if (f && !$(h).attr('data-hk')) $(h).attr('data-hk', `list:${name}.${f}`); });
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
      if (v !== undefined && v !== null) this.put($(el), v);
      $(el).removeAttr('data-slot').removeAttr('data-max');
    });
    $('[data-slot-img]').each((_, el) => {
      const v = doc.slots[$(el).attr('data-slot-img')];
      $(el).removeAttr('data-slot-img');
      this.putImg($, $(el), v, env.base);
    });
    $('[data-slot-link]').each((_, el) => {
      const v = doc.slots[$(el).attr('data-slot-link')];
      if (v) this.applyLink($(el), v, env.base); else this.ext($(el));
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

  pathOf(rel) { return '/' + rel.replace(/index\.html$/, ''); }
  // The section order of a page: saved layout, or the template's own sections
  layout(doc, rel) {
    const saved = doc.pages?.[this.pathOf(rel)]?.sections;
    return Array.isArray(saved) ? saved : (this.own[rel] || []).map(o => ({ id: o.id, own: o.own }));
  }
  // Puts the page's sections in order and fills library sections. Headings get a data-hk key for heading overrides.
  buildSections($, rel, doc, env, custom) {
    const main = $('main');
    if (!main.length) return;
    const own = main.children().toArray();
    own.forEach(el => $(el).find('h1,h2,h3,h4,h5,h6').each((_, h) => { const k = $(h).find('[data-slot]').addBack('[data-slot]').first().attr('data-slot'); if (k) $(h).attr('data-hk', k); }));
    const sections = custom ? (custom.sections || []) : this.layout(doc, rel);
    const keep = custom ? own.filter(el => $(el).is('[data-page-hero]')) : [];
    const html = sections.map(sec => {
      if (sec.own !== undefined) return own[sec.own] ? $.html(own[sec.own]) : '';
      const tpl = this.library[sec.type] ? this.read(`_sections/${sec.type}.html`).split('{{base}}').join(env.base) : null;
      if (!tpl) return '';
      const $s = cheerio.load(tpl, null, false);
      const root = $s.root().children().first();
      root.attr('data-section', sec.id);
      root.find('h1,h2,h3,h4,h5,h6').each((_, h) => {
        const f = $s(h).find('[data-f]').addBack('[data-f]').first().attr('data-f'); if (!f) return;
        const list = $s(h).parents('[data-f-list]').first().attr('data-f-list');
        if (!$s(h).parents('[data-list]').length) $s(h).attr('data-hk', list ? `${sec.id}.${list}.${f}` : `${sec.id}.${f}`);
      });
      this.renderLists($s, doc, env, null);
      this.bind($s, root, { ...(this.library[sec.type].defaults || {}), ...sec.data }, env, { i: 0 });
      return $s.html();
    }).join('\n');
    main.empty();
    keep.forEach(el => main.append(el));
    main.append(html);
  }
  applyHeadings($, overrides = {}) {
    for (const [k, lvl] of Object.entries(overrides)) {
      $(`[data-hk="${k.replace(/"/g, '')}"]`).each((_, el) => { if (/^h[1-6]$/.test(el.name) && lvl >= 1 && lvl <= 6) el.name = 'h' + lvl; });
    }
  }
  outlineOf($) {
    return $('main h1, main h2, main h3, main h4, main h5, main h6').toArray().map(h => ({ level: +h.name[1], text: $(h).text().replace(/\s+/g, ' ').trim().slice(0, 120), key: $(h).attr('data-hk') || null }));
  }
  // SEO tags from the page settings and the site settings
  applySeo($, path, doc, env, fallback = {}) {
    const seo = doc.pages?.[path]?.seo || {};
    const site = doc.site?.seo || {};
    const abs = (u) => (u && u.startsWith('/') ? env.siteUrl.replace(/\/$/, '') + u : u);
    if (seo.title) $('title').text(seo.title);
    if (seo.description !== undefined || fallback.description !== undefined) {
      const d = seo.description ?? fallback.description;
      if ($('meta[name="description"]').length) $('meta[name="description"]').attr('content', d); else $('head').append(`<meta name="description" content="${esc(d)}">`);
    }
    const head = $('head');
    if (!env.staging) {
      head.append(`\n  <link rel="canonical" href="${esc(abs(seo.canonical) || env.siteUrl.replace(/\/$/, '') + path)}">`);
      if (seo.noindex && !$('meta[name="robots"]').length) head.append('\n  <meta name="robots" content="noindex, follow">');
    }
    const ogTitle = seo.og_title || seo.title || $('title').text();
    const ogDesc = seo.og_description || $('meta[name="description"]').attr('content') || '';
    head.append(`\n  <meta property="og:title" content="${esc(ogTitle)}">\n  <meta property="og:description" content="${esc(ogDesc)}">\n  <meta property="og:type" content="${fallback.ogType || 'website'}">\n  <meta property="og:url" content="${esc(env.siteUrl.replace(/\/$/, '') + path)}">`);
    const ogImg = seo.og_image?.src || fallback.image;
    if (ogImg) head.append(`\n  <meta property="og:image" content="${esc(/^https?:/.test(ogImg) ? ogImg : env.siteUrl.replace(/\/$/, '') + '/' + ogImg.replace(/^\/+/, ''))}">\n  <meta name="twitter:card" content="summary_large_image">`);
    for (const block of [...(site.schema || []), ...(seo.schema || [])]) {
      head.append(`\n  <script type="application/ld+json">${JSON.stringify(block).replace(/</g, '\\u003c')}</script>`);
    }
  }

  // Render the whole site. Returns Map(relativePath -> html). env.keepKeys leaves heading keys in for the outline tool.
  render(doc, env, only) {
    const out = new Map();
    const posts = this.postList(doc);
    const finish = ($, path) => {
      this.applyHeadings($, doc.pages?.[path]?.headings);
      if (!env.keepKeys) $('[data-hk]').removeAttr('data-hk');
      $('[data-section]').removeAttr('data-section');
      return $;
    };
    const page = (file, current, path) => {
      const $ = cheerio.load(this.assemble(file, env));
      if (this.own[file]) this.buildSections($, file, doc, env, null);
      this.renderLists($, doc, env, current);
      if (current) {
        this.bind($, $('html'), current.item, env, { i: 0, url: current.url });
        $('title').text($('title').text().replace('{{item.title}}', current.item.title || ''));
        $('meta[name="description"]').attr('content', clean(current.item.meta_description || current.item.intro || '').slice(0, 155));
      }
      this.fillSlots($, doc, env);
      this.blogHooks($, doc, env, posts);
      this.applySeo($, path, doc, env, current ? { image: current.item.image?.src } : {});
      return finish($, path);
    };
    const want = (p) => !only || only === p;
    for (const rel of this.pages) { const p = this.pathOf(rel); if (want(p)) out.set(rel, page(rel, null, p).html()); }
    for (const [name, c] of Object.entries(this.collections)) {
      if (!c.page) continue;
      for (const item of doc.collections[name] || []) {
        const url = this.itemUrl(name, item);
        if (want(url)) out.set(url.slice(1) + 'index.html', page(c.page, { name, item, url }, url).html());
      }
    }
    // Pages created by the SEO partner: page shell plus library sections
    for (const [p, pg] of Object.entries(doc.pages || {})) {
      if (!pg?.custom || !want(p)) continue;
      const $ = cheerio.load(this.assemble('_page.html', env).split('{{page.title}}').join(esc(pg.title)));
      this.buildSections($, null, doc, env, pg);
      this.bind($, $('[data-page-hero]'), { title: pg.title, intro: pg.intro || '' }, env, { i: 0 });
      $('[data-page-hero]').removeAttr('data-page-hero');
      if (!pg.intro) $('main p').first().remove();
      this.fillSlots($, doc, env);
      this.blogHooks($, doc, env, posts);
      this.applySeo($, p, doc, env, { description: clean(pg.intro || '').slice(0, 155) });
      out.set(p.slice(1) + 'index.html', finish($, p).html());
    }
    for (const p of posts) {
      const path = `/blog/${p.slug}/`;
      if (!want(path)) continue;
      const $ = cheerio.load(this.assemble('blog/_post.html', env));
      this.fillSlots($, doc, env);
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
      this.applySeo($p, path, doc, env, { image: p.image?.src, ogType: 'article' });
      out.set(`blog/${p.slug}/index.html`, finish($p, path).html());
    }
    if (!env.staging && !only) {
      const seo = doc.site?.seo || {};
      const indexing = seo.allow_indexing ?? !env.noindex;
      const excluded = new Set([...(seo.sitemap_exclude || []), ...Object.entries(doc.pages || {}).filter(([, v]) => v?.seo?.noindex).map(([k]) => k)]);
      const urls = [...out.keys()].filter(k => k.endsWith('index.html')).map(k => '/' + k.replace(/index\.html$/, '')).filter(u => u !== '/credits/' && !excluded.has(u));
      out.set('robots.txt', !indexing ? 'User-agent: *\nDisallow: /\n' : (seo.robots_txt || `User-agent: *\nDisallow: /staging/\n`) + `\nSitemap: ${env.siteUrl}sitemap.xml\n`);
      out.set('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[...new Set(urls)].sort().map(u => `  <url><loc>${env.siteUrl.replace(/\/$/, '')}${u}</loc></url>`).join('\n')}\n</urlset>\n`);
      if (!indexing) for (const [k, v] of out) if (k.endsWith('.html') && !v.includes('name="robots"')) out.set(k, v.replace('<head>', '<head>\n  <meta name="robots" content="noindex, nofollow">'));
    }
    return out;
  }

  // Heading outline of one page, with keys that set_heading_level accepts
  outline(doc, path) {
    const files = this.render(doc, { base: '/', staging: true, keepKeys: true, siteUrl: 'https://x/' }, path);
    const html = [...files.values()][0];
    if (!html) return null;
    return this.outlineOf(cheerio.load(html));
  }
  redirects(doc) { return (doc.site?.redirects || []).filter(r => r.from && r.to); }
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

// Everything a client can do. No tool touches templates, layout, headings, meta tags or page structure.
// Edits land on staging straight away. Nothing reaches the live site until the client approves.
import { z } from 'zod';
import crypto from 'node:crypto';
import { registerAppTool, registerAppResource, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { slugify } from './engine.mjs';
import { UI, reviewHtml, photosHtml, choicesHtml } from './apps.mjs';
import { registerPartnerTools } from './partner.mjs';
import { plain, isRich, sanitizeRich } from './rich.mjs';

const text = (t, data) => ({ content: [{ type: 'text', text: data ? `${t}\n\n${JSON.stringify(data, null, 2)}` : t }] });
const fail = (t) => ({ isError: true, content: [{ type: 'text', text: t }] });
const cleanText = (raw) => String(raw ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
const todayKL = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
const clip = (s, n = 90) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// Suggested lengths are advice. The safety cap only stops pasted essays from breaking the layout.
const cap = (suggest) => Math.max(suggest * 3, suggest + 80);
function checkLength(t, suggest, label) {
  if (!t) return { error: `${label} cannot be empty.` };
  if (t.length > cap(suggest)) return { error: `${label} is ${t.length} characters. The design suggests about ${suggest}, and anything over ${cap(suggest)} would break the layout. Please shorten it.` };
  return t.length > suggest ? { warning: `${label} is ${t.length} characters, longer than the suggested ${suggest}. It is saved, but it may wrap onto more lines or look crowded. Check the staging preview.` } : {};
}
function checkBody(md) {
  const body = String(md ?? '').replace(/\r\n/g, '\n').trim();
  if (body.length < 400) return { error: `The article body is ${body.length} characters. Please write at least 400 characters.` };
  if (body.length > 20000) return { error: 'The article body is longer than 20,000 characters. Please shorten it or split it into two posts.' };
  if (/<\s*[a-z!\/]/i.test(body)) return { error: 'The article contains HTML code. Please use plain text with simple formatting only (## for headings, - for bullet points, **bold**).' };
  if (/javascript:/i.test(body)) return { error: 'The article contains a script link, which is not allowed.' };
  return { body: body.replace(/^#\s+/gm, '## ') };
}
function metaFrom(excerpt) {
  const t = cleanText(excerpt);
  if (t.length <= 155) return t;
  const cut = t.slice(0, 155);
  return cut.slice(0, cut.lastIndexOf(' ')).replace(/[,.;:]$/, '') + '…';
}

// Codes that prove the client was asked before something is deleted. Valid while the process runs
// and only for the exact thing that was shown to the client.
const CONFIRM_SECRET = crypto.randomBytes(16).toString('hex');
const confirmCode = (...parts) => crypto.createHash('sha256').update(CONFIRM_SECRET + JSON.stringify(parts)).digest('hex').slice(0, 6);

export function registerTools(server, ctx) {
  const { site, store, images, stock, client, cfg, render } = ctx;
  const actor = client.name;
  const partner = client.role === 'partner';
  const stagingUrl = cfg.publicUrl + '/staging/';
  const liveUrl = cfg.publicUrl + '/';
  const pageUrl = (path, staging = true) => (staging ? cfg.publicUrl + '/staging' : cfg.publicUrl) + (path || '/');
  const stg = () => store.doc('staging');
  // Partners deal with Interadsion directly; clients see every contact
  const contacts = client.role === 'partner' ? cfg.support.slice(0, 1) : cfg.support;
  const support = contacts.map(c => `${c.name}: ${c.url}`).join(' or ');
  const supportLine = `For that, please contact ${support}.`;
  // First call shows what will be deleted and returns a code. The client must agree before the second call.
  function needConfirm(what, code, extra = '') {
    return { content: [{ type: 'text', text: `Not deleted yet. Ask the client to confirm: ${what}.${extra}\nUse ask_client with the buttons "Yes, delete it" and "No, keep it". Only if they choose yes, call this tool again with confirm_code "${code}". Deleted items are kept in the deleted items log and can be brought back later with restore_deleted_item.` }] };
  }

  // ---------- links ----------
  function checkLink(raw, doc) {
    let v = String(raw ?? '').trim();
    if (!v) return { error: 'The link is empty.' };
    if (v.startsWith(cfg.publicUrl)) v = v.slice(cfg.publicUrl.length).replace(/^\/staging(?=\/)/, '') || '/';
    if (/^(javascript|data|vbscript):/i.test(v)) return { error: 'That kind of link is not allowed.' };
    if (v.startsWith('#')) return /^#[A-Za-z][\w-]*$/.test(v) ? { value: v } : { error: 'Section links look like #section-name.' };
    if (/^tel:/i.test(v)) { const n = v.slice(4).replace(/[\s()-]/g, ''); return /^\+?\d{6,15}$/.test(n) ? { value: 'tel:' + n } : { error: 'Phone links need a phone number, for example tel:+60312345678.' }; }
    if (/^mailto:/i.test(v)) return /^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(v) ? { value: v } : { error: 'Email links look like mailto:hello@example.com.' };
    if (/^https?:\/\//i.test(v)) {
      try { const u = new URL(v); if (u.protocol !== 'https:') return { error: 'Outside links must start with https:// for safety.' }; return { value: u.toString() }; }
      catch { return { error: 'That web address is not valid.' }; }
    }
    if (/^www\./i.test(v)) return checkLink('https://' + v, doc);
    // a page on this website
    let p = v.startsWith('/') ? v : '/' + v;
    const [path, hash] = p.split('#');
    let q = path.endsWith('/') ? path : path + '/';
    if (q === '//') q = '/';
    const known = site.knownPaths(doc);
    if (!known.has(q)) return { error: `There is no page at ${q} on this website. Pages you can link to: ${[...known].sort().join(', ')}` };
    return { value: q + (hash ? '#' + hash : '') };
  }
  const linkHelp = 'A page on this site such as /contact/ or /services/teeth-whitening/, a section such as #team, tel:+60312345678, mailto:hello@example.com, https://wa.me/60123456789 for WhatsApp, or any https:// address.';

  // ---------- targets for images ----------
  // "home.hero.image1"  |  "services/<item id>/image"  |  "blog/<slug>/image"
  function resolveTarget(target, doc) {
    const t = String(target || '').trim();
    if (site.slots.has(t)) {
      const s = site.slots.get(t);
      if (s.type !== 'image') return { error: `${t} is a ${s.type} slot, not an image.` };
      return { key: 'slot:' + t, label: `${t} (${s.page} page)`, get: () => doc.slots[t], put: (v) => ({ key: 'slot:' + t, value: v }) };
    }
    const m = t.match(/^([a-z0-9_-]+)\/([a-z0-9_-]+)\/([a-z0-9_]+)$/i);
    if (m && m[1] === 'blog') {
      const post = doc.posts[m[2]];
      if (!post) return { error: `There is no blog post ${m[2]}.` };
      if (m[3] !== 'image') return { error: 'Blog posts have one image, called image.' };
      return { key: 'post:' + m[2], label: `blog post "${post.title}"`, get: () => post.image, put: (v) => ({ key: 'post:' + m[2], value: { ...post, image: v } }) };
    }
    if (m && site.collections[m[1]]) {
      const c = site.collections[m[1]];
      const f = c.fields[m[3]];
      if (!f || f.type !== 'image') return { error: `${c.label} items have no image field called ${m[3]}. Image fields: ${Object.entries(c.fields).filter(([, v]) => v.type === 'image').map(([k]) => k).join(', ')}` };
      const items = doc.collections[m[1]] || [];
      const i = items.findIndex(x => x.id === m[2]);
      if (i < 0) return { error: `There is no ${c.item_label} with id ${m[2]}. Use list_collection to see the ids.` };
      return {
        key: 'col:' + m[1], label: `${c.item_label} "${items[i].title || items[i].name}" (${f.label || m[3]})`, get: () => items[i][m[3]],
        put: (v) => { const next = structuredClone(items); next[i][m[3]] = v; return { key: 'col:' + m[1], value: next }; }
      };
    }
    return { error: `Unknown image target "${t}". Use a slot id such as home.hero.image1, a collection item such as services/teeth-whitening/image, or blog/<slug>/image.` };
  }

  function save(key, value, summary) {
    const id = store.set(key, value, actor, summary);
    if (id) render('staging');
    return id;
  }

  // ---------- cards ----------
  registerAppResource(server, 'Review changes', UI.review, { description: 'Approve or discard the changes waiting on staging' }, async () => ({
    contents: [{ uri: UI.review, mimeType: RESOURCE_MIME_TYPE, text: reviewHtml(cfg.publicUrl), _meta: { ui: { csp: { resourceDomains: [cfg.publicUrl, 'https://images.unsplash.com'] }, prefersBorder: true } } }]
  }));
  registerAppResource(server, 'Stock photos', UI.photos, { description: 'Pick a stock photo' }, async () => ({
    contents: [{ uri: UI.photos, mimeType: RESOURCE_MIME_TYPE, text: photosHtml(cfg.publicUrl), _meta: { ui: { csp: { resourceDomains: [cfg.publicUrl, 'https://images.unsplash.com'] }, prefersBorder: true } } }]
  }));
  registerAppResource(server, 'Choices', UI.choices, { description: 'Buttons for a quick answer' }, async () => ({
    contents: [{ uri: UI.choices, mimeType: RESOURCE_MIME_TYPE, text: choicesHtml(cfg.publicUrl), _meta: { ui: { csp: { resourceDomains: [cfg.publicUrl] } } } }]
  }));

  // ---------- overview ----------
  server.registerTool('get_site_overview', {
    title: 'Site overview',
    description: 'Start here. Shows the pages, the lists of items the client can add to (services, doctors, testimonials), the staging and live links, how many changes are waiting for approval, and what the client is allowed to change.',
    inputSchema: {}, annotations: { readOnlyHint: true }
  }, async () => {
    const doc = stg();
    const pages = {};
    for (const s of site.slots.values()) (pages[s.page] ??= { url: site.pageUrls[s.page], text: 0, images: 0, links: 0 })[s.type === 'text' ? 'text' : s.type === 'image' ? 'images' : 'links']++;
    const lists = Object.fromEntries(Object.entries(site.collections).map(([k, c]) => [k, {
      label: c.label, items: (doc.collections[k] || []).map(x => ({ id: x.id, name: x.title || x.name })), min: c.min, max: c.max,
      own_pages: c.url ? `Each ${c.item_label} gets its own page at /${c.url}` : undefined, note: c.note
    }]));
    const roleLine = partner
      ? `You are signed in as ${actor}, an SEO partner. On top of the content tools you can add, edit, move and remove library sections, add links inside text with nofollow, sponsored or new tab options, change heading levels, meta titles and descriptions, canonical, noindex, JSON-LD schema, robots.txt, sitemap exclusions, redirects and search indexing. You publish your own changes with review_changes and publish_to_live. You cannot change the design, create new kinds of sections, add features (shop, booking, forms) or reach the server. ${store.setting('partner_can_create_pages') === '1' ? 'You can create new pages from the page template.' : 'New pages are requested from Interadsion (create_page logs the request).'}`
      : `You are signed in as ${actor}, the website owner.`;
    return text(`${roleLine}\n\nWebsite: ${cfg.siteName}
Staging (drafts, safe to change): ${stagingUrl}
Live (public): ${liveUrl}
Changes waiting for approval: ${store.diff().length}
Stock photos: ${stock.ready() ? 'available (search_stock_photos and use_stock_photo)' : 'not switched on yet'}
Editor version: 2. Tools in this version include review_changes, search_stock_photos, add_collection_item, update_link, ask_client and list_deleted_items. If any of these are missing from your tool list, the connection is using an old saved tool list: tell the client to disconnect and reconnect this connector in their Claude settings, then start a new chat. Do not report it as a server bug.

How it works: every edit is saved on staging at once as a draft. The live site only changes when the client approves on the review card (review_changes, then publish_to_live).

${partner ? 'Content tools: text, images, button links, list items (services, doctors, testimonials) and blog posts. Suggested lengths are guidance.' : 'The client can change: text in marked places, images, button links, items in the lists below (add, edit, remove, reorder), and blog posts. Suggested lengths are guidance: longer text is saved with a warning.\nThe client cannot change: layout, sections, page structure, design, menus, new pages, SEO titles or meta descriptions.'} ${supportLine} You can log requests with request_design_change.
Deleting anything always needs the client's confirmation, and deleted items can be restored later (list_deleted_items).`, { pages, lists, blog_posts: Object.keys(doc.posts).length });
  });

  server.registerTool('list_editable_content', {
    title: 'List editable content',
    description: 'Lists the text, image and link slots for one page with their current staging values and suggested lengths. Pages: ' + [...new Set([...site.slots.values()].map(s => s.page))].join(', ') + '. Lists of items (services, doctors, testimonials) are read with list_collection.',
    inputSchema: { page: z.string().describe('Page key, for example home, about, services, contact, blog, global (header and footer)') },
    annotations: { readOnlyHint: true }
  }, async ({ page }) => {
    const doc = stg();
    const slots = [...site.slots.values()].filter(s => s.page === page);
    if (!slots.length) return fail(`No page called "${page}". Pages: ${[...new Set([...site.slots.values()].map(s => s.page))].join(', ')}`);
    const rows = slots.map(s => {
      const v = doc.slots[s.id] ?? s.default;
      if (s.type === 'text') return { slot: s.id, type: 'text', suggested_length: s.suggest, current: v };
      if (s.type === 'image') return { slot: s.id, type: 'image', current: v?.src, alt: v?.alt, credit: v?.credit?.name };
      return { slot: s.id, type: 'link', button_text_slot: s.label_slot, current: v };
    });
    return text(`Editable content on "${page}" (${site.pageUrls[page]}). Staging preview: ${pageUrl(site.pageUrls[page]?.startsWith('/') ? site.pageUrls[page] : '/')}`, rows);
  });

  // ---------- text and links ----------
  server.registerTool('update_text', {
    title: 'Change text',
    description: 'Changes the text in one slot on staging. Plain text only. The suggested length is advice: longer text is saved with a warning that it may wrap. Use the client\'s own words.',
    inputSchema: { slot: z.string(), text: z.union([z.string(), z.number()]).describe('The new text. Numbers are fine, for example 200 or 4.95') }
  }, async ({ slot, text: raw }) => {
    const s = site.slots.get(slot);
    if (!s) return fail(`Unknown slot "${slot}". Use list_editable_content to see the slots of a page.`);
    if (s.type !== 'text') return fail(`${slot} is a ${s.type} slot. Use ${s.type === 'image' ? 'replace_image or use_stock_photo' : 'update_link'}.`);
    const t = cleanText(raw);
    const chk = checkLength(t, s.suggest, 'The text');
    if (chk.error) return fail(chk.error);
    const before = stg().slots[slot];
    const id = save('slot:' + slot, t, `Text ${slot}: "${clip(t, 60)}"`);
    if (!id) return text('That is already the current text. Nothing changed.');
    return text(`Saved on staging as change #${id}.${chk.warning ? '\nWarning: ' + chk.warning : ''}
Before: ${before}
After: ${t}
Preview: ${pageUrl(s.page === 'global' ? '/' : site.pageUrls[s.page])}
Not live yet. When the client is done, call review_changes.`);
  });

  server.registerTool('update_link', {
    title: 'Change a button link',
    description: 'Changes where a button goes. Use a link slot (ends in _link, see list_editable_content) or, for an item in a list, update_collection_item. Accepts: ' + linkHelp,
    inputSchema: { slot: z.string(), url: z.string(), new_tab: z.boolean().optional().describe('Open in a new tab. Outside links open in a new tab by default.'), rel: z.array(z.enum(['nofollow', 'sponsored', 'ugc', 'noreferrer'])).optional() }
  }, async ({ slot, url, new_tab, rel }) => {
    const s = site.slots.get(slot);
    if (!s || s.type !== 'link') return fail(`"${slot}" is not a link slot. Link slots end in _link. Use list_editable_content to find them.`);
    const doc = stg();
    const chk = checkLink(url, doc);
    if (chk.error) return fail(chk.error);
    const value = new_tab !== undefined || rel?.length ? { href: chk.value, new_tab: new_tab ?? /^https?:/.test(chk.value), rel: rel || [] } : chk.value;
    const id = save('slot:' + slot, value, `Link ${slot} → ${chk.value}`);
    if (!id) return text('The button already points there.');
    return text(`Saved on staging as change #${id}. The "${doc.slots[s.label_slot] ?? s.label_slot}" button now goes to ${chk.value}.\nPreview: ${pageUrl(s.page === 'global' ? '/' : site.pageUrls[s.page])}`);
  });

  // ---------- collections ----------
  const colNames = Object.keys(site.collections);
  const colEnum = z.enum(colNames);
  function fieldHelp(c) {
    return Object.entries(c.fields).map(([k, f]) => {
      if (f.type === 'list') return `${k}: list of ${f.min}-${f.max} objects {${Object.entries(f.fields).map(([a, b]) => a + (b.type === 'lines' ? ' (list of short lines)' : '')).join(', ')}}`;
      if (f.type === 'lines') return `${k}: list of ${f.min}-${f.max} short lines (about ${f.suggest} characters each)`;
      if (f.type === 'choice') return `${k}: one of ${f.options.join(', ')}`;
      if (f.type === 'image') return `${k}: image (set with replace_image or use_stock_photo)`;
      if (f.type === 'link') return `${k}: link`;
      return `${k}: text, about ${f.suggest} characters`;
    }).join('\n');
  }
  // Validates and cleans item fields. Returns { value, warnings } or { error }
  function cleanFields(fields, defs, doc, path = '') {
    const out = {}, warnings = [];
    for (const [k, v] of Object.entries(fields || {})) {
      const f = defs[k];
      const name = path + k;
      if (!f) return { error: `Unknown field "${name}". Fields: ${Object.keys(defs).join(', ')}` };
      if (f.type === 'image') return { error: `Images are set with replace_image or use_stock_photo, not here (field ${name}).` };
      if (f.type === 'text') {
        let val = cleanText(v);
        if (partner && isRich(v)) { const r = sanitizeRich(v, checkLink, doc); if (r.error) return r; val = r.value; }
        const c = checkLength(cleanText(plain(val)), f.suggest, `"${name}"`);
        if (c.error) return c; if (c.warning) warnings.push(c.warning); out[k] = val;
      } else if (f.type === 'choice') {
        if (!f.options.includes(v)) return { error: `"${name}" must be one of: ${f.options.join(', ')}` }; out[k] = v;
      } else if (f.type === 'link') {
        const c = checkLink(v, doc); if (c.error) return { error: `"${name}": ${c.error}` }; out[k] = c.value;
      } else if (f.type === 'lines') {
        if (!Array.isArray(v)) return { error: `"${name}" must be a list of short lines.` };
        if (v.length < f.min || v.length > f.max) return { error: `"${name}" needs ${f.min} to ${f.max} lines.` };
        out[k] = [];
        for (const line of v) {
          let val = cleanText(line);
          if (partner && isRich(line)) { const r = sanitizeRich(line, checkLink, doc); if (r.error) return r; val = r.value; }
          const c = checkLength(cleanText(plain(val)), f.suggest, `A line in "${name}"`); if (c.error) return c; if (c.warning) warnings.push(c.warning); out[k].push(val);
        }
      } else if (f.type === 'list') {
        if (!Array.isArray(v)) return { error: `"${name}" must be a list.` };
        if (v.length < f.min || v.length > f.max) return { error: `"${name}" needs ${f.min} to ${f.max} entries.` };
        out[k] = [];
        for (const [i, row] of v.entries()) {
          const r = cleanFields(row, f.fields, doc, `${name}[${i + 1}].`);
          if (r.error) return r;
          const missing = Object.keys(f.fields).filter(x => !(x in r.value));
          if (missing.length) return { error: `"${name}" entry ${i + 1} is missing: ${missing.join(', ')}` };
          warnings.push(...r.warnings); out[k].push(r.value);
        }
      }
    }
    return { value: out, warnings };
  }
  const itemName = (x) => x.title || x.name || x.id;
  const itemPreview = (name, x) => { const u = site.itemUrl(name, x); return pageUrl(u || site.pageUrls[name === 'services' ? 'services' : name === 'doctors' ? 'about' : 'home']); };

  server.registerTool('list_collection', {
    title: 'List items',
    description: `Shows every item in a list with all its fields. Lists: ${colNames.map(n => `${n} (${site.collections[n].label})`).join(', ')}.`,
    inputSchema: { collection: colEnum }, annotations: { readOnlyHint: true }
  }, async ({ collection }) => {
    const c = site.collections[collection];
    const items = stg().collections[collection] || [];
    return text(`${c.label}: ${items.length} item(s), allowed ${c.min} to ${c.max}. ${c.note || ''}
Fields:
${fieldHelp(c)}
Images of an item are set with replace_image or use_stock_photo using target "${collection}/<id>/<field>".`, items.map(x => ({ ...x, preview: itemPreview(collection, x) })));
  });

  server.registerTool('add_collection_item', {
    title: 'Add an item',
    description: 'Adds a new item to a list, for example a new service card (which also creates its own service page), a new doctor or a new testimonial. Ask the client for the content, do not invent prices or medical claims. Required and optional fields are listed by list_collection. Photos are added afterwards with use_stock_photo or replace_image.',
    inputSchema: {
      collection: colEnum,
      fields: z.record(z.string(), z.any()).describe('Field values for the new item'),
      position: z.number().int().min(1).optional().describe('1 = first. Default is last.')
    }
  }, async ({ collection, fields, position }) => {
    const c = site.collections[collection];
    const doc = stg();
    const items = doc.collections[collection] || [];
    if (items.length >= c.max) return fail(`This list already has the maximum of ${c.max} ${c.label.toLowerCase()}. Remove one first, or ask Interadsion Studio to raise the limit.`);
    const r = cleanFields(fields, c.fields, doc);
    if (r.error) return fail(r.error);
    const missing = (c.required || []).filter(k => !(k in r.value));
    if (missing.length) return fail(`Missing: ${missing.join(', ')}.\nFields:\n${fieldHelp(c)}`);
    const item = {};
    for (const [k, f] of Object.entries(c.fields)) item[k] = k in r.value ? r.value[k] : structuredClone(f.default ?? (f.type === 'lines' || f.type === 'list' ? [] : ''));
    if (c.url) {
      let slug = slugify(item.title || item.name), n = 2;
      const taken = new Set(items.map(x => x.slug));
      while (taken.has(slug) || (collection === 'services' && slug === 'index')) slug = `${slugify(item.title || item.name)}-${n++}`;
      item.slug = slug; item.id = slug;
    } else {
      let n = items.length + 1; const ids = new Set(items.map(x => x.id));
      while (ids.has(`${collection.slice(0, 3)}${n}`)) n++;
      item.id = `${collection.slice(0, 3)}${n}`;
    }
    const next = [...items];
    next.splice(position ? Math.min(position - 1, next.length) : next.length, 0, item);
    const id = save('col:' + collection, next, `Added ${c.item_label} "${itemName(item)}"`);
    const imgs = Object.entries(c.fields).filter(([, f]) => f.type === 'image').map(([k]) => `${collection}/${item.id}/${k}`);
    return text(`Added ${c.item_label} "${itemName(item)}" on staging as change #${id}.${r.warnings.length ? '\nWarnings:\n- ' + r.warnings.join('\n- ') : ''}
Preview: ${itemPreview(collection, item)}
It still has a placeholder photo. Offer the client a stock photo (search_stock_photos with target ${imgs[0]}) or an upload. Image targets: ${imgs.join(', ')}`);
  });

  server.registerTool('update_collection_item', {
    title: 'Edit an item',
    description: 'Changes fields of one item in a list (only the fields you pass). Lists such as packages, includes and benefits are replaced as a whole, so pass the full new list. Links accept: ' + linkHelp,
    inputSchema: { collection: colEnum, item_id: z.string(), fields: z.record(z.string(), z.any()) }
  }, async ({ collection, item_id, fields }) => {
    const c = site.collections[collection];
    const doc = stg();
    const items = doc.collections[collection] || [];
    const i = items.findIndex(x => x.id === item_id);
    if (i < 0) return fail(`No ${c.item_label} with id "${item_id}". Ids: ${items.map(x => x.id).join(', ')}`);
    const r = cleanFields(fields, c.fields, doc);
    if (r.error) return fail(r.error);
    const next = structuredClone(items);
    Object.assign(next[i], r.value);
    const id = save('col:' + collection, next, `Edited ${c.item_label} "${itemName(next[i])}": ${Object.keys(r.value).join(', ')}`);
    if (!id) return text('Nothing changed.');
    return text(`Saved on staging as change #${id}.${r.warnings.length ? '\nWarnings:\n- ' + r.warnings.join('\n- ') : ''}\nPreview: ${itemPreview(collection, next[i])}`);
  });

  server.registerTool('remove_collection_item', {
    title: 'Remove an item',
    description: 'Removes an item from a list (for a service, its page is removed too). Call it first without confirm_code: it returns what will be removed and a code. Ask the client with ask_client, and only if they confirm call again with the code. The removed item is kept in the deleted items log.',
    inputSchema: { collection: colEnum, item_id: z.string(), confirm_code: z.string().optional() }, annotations: { destructiveHint: true }
  }, async ({ collection, item_id, confirm_code }) => {
    const c = site.collections[collection];
    const doc = stg();
    const items = doc.collections[collection] || [];
    const it = items.find(x => x.id === item_id);
    if (!it) return fail(`No ${c.item_label} with id "${item_id}".`);
    if (items.length <= c.min) return fail(`The list needs at least ${c.min} item(s).`);
    let warn = '';
    const url = site.itemUrl(collection, it);
    if (url) {
      const linked = Object.entries(doc.slots).filter(([, v]) => typeof v === 'string' && v.startsWith(url)).map(([k]) => k);
      if (linked.length) return fail(`These buttons link to that page: ${linked.join(', ')}. Point them somewhere else with update_link first.`);
      warn = `\nIts page ${url} is removed from staging and will disappear from the live site after publishing.`;
    }
    const code = confirmCode('remove', collection, it);
    if (confirm_code !== code) return needConfirm(`remove the ${c.item_label} "${itemName(it)}"${url ? ' and its page ' + url : ''}`, code);
    const trashId = store.toTrash(actor, 'collection-item', `${c.item_label} "${itemName(it)}"`, { collection, item: it, position: items.indexOf(it) });
    const id = save('col:' + collection, items.filter(x => x.id !== item_id), `Removed ${c.item_label} "${itemName(it)}"`);
    return text(`Removed "${itemName(it)}" on staging as change #${id}. Kept in the deleted items log as #${trashId}, so it can be restored later.${warn}`);
  });

  server.registerTool('move_collection_item', {
    title: 'Reorder an item',
    description: 'Moves an item to a new position in its list. Position 1 is first. On the home page only the first three doctors are shown.',
    inputSchema: { collection: colEnum, item_id: z.string(), position: z.number().int().min(1) }
  }, async ({ collection, item_id, position }) => {
    const items = stg().collections[collection] || [];
    const i = items.findIndex(x => x.id === item_id);
    if (i < 0) return fail(`No item with id "${item_id}".`);
    const next = [...items]; const [it] = next.splice(i, 1); next.splice(Math.min(position - 1, next.length), 0, it);
    const id = save('col:' + collection, next, `Moved "${itemName(it)}" to position ${position}`);
    return id ? text(`Moved on staging as change #${id}. New order: ${next.map(itemName).join(', ')}`) : text('It is already there.');
  });

  // ---------- images ----------
  server.registerTool('get_image_upload_link', {
    title: 'Get an upload link',
    description: 'Gives the client a private link (valid 30 minutes) to upload their own photo. After uploading they get an image id like img_ab12cd34ef. Then call replace_image.',
    inputSchema: {}
  }, async () => text(`Upload link (valid 30 minutes): ${cfg.publicUrl}/upload/${images.createUploadLink(actor)}\nAfter uploading, the page shows an image id. Ask the client to paste it here.`));

  server.registerTool('replace_image', {
    title: 'Replace an image',
    description: 'Replaces an image with the client\'s own photo, from an upload (image_id) or a direct https image link (image_url). Always set alt text that describes the photo. Target is a slot id (home.hero.image1), a list item image (services/<id>/image, doctors/<id>/photo) or blog/<slug>/image.',
    inputSchema: { target: z.string(), alt: z.string().min(3).max(150), image_id: z.string().optional(), image_url: z.string().optional() }
  }, async ({ target, alt, image_id, image_url }) => {
    const doc = stg();
    const t = resolveTarget(target, doc);
    if (t.error) return fail(t.error);
    if (!image_id && !image_url) return fail('Give image_id (from the upload page) or image_url.');
    try {
      const id = image_id || (await images.fromUrl(image_url)).id;
      const src = await images.toMedia(id);
      const ch = t.put({ src, alt: cleanText(alt) });
      const n = save(ch.key, ch.value, `Image ${target}`);
      return text(`Saved on staging as change #${n}: new photo for ${t.label}.\nPreview: ${stagingUrl}`);
    } catch (e) { return fail(e.message); }
  });

  registerAppTool(server, 'search_stock_photos', {
    title: 'Search stock photos',
    description: 'Searches Interadsion\'s stock photo library (Unsplash) and shows the client a picker. Use it by default when an image needs changing and the client has no photo of their own, or when they ask for one. Search in English with 2 to 4 concrete words. Pass target so the client can apply the photo with one click. Never use stock photos to show real staff, patients or the clinic itself.',
    inputSchema: {
      query: z.string().min(2).max(60), target: z.string().optional(),
      orientation: z.enum(['landscape', 'portrait', 'squarish']).optional(), page: z.number().int().min(1).max(10).optional()
    },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: UI.photos } }
  }, async ({ query, target, orientation, page }) => {
    let label;
    if (target) { const t = resolveTarget(target, stg()); if (t.error) return fail(t.error); label = t.label; }
    try {
      const r = await stock.search(query, { orientation, page });
      const lines = r.photos.map((p, i) => `${i + 1}. ${p.id}: ${p.description || 'photo'} (by ${p.photographer}) ${p.thumb}`).join('\n');
      return {
        content: [{ type: 'text', text: `${r.photos.length} photos for "${query}"${label ? ' for ' + label : ''}. In claude.ai and Claude Desktop the client sees them as a picker and clicks one. Otherwise list them and ask which number.\n${lines}\nTo apply: use_stock_photo with photo_id${target ? ` and target ${target}` : ' and a target'}.` }],
        structuredContent: { query, target: target || null, target_label: label || null, orientation: orientation || null, photos: r.photos }
      };
    } catch (e) { return fail(e.message); }
  });

  server.registerTool('use_stock_photo', {
    title: 'Use a stock photo',
    description: 'Puts a stock photo from search_stock_photos into an image slot on staging. The photographer credit is added to the site automatically.',
    inputSchema: { photo_id: z.string(), target: z.string(), alt: z.string().max(150).optional() }
  }, async ({ photo_id, target, alt }) => {
    const t = resolveTarget(target, stg());
    if (t.error) return fail(t.error);
    try {
      const { value, photo } = await stock.use(photo_id, alt && cleanText(alt));
      const ch = t.put(value);
      const n = save(ch.key, ch.value, `Stock photo by ${photo.photographer} for ${target}`);
      return text(`Saved on staging as change #${n}: photo by ${photo.photographer} for ${t.label}. Alt text: "${value.alt}". Credit added to the Photo credits page.\nPreview: ${stagingUrl}`);
    } catch (e) { return fail(e.message); }
  });

  // ---------- blog ----------
  server.registerTool('list_blog_posts', {
    title: 'List blog posts', description: 'Lists blog posts on staging, newest first.', inputSchema: {}, annotations: { readOnlyHint: true }
  }, async () => {
    const live = store.doc('live').posts;
    const list = site.postList(stg()).map(p => ({ slug: p.slug, title: p.title, date: p.date, category: p.category, status: live[p.slug] ? (JSON.stringify(live[p.slug]) === JSON.stringify(stg().posts[p.slug]) ? 'live' : 'live, with unpublished edits') : 'draft, not live yet' }));
    return text(`${list.length} posts`, list);
  });
  server.registerTool('get_blog_post', {
    title: 'Read a blog post', description: 'Returns one post with its full text (markdown).', inputSchema: { slug: z.string() }, annotations: { readOnlyHint: true }
  }, async ({ slug }) => {
    const p = stg().posts[slug];
    return p ? text(`Preview: ${pageUrl(`/blog/${slug}/`)}`, { slug, ...p }) : fail(`No post "${slug}".`);
  });
  const postSchema = {
    title: z.string().min(10).max(110), category: z.string().min(2).max(24), excerpt: z.string().min(40).max(220),
    body: z.string().describe('Markdown. Use ## for headings, - for bullets, **bold**. At least 400 characters. No HTML.'),
    author: z.string().max(40).optional(), image_url: z.string().optional(), image_id: z.string().optional(),
    stock_photo_id: z.string().optional(), image_alt: z.string().max(150).optional()
  };
  async function postImage({ image_url, image_id, stock_photo_id, image_alt }) {
    if (stock_photo_id) return (await stock.use(stock_photo_id, image_alt)).value;
    if (image_id || image_url) return { src: await images.toMedia(image_id || (await images.fromUrl(image_url)).id), alt: cleanText(image_alt || '') };
    return null;
  }
  server.registerTool('create_blog_post', {
    title: 'Write a new blog post',
    description: 'Creates a blog post on staging. Show the client the full draft and get a yes first. The cover photo can be a stock photo (stock_photo_id), an upload (image_id) or a link (image_url). The meta description is written automatically from the excerpt.',
    inputSchema: postSchema
  }, async (a) => {
    const b = checkBody(a.body); if (b.error) return fail(b.error);
    const doc = stg();
    let slug = slugify(a.title), n = 2; while (doc.posts[slug]) slug = `${slugify(a.title)}-${n++}`;
    let image;
    try { image = await postImage(a); } catch (e) { return fail(e.message); }
    if (!image) return fail('A cover photo is needed. Search stock photos first, or ask the client for one.');
    const post = { title: cleanText(a.title), date: todayKL(), category: cleanText(a.category), author: cleanText(a.author || cfg.siteName), excerpt: cleanText(a.excerpt), meta_description: metaFrom(a.excerpt), image, body: b.body };
    const id = save('post:' + slug, post, `New blog post "${post.title}"`);
    return text(`Draft saved on staging as change #${id}.\nPreview: ${pageUrl(`/blog/${slug}/`)}\nIt goes live after the client approves on the review card.`);
  });
  server.registerTool('update_blog_post', {
    title: 'Edit a blog post', description: 'Changes fields of a blog post on staging. Pass only what changes.',
    inputSchema: { slug: z.string(), ...Object.fromEntries(Object.entries(postSchema).map(([k, v]) => [k, v.optional()])) }
  }, async (a) => {
    const doc = stg(); const p = doc.posts[a.slug];
    if (!p) return fail(`No post "${a.slug}".`);
    const next = { ...p };
    for (const k of ['title', 'category', 'author', 'excerpt']) if (a[k]) next[k] = cleanText(a[k]);
    if (a.excerpt) next.meta_description = metaFrom(a.excerpt);
    if (a.body) { const b = checkBody(a.body); if (b.error) return fail(b.error); next.body = b.body; }
    try { const img = await postImage(a); if (img) next.image = img; else if (a.image_alt) next.image = { ...p.image, alt: cleanText(a.image_alt) }; } catch (e) { return fail(e.message); }
    const id = save('post:' + a.slug, next, `Edited blog post "${next.title}"`);
    return id ? text(`Saved on staging as change #${id}.\nPreview: ${pageUrl(`/blog/${a.slug}/`)}`) : text('Nothing changed.');
  });
  server.registerTool('remove_blog_post', {
    title: 'Remove a blog post', description: 'Removes a blog post from staging (and from live after publishing). Call it first without confirm_code, ask the client with ask_client, and only if they confirm call again with the code. The post is kept in the deleted items log.',
    inputSchema: { slug: z.string(), confirm_code: z.string().optional() }, annotations: { destructiveHint: true }
  }, async ({ slug, confirm_code }) => {
    const p = stg().posts[slug]; if (!p) return fail(`No post "${slug}".`);
    const code = confirmCode('remove-post', slug, p);
    if (confirm_code !== code) return needConfirm(`remove the blog post "${p.title}"`, code);
    const trashId = store.toTrash(actor, 'blog-post', `blog post "${p.title}"`, { slug, post: p });
    const id = save('post:' + slug, null, `Removed blog post "${p.title}"`);
    return text(`Removed on staging as change #${id}. Kept in the deleted items log as #${trashId}. It disappears from the live site after publishing.`);
  });

  // ---------- review and publish ----------
  function describe(d) {
    const [ns, k] = [d.key.slice(0, d.key.indexOf(':')), d.key.slice(d.key.indexOf(':') + 1)];
    const imgUrl = (v) => (v?.src ? (/^https?:/.test(v.src) ? v.src.replace(/w=\d+/, 'w=200') : cfg.publicUrl + v.src) : null);
    if (ns === 'slot') {
      const s = site.slots.get(k);
      const preview = pageUrl(s?.page === 'global' || !s ? '/' : site.pageUrls[s.page]);
      if (s?.type === 'image') return { label: `Photo: ${k}`, images: [imgUrl(d.staging)].filter(Boolean), preview };
      const show = (v) => (v && typeof v === 'object' ? (v.html !== undefined ? plain(v) + ' (with links)' : v.href + (v.new_tab ? ', new tab' : '') + (v.rel?.length ? ', rel ' + v.rel.join(' ') : '')) : v ?? '');
      return { label: s?.type === 'link' ? `Button link: ${k}` : `Text: ${k}`, before: show(d.live), after: show(d.staging), preview };
    }
    if (ns === 'page') {
      if (!d.live && d.staging?.custom) return { label: `New page ${k}: ${d.staging.title}`, preview: pageUrl(k) };
      if (!d.staging && d.live?.custom) return { label: `Remove page ${k}` };
      const f = Object.keys({ ...(d.live || {}), ...(d.staging || {}) }).filter(x => JSON.stringify(d.staging?.[x]) !== JSON.stringify(d.live?.[x]));
      const names = { sections: 'sections', seo: 'SEO settings', headings: 'heading levels', title: 'title', intro: 'intro' };
      return { label: `Page ${k}: ${f.map(x => names[x] || x).join(', ')}`, preview: pageUrl(k) };
    }
    if (ns === 'site') return { label: k === 'redirects' ? 'Redirects' : 'Site wide SEO (schema, robots, sitemap or indexing)' };
    if (ns === 'post') {
      if (!d.live) return { label: `New blog post: ${d.staging.title}`, after: d.staging.excerpt, images: [imgUrl(d.staging.image)].filter(Boolean), preview: pageUrl(`/blog/${k}/`) };
      if (!d.staging) return { label: `Remove blog post: ${d.live.title}` };
      const f = Object.keys(d.staging).filter(x => JSON.stringify(d.staging[x]) !== JSON.stringify(d.live[x]));
      return { label: `Edited blog post: ${d.staging.title} (${f.join(', ')})`, preview: pageUrl(`/blog/${k}/`) };
    }
    const c = site.collections[k];
    const a = d.live || [], b = d.staging || [];
    const parts = [];
    for (const it of b) {
      const old = a.find(x => x.id === it.id);
      if (!old) parts.push(`added "${itemName(it)}"`);
      else { const f = Object.keys(it).filter(x => JSON.stringify(it[x]) !== JSON.stringify(old[x])); if (f.length) parts.push(`edited "${itemName(it)}" (${f.join(', ')})`); }
    }
    for (const it of a) if (!b.find(x => x.id === it.id)) parts.push(`removed "${itemName(it)}"`);
    if (!parts.length) parts.push('new order: ' + b.map(itemName).join(', '));
    const imgs = b.flatMap(it => { const old = a.find(x => x.id === it.id); return Object.entries(c.fields).filter(([f, def]) => def.type === 'image' && JSON.stringify(it[f]) !== JSON.stringify(old?.[f])).map(([f]) => imgUrl(it[f])); }).filter(Boolean);
    return { label: `${c.label}: ${parts.join('; ')}`, images: imgs.slice(0, 6), preview: pageUrl(k === 'services' ? '/services/' : k === 'doctors' ? '/about/' : '/') };
  }

  function reviewNow() {
    const d = store.diff();
    const changes = d.map(describe);
    const sc = { review_id: store.reviewId(), count: d.length, changes, staging_url: stagingUrl, live_url: liveUrl };
    const lines = changes.map((c, i) => `${i + 1}. ${c.label}${c.after !== undefined ? `\n   was: ${clip(c.before, 120)}\n   now: ${clip(c.after, 120)}` : ''}`).join('\n');
    return {
      content: [{ type: 'text', text: d.length ? `${d.length} change(s) waiting for approval (review_id ${sc.review_id}):\n${lines}\nStaging preview: ${stagingUrl}\nThe client approves with the button on the card. Without buttons, ask for a clear yes, then call publish_to_live with this review_id.` : 'Nothing is waiting. Staging and live are the same.' }],
      structuredContent: sc
    };
  }

  registerAppTool(server, 'review_changes', {
    title: 'Review changes before publishing',
    description: 'Shows the client every change waiting on staging, with Approve and publish, Discard and Keep editing buttons (in claude.ai and Claude Desktop). Call this when the client says they are done, or asks to publish or go live. In hosts without buttons, list the changes and ask for a clear yes, then call publish_to_live with the review_id.',
    inputSchema: {}, annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: UI.review } }
  }, async () => reviewNow());

  // Older names, kept so a chat that still has the previous tool list keeps working
  server.registerTool('review_unpublished_changes', {
    title: 'Review changes (old name)', description: 'Same as review_changes.', inputSchema: {}, annotations: { readOnlyHint: true }
  }, async () => reviewNow());
  server.registerTool('check_publish_status', {
    title: 'Publish status', description: 'Publishing is instant. Shows whether anything is waiting for approval.', inputSchema: {}, annotations: { readOnlyHint: true }
  }, async () => { const n = store.diff().length; return text(n ? `${n} change(s) on staging are waiting for approval. Call review_changes.` : `Nothing is waiting. The live site is up to date: ${liveUrl}`); });

  server.registerTool('publish_to_live', {
    title: 'Publish to live',
    description: 'Publishes the reviewed staging changes to the live site instantly. Only after the client approved them (the Approve button calls this for them). Needs the review_id from review_changes, so changes made after the review are never published unseen.',
    inputSchema: { review_id: z.string().optional().describe('From review_changes') }
  }, async ({ review_id }) => {
    const current = store.reviewId();
    if (!current) return text('Nothing to publish. Staging and live are already the same.');
    if (!review_id) { const r = reviewNow(); r.content[0].text = 'Not published yet. Show the client these changes first and get a clear yes, then call publish_to_live again with review_id ' + current + '.\n\n' + r.content[0].text; return r; }
    if (review_id !== current) return fail('The changes have changed since the client reviewed them. Call review_changes again and get a fresh approval.');
    const summary = store.diff().map(d => describe(d).label).join('; ');
    const p = store.publish(actor, clip(summary, 500));
    render('live'); render('staging');
    return text(`Published (#${p.id}, ${p.keys} change(s)). The live site is updated now: ${liveUrl}`);
  });

  server.registerTool('discard_unpublished_changes', {
    title: 'Discard all unpublished changes',
    description: 'Throws away every change on staging that is not live yet, so staging matches the live site again. Call it first without confirm_code, ask the client, then call again with the code. The discarded drafts are kept in the deleted items log.',
    inputSchema: { confirm_code: z.string().optional() }, annotations: { destructiveHint: true }
  }, async ({ confirm_code }) => {
    const rid = store.reviewId();
    if (!rid) return text('There is nothing to discard.');
    const code = confirmCode('discard', rid);
    if (confirm_code !== code) return needConfirm(`discard all ${store.diff().length} unpublished change(s)`, code);
    const n = store.discard(actor);
    render('staging');
    return text(n ? `Discarded ${n} unpublished change(s). Staging now matches the live site.` : 'There was nothing to discard.');
  });

  server.registerTool('list_changes', {
    title: 'Change history', description: 'Shows recent changes with who made them, when, and whether they are a draft, published, undone or discarded. Also lists recent publishes.',
    inputSchema: { limit: z.number().int().min(1).max(100).optional() }, annotations: { readOnlyHint: true }
  }, async ({ limit }) => text('Recent changes and publishes (times in UTC)', {
    changes: store.log(limit || 20).map(c => ({ change: c.id, when: c.at, by: c.actor, what: c.summary, status: c.status })),
    publishes: store.publishes(5)
  }));

  server.registerTool('undo_change', {
    title: 'Undo a change', description: 'Reverses one change by its number on staging. If it was already live, the undo needs to be reviewed and published like any change.',
    inputSchema: { change: z.number().int() }
  }, async ({ change }) => {
    const r = store.undo(change, actor);
    if (r.error) return fail(r.error);
    render('staging');
    return text(`Undid #${change} (${r.change.summary}) on staging.${r.wasPublished ? ' That change was live, so review and publish to update the live site.' : ''}\nPreview: ${stagingUrl}`);
  });

  server.registerTool('rollback_last_publish', {
    title: 'Roll back the last publish',
    description: 'Emergency undo: puts the live site back exactly as it was before the most recent publish. Call it first without confirm_code, ask the client, then call again with the code.',
    inputSchema: { confirm_code: z.string().optional() }, annotations: { destructiveHint: true }
  }, async ({ confirm_code }) => {
    const last = store.publishes(1)[0];
    if (!last || last.rolled_back) return text('There is no publish to roll back.');
    const code = confirmCode('rollback', last.id);
    if (confirm_code !== code) return needConfirm(`put the live site back to how it was before publish #${last.id} (${last.summary.slice(0, 200)})`, code);
    const p = store.rollback(actor);
    if (!p) return text('There is no publish to roll back.');
    if (p.error) return fail(p.error);
    render('live'); render('staging');
    return text(`The live site is back to how it was before publish #${p.id} (${p.at}). ${liveUrl}`);
  });

  // ---------- deleted items ----------
  server.registerTool('list_deleted_items', {
    title: 'Deleted items log',
    description: 'Lists everything the client deleted (list items, blog posts, discarded drafts) with a number, so it can be brought back with restore_deleted_item.',
    inputSchema: {}, annotations: { readOnlyHint: true }
  }, async () => {
    const rows = store.trash(30).map(t => ({ number: t.id, what: t.label, kind: t.kind, deleted_at: t.at, by: t.actor, restored: t.restored_at || false }));
    return text(rows.length ? `${rows.length} deleted item(s), newest first (times in UTC)` : 'Nothing has been deleted.', rows.length ? rows : undefined);
  });

  server.registerTool('restore_deleted_item', {
    title: 'Restore a deleted item',
    description: 'Brings back something from the deleted items log onto staging. It goes live after the client reviews and publishes, like any change.',
    inputSchema: { number: z.number().int() }
  }, async ({ number }) => {
    const t = store.trashItem(number);
    if (!t) return fail(`Nothing with number ${number} in the deleted items log.`);
    const doc = stg();
    if (t.kind === 'collection-item') {
      const { collection, position } = t.data; const item = structuredClone(t.data.item);
      const c = site.collections[collection]; if (!c) return fail('That list no longer exists on this website.');
      const items = doc.collections[collection] || [];
      if (items.length >= c.max) return fail(`The list is full (${c.max}). Remove another ${c.item_label} first.`);
      if (items.some(x => x.id === item.id)) { let n = 2; while (items.some(x => x.id === `${item.id}-${n}`)) n++; item.id = `${item.id}-${n}`; if (item.slug) item.slug = item.id; }
      const next = [...items]; next.splice(Math.min(position ?? next.length, next.length), 0, item);
      const id = save('col:' + collection, next, `Restored ${c.item_label} "${itemName(item)}"`);
      store.markRestored(number);
      return text(`Restored ${c.item_label} "${itemName(item)}" on staging as change #${id}.\nPreview: ${itemPreview(collection, item)}\nIt goes live after review and publish.`);
    }
    if (t.kind === 'blog-post') {
      let slug = t.data.slug; if (doc.posts[slug]) slug = `${slug}-restored`;
      const id = save('post:' + slug, t.data.post, `Restored blog post "${t.data.post.title}"`);
      store.markRestored(number);
      return text(`Restored the blog post "${t.data.post.title}" on staging as change #${id}.\nPreview: ${pageUrl(`/blog/${slug}/`)}`);
    }
    if (t.kind === 'discarded-drafts') {
      let back = 0, skipped = 0;
      for (const v of t.data.values) {
        const cur = store.get('staging', v.key);
        if (JSON.stringify(cur ?? null) !== JSON.stringify(v.live ?? null)) { skipped++; continue; }
        store.set(v.key, v.staging, actor, `Restored discarded draft ${v.key}`); back++;
      }
      render('staging'); store.markRestored(number);
      return text(`Brought back ${back} discarded change(s) onto staging.${skipped ? ` ${skipped} could not be restored because that content was changed again since.` : ''}\nPreview: ${stagingUrl}`);
    }
    if (t.kind === 'section') {
      const p = t.data.path, pg = structuredClone(doc.pages?.[p] || {});
      const rel = site.pages.find(r => site.pathOf(r) === p);
      const list = pg.custom ? (pg.sections || []) : (Array.isArray(pg.sections) ? pg.sections : site.layout(doc, rel));
      if (list.some(x => x.id === t.data.section.id)) return fail('That section is already on the page.');
      list.splice(Math.min(t.data.position, list.length), 0, t.data.section);
      const id = save('page:' + p, { ...pg, sections: list }, `Restored a section on ${p}`);
      store.markRestored(number);
      return text(`Restored the section on ${p} as change #${id}.\nPreview: ${pageUrl(p)}`);
    }
    if (t.kind === 'page') {
      if (doc.pages?.[t.data.path]) return fail(`${t.data.path} exists again already.`);
      const id = save('page:' + t.data.path, t.data.page, `Restored page ${t.data.path}`);
      store.markRestored(number);
      return text(`Restored ${t.data.path} as change #${id}.\nPreview: ${pageUrl(t.data.path)}`);
    }
    if (t.kind === 'redirect') {
      const list = (doc.site?.redirects || []).filter(r => r.from !== t.data.from); list.push(t.data);
      const id = save('site:redirects', list, `Restored redirect ${t.data.from}`);
      store.markRestored(number);
      return text(`Restored the redirect ${t.data.from} → ${t.data.to} as change #${id}.`);
    }
    return fail('That entry cannot be restored automatically. ' + supportLine);
  });

  // ---------- out of scope requests ----------
  server.registerTool('request_design_change', {
    title: 'Pass a request to the web team',
    description: `Use when the client asks for something this editor cannot do: layout or design changes, new sections or pages, menus, forms, SEO titles or meta descriptions, new features, domains or email. It logs the request for the web team and returns who to contact: ${support}.`,
    inputSchema: { request: z.string().min(5).max(1000).describe('What the client wants, in their words'), page: z.string().max(100).optional() }
  }, async ({ request, page }) => {
    const id = store.addRequest(actor, cleanText(request), page);
    return text(`This is outside what can be changed by chat, so it was logged for the web team as request #${id}.\nTell the client: ${supportLine}\n${contacts.map(c => `- ${c.name}: ${c.url}`).join('\n')}`);
  });

  // ---------- quick choices ----------
  registerAppTool(server, 'ask_client', {
    title: 'Ask with buttons',
    description: 'Shows a question with 2 to 6 buttons so the client can answer with one click instead of typing (in claude.ai and Claude Desktop). Use it whenever the answer is a choice: which page, which option, yes or no, which of your suggested texts. After calling it, stop and wait for the reply.',
    inputSchema: {
      question: z.string().max(200),
      options: z.array(z.object({ label: z.string().max(80), description: z.string().max(160).optional(), reply: z.string().max(300).optional().describe('Message sent when clicked, if different from the label') })).min(2).max(6)
    },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: UI.choices } }
  }, async ({ question, options }) => ({
    content: [{ type: 'text', text: `Shown to the client with buttons:\n${question}\n${options.map((o, i) => `${i + 1}. ${o.label}${o.description ? ': ' + o.description : ''}`).join('\n')}\nIf buttons are not supported, the client can reply with a number. Wait for the answer.` }],
    structuredContent: { question, options }
  }));

  if (partner) registerPartnerTools(server, ctx, { text, fail, stg, save, checkLink, cleanFields, needConfirm, confirmCode, pageUrl, supportLine, cleanText, resolveTarget });
}

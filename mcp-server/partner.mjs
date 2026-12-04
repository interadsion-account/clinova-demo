// Extra tools for the SEO partner role (for example Edge Point Solutions).
// They work only on website content: sections from the library, links, headings, SEO tags, schema,
// robots, sitemap and redirects. No tool can reach files, server settings, code or the design system.
import { z } from 'zod';
import { slugify } from './engine.mjs';
import { plain, sanitizeRich, addLink, editLink, linksIn } from './rich.mjs';

const REL = z.array(z.enum(['nofollow', 'sponsored', 'ugc', 'noreferrer'])).optional().describe('Link relations, for example ["nofollow"] or ["sponsored"]');

export function registerPartnerTools(server, ctx, h) {
  const { site, store, cfg } = ctx;
  const actor = ctx.client.name;
  const { text, fail, stg, save, checkLink, cleanFields, needConfirm, confirmCode, pageUrl, supportLine, cleanText } = h;
  const sid = () => Math.random().toString(36).slice(2, 7);

  // ---------- where things live ----------
  const relOf = (p) => site.pages.find(r => site.pathOf(r) === p);
  function pageInfo(doc, raw) {
    let p = String(raw || '').trim();
    if (p.startsWith(cfg.publicUrl)) p = p.slice(cfg.publicUrl.length).replace(/^\/staging(?=\/)/, '');
    if (!p.startsWith('/')) p = '/' + p;
    if (!p.endsWith('/')) p += '/';
    const rel = relOf(p);
    const custom = doc.pages?.[p]?.custom ? doc.pages[p] : null;
    const known = site.knownPaths(doc).has(p);
    return { path: p, rel, custom, known, editable: !!(rel && site.own[rel]) || !!custom };
  }
  const pageObj = (doc, p) => structuredClone(doc.pages?.[p] || {});
  function sectionsOf(doc, info) {
    if (info.custom) return structuredClone(info.custom.sections || []);
    return structuredClone(site.layout(doc, info.rel));
  }
  function describeSection(info, sec) {
    if (sec.own !== undefined) { const o = site.own[info.rel][sec.own]; return { id: sec.id, kind: 'built in', label: o?.label, text_slots: o?.slots }; }
    return { id: sec.id, kind: 'library', type: sec.type, label: site.library[sec.type]?.label, fields: sec.data };
  }
  function saveSections(doc, info, sections, summary) {
    const pg = pageObj(doc, info.path);
    pg.sections = sections;
    return save('page:' + info.path, pg, summary);
  }
  function checkOutline(doc, p) {
    const o = site.outline(doc, p) || [];
    const warn = [];
    const h1 = o.filter(x => x.level === 1).length;
    if (h1 !== 1) warn.push(`The page has ${h1} H1 headings. It should have exactly one.`);
    for (let i = 1; i < o.length; i++) if (o[i].level > o[i - 1].level + 1) { warn.push(`Heading level jumps from H${o[i - 1].level} to H${o[i].level} at "${o[i].text}".`); break; }
    return { outline: o, warnings: warn };
  }

  // Text targets for links: slot id | collection/item/field[/index...] | /page/#section-id/field[/index/field]
  function textTarget(doc, target) {
    const t = String(target || '').trim();
    if (site.slots.has(t)) {
      const s = site.slots.get(t);
      if (s.type !== 'text') return { error: `${t} is not a text slot.` };
      return { key: 'slot:' + t, label: t, get: () => doc.slots[t], set: (v) => v, preview: s.page === 'global' ? '/' : site.pageUrls[s.page] };
    }
    const walk = (root, parts) => { let o = root; for (const k of parts.slice(0, -1)) { o = o?.[/^\d+$/.test(k) ? +k : k]; if (o === undefined) return null; } return { parent: o, last: /^\d+$/.test(parts.at(-1)) ? +parts.at(-1) : parts.at(-1) }; };
    const sec = t.match(/^(\/[^#]*)#([^/]+)\/(.+)$/);
    if (sec) {
      const info = pageInfo(doc, sec[1]);
      const list = sectionsOf(doc, info);
      const i = list.findIndex(x => x.id === sec[2]);
      if (i < 0 || list[i].own !== undefined) return { error: `No library section "${sec[2]}" on ${info.path}. Built-in sections are edited through their slot ids.` };
      list[i].data ??= {};
      const w = walk(list[i].data, sec[3].split('/'));
      if (!w || w.parent === undefined || w.parent === null) return { error: `No field ${sec[3]} in section ${sec[2]}.` };
      const pg = pageObj(doc, info.path);
      return { key: 'page:' + info.path, label: `${info.path} section ${sec[2]} ${sec[3]}`, get: () => w.parent[w.last], set: (v) => { w.parent[w.last] = v; if (info.custom) return { ...info.custom, sections: list }; return { ...pg, sections: list }; }, preview: info.path };
    }
    const m = t.match(/^([a-z0-9_-]+)\/([a-z0-9_-]+)\/(.+)$/i);
    if (m && site.collections[m[1]]) {
      const items = structuredClone(doc.collections[m[1]] || []);
      const it = items.find(x => x.id === m[2]);
      if (!it) return { error: `No item ${m[2]} in ${m[1]}.` };
      const w = walk(it, m[3].split('/'));
      if (!w) return { error: `No field ${m[3]} on that item.` };
      return { key: 'col:' + m[1], label: `${m[1]} ${m[2]} ${m[3]}`, get: () => w.parent[w.last], set: (v) => { w.parent[w.last] = v; return items; }, preview: site.itemUrl(m[1], it) || '/' };
    }
    return { error: 'Unknown text target. Use a slot id (home.hero.text), a list item field (services/teeth-whitening/intro or services/teeth-whitening/benefits/0) or a section field on a page (/services/#faq-1/items/0/answer).' };
  }
  function saveText(tt, v, summary) { return save(tt.key, tt.set(v), summary); }

  // ---------- links inside text ----------
  server.registerTool('add_text_link', {
    title: 'Add a link inside text',
    description: 'Turns words inside a piece of text into a hyperlink. The words must already be in the text. Options: open in a new tab, and rel values nofollow, sponsored, ugc. Targets: a slot id (home.hero.text), a list item field (services/teeth-whitening/intro) or a section field (/services/#faq-1/items/0/answer).',
    inputSchema: { target: z.string(), anchor_text: z.string().min(1).max(200), url: z.string(), new_tab: z.boolean().optional(), rel: REL }
  }, async ({ target, anchor_text, url, new_tab, rel }) => {
    const doc = stg(); const tt = textTarget(doc, target); if (tt.error) return fail(tt.error);
    const c = checkLink(url, doc); if (c.error) return fail(c.error);
    const r = addLink(tt.get(), anchor_text, { href: c.value, new_tab: new_tab ?? /^https?:/.test(c.value), rel: rel || [] });
    if (r.error) return fail(r.error + `\nCurrent text: ${plain(tt.get())}`);
    const id = saveText(tt, r.value, `Link "${anchor_text}" → ${c.value} in ${tt.label}`);
    return text(`Saved on staging as change #${id}. "${anchor_text}" now links to ${c.value}${new_tab ?? /^https?:/.test(c.value) ? ' (new tab)' : ''}${rel?.length ? ' rel=' + rel.join(' ') : ''}.\nPreview: ${pageUrl(tt.preview)}`);
  });
  server.registerTool('edit_text_link', {
    title: 'Change or remove a link inside text',
    description: 'Changes the address, new tab setting or rel of a link inside text, found by its link text. Set remove to true to turn it back into plain text.',
    inputSchema: { target: z.string(), anchor_text: z.string(), url: z.string().optional(), new_tab: z.boolean().optional(), rel: REL, remove: z.boolean().optional() }
  }, async ({ target, anchor_text, url, new_tab, rel, remove }) => {
    const doc = stg(); const tt = textTarget(doc, target); if (tt.error) return fail(tt.error);
    let href;
    if (url) { const c = checkLink(url, doc); if (c.error) return fail(c.error); href = c.value; }
    const r = editLink(tt.get(), anchor_text, remove ? null : { href, new_tab, rel });
    if (r.error) return fail(r.error);
    const id = saveText(tt, r.value, `${remove ? 'Removed' : 'Edited'} link "${anchor_text}" in ${tt.label}`);
    return text(`Saved on staging as change #${id}.\nLinks now: ${JSON.stringify(linksIn(r.value))}\nPreview: ${pageUrl(tt.preview)}`);
  });
  server.registerTool('set_rich_text', {
    title: 'Replace text with links and emphasis',
    description: 'Replaces a piece of text with inline HTML. Allowed: <a href target rel>, <strong>, <em>, <br>. Everything else (scripts, styles, other tags) is removed and only its words are kept. Use for several links at once.',
    inputSchema: { target: z.string(), html: z.string().max(5000) }
  }, async ({ target, html }) => {
    const doc = stg(); const tt = textTarget(doc, target); if (tt.error) return fail(tt.error);
    const r = sanitizeRich(html, checkLink, doc); if (r.error) return fail(r.error);
    const id = saveText(tt, r.value, `Rich text ${tt.label}`);
    return text(`Saved on staging as change #${id}.${linksIn(r.value).length ? '\nLinks: ' + JSON.stringify(linksIn(r.value)) : ''}\nPreview: ${pageUrl(tt.preview)}`);
  });
  server.registerTool('set_image_link', {
    title: 'Link an image',
    description: 'Makes an image clickable, or removes its link (url empty). Images already inside a card link keep the card link. Target is an image slot (home.offer.image) or list item image (doctors/doc1/photo).',
    inputSchema: { target: z.string(), url: z.string().optional(), new_tab: z.boolean().optional(), rel: REL }
  }, async ({ target, url, new_tab, rel }) => {
    const doc = stg(); const t = h.resolveTarget(target, doc); if (t.error) return fail(t.error);
    const cur = t.get(); if (!cur?.src) return fail('That image has no photo yet.');
    let link = null;
    if (url) { const c = checkLink(url, doc); if (c.error) return fail(c.error); link = { href: c.value, new_tab: new_tab ?? /^https?:/.test(c.value), rel: rel || [] }; }
    const ch = t.put({ ...cur, link }); const id = save(ch.key, ch.value, `${link ? 'Linked' : 'Unlinked'} image ${target}`);
    return text(`Saved on staging as change #${id}.`);
  });

  // ---------- pages and sections ----------
  server.registerTool('list_section_library', {
    title: 'Section library', description: 'The sections Interadsion designed for this website. Only these can be added to pages. A new kind of section is a design request to Interadsion.',
    inputSchema: {}, annotations: { readOnlyHint: true }
  }, async () => text('Section library', Object.entries(site.library).map(([type, l]) => ({ type, label: l.label, description: l.description, fields: l.fields, required: l.required }))));

  server.registerTool('get_page_structure', {
    title: 'Page structure and SEO',
    description: 'Shows a page\'s sections in order, its SEO settings (title, description, canonical, noindex, schema), its heading outline with keys for set_heading_level, and problems found.',
    inputSchema: { path: z.string().describe('For example /, /services/, /services/teeth-whitening/, /blog/<slug>/') }, annotations: { readOnlyHint: true }
  }, async ({ path }) => {
    const doc = stg(); const info = pageInfo(doc, path);
    if (!info.known) return fail(`No page at ${info.path}. Pages: ${[...site.knownPaths(doc)].sort().join(', ')}`);
    const { outline, warnings } = checkOutline(doc, info.path);
    return text(`Page ${info.path}. Preview: ${pageUrl(info.path)}`, {
      sections: info.editable ? sectionsOf(doc, info).map(s => describeSection(info, s)) : 'This page type has a fixed layout (list item page or blog post). SEO and headings can still be changed.',
      seo: doc.pages?.[info.path]?.seo || {}, heading_overrides: doc.pages?.[info.path]?.headings || {}, outline, warnings
    });
  });

  server.registerTool('add_section', {
    title: 'Add a section to a page', description: 'Adds a section from the library to a page at a position (1 = top). Fields are listed by list_section_library.',
    inputSchema: { path: z.string(), type: z.string(), fields: z.record(z.string(), z.any()), position: z.number().int().min(1).optional() }
  }, async ({ path, type, fields, position }) => {
    const doc = stg(); const info = pageInfo(doc, path);
    if (!info.editable) return fail(`Sections can only be changed on main pages. ${info.path} has a fixed layout.`);
    const lib = site.library[type]; if (!lib) return fail(`No section type "${type}". Types: ${Object.keys(site.library).join(', ')}. A new kind of section is a design request: ${supportLine}`);
    const r = cleanFields(fields, lib.fields, doc); if (r.error) return fail(r.error);
    const missing = (lib.required || []).filter(k => !(k in r.value) && !(k in (lib.defaults || {})));
    if (missing.length) return fail(`Missing: ${missing.join(', ')}`);
    const list = sectionsOf(doc, info);
    const sec = { id: `${type.replace(/_/g, '-')}-${sid()}`, type, data: r.value };
    list.splice(position ? Math.min(position - 1, list.length) : list.length, 0, sec);
    const id = saveSections(doc, info, list, `Added ${lib.label} section to ${info.path}`);
    const { warnings } = checkOutline(stg(), info.path);
    return text(`Added section ${sec.id} on staging as change #${id}.${[...r.warnings, ...warnings].length ? '\nWarnings:\n- ' + [...r.warnings, ...warnings].join('\n- ') : ''}\nImage fields can be set with use_stock_photo or replace_image using target ${info.path}#${sec.id}/<field> (via set_section_image).\nPreview: ${pageUrl(info.path)}`);
  });

  server.registerTool('update_section', {
    title: 'Edit a library section', description: 'Changes fields of a library section on a page (only the fields passed; lists are replaced whole). Built-in sections are edited with update_text and the other content tools.',
    inputSchema: { path: z.string(), section_id: z.string(), fields: z.record(z.string(), z.any()) }
  }, async ({ path, section_id, fields }) => {
    const doc = stg(); const info = pageInfo(doc, path); const list = sectionsOf(doc, info);
    const sec = list.find(x => x.id === section_id);
    if (!sec) return fail(`No section ${section_id} on ${info.path}.`);
    if (sec.own !== undefined) return fail('That is a built-in section. Edit its text with update_text using its slot ids (see get_page_structure).');
    const r = cleanFields(fields, site.library[sec.type].fields, doc); if (r.error) return fail(r.error);
    sec.data = { ...sec.data, ...r.value };
    const id = saveSections(doc, info, list, `Edited section ${section_id} on ${info.path}`);
    return text(`Saved on staging as change #${id}.${r.warnings.length ? '\nWarnings:\n- ' + r.warnings.join('\n- ') : ''}\nPreview: ${pageUrl(info.path)}`);
  });

  server.registerTool('set_section_image', {
    title: 'Set a section image', description: 'Sets the photo of an image field in a library section, from a stock photo id (search_stock_photos) or an uploaded image id.',
    inputSchema: { path: z.string(), section_id: z.string(), field: z.string(), alt: z.string().min(3).max(150), stock_photo_id: z.string().optional(), image_id: z.string().optional() }
  }, async ({ path, section_id, field, alt, stock_photo_id, image_id }) => {
    const doc = stg(); const info = pageInfo(doc, path); const list = sectionsOf(doc, info);
    const sec = list.find(x => x.id === section_id && x.own === undefined);
    if (!sec) return fail(`No library section ${section_id} on ${info.path}.`);
    if (site.library[sec.type].fields[field]?.type !== 'image') return fail(`${field} is not an image field.`);
    try {
      let v;
      if (stock_photo_id) v = (await ctx.stock.use(stock_photo_id, cleanText(alt))).value;
      else if (image_id) v = { src: await ctx.images.toMedia(image_id), alt: cleanText(alt) };
      else return fail('Give stock_photo_id or image_id.');
      sec.data = { ...sec.data, [field]: v };
      const id = saveSections(doc, info, list, `Image ${field} in section ${section_id} on ${info.path}`);
      return text(`Saved on staging as change #${id}.\nPreview: ${pageUrl(info.path)}`);
    } catch (e) { return fail(e.message); }
  });

  server.registerTool('move_section', {
    title: 'Move a section', description: 'Moves a section (built-in or library) to a new position on its page. 1 = top.',
    inputSchema: { path: z.string(), section_id: z.string(), position: z.number().int().min(1) }
  }, async ({ path, section_id, position }) => {
    const doc = stg(); const info = pageInfo(doc, path); if (!info.editable) return fail('That page has a fixed layout.');
    const list = sectionsOf(doc, info); const i = list.findIndex(x => x.id === section_id);
    if (i < 0) return fail(`No section ${section_id} on ${info.path}.`);
    const [sec] = list.splice(i, 1); list.splice(Math.min(position - 1, list.length), 0, sec);
    const id = saveSections(doc, info, list, `Moved section ${section_id} to position ${position} on ${info.path}`);
    return text(`Saved on staging as change #${id}. Order: ${list.map(x => x.id).join(', ')}\nPreview: ${pageUrl(info.path)}`);
  });

  server.registerTool('remove_section', {
    title: 'Remove a section',
    description: 'Removes a section from a page. Call first without confirm_code, confirm with the person (ask_client), then call again with the code. The section is kept in the deleted items log and can be restored.',
    inputSchema: { path: z.string(), section_id: z.string(), confirm_code: z.string().optional() }, annotations: { destructiveHint: true }
  }, async ({ path, section_id, confirm_code }) => {
    const doc = stg(); const info = pageInfo(doc, path); const list = sectionsOf(doc, info);
    const i = list.findIndex(x => x.id === section_id);
    if (i < 0) return fail(`No section ${section_id} on ${info.path}.`);
    const d = describeSection(info, list[i]);
    const code = confirmCode('remove-section', info.path, list[i]);
    if (confirm_code !== code) return needConfirm(`remove the section "${d.label}" (${section_id}) from ${info.path}`, code);
    const trashId = store.toTrash(actor, 'section', `section "${d.label}" on ${info.path}`, { path: info.path, section: list[i], position: i });
    list.splice(i, 1);
    const id = saveSections(doc, info, list, `Removed section "${d.label}" from ${info.path}`);
    const { warnings } = checkOutline(stg(), info.path);
    return text(`Removed on staging as change #${id}. Kept in the deleted items log as #${trashId}.${warnings.length ? '\nWarnings:\n- ' + warnings.join('\n- ') : ''}\nPreview: ${pageUrl(info.path)}`);
  });

  server.registerTool('create_page', {
    title: 'Create a new page',
    description: 'Creates a new page from the page template, filled with library sections. Only works when Interadsion has switched on page creation for this website. Otherwise it logs the request.',
    inputSchema: { slug: z.string().describe('URL part, for example dental-implants-petaling-jaya'), title: z.string().min(5).max(80).describe('The H1'), intro: z.string().max(300).optional(),
      sections: z.array(z.object({ type: z.string(), fields: z.record(z.string(), z.any()) })).max(20).optional() }
  }, async ({ slug, title, intro, sections }) => {
    const doc = stg();
    if (store.setting('partner_can_create_pages') !== '1') {
      const rid = store.addRequest(actor, `New page "${title}" at /${slugify(slug)}/`, null);
      return fail(`Creating pages is not switched on for this website, so the request was logged as #${rid}. ${supportLine}`);
    }
    const p = `/${slugify(slug)}/`;
    if (site.knownPaths(doc).has(p) || ['/staging/', '/assets/', '/media/', '/mcp/', '/admin/', '/upload/', '/static/'].includes(p)) return fail(`${p} is already taken.`);
    const list = [];
    for (const s of sections || []) {
      const lib = site.library[s.type]; if (!lib) return fail(`No section type "${s.type}".`);
      const r = cleanFields(s.fields, lib.fields, doc); if (r.error) return fail(r.error);
      list.push({ id: `${s.type.replace(/_/g, '-')}-${sid()}`, type: s.type, data: r.value });
    }
    const id = save('page:' + p, { custom: true, title: cleanText(title), intro: cleanText(intro || ''), sections: list, created_by: actor }, `New page ${p}`);
    return text(`Created ${p} on staging as change #${id}. It is not in the menu: menus are part of the design. Link to it from text or buttons.\nPreview: ${pageUrl(p)}`);
  });

  server.registerTool('remove_page', {
    title: 'Remove a page', description: 'Removes a page that was created with create_page (main pages of the design cannot be removed). Confirm first, as with every delete. Consider add_redirect afterwards.',
    inputSchema: { path: z.string(), confirm_code: z.string().optional() }, annotations: { destructiveHint: true }
  }, async ({ path, confirm_code }) => {
    const doc = stg(); const info = pageInfo(doc, path);
    if (!info.custom) return fail(`Only pages created with create_page can be removed. ${supportLine}`);
    const code = confirmCode('remove-page', info.path, info.custom);
    if (confirm_code !== code) return needConfirm(`remove the page ${info.path} ("${info.custom.title}")`, code, ' Suggest adding a 301 redirect to a related page.');
    const trashId = store.toTrash(actor, 'page', `page ${info.path}`, { path: info.path, page: doc.pages[info.path] });
    const id = save('page:' + info.path, null, `Removed page ${info.path}`);
    return text(`Removed on staging as change #${id}. Kept in the deleted items log as #${trashId}.`);
  });

  // ---------- SEO ----------
  server.registerTool('set_page_seo', {
    title: 'Page SEO settings',
    description: 'Sets a page\'s meta title, meta description, canonical URL, noindex, and social sharing title and description. Pass only what changes; pass an empty string to clear a field. Works on every page including service pages and blog posts.',
    inputSchema: { path: z.string(), title: z.string().max(120).optional(), description: z.string().max(320).optional(), canonical: z.string().optional(), noindex: z.boolean().optional(), og_title: z.string().max(120).optional(), og_description: z.string().max(320).optional() }
  }, async ({ path, ...f }) => {
    const doc = stg(); const info = pageInfo(doc, path); if (!info.known) return fail(`No page at ${info.path}.`);
    const pg = pageObj(doc, info.path); const seo = { ...(pg.seo || {}) }; const warn = [];
    for (const k of ['title', 'description', 'og_title', 'og_description']) if (f[k] !== undefined) { const v = cleanText(f[k]); if (v) seo[k] = v; else delete seo[k]; }
    if (f.canonical !== undefined) { if (!f.canonical) delete seo.canonical; else { const c = checkLink(f.canonical, doc); if (c.error && !/^https:\/\//.test(f.canonical)) return fail(c.error); seo.canonical = c.value || f.canonical; } }
    if (f.noindex !== undefined) { if (f.noindex) seo.noindex = true; else delete seo.noindex; }
    if (seo.title && seo.title.length > 60) warn.push(`Meta title is ${seo.title.length} characters. Google usually shows about 60.`);
    if (seo.description && seo.description.length > 160) warn.push(`Meta description is ${seo.description.length} characters. Keep it under 160.`);
    pg.seo = seo;
    const id = save('page:' + info.path, pg, `SEO settings for ${info.path}`);
    return text(`Saved on staging as change #${id}.${warn.length ? '\nWarnings:\n- ' + warn.join('\n- ') : ''}`, seo);
  });

  server.registerTool('set_schema', {
    title: 'Structured data (JSON-LD)',
    description: 'Sets the JSON-LD schema blocks for one page, or for every page with path "site" (for example Organization, Dentist or LocalBusiness). Replaces the existing blocks. Each block must be a schema.org object with @context and @type. Pass an empty list to remove.',
    inputSchema: { path: z.string(), schema: z.array(z.record(z.string(), z.any())).max(10) }
  }, async ({ path, schema }) => {
    const doc = stg();
    for (const [i, b] of schema.entries()) {
      if (!/^https?:\/\/schema\.org\/?$/.test(String(b['@context'] || ''))) return fail(`Block ${i + 1} needs "@context": "https://schema.org".`);
      if (!b['@type']) return fail(`Block ${i + 1} needs an "@type".`);
    }
    if (JSON.stringify(schema).length > 30000) return fail('That schema is too large (over 30 KB).');
    if (path === 'site') {
      const sseo = { ...(doc.site?.seo || {}), schema };
      const id = save('site:seo', sseo, `Site wide schema (${schema.map(b => b['@type']).join(', ') || 'none'})`);
      return text(`Saved on staging as change #${id}. It is added to every page. Test it with https://search.google.com/test/rich-results after publishing.`);
    }
    const info = pageInfo(doc, path); if (!info.known) return fail(`No page at ${info.path}.`);
    const pg = pageObj(doc, info.path); pg.seo = { ...(pg.seo || {}), schema };
    const id = save('page:' + info.path, pg, `Schema for ${info.path} (${schema.map(b => b['@type']).join(', ') || 'none'})`);
    return text(`Saved on staging as change #${id}. Test it with https://search.google.com/test/rich-results after publishing.`);
  });

  server.registerTool('set_heading_level', {
    title: 'Change a heading level',
    description: 'Changes a heading tag (H1 to H6) without changing its words. Keys come from the outline in get_page_structure. The server checks the result: one H1 per page and no skipped levels. The visual size is set by the design and may change with the tag, so check the preview.',
    inputSchema: { path: z.string(), key: z.string(), level: z.number().int().min(1).max(6) }
  }, async ({ path, key, level }) => {
    const doc = stg(); const info = pageInfo(doc, path); if (!info.known) return fail(`No page at ${info.path}.`);
    const before = site.outline(doc, info.path) || [];
    if (!before.some(x => x.key === key)) return fail(`No heading with key "${key}" on ${info.path}. Keys: ${[...new Set(before.map(x => x.key).filter(Boolean))].join(', ')}`);
    const pg = pageObj(doc, info.path); pg.headings = { ...(pg.headings || {}), [key]: level };
    const id = save('page:' + info.path, pg, `Heading ${key} → H${level} on ${info.path}`);
    const { outline, warnings } = checkOutline(stg(), info.path);
    return text(`Saved on staging as change #${id}.${warnings.length ? '\nWarnings:\n- ' + warnings.join('\n- ') : '\nOutline is valid.'}`, outline.map(x => `${'  '.repeat(x.level - 1)}H${x.level} ${x.text}`));
  });

  server.registerTool('audit_page_seo', {
    title: 'SEO check for a page', description: 'Checks one page for common on-page SEO problems: title and description length, H1 count, skipped heading levels, images without alt text, missing schema, noindex.',
    inputSchema: { path: z.string() }, annotations: { readOnlyHint: true }
  }, async ({ path }) => {
    const doc = stg(); const info = pageInfo(doc, path); if (!info.known) return fail(`No page at ${info.path}.`);
    const files = site.render(doc, { base: '/', staging: false, siteUrl: cfg.publicUrl + '/' }, info.path);
    const html = [...files.values()][0] || '';
    const { load } = await import('cheerio'); const $ = load(html);
    const title = $('title').text(), desc = $('meta[name="description"]').attr('content') || '';
    const { outline, warnings } = checkOutline(doc, info.path);
    const issues = [...warnings];
    if (title.length > 60) issues.push(`Title is ${title.length} characters (about 60 shows in Google).`);
    if (!desc) issues.push('No meta description.'); else if (desc.length > 160) issues.push(`Meta description is ${desc.length} characters (keep under 160).`);
    const noAlt = $('main img').toArray().filter(i => !($(i).attr('alt') || '').trim()).length;
    if (noAlt) issues.push(`${noAlt} image(s) without alt text.`);
    if (!$('script[type="application/ld+json"]').length) issues.push('No structured data on this page.');
    if (doc.pages?.[info.path]?.seo?.noindex) issues.push('This page is set to noindex.');
    const internal = $('main a[href^="/"]').length, external = $('main a[href^="http"]').length;
    return text(issues.length ? `${issues.length} thing(s) to look at on ${info.path}:\n- ${issues.join('\n- ')}` : `No problems found on ${info.path}.`, { title, description: desc, h1: outline.filter(x => x.level === 1).map(x => x.text), links_in_content: { internal, external } });
  });

  // ---------- site wide ----------
  server.registerTool('list_redirects', { title: 'Redirects', description: 'Lists the 301 and 302 redirects.', inputSchema: {}, annotations: { readOnlyHint: true } },
    async () => { const r = stg().site?.redirects || []; return text(r.length ? `${r.length} redirect(s)` : 'No redirects.', r.length ? r : undefined); });
  server.registerTool('add_redirect', {
    title: 'Add a redirect', description: 'Sends visitors and search engines from an old address on this website to a new one. 301 = moved for good (default), 302 = temporary.',
    inputSchema: { from: z.string().describe('Old path on this site, for example /old-page/'), to: z.string(), code: z.union([z.literal(301), z.literal(302)]).optional() }
  }, async ({ from, to, code }) => {
    const doc = stg();
    let f = String(from).trim(); if (f.startsWith(cfg.publicUrl)) f = f.slice(cfg.publicUrl.length); if (!f.startsWith('/')) f = '/' + f;
    if (!/^\/[A-Za-z0-9._~\-/%]*$/.test(f) || /^\/(staging|assets|media|mcp|admin|upload|static)(\/|$)/.test(f) || f === '/') return fail('That "from" path cannot be redirected.');
    if (site.knownPaths(doc).has(f.endsWith('/') ? f : f + '/')) return fail(`${f} is a live page. Redirecting it would hide the page. Remove the page first, or pick another path.`);
    const c = checkLink(to, doc); if (c.error) return fail(c.error);
    const list = (doc.site?.redirects || []).filter(r => r.from !== f);
    list.push({ from: f, to: c.value, code: code || 301 });
    const id = save('site:redirects', list, `Redirect ${f} → ${c.value} (${code || 301})`);
    return text(`Saved on staging as change #${id}. Redirects take effect on the live site after publishing.`);
  });
  server.registerTool('remove_redirect', {
    title: 'Remove a redirect', description: 'Removes a redirect. Confirm first, as with every delete.',
    inputSchema: { from: z.string(), confirm_code: z.string().optional() }, annotations: { destructiveHint: true }
  }, async ({ from, confirm_code }) => {
    const doc = stg(); const list = doc.site?.redirects || []; const r = list.find(x => x.from === from);
    if (!r) return fail(`No redirect from ${from}.`);
    const code = confirmCode('remove-redirect', r);
    if (confirm_code !== code) return needConfirm(`remove the redirect ${r.from} → ${r.to}`, code);
    const trashId = store.toTrash(actor, 'redirect', `redirect ${r.from} → ${r.to}`, r);
    const id = save('site:redirects', list.filter(x => x.from !== from), `Removed redirect ${from}`);
    return text(`Removed on staging as change #${id}. Kept in the deleted items log as #${trashId}.`);
  });

  server.registerTool('set_robots_and_sitemap', {
    title: 'robots.txt and sitemap',
    description: 'Sets the robots.txt rules (User-agent, Allow, Disallow, Crawl-delay lines and comments; the Sitemap line is added automatically) and pages to leave out of sitemap.xml. Pages set to noindex are left out automatically.',
    inputSchema: { robots_txt: z.string().max(4000).optional(), sitemap_exclude: z.array(z.string()).max(200).optional() }
  }, async ({ robots_txt, sitemap_exclude }) => {
    const doc = stg(); const seo = { ...(doc.site?.seo || {}) };
    if (robots_txt !== undefined) {
      const lines = robots_txt.replace(/\r/g, '').split('\n').map(l => l.trim()).filter(l => l && !/^sitemap:/i.test(l));
      const bad = lines.filter(l => !/^#/.test(l) && !/^(user-agent|allow|disallow|crawl-delay)\s*:/i.test(l));
      if (bad.length) return fail(`These lines are not allowed in robots.txt here: ${bad.join(' | ')}`);
      if (!lines.length) delete seo.robots_txt; else seo.robots_txt = lines.join('\n') + '\n';
    }
    if (sitemap_exclude) seo.sitemap_exclude = sitemap_exclude.map(p => (p.startsWith('/') ? p : '/' + p)).map(p => (p.endsWith('/') ? p : p + '/'));
    const id = save('site:seo', seo, 'robots.txt and sitemap settings');
    return text(`Saved on staging as change #${id}. robots.txt and sitemap.xml update on the live site after publishing: ${cfg.publicUrl}/robots.txt and ${cfg.publicUrl}/sitemap.xml`);
  });

  server.registerTool('set_search_indexing', {
    title: 'Allow Google to index the site',
    description: 'Switches search engine indexing of the whole live site on (launch) or off. Big change: confirm first.',
    inputSchema: { allow: z.boolean(), confirm_code: z.string().optional() }, annotations: { destructiveHint: true }
  }, async ({ allow, confirm_code }) => {
    const code = confirmCode('indexing', allow);
    if (confirm_code !== code) return needConfirm(allow ? 'let Google and other search engines index the whole live website' : 'hide the whole live website from Google and other search engines', code);
    const doc = stg(); const seo = { ...(doc.site?.seo || {}), allow_indexing: allow };
    const id = save('site:seo', seo, allow ? 'Search indexing switched on' : 'Search indexing switched off');
    return text(`Saved on staging as change #${id}. It takes effect on the live site after publishing.`);
  });
}

// The only things a client can do. No tool touches templates, layout, headings, meta tags or page structure.
import { z } from 'zod';
import matter from 'gray-matter';

const STG = 'content/staging';
const LIVE = 'content/live';
const SCHEMA = 'content/schema.json';

const ok = (text, data) => ({ content: [{ type: 'text', text: data ? `${text}\n\n${JSON.stringify(data, null, 2)}` : text }] });
const fail = (text) => ({ isError: true, content: [{ type: 'text', text }] });

function cleanText(raw) {
  return String(raw ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}
function todayKL() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
}
function slugify(s) {
  return String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70).replace(/-+$/, '');
}
function metaFrom(excerpt) {
  const t = cleanText(excerpt);
  if (t.length <= 155) return t;
  const cut = t.slice(0, 155);
  return cut.slice(0, cut.lastIndexOf(' ')).replace(/[,.;:]$/, '') + '…';
}
function checkBody(md) {
  const body = String(md ?? '').replace(/\r\n/g, '\n').trim();
  if (body.length < 400) return { error: `The article body is ${body.length} characters. Please write at least 400 characters.` };
  if (body.length > 20000) return { error: 'The article body is longer than 20,000 characters. Please shorten it or split it into two posts.' };
  if (/<\s*[a-z!\/]/i.test(body)) return { error: 'The article contains HTML code. Please use plain text with simple formatting only (## for headings, - for bullet points, **bold**).' };
  if (/javascript:/i.test(body)) return { error: 'The article contains a script link, which is not allowed.' };
  // h1 is reserved for the post title, so top level headings become h2
  return { body: body.replace(/^#\s+/gm, '## ') };
}
function postUrl(base, slug) { return `${base}blog/${slug}/`; }

export function registerTools(server, ctx) {
  const { repo, images, client, cfg } = ctx;
  const deployNote = `Staging rebuilds in about 1 to 2 minutes. Check it at ${cfg.stagingUrl}`;

  async function schema() { return (await repo.readJson(SCHEMA)).slots; }
  async function slotMap() { const m = {}; for (const s of await schema()) m[s.id] = s; return m; }

  async function readPosts(dir) {
    const files = (await repo.listDir(`${dir}/blog`)).filter(f => f.endsWith('.md'));
    const posts = [];
    for (const f of files) {
      const raw = await repo.readText(`${dir}/blog/${f}`);
      const { data, content } = matter(raw);
      posts.push({ slug: f.replace(/\.md$/, ''), raw, data, content });
    }
    return posts.sort((a, b) => String(b.data.date) < String(a.data.date) ? -1 : 1);
  }

  async function resolveImage({ image_id, image_url }) {
    if (image_id) {
      const img = await images.get(image_id);
      if (!img) throw new Error(`Image ${image_id} was not found. Uploaded images are kept for 24 hours. Ask for a new upload link.`);
      return img;
    }
    if (image_url) {
      const r = await images.fromUrl(image_url);
      return images.get(r.id);
    }
    throw new Error('Please give either image_id (from the upload link) or image_url (a direct https link to an image).');
  }

  function fmtDate(v) { return v instanceof Date ? v.toISOString().slice(0, 10) : String(v || ''); }

  // ---------- read tools ----------

  server.registerTool('get_site_overview', {
    title: 'Site overview',
    description: 'Start here. Explains what can be edited on this website, the staging and live links, and how changes go live. Call this before making any change.',
    inputSchema: {},
    annotations: { readOnlyHint: true }
  }, async () => repo.exclusive(async () => {
    const full = await repo.readJson(SCHEMA);
    const slots = full.slots;
    const pages = {};
    for (const s of slots) {
      const p = pages[s.page] || (pages[s.page] = { staging_url: s.page === 'global' ? 'header and footer on every page' : cfg.stagingUrl + (full.pages?.[s.page] || ''), sections: {} });
      p.sections[s.section] = (p.sections[s.section] || 0) + 1;
    }
    const posts = await readPosts(STG);
    return ok(`Website: ${cfg.siteName}
Editor: ${client.name}

How it works:
1. Every change goes to STAGING first: ${cfg.stagingUrl}
2. Nothing reaches the LIVE site (${cfg.liveUrl}) until the client asks to publish.
3. Every change is logged and can be undone.

What can be changed: text and images in fixed slots (each text slot has a character limit), and blog posts.
What cannot be changed: page layout, sections, headings structure, menus, SEO meta tags and design. For those, contact Interadsion Studio.

Rules for Claude: always show the client the exact new text before saving, keep within the character limit, and after publishing share the live link.`, {
      staging_url: cfg.stagingUrl,
      live_url: cfg.liveUrl,
      pages,
      blog_posts_on_staging: posts.length
    });
  }));

  server.registerTool('list_editable_content', {
    title: 'List editable text and images',
    description: 'Lists the editable slots with their current text or image, and the maximum length for each text slot. Filter by page (see get_site_overview for the page keys) and optionally section (for example hero, team, footer).',
    inputSchema: {
      page: z.string().max(40).optional().describe('Page key from get_site_overview, for example home, about, services, service-implants, contact, blog. global is the header and footer shared by every page.'),
      section: z.string().max(40).optional().describe('Section name, for example hero, services, about, offer, team, testimonials, benefits, footer')
    },
    annotations: { readOnlyHint: true }
  }, async ({ page, section }) => repo.exclusive(async () => {
    const values = await repo.readJson(`${STG}/pages.json`);
    const slots = (await schema()).filter(s => (!page || s.page === page) && (!section || s.section === section));
    if (!slots.length) return fail('No editable content matches that page and section.');
    return ok(`${slots.length} editable slots. Values shown are the current STAGING values.`, slots.map(s => s.type === 'text'
      ? { slot_id: s.id, type: 'text', max_characters: s.max, current: values[s.id] }
      : { slot_id: s.id, type: 'image', current_image: values[s.id]?.src, current_alt: values[s.id]?.alt }));
  }));

  // ---------- text ----------

  server.registerTool('update_text', {
    title: 'Change text',
    description: 'Changes one or more text slots on STAGING. Plain text only, no HTML, no line breaks, and each slot has a maximum length. Confirm the exact wording with the client before calling.',
    inputSchema: {
      changes: z.array(z.object({
        slot_id: z.string().describe('Slot id from list_editable_content, for example home.hero.text'),
        text: z.string().describe('The new text')
      })).min(1).max(20)
    },
    annotations: { destructiveHint: false, idempotentHint: true }
  }, async ({ changes }) => {
    const map = await slotMap();
    const problems = [];
    const clean = changes.map(c => {
      const s = map[c.slot_id];
      const text = cleanText(c.text);
      if (!s) problems.push(`${c.slot_id}: no such slot. Use list_editable_content to see valid slot ids.`);
      else if (s.type !== 'text') problems.push(`${c.slot_id}: this is an image slot. Use replace_image.`);
      else if (!text) problems.push(`${c.slot_id}: text cannot be empty.`);
      else if (/[<>]/.test(text)) problems.push(`${c.slot_id}: the characters < and > are not allowed.`);
      else if (text.length > s.max) problems.push(`${c.slot_id}: ${text.length} characters, the limit is ${s.max}. Shorten it by ${text.length - s.max}.`);
      return { ...c, text };
    });
    if (problems.length) return fail('Nothing was saved.\n' + problems.join('\n'));

    try {
      const res = await repo.exclusive(async (r) => {
        const values = await r.readJson(`${STG}/pages.json`);
        const details = [];
        for (const c of clean) {
          if (values[c.slot_id] === c.text) continue;
          details.push(`${c.slot_id}: "${values[c.slot_id]}" -> "${c.text}"`);
          values[c.slot_id] = c.text;
        }
        if (!details.length) return null;
        await r.writeJson(`${STG}/pages.json`, values);
        const subject = clean.length === 1 ? `Text: ${clean[0].slot_id}` : `Text: ${clean.length} slots`;
        const sha = await r.commitAndPush(subject, { by: client.name, details });
        return { sha, details };
      });
      if (!res) return ok('No change needed. The text is already the same.');
      return ok(`Saved to staging. ${deployNote}`, { change_id: res.sha.slice(0, 7), changes: res.details });
    } catch (e) { return fail('Save failed: ' + e.message); }
  });

  // ---------- images ----------

  server.registerTool('get_image_upload_link', {
    title: 'Get an image upload link',
    description: 'Creates an upload page link (valid 30 minutes). Give the link to the client; after uploading they receive an image id like img_1a2b3c4d5e to use with replace_image or create_blog_post. Use this when the client has a photo on their device, because images attached in the chat cannot be passed to this tool.',
    inputSchema: {},
    annotations: { readOnlyHint: true }
  }, async () => {
    const code = images.createUploadLink(client.name);
    return ok(`Upload link (valid for 30 minutes):\n${cfg.publicUrl}/upload/${code}\n\nAsk the client to open it, upload the photo, then paste the image id back here.`);
  });

  server.registerTool('replace_image', {
    title: 'Replace an image',
    description: 'Replaces an image slot on STAGING. Use image_id from the upload link, or image_url for a direct https image link. Alt text (a short description of the photo for accessibility and Google) is required. Images are resized and converted automatically.',
    inputSchema: {
      slot_id: z.string(),
      image_id: z.string().optional(),
      image_url: z.string().url().optional(),
      alt_text: z.string().min(5).max(140).describe('Describe what is in the photo, for example "Dentist explaining x rays to a patient"')
    },
    annotations: { destructiveHint: false }
  }, async ({ slot_id, image_id, image_url, alt_text }) => {
    const s = (await slotMap())[slot_id];
    if (!s) return fail(`${slot_id}: no such slot.`);
    if (s.type !== 'image') return fail(`${slot_id}: this is a text slot. Use update_text.`);
    const alt = cleanText(alt_text);
    if (/[<>]/.test(alt)) return fail('Alt text cannot contain < or >.');
    let img;
    try { img = await resolveImage({ image_id, image_url }); } catch (e) { return fail(e.message); }
    try {
      const res = await repo.exclusive(async (r) => {
        const base = `assets/uploads/${slot_id.replace(/[^a-z0-9]+/gi, '-')}-${img.id.slice(4)}`;
        const file = `site/${base}.${img.ext}`;
        await r.writeBuffer(file, img.data);
        const values = await r.readJson(`${STG}/pages.json`);
        const before = values[slot_id]?.src;
        values[slot_id] = { src: `${base}.webp`, alt };
        await r.writeJson(`${STG}/pages.json`, values);
        return r.commitAndPush(`Image: ${slot_id}`, { by: client.name, details: [`${slot_id}: ${before} -> ${file}`, `alt: ${alt}`, `size: ${img.width}x${img.height}`] });
      });
      return ok(`Image saved to staging. ${deployNote}`, { change_id: res?.slice(0, 7), size: `${img.width}x${img.height}` });
    } catch (e) { return fail('Save failed: ' + e.message); }
  });

  // ---------- blog ----------

  server.registerTool('list_blog_posts', {
    title: 'List blog posts',
    description: 'Lists blog posts on STAGING with their slug, title, date and category, and whether each one is already live.',
    inputSchema: {},
    annotations: { readOnlyHint: true }
  }, async () => repo.exclusive(async () => {
    const stg = await readPosts(STG);
    const live = await readPosts(LIVE);
    const liveMap = Object.fromEntries(live.map(p => [p.slug, p.raw]));
    return ok(`${stg.length} posts on staging.`, stg.map(p => ({
      slug: p.slug, title: p.data.title, date: fmtDate(p.data.date), category: p.data.category,
      status: !(p.slug in liveMap) ? 'new, not live yet' : liveMap[p.slug] === p.raw ? 'live' : 'edited, not live yet',
      staging_url: postUrl(cfg.stagingUrl, p.slug)
    })));
  }));

  server.registerTool('get_blog_post', {
    title: 'Read a blog post',
    description: 'Returns the full content of one blog post from STAGING, including the article body in simple markdown.',
    inputSchema: { slug: z.string().regex(/^[a-z0-9-]+$/) },
    annotations: { readOnlyHint: true }
  }, async ({ slug }) => repo.exclusive(async () => {
    if (!(await repo.exists(`${STG}/blog/${slug}.md`))) return fail(`No post with slug ${slug}.`);
    const { data, content } = matter(await repo.readText(`${STG}/blog/${slug}.md`));
    return ok(`Post ${slug}`, { ...data, date: fmtDate(data.date), body_markdown: content.trim() });
  }));

  const postFields = {
    title: z.string().describe('10 to 90 characters'),
    excerpt: z.string().describe('One or two sentences, 50 to 200 characters. Shown on blog cards and used for the Google description.'),
    body_markdown: z.string().describe('The article. Plain text with simple formatting: ## for section headings, - for bullet points, **bold**, > for a highlighted quote. At least 400 characters. No HTML.'),
    category: z.string().describe('One or two words, for example Tips, Treatments, Family, News'),
    author: z.string().optional().describe('Name shown on the post. Defaults to the site name.'),
    image_id: z.string().optional(),
    image_url: z.string().url().optional(),
    image_alt: z.string().optional().describe('Describe the cover photo, 5 to 140 characters')
  };

  function validatePost(p, { partial }) {
    const errs = [];
    const out = {};
    if (p.title !== undefined || !partial) {
      const t = cleanText(p.title);
      if (t.length < 10 || t.length > 90) errs.push(`Title must be 10 to 90 characters (it is ${t.length}).`);
      out.title = t;
    }
    if (p.excerpt !== undefined || !partial) {
      const e = cleanText(p.excerpt);
      if (e.length < 50 || e.length > 200) errs.push(`Excerpt must be 50 to 200 characters (it is ${e.length}).`);
      out.excerpt = e;
    }
    if (p.category !== undefined || !partial) {
      const c = cleanText(p.category);
      if (!/^[A-Za-z][A-Za-z &]{1,19}$/.test(c)) errs.push('Category must be 2 to 20 letters, for example Tips.');
      out.category = c.replace(/\b\w/g, m => m.toUpperCase());
    }
    if (p.author !== undefined) {
      const a = cleanText(p.author);
      if (a.length < 2 || a.length > 40 || /[<>]/.test(a)) errs.push('Author must be 2 to 40 characters.');
      out.author = a;
    }
    if (p.body_markdown !== undefined || !partial) {
      const b = checkBody(p.body_markdown);
      if (b.error) errs.push(b.error); else out.body = b.body;
    }
    for (const k of ['title', 'excerpt']) if (out[k] && /[<>]/.test(out[k])) errs.push(`${k} cannot contain < or >.`);
    return { errs, out };
  }

  server.registerTool('create_blog_post', {
    title: 'Write a new blog post',
    description: 'Creates a new blog post on STAGING. A cover image is required (image_id from the upload link, or image_url) with image_alt. The Google description is generated from the excerpt automatically. Show the client the full draft and get their approval before calling.',
    inputSchema: postFields,
    annotations: { destructiveHint: false }
  }, async (p) => {
    const { errs, out } = validatePost(p, { partial: false });
    const alt = cleanText(p.image_alt);
    if (alt.length < 5 || alt.length > 140) errs.push('image_alt is required (5 to 140 characters).');
    if (!p.image_id && !p.image_url) errs.push('A cover image is required: give image_id or image_url.');
    if (errs.length) return fail('Nothing was saved.\n' + errs.join('\n'));
    let img;
    try { img = await resolveImage(p); } catch (e) { return fail(e.message); }
    try {
      const res = await repo.exclusive(async (r) => {
        let slug = slugify(out.title) || 'post';
        const taken = new Set((await r.listDir(`${STG}/blog`)).concat(await r.listDir(`${LIVE}/blog`)).map(f => f.replace(/\.md$/, '')));
        let n = 2; const root = slug; while (taken.has(slug)) slug = `${root}-${n++}`;
        const base = `assets/uploads/blog-${slug}-${img.id.slice(4)}`;
        await r.writeBuffer(`site/${base}.${img.ext}`, img.data);
        const fm = {
          title: out.title, date: todayKL(), category: out.category, author: out.author || cfg.siteName,
          excerpt: out.excerpt, meta_description: metaFrom(out.excerpt),
          image: `${base}.webp`, image_alt: alt
        };
        await r.writeText(`${STG}/blog/${slug}.md`, matter.stringify('\n' + out.body + '\n', fm));
        const sha = await r.commitAndPush(`Blog: new post "${out.title}"`, { by: client.name, details: [`slug: ${slug}`, `category: ${out.category}`] });
        return { sha, slug };
      });
      return ok(`Blog post saved to staging. ${deployNote}`, { change_id: res.sha.slice(0, 7), slug: res.slug, staging_url: postUrl(cfg.stagingUrl, res.slug) });
    } catch (e) { return fail('Save failed: ' + e.message); }
  });

  server.registerTool('update_blog_post', {
    title: 'Edit a blog post',
    description: 'Edits an existing blog post on STAGING. Only send the fields that change. The slug (web address) never changes, so old links keep working.',
    inputSchema: { slug: z.string().regex(/^[a-z0-9-]+$/), ...Object.fromEntries(Object.entries(postFields).map(([k, v]) => [k, v.optional()])) },
    annotations: { destructiveHint: false }
  }, async (p) => {
    const { errs, out } = validatePost(p, { partial: true });
    if (errs.length) return fail('Nothing was saved.\n' + errs.join('\n'));
    let img = null;
    if (p.image_id || p.image_url) {
      if (!p.image_alt || cleanText(p.image_alt).length < 5) return fail('When changing the cover image, image_alt is required.');
      try { img = await resolveImage(p); } catch (e) { return fail(e.message); }
    }
    try {
      const res = await repo.exclusive(async (r) => {
        const file = `${STG}/blog/${p.slug}.md`;
        if (!(await r.exists(file))) throw new Error(`No post with slug ${p.slug}.`);
        const { data, content } = matter(await r.readText(file));
        const changed = [];
        for (const k of ['title', 'excerpt', 'category', 'author']) if (out[k] !== undefined && out[k] !== data[k]) { data[k] = out[k]; changed.push(k); }
        if (out.excerpt !== undefined) data.meta_description = metaFrom(out.excerpt);
        let body = content.trim();
        if (out.body !== undefined && out.body !== body) { body = out.body; changed.push('body'); }
        if (p.image_alt && !img && cleanText(p.image_alt) !== data.image_alt) { data.image_alt = cleanText(p.image_alt); changed.push('image_alt'); }
        if (img) {
          const base = `assets/uploads/blog-${p.slug}-${img.id.slice(4)}`;
          await r.writeBuffer(`site/${base}.${img.ext}`, img.data);
          data.image = `${base}.webp`; data.image_alt = cleanText(p.image_alt); changed.push('image');
        }
        if (data.date instanceof Date) data.date = fmtDate(data.date);
        if (!changed.length) return null;
        await r.writeText(file, matter.stringify('\n' + body + '\n', data));
        return r.commitAndPush(`Blog: edited "${data.title}"`, { by: client.name, details: [`slug: ${p.slug}`, `changed: ${changed.join(', ')}`] });
      });
      if (!res) return ok('No change needed.');
      return ok(`Post updated on staging. ${deployNote}`, { change_id: res.slice(0, 7), staging_url: postUrl(cfg.stagingUrl, p.slug) });
    } catch (e) { return fail(e.message); }
  });

  server.registerTool('remove_blog_post', {
    title: 'Remove a blog post',
    description: 'Removes a blog post from STAGING. It stays on the live site until the next publish, and the removal can be undone with undo_change. Only call after the client clearly confirms.',
    inputSchema: { slug: z.string().regex(/^[a-z0-9-]+$/), confirm: z.literal(true).describe('Must be true, after the client confirmed') },
    annotations: { destructiveHint: true }
  }, async ({ slug }) => {
    try {
      const sha = await repo.exclusive(async (r) => {
        const file = `${STG}/blog/${slug}.md`;
        if (!(await r.exists(file))) throw new Error(`No post with slug ${slug}.`);
        const { data } = matter(await r.readText(file));
        await r.remove(file);
        return r.commitAndPush(`Blog: removed "${data.title}"`, { by: client.name, details: [`slug: ${slug}`] });
      });
      return ok(`Post removed from staging. It will disappear from the live site after the next publish. ${deployNote}`, { change_id: sha.slice(0, 7) });
    } catch (e) { return fail(e.message); }
  });

  // ---------- review, publish, history ----------

  async function pendingDiff(r) {
    const s = await r.readJson(`${STG}/pages.json`);
    const l = await r.readJson(`${LIVE}/pages.json`);
    const text = [], imgs = [];
    for (const k of Object.keys(s)) {
      if (JSON.stringify(s[k]) === JSON.stringify(l[k])) continue;
      if (typeof s[k] === 'string') text.push({ slot_id: k, live: l[k], staging: s[k] });
      else imgs.push({ slot_id: k, live: l[k]?.src, staging: s[k]?.src, alt: s[k]?.alt });
    }
    const sp = Object.fromEntries((await readPosts(STG)).map(p => [p.slug, p]));
    const lp = Object.fromEntries((await readPosts(LIVE)).map(p => [p.slug, p]));
    const blog = [];
    for (const k of Object.keys(sp)) if (!lp[k]) blog.push({ slug: k, change: 'new post', title: sp[k].data.title }); else if (lp[k].raw !== sp[k].raw) blog.push({ slug: k, change: 'edited', title: sp[k].data.title });
    for (const k of Object.keys(lp)) if (!sp[k]) blog.push({ slug: k, change: 'removed', title: lp[k].data.title });
    return { text, images: imgs, blog, total: text.length + imgs.length + blog.length };
  }

  server.registerTool('review_unpublished_changes', {
    title: 'Review what will go live',
    description: 'Shows every difference between STAGING and LIVE, so the client can check before publishing.',
    inputSchema: {},
    annotations: { readOnlyHint: true }
  }, async () => repo.exclusive(async () => {
    const d = await pendingDiff(repo);
    if (!d.total) return ok('Staging and live are the same. Nothing waiting to publish.');
    return ok(`${d.total} change(s) waiting to publish. Preview: ${cfg.stagingUrl}`, d);
  }));

  server.registerTool('publish_to_live', {
    title: 'Publish staging to the live site',
    description: 'Copies everything on STAGING to the LIVE website. Only call when the client explicitly says to publish, after showing them review_unpublished_changes.',
    inputSchema: { confirm: z.literal(true).describe('Must be true, after the client explicitly approved publishing') },
    annotations: { destructiveHint: true }
  }, async () => {
    try {
      const res = await repo.exclusive(async (r) => {
        const d = await pendingDiff(r);
        if (!d.total) return null;
        await r.writeText(`${LIVE}/pages.json`, await r.readText(`${STG}/pages.json`));
        await r.remove(`${LIVE}/blog`);
        for (const f of (await r.listDir(`${STG}/blog`)).filter(x => x.endsWith('.md'))) await r.writeText(`${LIVE}/blog/${f}`, await r.readText(`${STG}/blog/${f}`));
        const details = [...d.text.map(t => `text ${t.slot_id}`), ...d.images.map(i => `image ${i.slot_id}`), ...d.blog.map(b => `blog ${b.change}: ${b.slug}`)];
        const sha = await r.commitAndPush(`Publish to live (${d.total} change${d.total > 1 ? 's' : ''})`, { by: client.name, details });
        return { sha, total: d.total };
      });
      if (!res) return ok('Nothing to publish. Live already matches staging.');
      return ok(`Published ${res.total} change(s). The live site updates in about 1 to 2 minutes: ${cfg.liveUrl}`, { change_id: res.sha.slice(0, 7) });
    } catch (e) { return fail('Publish failed: ' + e.message); }
  });

  server.registerTool('list_changes', {
    title: 'Change history',
    description: 'Shows the log of recent changes: what changed, when, and by whom. Use the change_id with undo_change.',
    inputSchema: { limit: z.number().int().min(1).max(50).optional() },
    annotations: { readOnlyHint: true }
  }, async ({ limit }) => repo.exclusive(async () => {
    const log = await repo.log({ limit: limit || 15, paths: ['content/staging', 'content/live'] });
    return ok(`${log.length} most recent changes (newest first).`, log.map(({ sha, ...x }) => x));
  }));

  server.registerTool('undo_change', {
    title: 'Undo a change on staging',
    description: 'Undoes one earlier change on STAGING, using its change_id from list_changes. Later changes to other slots are kept. Undoing a publish is not possible here; instead undo the content change and publish again.',
    inputSchema: { change_id: z.string().regex(/^[a-f0-9]{7,40}$/) },
    annotations: { destructiveHint: false }
  }, async ({ change_id }) => {
    try {
      const res = await repo.exclusive(async (r) => {
        const sha = await r.resolve(change_id).catch(() => { throw new Error(`Change ${change_id} was not found.`); });
        const files = (await r.filesInCommit(sha)).filter(f => f.path.startsWith(STG + '/'));
        if (!files.length) throw new Error('That change did not touch staging content, so there is nothing to undo here. Publishes cannot be undone directly.');
        const subject = (await r.git(['log', '-1', '--format=%s', sha])).trim();
        const details = [];
        for (const f of files) {
          if (f.path === `${STG}/pages.json`) {
            const before = JSON.parse((await r.fileAt(sha + '^', f.path)).toString());
            const after = JSON.parse((await r.fileAt(sha, f.path)).toString());
            const now = await r.readJson(f.path);
            for (const k of Object.keys(after)) {
              if (JSON.stringify(after[k]) !== JSON.stringify(before[k])) { now[k] = before[k]; details.push(`restored ${k}`); }
            }
            await r.writeJson(f.path, now);
          } else {
            const prev = await r.fileAt(sha + '^', f.path);
            if (prev === null) { await r.remove(f.path); details.push(`removed ${f.path}`); }
            else { await r.writeBuffer(f.path, prev); details.push(`restored ${f.path}`); }
          }
        }
        const newSha = await r.commitAndPush(`Undo: ${subject}`, { by: client.name, details });
        return { newSha, subject };
      });
      if (!res.newSha) return ok('Nothing to undo. Staging already has the earlier version.');
      return ok(`Undid "${res.subject}" on staging. ${deployNote}`, { change_id: res.newSha.slice(0, 7) });
    } catch (e) { return fail(e.message); }
  });

  server.registerTool('discard_unpublished_changes', {
    title: 'Discard all unpublished changes',
    description: 'Resets STAGING back to exactly what is on the LIVE site, throwing away every change that has not been published. Only call after the client clearly confirms.',
    inputSchema: { confirm: z.literal(true) },
    annotations: { destructiveHint: true }
  }, async () => {
    try {
      const sha = await repo.exclusive(async (r) => {
        const d = await pendingDiff(r);
        if (!d.total) return null;
        await r.writeText(`${STG}/pages.json`, await r.readText(`${LIVE}/pages.json`));
        await r.remove(`${STG}/blog`);
        for (const f of (await r.listDir(`${LIVE}/blog`)).filter(x => x.endsWith('.md'))) await r.writeText(`${STG}/blog/${f}`, await r.readText(`${LIVE}/blog/${f}`));
        return r.commitAndPush(`Discard ${d.total} unpublished change(s)`, { by: client.name });
      });
      if (!sha) return ok('Nothing to discard. Staging already matches live.');
      return ok(`Staging reset to match live. ${deployNote}`, { change_id: sha.slice(0, 7) });
    } catch (e) { return fail(e.message); }
  });

  server.registerTool('check_publish_status', {
    title: 'Is my change online yet?',
    description: 'Checks whether the latest change has finished building and is visible on the staging and live links.',
    inputSchema: {},
    annotations: { readOnlyHint: true }
  }, async () => {
    if (!cfg.githubToken || !cfg.githubRepo) return ok('Status check is not configured. Changes usually appear within 2 minutes.');
    try {
      const res = await fetch(`https://api.github.com/repos/${cfg.githubRepo}/actions/runs?per_page=1&branch=main`, {
        headers: { Authorization: `Bearer ${cfg.githubToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'interadsion-mcp' }
      });
      const run = (await res.json()).workflow_runs?.[0];
      if (!run) return ok('No builds found yet.');
      const state = run.status !== 'completed' ? 'still building, try again in a minute' : run.conclusion === 'success' ? 'done, the latest change is online' : `failed (${run.conclusion}). Interadsion Studio has been notified by GitHub.`;
      return ok(`Latest build: ${state}.`, { change: run.head_commit?.message?.split('\n')[0], started: run.created_at, staging_url: cfg.stagingUrl, live_url: cfg.liveUrl });
    } catch (e) { return fail('Could not check status: ' + e.message); }
  });
}

// Inline rich text: plain text plus links, bold, italic and line breaks. Everything else is removed.
import * as cheerio from 'cheerio';
import { esc, REL_OK } from './engine.mjs';

export const plain = (v) => (v && typeof v === 'object' && typeof v.html === 'string' ? cheerio.load(v.html, null, false).root().text() : String(v ?? ''));
export const isRich = (v) => (v && typeof v === 'object' && typeof v.html === 'string') || (typeof v === 'string' && /<\s*(a|strong|em|b|i|br)\b/i.test(v));

// Returns { value } (plain string when there is no markup left) or { error }
export function sanitizeRich(input, checkLink, doc) {
  const html = typeof input === 'object' ? input.html : String(input);
  const $ = cheerio.load(html.replace(/[\r\n\t]+/g, ' '), null, false);
  let error = null;
  const walk = (nodes) => nodes.map(n => {
    if (n.type === 'text') return esc(n.data);
    if (n.type !== 'tag') return '';
    const inner = walk(n.children || []);
    const tag = n.name.toLowerCase();
    if (tag === 'br') return '<br>';
    if (['strong', 'b'].includes(tag)) return `<strong>${inner}</strong>`;
    if (['em', 'i'].includes(tag)) return `<em>${inner}</em>`;
    if (tag === 'a') {
      const c = checkLink(n.attribs.href || '', doc);
      if (c.error) { error = error || `Link "${$(n).text()}": ${c.error}`; return inner; }
      return linkHtml(inner, { href: c.value, new_tab: n.attribs.target === '_blank', rel: String(n.attribs.rel || '').split(/\s+/) });
    }
    return inner; // any other tag: keep its text only
  }).join('');
  const out = walk($.root()[0].children || []).replace(/\s{2,}/g, ' ').trim();
  if (error) return { error };
  return { value: /<(a|strong|em|br)\b/.test(out) ? { html: out } : cheerio.load(out, null, false).root().text() };
}

export function linkHtml(innerHtml, { href, new_tab, rel = [] }) {
  const r = new Set(rel.map(x => String(x).toLowerCase()).filter(x => REL_OK.includes(x)));
  if (new_tab) r.add('noopener');
  return `<a href="${esc(href)}"${new_tab ? ' target="_blank"' : ''}${r.size ? ` rel="${[...r].join(' ')}"` : ''}>${innerHtml}</a>`;
}

// Turns a value into editable html
export const toHtml = (v) => (v && typeof v === 'object' && typeof v.html === 'string' ? v.html : esc(String(v ?? '')));

// Lists the links in a value
export function linksIn(v) {
  if (!(v && typeof v === 'object' && v.html)) return [];
  const $ = cheerio.load(v.html, null, false);
  return $('a').toArray().map(a => ({ text: $(a).text(), href: $(a).attr('href'), new_tab: $(a).attr('target') === '_blank', rel: ($(a).attr('rel') || '').split(/\s+/).filter(x => x && x !== 'noopener') }));
}

// Wraps the first plain occurrence of anchor text in a link. Returns { value } or { error }
export function addLink(v, anchor, link) {
  const $ = cheerio.load(toHtml(v), null, false);
  let done = false;
  const visit = (nodes) => {
    for (const n of nodes) {
      if (done) return;
      if (n.type === 'tag' && n.name === 'a') continue;
      if (n.type === 'text') {
        const i = n.data.indexOf(anchor);
        if (i >= 0) {
          const before = n.data.slice(0, i), after = n.data.slice(i + anchor.length);
          $(n).replaceWith(esc(before) + linkHtml(esc(anchor), link) + esc(after));
          done = true; return;
        }
      } else if (n.children) visit(n.children);
    }
  };
  visit($.root()[0].children);
  if (!done) return { error: `The text "${anchor}" was not found (or is already a link). It must match exactly, including capitals.` };
  return { value: { html: $.html() } };
}
// Changes or removes the link whose text matches
export function editLink(v, anchor, change) {
  const $ = cheerio.load(toHtml(v), null, false);
  const a = $('a').toArray().find(x => $(x).text() === anchor);
  if (!a) return { error: `No link with the text "${anchor}". Links here: ${linksIn(v).map(l => `"${l.text}"`).join(', ') || 'none'}` };
  if (change === null) $(a).replaceWith($(a).html());
  else {
    const cur = { href: $(a).attr('href'), new_tab: $(a).attr('target') === '_blank', rel: ($(a).attr('rel') || '').split(/\s+/).filter(x => x && x !== 'noopener') };
    $(a).replaceWith(linkHtml($(a).html(), { ...cur, ...Object.fromEntries(Object.entries(change).filter(([, x]) => x !== undefined)) }));
  }
  const html = $.html();
  return { value: /<(a|strong|em|br)\b/.test(html) ? { html } : $.root().text() };
}

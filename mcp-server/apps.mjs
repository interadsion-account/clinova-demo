// Interactive cards shown inside Claude (claude.ai and Claude Desktop) through MCP Apps.
// Hosts without MCP Apps (for example Claude Code) get the plain text result of the same tools.
export const UI = {
  review: 'ui://interadsion/review.html',
  photos: 'ui://interadsion/photos.html',
  choices: 'ui://interadsion/choices.html'
};

const shell = (publicUrl, title, css, body, script) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>${title}</title>
<style>
:root{--bg:#fff;--fg:#1a1a18;--muted:#6b6b66;--line:#e4e3dc;--soft:#f6f5ef;--accent:#2E513E;--accent-fg:#fff;--warn:#9a3412;--ok:#166534}
@media (prefers-color-scheme:dark){:root{--bg:#1f1f1d;--fg:#f1f0ea;--muted:#a3a29b;--line:#3a3a36;--soft:#2a2a27;--accent:#7fb594;--accent-fg:#10201a;--warn:#fdba74;--ok:#86efac}}
*{box-sizing:border-box}body{margin:0;padding:14px;font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;background:transparent;color:var(--fg)}
h2{font-size:15px;font-weight:600;margin:0 0 4px}.muted{color:var(--muted)}.small{font-size:12px}
button{font:inherit;border-radius:999px;border:1px solid var(--line);background:var(--bg);color:var(--fg);padding:8px 14px;cursor:pointer}
button:hover:not(:disabled){border-color:var(--fg)}button:disabled{opacity:.5;cursor:default}
button.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-fg)}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.status{margin-top:10px;font-size:13px}.status.ok{color:var(--ok)}.status.err{color:var(--warn)}
a{color:inherit}
${css}
</style></head><body>
${body}
<script type="module">
import { App } from "${publicUrl}/static/ext-apps.js";
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const app = new App({ name: "Interadsion website editor", version: "2.0.0" });
const say = (text) => app.sendMessage({ role: "user", content: [{ type: "text", text }] }).catch(() => {});
const open = (url) => app.openLink({ url }).catch(() => window.open(url, "_blank"));
const status = (text, kind) => { const s = $("#status"); s.textContent = text; s.className = "status " + (kind || ""); };
const textOf = (r) => (r?.content || []).filter(c => c.type === "text").map(c => c.text).join("\\n");
${script}
await app.connect();
</script></body></html>`;

export function reviewHtml(publicUrl) {
  return shell(publicUrl, 'Review changes', `
.list{margin:12px 0;border:1px solid var(--line);border-radius:12px;overflow:hidden}
.item{padding:10px 12px;border-top:1px solid var(--line)}.item:first-child{border-top:0}
.label{font-weight:600}.diff{display:grid;grid-template-columns:auto 1fr;gap:2px 8px;margin-top:4px;font-size:13px}
.diff .k{color:var(--muted)}.old{text-decoration:line-through;color:var(--muted)}
.thumbs{display:flex;gap:6px;margin-top:6px}.thumbs img{height:46px;border-radius:6px}
.empty{padding:16px;text-align:center}`,
  `<h2 id="title">Changes waiting for approval</h2>
<div class="muted small" id="sub"></div>
<div class="list" id="list"><div class="empty muted">Loading…</div></div>
<div class="row" id="actions">
  <button class="primary" id="approve">Approve and publish</button>
  <button id="preview">Open staging preview</button>
  <button id="keep">Keep editing</button>
  <button id="discard">Discard all</button>
</div>
<div id="status" class="status"></div>`,
  `let data = null, confirmDiscard = false;
function draw(sc) {
  data = sc;
  if (!sc) return;
  $("#sub").textContent = sc.count ? sc.count + " change" + (sc.count > 1 ? "s" : "") + " on staging. Nothing is live until you approve." : "";
  if (!sc.count) {
    $("#title").textContent = "Nothing waiting";
    $("#list").innerHTML = '<div class="empty muted">Staging and the live site are the same.</div>';
    $("#approve").disabled = $("#discard").disabled = true;
    return;
  }
  $("#list").innerHTML = sc.changes.map(c => '<div class="item"><div class="label">' + esc(c.label) + '</div>' +
    (c.before !== undefined || c.after !== undefined ? '<div class="diff">' +
      (c.before ? '<span class="k">Was</span><span class="old">' + esc(c.before) + '</span>' : '') +
      (c.after ? '<span class="k">Now</span><span>' + esc(c.after) + '</span>' : '') + '</div>' : '') +
    (c.images && c.images.length ? '<div class="thumbs">' + c.images.map(u => '<img src="' + esc(u) + '" alt="">').join('') + '</div>' : '') +
    (c.preview ? '<div class="small"><a href="#" data-url="' + esc(c.preview) + '">Preview this page</a></div>' : '') + '</div>').join('');
  $("#list").querySelectorAll("a[data-url]").forEach(a => a.onclick = (e) => { e.preventDefault(); open(a.dataset.url); });
}
app.ontoolresult = (r) => { if (r.isError) { status(textOf(r), "err"); return; } draw(r.structuredContent); };
$("#preview").onclick = () => data && open(data.staging_url);
$("#keep").onclick = () => say("I want to keep editing before publishing.");
$("#approve").onclick = async () => {
  if (!data) return;
  $("#approve").disabled = true; status("Publishing…");
  try {
    const r = await app.callServerTool({ name: "publish_to_live", arguments: { review_id: data.review_id } });
    if (r.isError) { status(textOf(r), "err"); $("#approve").disabled = false; return; }
    status("Published. The live site is updated.", "ok");
    $("#actions").querySelectorAll("button").forEach(b => { if (b.id !== "preview") b.disabled = true; });
    say("I approved the changes and they are published. Live site: " + data.live_url);
  } catch (e) { status("Could not publish: " + e.message, "err"); $("#approve").disabled = false; }
};
$("#discard").onclick = async () => {
  if (!confirmDiscard) { confirmDiscard = true; $("#discard").textContent = "Tap again to discard everything"; return; }
  $("#discard").disabled = true;
  // the double tap above is the client's confirmation; the first call returns the code for it
  let r = await app.callServerTool({ name: "discard_unpublished_changes", arguments: {} });
  const m = textOf(r).match(/confirm_code "([a-f0-9]{6})"/);
  if (m) r = await app.callServerTool({ name: "discard_unpublished_changes", arguments: { confirm_code: m[1] } });
  if (r.isError) { status(textOf(r), "err"); return; }
  status("All unpublished changes were discarded. They are kept in the deleted items log if you change your mind.", "ok");
  $("#approve").disabled = true;
  say("I discarded all unpublished changes.");
};`);
}

export function photosHtml(publicUrl) {
  return shell(publicUrl, 'Stock photos', `
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:12px 0}
.ph{position:relative;border:2px solid transparent;border-radius:10px;overflow:hidden;cursor:pointer;padding:0;background:var(--soft);aspect-ratio:4/3}
.ph img{width:100%;height:100%;object-fit:cover;display:block}
.ph.sel{border-color:var(--accent)}.ph .by{position:absolute;left:0;right:0;bottom:0;padding:14px 6px 4px;font-size:11px;color:#fff;background:linear-gradient(transparent,rgba(0,0,0,.6));text-align:left}`,
  `<h2 id="title">Stock photos</h2>
<div class="muted small" id="sub"></div>
<div class="grid" id="grid"></div>
<div class="row">
  <button class="primary" id="use" disabled>Use this photo</button>
  <button id="more">Show more</button>
  <button id="none">None of these</button>
</div>
<div class="muted small" style="margin-top:8px">Photos from Unsplash. The photographer is credited on the website.</div>
<div id="status" class="status"></div>`,
  `let data = null, picked = null, page = 1;
function draw(sc) {
  if (!sc) return;
  data = sc; picked = null; $("#use").disabled = true;
  $("#title").textContent = "Photos for \\u201c" + sc.query + "\\u201d";
  $("#sub").textContent = sc.target_label ? "Pick one for: " + sc.target_label : "Pick one, then tell Claude where it should go.";
  $("#grid").innerHTML = sc.photos.map(p => '<button class="ph" data-id="' + esc(p.id) + '" title="' + esc(p.description) + '"><img src="' + esc(p.thumb) + '" alt="' + esc(p.description) + '"><span class="by">' + esc(p.photographer) + '</span></button>').join('') || '<div class="muted">No photos found. Try other words.</div>';
  $("#grid").querySelectorAll(".ph").forEach(b => b.onclick = () => { $("#grid").querySelectorAll(".ph").forEach(x => x.classList.remove("sel")); b.classList.add("sel"); picked = b.dataset.id; $("#use").disabled = false; });
}
app.ontoolresult = (r) => { if (r.isError) { status(textOf(r), "err"); return; } draw(r.structuredContent); };
$("#use").onclick = async () => {
  if (!picked) return;
  const p = data.photos.find(x => x.id === picked);
  if (!data.target) { say("Use stock photo " + picked + " (by " + p.photographer + ")."); status("Sent to Claude."); return; }
  $("#use").disabled = true; status("Saving to staging…");
  const r = await app.callServerTool({ name: "use_stock_photo", arguments: { photo_id: picked, target: data.target } });
  if (r.isError) { status(textOf(r), "err"); $("#use").disabled = false; return; }
  status("Saved on staging.", "ok");
  say("I picked the photo by " + p.photographer + " for " + (data.target_label || data.target) + ". It is saved on staging.");
};
$("#more").onclick = async () => {
  if (!data) return;
  page += 1; status("Loading…");
  const r = await app.callServerTool({ name: "search_stock_photos", arguments: { query: data.query, target: data.target || undefined, orientation: data.orientation || undefined, page } });
  if (r.isError) { status(textOf(r), "err"); return; }
  status(""); draw(r.structuredContent);
};
$("#none").onclick = () => say("None of these photos work. Please search for something different.");`);
}

export function choicesHtml(publicUrl) {
  return shell(publicUrl, 'Choose', `
.opts{display:grid;gap:8px;margin-top:12px}
.opt{text-align:left;border-radius:12px;padding:10px 14px}.opt b{display:block;font-weight:600}.opt span{color:var(--muted);font-size:13px}
.opt.sel{border-color:var(--accent);background:var(--soft)}`,
  `<h2 id="q">…</h2>
<div class="opts" id="opts"></div>
<div id="status" class="status"></div>`,
  `app.ontoolresult = (r) => {
  const sc = r.structuredContent; if (!sc) return;
  $("#q").textContent = sc.question;
  $("#opts").innerHTML = sc.options.map((o, i) => '<button class="opt" data-i="' + i + '"><b>' + esc(o.label) + '</b>' + (o.description ? '<span>' + esc(o.description) + '</span>' : '') + '</button>').join('');
  $("#opts").querySelectorAll(".opt").forEach(b => b.onclick = () => {
    const o = sc.options[+b.dataset.i];
    $("#opts").querySelectorAll(".opt").forEach(x => { x.disabled = true; x.classList.toggle("sel", x === b); });
    say(o.reply || o.label);
  });
};`);
}

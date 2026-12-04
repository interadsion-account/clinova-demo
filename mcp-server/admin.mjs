// Interadsion admin page. Reached only with the admin token. Never shown to clients.
import { esc } from './engine.mjs';

export function adminPage(s, msg) {
  const t = (iso) => esc(String(iso).replace('T', ' ').slice(0, 16));
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Admin · ${esc(s.cfg.siteName)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;background:#FFFEF3;color:#050D09;margin:0;padding:32px 16px}main{max-width:820px;margin:0 auto}
h1{font-weight:500;margin:0 0 4px}h2{font-size:17px;margin:0 0 10px}section{background:#fff;border-radius:16px;padding:22px;margin:16px 0;box-shadow:0 6px 24px rgba(0,0,0,.05)}
input[type=password],input[type=text]{width:100%;padding:10px 12px;border:1px solid #ccc;border-radius:10px;font:inherit;margin:4px 0 12px;box-sizing:border-box}
button{background:#2E513E;color:#fff;border:0;border-radius:99px;padding:10px 18px;font:inherit;cursor:pointer;margin-right:6px}button.ghost{background:#E9EBDD;color:#050D09}
.msg{background:#E9EBDD;border-radius:12px;padding:12px 16px}.muted{opacity:.65;font-size:13px}table{width:100%;border-collapse:collapse;font-size:13px}td{padding:6px 4px;border-top:1px solid #eee;vertical-align:top}
.ok{color:#166534}.no{color:#9a3412}a{color:#2E513E}</style></head><body><main>
<h1>${esc(s.cfg.siteName)}</h1>
<p class="muted">Interadsion admin. Live: <a href="${esc(s.cfg.publicUrl)}/">${esc(s.cfg.publicUrl)}/</a> · Staging: <a href="${esc(s.cfg.publicUrl)}/staging/">/staging/</a> · ${s.pending} change(s) waiting for approval · Client tokens: ${esc(s.clients.join(', '))}</p>
${msg ? `<p class="msg">${esc(msg)}</p>` : ''}
${s.creds ? `<section style="border:2px solid #2E513E"><h2>Login details</h2>
<p>Copy these now. The password is shown only once. Send them to the person privately.</p>
<p>Connector URL: <b>${esc(s.cfg.publicUrl)}/mcp</b><br>Username: <b>${esc(s.creds.username)}</b><br>Password: <input type="text" readonly value="${esc(s.creds.password)}" onclick="this.select()" style="width:auto;display:inline-block"></p></section>` : ''}
<section><h2>Users</h2>
<p class="muted">Everyone adds the same connector URL in Claude: <b>${esc(s.cfg.publicUrl)}/mcp</b>. Claude then opens a sign in page. Client: content edits only. SEO partner: content plus library sections, links with nofollow or sponsored, headings, meta tags, schema, robots, sitemap and redirects. Nobody gets server, code or design access.</p>
<table>${(s.users || []).map(u => `<tr><td><b>${esc(u.name)}</b><br><span class="muted">${esc(u.username)}</span></td>
<td><form method="post" action="${s.base}/users" style="margin:0"><input type="hidden" name="id" value="${u.id}"><input type="hidden" name="action" value="role"><select name="role" onchange="this.form.submit()" style="font:inherit;padding:4px;border-radius:6px"><option value="client" ${u.role === 'client' ? 'selected' : ''}>Client</option><option value="partner" ${u.role === 'partner' ? 'selected' : ''}>SEO partner</option></select></form></td>
<td class="muted">${u.disabled_at ? '<span class="no">disabled</span>' : u.last_login_at ? 'signed in ' + t(u.last_login_at) : 'never signed in'}</td>
<td style="white-space:nowrap"><form method="post" action="${s.base}/users" style="margin:0;display:inline"><input type="hidden" name="id" value="${u.id}"><button class="ghost" name="action" value="reset">Reset password</button><button class="ghost" name="action" value="signout">Sign out</button><button class="ghost" name="action" value="${u.disabled_at ? 'enable' : 'disable'}">${u.disabled_at ? 'Enable' : 'Disable'}</button><button class="ghost" name="action" value="delete" onclick="return confirm('Remove this user? Their change history stays.')">Remove</button></form></td></tr>`).join('') || '<tr><td>No users yet.</td></tr>'}</table>
<form method="post" action="${s.base}/users" style="margin-top:16px"><label>Username (an email works well)<input type="text" name="username" placeholder="seo@edgepoint.agency" autocomplete="off"></label>
<label>Display name<input type="text" name="name" placeholder="Edge Point SEO team"></label>
<label>Password (leave empty to generate a strong one)<input type="password" name="password" autocomplete="new-password"></label>
<label style="display:block;margin-bottom:12px">Role <select name="role" style="font:inherit;padding:8px;border-radius:8px"><option value="client">Client</option><option value="partner">SEO partner</option></select></label>
<button>Create user</button></form>
<form method="post" action="${s.base}/settings" style="margin-top:18px"><label><input type="checkbox" name="partner_pages" value="1" ${s.partnerPages ? 'checked' : ''}> SEO partner can create new pages from the page template and section library</label> <button class="ghost">Save</button></form>
</section>
<section><h2>Stock photos (Unsplash)</h2>
<p>Status: ${s.stockReady ? `<b class="ok">On</b>, key ending in ${esc(s.stockKeyEnd)}` : '<b class="no">Off</b>, no key saved'}. The key is stored on this server only. Clients and Claude never see it.</p>
<form method="post" action="${s.base}/stock"><label>Unsplash Access Key<input type="password" name="key" autocomplete="off" placeholder="${s.stockReady ? 'Leave empty to keep the current key' : 'Paste the Access Key (not the Secret Key)'}"></label>
<label>Unsplash application name, used in photo credit links<input type="text" name="app" value="${esc(s.stockApp)}"></label>
<button>Save</button>${s.stockReady ? '<button class="ghost" name="clear" value="1">Remove key</button>' : ''}</form>
${s.stockReady ? `<form method="post" action="${s.base}/stock-test" style="margin-top:10px"><button class="ghost">Test the key</button></form>` : ''}
</section>
<section><h2>Update templates and server</h2><p>Pulls the latest design templates and server code from GitHub, then restarts. Client content is not touched.</p>
<form method="post" action="${s.base}/update"><button>Update from GitHub</button></form></section>
<section><h2>Client requests for the web team</h2><table>${s.requests.map(r => `<tr><td>#${r.id}</td><td>${t(r.at)}</td><td>${esc(r.actor)}</td><td>${esc(r.request)}${r.page ? ' <span class="muted">(' + esc(r.page) + ')</span>' : ''}</td></tr>`).join('') || '<tr><td>None yet</td></tr>'}</table></section>
<section><h2>Deleted items log</h2><table>${s.trash.map(r => `<tr><td>#${r.id}</td><td>${t(r.at)}</td><td>${esc(r.actor)}</td><td>${esc(r.label)}</td><td>${r.restored_at ? 'restored' : ''}</td></tr>`).join('') || '<tr><td>Nothing deleted</td></tr>'}</table></section>
<section><h2>Recent publishes</h2><table>${s.publishes.map(p => `<tr><td>#${p.id}</td><td>${t(p.at)}</td><td>${esc(p.actor)}</td><td>${esc(p.summary)}${p.rolled_back ? ' <b class="no">(rolled back)</b>' : ''}</td></tr>`).join('') || '<tr><td>None yet</td></tr>'}</table></section>
<section><h2>Recent changes</h2><table>${s.log.map(c => `<tr><td>#${c.id}</td><td>${t(c.at)}</td><td>${esc(c.actor)}</td><td>${esc(c.summary)}</td><td>${esc(c.status)}</td></tr>`).join('') || '<tr><td>None yet</td></tr>'}</table></section>
</main></body></html>`;
}

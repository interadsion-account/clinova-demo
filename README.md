# Clinova demo (Interadsion chat edited website, v2)

A website the client edits by talking to Claude. One small Node server on the VPS serves the live site, the staging site and the MCP endpoint Claude connects to. Content sits in SQLite, so publishing is instant.

- Live: https://srv2157608.hstgr.cloud/
- Staging: https://srv2157608.hstgr.cloud/staging/
- MCP for Claude: https://srv2157608.hstgr.cloud/mcp (sign in with a username and password)
- Interadsion admin: https://srv2157608.hstgr.cloud/admin/ADMIN_TOKEN

## How it fits together

```
site/                     design templates (HTML, CSS, JS). Only Interadsion edits these.
site/collections.json     lists clients can add to: services (each gets a page), doctors, testimonials
content/seed/blog/        starting blog posts, loaded once into a new site
mcp-server/engine.mjs     reads the templates and renders full pages from content
mcp-server/store.mjs      SQLite: staging copy, live copy, change log, publishes, settings
mcp-server/tools.mjs      everything a client can do through Claude
mcp-server/apps.mjs       the review, photo picker and choice cards shown inside Claude
mcp-server/server.mjs     serves live, staging, MCP, uploads, media and the admin page
```

Flow: every edit saves to staging at once and staging re-renders in about 0.1 seconds. The live site changes only when the client presses Approve and publish on the review card (or says yes in hosts without cards). Publishing copies staging to live and re-renders it, so it is live in about a second. Every change can be undone, and the last publish can be rolled back.

GitHub only holds the templates and server code. Client content never goes to GitHub.

## Roles

Everyone connects Claude to the same URL, https://<domain>/mcp, and signs in with a username and password on our sign in page (OAuth 2.1 with PKCE, handled by the MCP SDK). Users are created on the admin page, where passwords can be reset, people signed out, disabled or removed. Only hashes of passwords and tokens are stored. Each user has a role:

- Client: text, images, button links, list items (services, doctors, testimonials) and blog posts. Anything else becomes a logged request with the Interadsion and partner contact links.
- SEO partner: everything a client can do, plus sections from the section library (add, edit, move, remove), links inside text with new tab, nofollow, sponsored and ugc, image links, heading levels, meta title and description, canonical, noindex, social tags, JSON-LD schema, robots.txt, sitemap exclusions, 301 redirects, search indexing and an on-page SEO check. New pages from the page template only when Interadsion switches it on for that site.
- Nobody: design system, new section types, new features, code, server or files. Those are Interadsion requests.

Every role works on staging first, every change is logged, deletes need a confirmation code and go to the deleted items log.

## Section library

`site/_sections/<type>.html` plus `site/_sections/library.json` (fields, required fields, defaults). Interadsion designs these per website before launch. The built-in sections of each page can be moved or removed by the SEO partner but not changed in design. New pages use `site/_page.html`.

## Template rules

- Text: `data-slot="page.section.name" data-max="60"`. `data-max` is the suggested length. Longer text is saved with a warning; a hidden cap (3 times the suggestion) stops pasted essays from breaking the page.
- Image: `data-slot-img="page.section.name"`
- Button link: buttons whose label is a slot get `data-slot-link="<label slot>_link"`
- Lists: `data-list="services"` on a container, `data-item` on the card template, `data-f="field"` inside. Options: `data-list-limit="3"`, `data-list-skip-current`. Nested: `data-f-list`, `data-f-lines`, `data-f-img`, `data-f-link`, `data-f-attr="data-cat:category"`.
- A collection with `page` and `url` in collections.json gets one page per item from that template.

After changing templates, push to GitHub and press "Update from GitHub" on the admin page. New slots are added without touching client content.

## Stock photos

Search and use go through Interadsion's Unsplash key, which is saved on the admin page and never leaves the server. Photos are hotlinked from images.unsplash.com as Unsplash requires, the download endpoint is called when a photo is used, and photographers are credited on /credits/.

## Server setup

Node 22 or newer (uses the built in node:sqlite), git, pm2 and Caddy for HTTPS. See `deploy/setup-vps.sh`.

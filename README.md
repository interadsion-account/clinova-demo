# Clinova demo (Interadsion chat-edited website)

A static website that the client edits by talking to Claude, through an Interadsion MCP server.

- Live: https://interadsion-account.github.io/clinova-demo/
- Staging: https://interadsion-account.github.io/clinova-demo/staging/

## How it fits together

```
site/                 design templates (HTML, CSS, JS) for 14 pages. Only Interadsion edits these.
content/schema.json   every editable slot and its character limit (generated)
content/staging/      what the client is editing (pages.json + blog/*.md)
content/live/         what the public sees. Changes only on publish.
scripts/build.mjs     builds dist/ (live) and dist/staging/ from the templates + content
mcp-server/           the MCP server Claude connects to
.github/workflows/    builds and deploys both sites to GitHub Pages on every push
```

Each client action becomes one git commit with a readable message and a `Changed-By` line, so the git history is the change log and every change can be undone.

## Studio workflow

- Change the design: edit `site/`, mark editable text with `data-slot="page.section.name" data-max="60"` and images with `data-slot-img="page.section.name"`, then run `npm run init-content` (adds new slots without touching client edits) and push.
- Build locally: `npm ci && npm run build && npm run serve`.

## MCP server

See `mcp-server/.env.example`. It needs Node 20+ and git, and no native modules.

- cPanel: Setup Node.js App, application root `mcp-server`, startup file `app.cjs`, then Run NPM Install.
- VPS: `npm ci && pm2 start ecosystem.config.cjs` behind HTTPS.

Uploaded photos are stored as originals and turned into resized WebP files by the build.

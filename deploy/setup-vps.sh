#!/bin/bash
# Fresh Ubuntu 24.04 VPS -> Interadsion site server with HTTPS.
# Pass the values below as environment variables and run as root. Tokens may be given as sha256:<hash> so the real token never sits on the server.
set -euo pipefail
DOMAIN="${DOMAIN:-srv2157608.hstgr.cloud}"
SITE_NAME="${SITE_NAME:-Clinova Dental}"
CLIENT_TOKENS="${CLIENT_TOKENS:?set CLIENT_TOKENS=token:Name}"
ADMIN_TOKEN="${ADMIN_TOKEN:?set ADMIN_TOKEN}"
UPLOAD_SECRET="${UPLOAD_SECRET:-$(openssl rand -hex 32)}"
REPO="${REPO:-https://github.com/interadsion-account/clinova-demo.git}"
export DEBIAN_FRONTEND=noninteractive

apt-get update -y
apt-get install -y curl git ca-certificates gnupg ufw debian-keyring debian-archive-keyring apt-transport-https
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
apt-get update -y && apt-get install -y caddy
npm install -g pm2

id site >/dev/null 2>&1 || useradd -m -s /bin/bash site
[ -d /home/site/app ] || sudo -H -u site git clone "$REPO" /home/site/app
cd /home/site/app/mcp-server
sudo -H -u site npm ci --omit=dev --no-audit --no-fund
cat > .env <<ENV
PORT=3300
PUBLIC_URL=https://$DOMAIN
SITE_NAME=$SITE_NAME
CLIENT_TOKENS=$CLIENT_TOKENS
ADMIN_TOKEN=$ADMIN_TOKEN
UPLOAD_SECRET=$UPLOAD_SECRET
NOINDEX_LIVE=true
DATA_DIR=/home/site/data
ENV
chown site:site .env && chmod 600 .env
mkdir -p /home/site/data && chown site:site /home/site/data

sudo -H -u site pm2 start ecosystem.config.cjs
env PATH=$PATH:/usr/bin pm2 startup systemd -u site --hp /home/site
sudo -H -u site pm2 save

cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
  encode zstd gzip
  reverse_proxy 127.0.0.1:3300
}
CADDY
systemctl reload caddy || systemctl restart caddy

ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable
echo "Done: https://$DOMAIN/"

#!/usr/bin/env bash
# One-shot setup for a fresh Ubuntu VM (e.g. Oracle Cloud Always Free, Arm).
# Installs Docker, opens ports 80/443, writes .env with random secrets, and starts everything.
# Your URL will be https://<public-ip>.sslip.io (free, no domain needed).
# Safe to re-run: it keeps an existing .env.
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v docker >/dev/null; then
  echo "== Installing Docker"
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER" || true
fi

echo "== Opening ports 80 and 443 in the VM firewall"
# Oracle's Ubuntu images ship iptables rules that reject everything except SSH.
for p in 80 443; do
  sudo iptables -C INPUT -p tcp --dport "$p" -j ACCEPT 2>/dev/null || sudo iptables -I INPUT 6 -p tcp --dport "$p" -j ACCEPT
done
if command -v netfilter-persistent >/dev/null; then sudo netfilter-persistent save >/dev/null; fi

IP="$(curl -fsS https://api.ipify.org || curl -fsS https://ifconfig.me)"
DOMAIN="${APP_DOMAIN:-${IP//./-}.sslip.io}"

if [ ! -f .env ]; then
  echo "== Writing .env"
  PGPW="$(openssl rand -hex 16)"
  APPPW="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)"
  cat > .env <<ENV
DATABASE_URL=postgres://autopilot:${PGPW}@db:5432/autopilot
POSTGRES_PASSWORD=${PGPW}
APP_PASSWORD=${APPPW}
SESSION_SECRET=$(openssl rand -hex 32)
APP_DOMAIN=${DOMAIN}
ANTHROPIC_API_KEY=
PACKET_MODEL=claude-haiku-5-5
ENV
  chmod 600 .env
  echo
  echo "   Your app password: ${APPPW}"
  echo "   (save it; it's also in $(pwd)/.env)"
  echo
fi

echo "== Building and starting (first build takes ~5-10 minutes)"
sudo docker compose up -d --build

echo
echo "DONE. Open https://$(grep '^APP_DOMAIN=' .env | cut -d= -f2) in about a minute."
echo "Logs: sudo docker compose logs -f worker"

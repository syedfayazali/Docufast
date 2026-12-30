#!/usr/bin/env bash
# DocuFast print system on the Oracle server (Ubuntu 24.04, Ampere A1).
# Run on the server as the ubuntu user:  bash setup.sh
# Safe to run again: each step checks what is already done.
set -euo pipefail

APP_DIR=/opt/docufast-print
ENV_FILE=/etc/docufast/print.env
REPO=git@github.com:syedfayazali/Docufast.git
BRANCH=${BRANCH:-cloudflare-move}
TEST_HOST=152-70-67-35.sslip.io        # works before DNS moves; real name added on switch-over day

echo "== 1/7 System packages"
sudo apt-get update -y
sudo apt-get install -y curl git ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https netfilter-persistent iptables-persistent

echo "== 2/7 Node.js 22"
if ! node -v 2>/dev/null | grep -q '^v22'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

echo "== 3/7 Caddy (HTTPS)"
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -y && sudo apt-get install -y caddy
fi

echo "== 4/7 Open ports 80 and 443 in the server's own firewall"
for p in 80 443; do
  while sudo iptables -C INPUT -p tcp --dport $p -m state --state NEW -j ACCEPT 2>/dev/null; do
    sudo iptables -D INPUT -p tcp --dport $p -m state --state NEW -j ACCEPT
  done
  # Oracle's image ends INPUT with a REJECT rule: put ours just before it
  pos=$(sudo iptables -L INPUT --line-numbers -n | awk '$2=="REJECT"{print $1; exit}')
  sudo iptables -I INPUT ${pos:-1} -p tcp --dport $p -m state --state NEW -j ACCEPT
done
sudo netfilter-persistent save

echo "== 5/7 GitHub read-only deploy key"
KEY=$HOME/.ssh/docufast_deploy
if [ ! -f "$KEY" ]; then
  ssh-keygen -t ed25519 -N '' -C 'oracle-docufast-print' -f "$KEY"
  printf 'Host github.com\n  IdentityFile %s\n  IdentitiesOnly yes\n' "$KEY" >> $HOME/.ssh/config
  ssh-keyscan github.com >> $HOME/.ssh/known_hosts 2>/dev/null
fi
if ! { ssh -o BatchMode=yes -T git@github.com 2>&1 || true; } | grep -q 'successfully authenticated'; then
  echo; echo ">>> Copy this PUBLIC key and send it to Claude (it is safe to share):"; echo
  cat "$KEY.pub"; echo
  echo ">>> Then run this script again."; exit 0
fi

echo "== 6/7 Code and build"
sudo mkdir -p "$APP_DIR" /etc/docufast && sudo chown ubuntu:ubuntu "$APP_DIR"
if [ ! -d "$APP_DIR/.git" ]; then git clone -b "$BRANCH" "$REPO" "$APP_DIR"; fi
cd "$APP_DIR" && git fetch origin && git checkout "$BRANCH" && git reset --hard "origin/$BRANCH"
if [ ! -f "$ENV_FILE" ]; then
  sudo cp deploy/oracle/print.env.example "$ENV_FILE"
  sudo chown root:ubuntu "$ENV_FILE" && sudo chmod 640 "$ENV_FILE"
  echo; echo ">>> Fill the secrets:  sudo nano $ENV_FILE   then run this script again."; exit 0
fi
if grep -q 'PASTE_HERE' "$ENV_FILE"; then
  echo ">>> These are still PASTE_HERE in $ENV_FILE:"; grep -n 'PASTE_HERE' "$ENV_FILE" | cut -d= -f1
  echo ">>> Building anyway; those parts stay off until filled."
fi
# The server's own signing key (lib/identity/printKey.js): made once, readable by root and ubuntu only.
KEYF=/etc/docufast/print-signing-key.pem
if [ ! -f "$KEYF" ]; then
  sudo openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$KEYF" 2>/dev/null
  sudo chown root:ubuntu "$KEYF" && sudo chmod 640 "$KEYF"
fi
npm ci --no-audit --no-fund
set -a; . "$ENV_FILE"; set +a
npm run build

echo "== 7/7 Services"
sudo cp deploy/oracle/docufast-print.service /etc/systemd/system/
sudo cp deploy/oracle/docufast-cron@.service deploy/oracle/docufast-cron-cleanup.timer deploy/oracle/docufast-cron-alerts.timer /etc/systemd/system/
sed "s/__TEST_HOST__/$TEST_HOST/" deploy/oracle/Caddyfile | sudo tee /etc/caddy/Caddyfile >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now docufast-print docufast-cron-cleanup.timer docufast-cron-alerts.timer
sudo systemctl restart docufast-print && sudo systemctl reload caddy
sleep 3
curl -fsS -o /dev/null -w "local app: %{http_code}\n" http://127.0.0.1:3000/ || true
echo "Done. Test: https://$TEST_HOST"

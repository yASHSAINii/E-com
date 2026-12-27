#!/usr/bin/env bash
# Puts the shop on a new Ubuntu 24.04 server. Safe to run again. See deploy/README.md.
#   sudo git clone https://github.com/yASHSAINii/E-com /opt/shop
#   sudo bash /opt/shop/deploy/setup.sh prahardrones.in
set -euo pipefail
cd /
DOMAIN=${1:-prahardrones.in}
APP=/opt/shop CONF=/etc/shop DATA=/var/lib/shop
say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
stop() { echo "STOPPED: $*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || stop "start this with sudo"
[ -f "$APP/deploy/shop.sh" ] || stop "the project must be in $APP"
[[ $DOMAIN =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || stop "'$DOMAIN' is not a domain name"
. /etc/os-release; [ "$ID" = ubuntu ] || stop "this needs Ubuntu"

if [ ! -f $CONF/server.env ]; then
  say "Amazon SES key of the user shop-mailer (nothing is shown while you paste the secret)"
  while [[ ! ${KEY_ID:-} =~ ^[A-Z0-9]{16,}$ ]]; do read -rp "Access key (starts with AKIA): " KEY_ID || stop "no key"; done
  while [[ ! ${KEY_SECRET:-} =~ ^[A-Za-z0-9/+=]{30,}$ ]]; do read -rsp "Secret access key: " KEY_SECRET || stop "no secret"; echo; done
fi

say "Installing PostgreSQL and the web server"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -yq postgresql caddy git curl ca-certificates xz-utils openssl
if [ "$(free -m | awk '/^Mem/ {print $2}')" -lt 3500 ] && ! swapon --show | grep -q . && [ ! -f /swapfile ]; then
  say "Adding 2 GB of swap, so that updates do not run out of memory"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap -q /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

say "Creating the user, folders and settings"
id shop >/dev/null 2>&1 || useradd --system --create-home --home-dir $DATA --shell /usr/sbin/nologin shop
install -d -o shop -g shop -m 750 $DATA $DATA/uploads
install -d -o root -g shop -m 750 $CONF
install -d -m 755 /var/www/front
chown -R shop:shop $APP
echo "$DOMAIN" > $CONF/domain
[ -f $CONF/lock-password ] || (umask 077; openssl rand -hex 6 > $CONF/lock-password)

if [ ! -f $CONF/server.env ]; then
  PW1=$(openssl rand -hex 24) PW2=$(openssl rand -hex 24) PW3=$(openssl rand -hex 24)
  (umask 077; cat > $CONF/server.env.new <<ENV
NODE_ENV=production
PORT=4000
TRUST_PROXY=1
CORS_ORIGINS=https://shop.$DOMAIN,https://admin.$DOMAIN
SHOP_URL=https://shop.$DOMAIN
UPLOAD_DIR=$DATA/uploads

DATABASE_URL_CUSTOMER=postgres://web_customer:$PW1@localhost:5432/shop
DATABASE_URL_STAFF=postgres://web_admin:$PW2@localhost:5432/shop
DATABASE_URL_SERVICE=postgres://web_service:$PW3@localhost:5432/shop

JWT_SECRET=$(openssl rand -hex 32)
OTP_SECRET=$(openssl rand -hex 32)
TOTP_ENCRYPTION_KEY=$(openssl rand -hex 32)

SES_REGION=ap-south-1
AWS_ACCESS_KEY_ID=$KEY_ID
AWS_SECRET_ACCESS_KEY=$KEY_SECRET
MAIL_FROM="Prahar Drones <no-reply@$DOMAIN>"

# sandbox = test payments. Change it to production only together with the real keys.
CASHFREE_MODE=sandbox
CASHFREE_CLIENT_ID=
CASHFREE_CLIENT_SECRET=

WHATSAPP_PHONE_NUMBER_ID=
WHATSAPP_ACCESS_TOKEN=
WHATSAPP_APP_SECRET=
WHATSAPP_VERIFY_TOKEN=
ENV
  )
fi

say "Creating the database"
db() { runuser -u postgres -- psql -q -v ON_ERROR_STOP=1 "$@"; }
if [ "$(db -tAc "SELECT 1 FROM pg_database WHERE datname = 'shop'")" != 1 ]; then
  # Under another name until it is complete, so that a failed attempt can simply be repeated
  db -c 'DROP DATABASE IF EXISTS shop_new' -c 'CREATE DATABASE shop_new'
  db -d shop_new -f $APP/database/1-full-database.sql > /dev/null
  db -c 'ALTER DATABASE shop_new RENAME TO shop'
fi
if [ -f $CONF/server.env.new ]; then
  db -d shop -v customer_pw="$PW1" -v staff_pw="$PW2" -v service_pw="$PW3" -f $APP/database/2-create-logins.sql
  chown root:shop $CONF/server.env.new; chmod 640 $CONF/server.env.new; mv $CONF/server.env.new $CONF/server.env
fi

bash $APP/deploy/shop.sh apply

say "Done"
cat <<TEXT
Next:
  1. Point these names to this server in GoDaddy (A records): @  shop  admin
  2. Create your admin account:   sudo shop admin you@example.com First Last
  3. The shop is closed to visitors. To look inside: https://shop.$DOMAIN
     name: prahar   password: $(cat $CONF/lock-password)
All commands: sudo shop help
TEXT

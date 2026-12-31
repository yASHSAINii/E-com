#!/usr/bin/env bash
# The "shop" command on the server; setup.sh and "shop apply" copy it to /usr/local/bin/shop.
set -euo pipefail
cd /
umask 022 # the web server must be able to read what an update writes
APP=/opt/shop CONF=/etc/shop DATA=/var/lib/shop BACKUPS=/var/backups/shop ENV=/etc/shop/server.env
NODE_LINE=24
say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
stop() { echo "STOPPED: $*" >&2; exit 1; }
as_shop() { runuser -u shop -- env HOME=$DATA "$@"; }
[ "$(id -u)" = 0 ] || stop "start this with sudo"

node_js() { # from nodejs.org, checked against its list of checksums
  local cpu base file dir
  case $(uname -m) in x86_64) cpu=x64;; aarch64) cpu=arm64;; *) stop "unknown processor";; esac
  base=https://nodejs.org/dist/latest-v$NODE_LINE.x dir=$(mktemp -d)
  curl -fsSL $base/SHASUMS256.txt -o "$dir/sums"
  file=$(grep -o "node-v[0-9.]*-linux-$cpu.tar.xz" "$dir/sums" | head -1)
  if [ "node-$(/usr/local/bin/node -v 2>/dev/null || true)-linux-$cpu.tar.xz" != "$file" ]; then
    say "Installing ${file%.tar.xz}"
    curl -fsSL "$base/$file" -o "$dir/$file"
    (cd "$dir" && grep " $file\$" sums | sha256sum -c --quiet -) || stop "the download of Node.js is damaged"
    rm -rf /usr/local/lib/node_modules/npm
    tar -xJf "$dir/$file" -C /usr/local --strip-components=1 --no-same-owner --exclude='*/README.md' --exclude='*/LICENSE' --exclude='*/CHANGELOG.md'
  fi
  rm -rf "$dir"
}

web() { # the web server, the lock on the shop and the front page
  local domain hash old f; domain=$(cat $CONF/domain) old=$(mktemp -d)
  for f in shop-lock Caddyfile; do [ ! -f /etc/caddy/$f ] || cp -p /etc/caddy/$f "$old/"; done
  if [ "$1" = open ]; then echo 'header -X-Robots-Tag' > /etc/caddy/shop-lock # Caddy refuses an empty file
  else
    hash=$(caddy hash-password --plaintext "$(cat $CONF/lock-password)")
    # The webhooks stay reachable: Cashfree and WhatsApp cannot type a password. They are signed.
    printf '@locked not path /api/v1/webhooks/*\nbasicauth @locked {\n\tprahar %s\n}\nheader X-Robots-Tag noindex\n' "$hash" > /etc/caddy/shop-lock
  fi
  sed "s/DOMAIN/$domain/g" $APP/deploy/Caddyfile > /etc/caddy/Caddyfile
  chown root:caddy /etc/caddy/shop-lock; chmod 640 /etc/caddy/shop-lock
  if ! caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile > "$old/check" 2>&1; then
    cat "$old/check"; rm "$old/check"; cp -p "$old"/* /etc/caddy/
    stop "the web server settings are wrong; the old ones are back"
  fi
  rm -rf "$old"
  cp -r $APP/website/public/* /var/www/front/
  chmod -R u=rwX,go=rX /var/www/front
  systemctl reload-or-restart caddy
}

healthy() { # running for three seconds in a row: a program that cannot start is alive for a moment too
  local good=0
  for _ in $(seq 40); do
    sleep 1
    if curl -fsS -m 3 http://127.0.0.1:4000/health > /dev/null 2>&1 && systemctl is-active -q shop-api && systemctl is-active -q shop-worker
    then good=$((good + 1)); else good=0; fi
    [ $good -lt 3 ] || return 0
  done
  return 1
}

backup() ( # in round brackets, so that the umask ends with it
  local name; name=$BACKUPS/$(date +%Y-%m-%d_%H%M%S)
  install -d -m 700 $BACKUPS; umask 077
  runuser -u postgres -- pg_dump -Fc shop > "$name.dump.part"; mv "$name.dump.part" "$name.dump"
  tar -czf "$name.files.tar.gz" -C / "${DATA#/}/uploads" "${CONF#/}"
  find $BACKUPS -type f -mtime +14 -delete
  echo "Backup: $name.dump and $name.files.tar.gz"
)

case ${1:-help} in
  update)
    backup
    say "Getting the new version"
    as_shop git -C $APP pull --ff-only origin main
    exec bash $APP/deploy/shop.sh apply ;; # the new version's own steps
  apply)
    node_js
    for part in server client admin; do
      say "Preparing $part"
      only=; [ $part != server ] || only=--omit=dev
      as_shop env PATH=/usr/local/bin:/usr/bin:/bin npm ci --prefix $APP/$part $only --no-audit --no-fund --loglevel=error
      [ $part = server ] || as_shop env PATH=/usr/local/bin:/usr/bin:/bin npm run build --prefix $APP/$part
    done
    # Repairs files of an older version of this command, which left them readable for their owner only
    chmod -R u=rwX,go=rX $APP/website $APP/database $APP/server/db $APP/client/dist $APP/admin/dist
    say "Starting"
    install -m 755 $APP/deploy/shop.sh /usr/local/bin/shop
    install -m 644 $APP/deploy/systemd/* /etc/systemd/system/
    systemctl daemon-reload
    systemctl stop shop-api shop-worker
    runuser -u postgres -- psql -q -v ON_ERROR_STOP=1 -d shop -f $APP/database/update-existing-database.sql
    systemctl enable -q shop-api shop-worker caddy shop-backup.timer
    systemctl start shop-api shop-worker shop-backup.timer
    if [ -f $CONF/open ]; then web open; else web closed; fi
    healthy || { journalctl -u shop-api -u shop-worker -n 30 --no-pager; stop "the shop does not run, see above"; }
    echo "The shop is running." ;;
  settings)
    cp -p $ENV $ENV.old; ${EDITOR:-nano} $ENV
    systemctl restart shop-api shop-worker || true # healthy explains what is wrong
    healthy || { journalctl -u shop-api -u shop-worker -n 20 --no-pager; stop "the shop does not run with these settings. The old ones are in $ENV.old"; }
    echo "The shop runs with the new settings." ;;
  admin)
    [ $# = 4 ] || stop "usage: sudo shop admin you@example.com First Last"
    cd $APP/server; as_shop /usr/local/bin/node --env-file=$ENV scripts/create-admin.js "$2" "$3" "$4" ;;
  open)
    if ! grep -q '^CASHFREE_MODE=production' $ENV; then
      echo "Payments are in TEST mode: anybody could order without paying real money."
      read -rp "Open the shop anyway? Type yes: " a; [ "$a" = yes ] || stop "the shop stays closed"
    fi
    web open; touch $CONF/open; echo "The shop is open to everybody." ;;
  close) web closed; rm -f $CONF/open; echo "The shop is closed. Name: prahar, password: $(cat $CONF/lock-password)" ;;
  backup) backup ;;
  restore)
    file=$(realpath -e "${2:-/none}" 2>/dev/null) || stop "usage: sudo shop restore $BACKUPS/NAME.dump"
    backup
    pg() { runuser -u postgres -- "$@"; }
    # Into a new database first: if the file is damaged, the shop keeps its data
    pg psql -q -v ON_ERROR_STOP=1 -c 'DROP DATABASE IF EXISTS shop_new' -c 'CREATE DATABASE shop_new'
    pg pg_restore --exit-on-error -d shop_new < "$file" || stop "this backup cannot be read; nothing was changed"
    systemctl stop shop-api shop-worker
    old=shop_before_$(date +%Y%m%d_%H%M%S)
    pg psql -q -v ON_ERROR_STOP=1 -c "ALTER DATABASE shop RENAME TO $old" -c 'ALTER DATABASE shop_new RENAME TO shop'
    systemctl start shop-api shop-worker
    healthy || { journalctl -u shop-api -u shop-worker -n 20 --no-pager; stop "the shop does not run with this backup"; }
    echo "Restored. The data from before is still in the database $old." ;;
  status) systemctl --no-pager -n 0 status shop-api shop-worker caddy postgresql || true; df -h / ; ls -lh $BACKUPS 2>/dev/null | tail -4 ;;
  logs) journalctl -u shop-api -u shop-worker -u caddy -n "${2:-60}" --no-pager ;;
  *) cat <<'TEXT'
sudo shop status      is everything running?
sudo shop logs        the latest messages, also errors
sudo shop update      backup, then install the newest version from GitHub
sudo shop settings    change the keys and passwords (server.env), then restart
sudo shop admin EMAIL FIRST LAST     create the first admin
sudo shop open        let everybody into the shop
sudo shop close       only with the password again
sudo shop backup      make a backup now (happens every night as well)
sudo shop restore FILE    go back to the data of a backup
TEXT
  ;;
esac

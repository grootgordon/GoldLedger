#!/bin/sh
# Used only by tests/compose.sh. Keep the actual Caddy routes and permissions.
set -eu
: "${GOLD_COMPOSE_TEST:?isolated environment required}"
test "$GOLD_COMPOSE_TEST" = 1
dir=$1
test -d "$dir" && test ! -e "$dir/local.key"
umask 077
openssl req -new -newkey rsa:2048 -x509 -nodes -days 1 \
  -subj /CN=ledger.example.org -addext subjectAltName=DNS:ledger.example.org \
  -out "$dir/local.pem" -keyout "$dir/local.key" >/dev/null 2>&1
awk '/import ledger/ {print "\ttls /etc/caddy/local.pem /etc/caddy/local.key"} {print}' deploy/Caddyfile > "$dir/Caddyfile"
chmod 0444 "$dir/local.pem" "$dir/local.key" "$dir/Caddyfile"
cat > "$dir/override.yaml" <<EOT
services:
  edge:
    volumes:
      - $dir/local.pem:/etc/caddy/local.pem:ro
      - $dir/local.key:/etc/caddy/local.key:ro
      - $dir/Caddyfile:/etc/caddy/Caddyfile:ro
    ports: !override
      - "127.0.0.1:18443:443"
      - "127.0.0.1:18788:8788"
EOT

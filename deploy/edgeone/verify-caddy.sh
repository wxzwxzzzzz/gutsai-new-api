#!/usr/bin/env sh
set -eu

file=${1:-/etc/caddy/Caddyfile}

if [ ! -f "$file" ]; then
	printf '%s\n' "missing Caddyfile: $file" >&2
	exit 2
fi

grep -Eq 'client_ip_headers[[:space:]]+EO-Connecting-IP([[:space:]]+CF-Connecting-IP)?' "$file" || {
	printf '%s\n' 'EO-Connecting-IP is not configured as the preferred client IP header' >&2
	exit 1
}

grep -Eq 'trusted_proxies[[:space:]]+static' "$file" || {
	printf '%s\n' 'trusted_proxies static is missing' >&2
	exit 1
}

if grep -Eq 'trusted_proxies[[:space:]]+static[^\n]*(0\.0\.0\.0/0|::/0)' "$file"; then
	printf '%s\n' 'refusing a catch-all trusted proxy range' >&2
	exit 1
fi

printf 'PASS EdgeOne client-IP Caddy checks: %s\n' "$file"

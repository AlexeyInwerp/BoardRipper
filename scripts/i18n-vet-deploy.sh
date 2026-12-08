#!/usr/bin/env bash
# Publish the translation review page to https://www.ripperdoc.de/boardripper/vet/
#
#   scripts/i18n-vet-deploy.sh            # catalogs from the working tree + page + api, keys kept
#   scripts/i18n-vet-deploy.sh --links    # only print the per-language links
#   scripts/i18n-vet-deploy.sh --rotate de   # new key for one language (old link stops working)
#
# What goes up: tools/i18n-vet/{index.html,api.php}, catalog/ (en.json, en.src.json,
# en.notes.json, meta.json, <lang>.json, <lang>.state.json) and private/{.htaccess,keys.json}.
# What never goes up or down: private/<lang>.jsonl and <lang>.latest.json — the
# reviewers' work stays on the server; scripts/i18n/pull-vetting.mjs reads it.
#
# Keys live in ~/.config/boardripper/vet-keys.json (local only, generated on first run).
# FTP as in deploy-lite.sh: one login after a TCP probe of port 21 — never let lftp retry
# a credential (fail2ban, 2026-09-03).
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$HERE/tools/i18n-vet"
LOCALES="$HERE/src/frontend/src/i18n/locales"
KEYS="$HOME/.config/boardripper/vet-keys.json"
REMOTE_DIR="/public_html/boardripper/vet"
URL="https://www.ripperdoc.de/boardripper/vet/"
LANGS=(de zh-CN ru es)

mkdir -p "$(dirname "$KEYS")"
[ -f "$KEYS" ] || echo '{}' > "$KEYS"
rotate=""
case "${1:-}" in
  --rotate) rotate="${2:?language}";;
esac
python3 - "$KEYS" "$rotate" "${LANGS[@]}" <<'EOF'
import json, secrets, sys
path, rotate, *langs = sys.argv[1:]
k = json.load(open(path))
for l in langs + ['maintainer']:
    if l not in k or l == rotate: k[l] = secrets.token_urlsafe(18)
json.dump(k, open(path, 'w'), indent=2)
EOF
links() { python3 - "$KEYS" "$URL" <<'EOF'
import json, sys, urllib.parse
k = json.load(open(sys.argv[1])); url = sys.argv[2]
for l, key in k.items():
    if l != 'maintainer': print(f"  {l:6} {url}?lang={l}&key={urllib.parse.quote(key)}")
EOF
}
if [ "${1:-}" = "--links" ]; then links; exit 0; fi

RIPPERDOCWEB="${RIPPERDOCWEB:-$HOME/Projects/RipperDocWeb}"
if [ -z "${FTP_USER:-}" ] && [ -f "$RIPPERDOCWEB/ftp.env" ]; then set -a; . "$RIPPERDOCWEB/ftp.env"; set +a; fi
: "${FTP_USER:?set FTP_USER}"; : "${FTP_PASSWORD:?set FTP_PASSWORD}"; : "${FTP_ADDRESS:?set FTP_ADDRESS}"
command -v lftp >/dev/null || { echo "lftp not installed (brew install lftp)" >&2; exit 1; }

STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/catalog" "$STAGE/private"
cp "$SRC/index.html" "$SRC/api.php" "$SRC/contribute.php" "$STAGE/"
cp "$SRC/private/.htaccess" "$STAGE/private/"
cp "$KEYS" "$STAGE/private/keys.json"
for l in en "${LANGS[@]}"; do cp "$LOCALES/$l.json" "$STAGE/catalog/"; done
for l in "${LANGS[@]}"; do cp "$LOCALES/$l.state.json" "$STAGE/catalog/"; done
cp "$LOCALES/en.notes.json" "$STAGE/catalog/" 2>/dev/null || echo '{}' > "$STAGE/catalog/en.notes.json"
python3 - "$LOCALES/en.json" "$STAGE/catalog" "$(cd "$HERE" && git rev-parse --short HEAD)" "$(cd "$HERE/src/frontend" && node -p "require('./package.json').version")" <<'EOF'
import json, hashlib, sys, datetime
en_path, out, sha, ver = sys.argv[1:]
en = json.load(open(en_path))
json.dump({k: hashlib.sha1(v.encode()).hexdigest()[:8] for k, v in en.items()}, open(f'{out}/en.src.json', 'w'))
json.dump({"generated": datetime.date.today().isoformat(), "commit": sha, "version": "v" + ver, "keys": len(en), "languages": ["de", "zh-CN", "ru", "es"]}, open(f'{out}/meta.json', 'w'))
EOF

FTP_HOST="${FTP_ADDRESS#ftp://}"; FTP_HOST="${FTP_HOST%%/*}"
if ! nc -z -w 5 -G 5 "$FTP_HOST" 21 >/dev/null 2>&1 && ! nc -z -w 5 "$FTP_HOST" 21 >/dev/null 2>&1; then
  echo "ERROR: $FTP_HOST:21 does not answer — not sending a credential (blocked IP? see scripts/ftp-check.sh)" >&2; exit 1
fi
echo ">>> uploading review page + catalogs → $REMOTE_DIR"
# catalog/ is mirrored with --delete (stale keys go away); private/ gets only the two
# files we own, so the reviewers' .jsonl/.latest.json stay untouched.
lftp -u "$FTP_USER,$FTP_PASSWORD" "$FTP_ADDRESS" <<LFTP
set net:timeout 20
set net:max-retries 1
set net:reconnect-interval-base 5
mkdir -p $REMOTE_DIR/catalog
mkdir -p $REMOTE_DIR/private
put -O $REMOTE_DIR $STAGE/index.html
put -O $REMOTE_DIR $STAGE/api.php
put -O $REMOTE_DIR $STAGE/contribute.php
put -O $REMOTE_DIR/private $STAGE/private/.htaccess
put -O $REMOTE_DIR/private $STAGE/private/keys.json
mirror --reverse --delete $STAGE/catalog $REMOTE_DIR/catalog
bye
LFTP
echo ">>> live: $URL"
echo "Links (the key is the access — send each to its reviewers):"
links

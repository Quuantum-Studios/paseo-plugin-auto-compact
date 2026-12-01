#!/usr/bin/env bash
# Release a new version of the Paseo auto-compact plugin.
#
#   release.sh <version> [--dry-run] [--notes "text" | --notes-file file]
#
# Steps: copy source into the stage clone, check versions, typecheck + tests, secrets/PII scan,
# commit as Quuantum-Studios, tag v<version>, push main + tag, open the store update request on
# getpaseo/plugins. --dry-run does everything except push and the store request.
# Safe to re-run: unchanged tree => no new commit; existing tag at HEAD is reused; an open store
# request for the same version is not duplicated.
#
# Overridable for testing: SRC, STAGE.
set -euo pipefail

# Run from a checkout of this repo on main: by default the source is the stage (the repo this script lives in),
# so the rsync below copies the folder onto itself (no-op) and the stage edits are idempotent.
CLONE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="${SRC:-$CLONE}"
STAGE="${STAGE:-$CLONE}"
OWNER=Quuantum-Studios
REPO=paseo-plugin-auto-compact
EMAIL=61668666+Quuantum-Studios@users.noreply.github.com
STORE=getpaseo/plugins
STORE_ID=quuantum-studios/paseo-plugin-auto-compact   # informational only

die() { echo "release: $*" >&2; exit 1; }
say() { echo "== $*"; }

VERSION="" DRY=0 NOTES="" NOTES_FILE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --notes) NOTES="${2:?--notes needs text}"; shift ;;
    --notes-file) NOTES_FILE="${2:?--notes-file needs a path}"; shift ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    -*) die "unknown flag $1" ;;
    *) [ -z "$VERSION" ] || die "version given twice"; VERSION="$1" ;;
  esac
  shift
done
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "usage: release.sh <x.y.z> [--dry-run] [--notes ...]"
TAG="v$VERSION"
[ -d "$SRC" ] && [ -d "$STAGE/.git" ] || die "SRC or STAGE missing"

# --- 1. checks on the source -------------------------------------------------
say "version check"
pkg_ver=$(node -p "require('$SRC/package.json').version")
[ "$pkg_ver" = "$VERSION" ] || die "package.json version is $pkg_ver, expected $VERSION (bump it in $SRC first)"
[ -f "$SRC/paseo-plugin.json" ] || die "paseo-plugin.json missing"
# paseo-plugin.json has no version field; package.json is the single source of truth.
node -e "JSON.parse(require('fs').readFileSync('$SRC/paseo-plugin.json','utf8'))" || die "paseo-plugin.json invalid"

say "typecheck + tests (in $SRC)"
[ -d "$SRC/node_modules" ] || die "no node_modules in $SRC (run npm ci)"
(cd "$SRC" && npm run -s typecheck && npm test --silent) || die "typecheck/tests failed"

# --- 2. release notes --------------------------------------------------------
if [ -n "$NOTES_FILE" ]; then NOTES=$(cat "$NOTES_FILE")
elif [ -z "$NOTES" ] && [ -f "$SRC/CHANGELOG.md" ]; then
  # section "## <version>" or "## v<version>" up to the next "## "
  NOTES=$(awk -v v="$VERSION" '/^## /{on=($0 ~ "^## v?"v"([^0-9.]|$)"); next} on' "$SRC/CHANGELOG.md")
fi
[ -n "$NOTES" ] || die "no release notes: pass --notes/--notes-file or add a '## $VERSION' section to $SRC/CHANGELOG.md"

# --- 3. copy into stage ------------------------------------------------------
say "sync source -> stage"
rsync -a --delete \
  --exclude node_modules --exclude .git --exclude 'dist' --exclude '*.bak*' --exclude '.DS_Store' \
  --exclude docs \
  "$SRC"/ "$STAGE"/
# stage-only transforms: repo owner placeholder, README screenshot
sed -i "s#github.com/OWNER/#github.com/$OWNER/#g" "$STAGE/package.json"
if [ -f "$STAGE/docs/settings.png" ] && ! grep -q 'docs/settings.png' "$STAGE/README.md"; then
  sed -i '2a ![Auto-compact settings screen](docs/settings.png)\n' "$STAGE/README.md"
fi
grep -q OWNER "$STAGE/package.json" && die "OWNER placeholder left in package.json"

# --- 4. secrets / PII scan (the files that will be committed) ----------------
say "secrets/PII scan"
(cd "$STAGE" && git add -A -n . >/dev/null)
hits=$(cd "$STAGE" && grep -rInE \
  '/home/[a-z0-9_-]+|ghp_[A-Za-z0-9]{20,}|gh[ousr]_[A-Za-z0-9]{20,}|github_pat_|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}' \
  --exclude-dir=.git --exclude-dir=node_modules --exclude=package-lock.json --exclude=release.sh . \
  | grep -v 'users.noreply.github.com' || true)
if [ -n "$hits" ]; then
  echo "$hits" | cut -c1-160 >&2   # location + short snippet only
  die "scan flagged the lines above; remove them or fix the scan"
fi

# --- 5. commit + tag as Quuantum-Studios ------------------------------------
GIT=(git -C "$STAGE" -c user.name="$OWNER" -c user.email="$EMAIL")
"${GIT[@]}" add -A
if "${GIT[@]}" diff --cached --quiet; then
  say "no changes vs HEAD; reusing commit $(git -C "$STAGE" rev-parse --short HEAD)"
else
  "${GIT[@]}" commit -q -m "auto-compact $TAG"
  say "committed $(git -C "$STAGE" rev-parse --short HEAD)"
fi
SHA=$(git -C "$STAGE" rev-parse HEAD)
if git -C "$STAGE" rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  [ "$(git -C "$STAGE" rev-parse "$TAG^{commit}")" = "$SHA" ] || die "tag $TAG exists on a different commit; bump the version"
else
  "${GIT[@]}" tag "$TAG"
fi
say "tag $TAG -> $SHA"

# --- 6. store request body ---------------------------------------------------
TITLE="Update Auto-compact assist to $VERSION"
BODY=$(cat <<EOF
### Source

https://github.com/$OWNER/$REPO

### Categories

- [x] Utils

### Summary

Update the existing listing to **$VERSION**. Requested Git revision: \`$SHA\` (tag \`$TAG\`).

$NOTES
EOF
)

if [ "$DRY" = 1 ]; then
  say "DRY RUN: no push, no store request. Would push main + $TAG, then open on $STORE:"
  echo "title: $TITLE"; echo "$BODY"
  exit 0
fi

# --- 7. push + store request -------------------------------------------------
GH_TOKEN="$(gh auth token -h github.com -u "$OWNER")"; export GH_TOKEN
[ "$(gh api user --jq .login)" = "$OWNER" ] || die "token is not $OWNER"
say "push"
git -C "$STAGE" -c credential.helper= \
  -c credential.helper='!f(){ echo username=x-access-token; echo "password=$GH_TOKEN"; }; f' \
  push origin HEAD:main "$TAG"

IMG="https://raw.githubusercontent.com/$OWNER/$REPO/$TAG/docs/settings.png"
if [ -f "$STAGE/docs/settings.png" ]; then
  for _ in 1 2 3 4 5 6; do curl -sfI "$IMG" | grep -qi '^content-type: image/png' && break; sleep 5; done
fi

say "store request"
existing=$(gh issue list -R "$STORE" --author "$OWNER" --state open --search "\"$TITLE\" in:title" --json number --jq '.[0].number // empty')
if [ -n "$existing" ]; then
  echo "store request already open: https://github.com/$STORE/issues/$existing"
else
  gh issue create -R "$STORE" --label submission --title "$TITLE" --body "$BODY"
fi
echo "Follow review: the plugins bot opens a PR (submissions/<issue>.json) and comments there."

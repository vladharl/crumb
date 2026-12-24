#!/usr/bin/env bash
# Fetches the cloud image that GitHub built for one commit of main, decrypts it
# and loads it into Docker as crumb-dashboard:<commit>. It restarts nothing.
#
#   scripts/load-cloud-image.sh --new-key       once: makes the key pair
#   scripts/load-cloud-image.sh <full commit>   after the cloud-image workflow ran
#
# Needs gh (signed in), openssl and docker. The private key stays on this machine.
set -euo pipefail

REPO="${CRUMB_REPO:-vladharl/crumb}"
KEY="${CRUMB_IMAGE_KEY:-$HOME/.config/crumb/image-key.pem}"
die() { echo "$*" >&2; exit 1; }

if [ "${1:-}" = "--new-key" ]; then
  [ ! -e "$KEY" ] || die "$KEY exists already. Images made for it can't be opened with a new one."
  mkdir -p "$(dirname "$KEY")"
  umask 077
  openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj "/CN=crumb-image" -keyout "$KEY" -out "$KEY.cert"
  echo "Private key: $KEY (keep it here)"
  echo "Now save this certificate as the repository variable CRUMB_IMAGE_CERT:"
  cat "$KEY.cert"
  exit 0
fi

sha="${1:-}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || die "Pass the full commit, 40 characters."
[ -r "$KEY" ] || die "No key at $KEY. Run with --new-key first."

# Only a run on main, of that commit.
run=$(gh api "repos/$REPO/actions/workflows/cloud-image.yml/runs?head_sha=$sha&branch=main&event=workflow_dispatch&status=success&per_page=20" \
  --jq '.workflow_runs[].id' | while read -r id; do
    [ "$(gh api "repos/$REPO/actions/runs/$id/artifacts" --jq '[.artifacts[] | select(.name == "crumb-cloud-image" and (.expired | not))] | length')" = 0 ] || { echo "$id"; break; }
  done)
[ -n "$run" ] || die "No finished build of $sha on main. Start the cloud-image workflow, or wait for it. A build is kept for one day."

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
gh run download "$run" --repo "$REPO" --name crumb-cloud-image --dir "$tmp"
openssl cms -decrypt -binary -inform DER -in "$tmp/image.enc" -inkey "$KEY" -out "$tmp/image.tar.gz"
docker load -i "$tmp/image.tar.gz"

got=$(docker image inspect "crumb-dashboard:$sha" --format '{{index .Config.Labels "org.opencontainers.image.revision"}} {{.Architecture}}')
[ "${got% *}" = "$sha" ] || die "The image says it is ${got% *}, not $sha. Don't use it."
echo "Loaded crumb-dashboard:$sha (${got#* })."

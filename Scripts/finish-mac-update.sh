#!/usr/bin/env bash
# Sign the published DMG on the release Mac and reconcile the public Sparkle feed.
set -euo pipefail
if [[ $# != 1 || ! $1 =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Usage: bash Scripts/finish-mac-update.sh v1.2.3" >&2
  exit 2
fi
cd "$(dirname "$0")/.."
export TAG="$1"
if [[ -z ${GITHUB_REPOSITORY:-} ]]; then
  GITHUB_REPOSITORY=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
fi
export GITHUB_REPOSITORY
name="InkLeaf-${TAG#v}.dmg"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

gh api "repos/$GITHUB_REPOSITORY/releases/tags/$TAG" > "$work/release.json"
jq -e --arg tag "$TAG" --arg name "$name" '
  select(.tag_name == $tag and .draft == false)
  | [.assets[] | select(.name == $name and .state == "uploaded" and .size > 0)]
  | select(length == 1) | .[0]
  | select(.digest | type == "string" and test("^sha256:[0-9a-f]{64}$"))
' "$work/release.json" > "$work/asset.json" || { echo "Missing verified release DMG for $TAG" >&2; exit 1; }
export SIGNATURE_FILE="$PWD/.build/published/$TAG/update-signature.json"
if [[ ! -s "$SIGNATURE_FILE" ]]; then
  gh release download "$TAG" --repo "$GITHUB_REPOSITORY" --pattern "$name" --output "$work/$name"
  actual_sha=$(shasum -a 256 "$work/$name" | cut -d' ' -f1)
  if [[ "sha256:$actual_sha" != "$(jq -r .digest "$work/asset.json")" ||
        $(wc -c < "$work/$name") -ne $(jq -r .size "$work/asset.json") ]]; then
    echo "Downloaded DMG differs from the published release asset" >&2
    exit 1
  fi
  python3 Scripts/sign-mac-update.py --dmg "$work/$name" --output "$SIGNATURE_FILE"
fi
# publish-appcast independently downloads the asset, verifies the receipt with
# the application's public key and waits for the matching item on GitHub Pages.
bash Scripts/publish-appcast.sh

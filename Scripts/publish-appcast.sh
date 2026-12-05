#!/usr/bin/env bash
# The desktop release already exists. Retrying this job only reconciles Pages.
set -euo pipefail
: "${GITHUB_REPOSITORY:?}" "${TAG:?}" "${SIGNATURE_FILE:?Provide the Sparkle signature receipt for the released DMG}"
test -s "$SIGNATURE_FILE" || { echo "Missing Sparkle signature receipt: $SIGNATURE_FILE" >&2; exit 1; }
api="repos/$GITHUB_REPOSITORY"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp "$SIGNATURE_FILE" "$work/receipt.json"
gh api "$api/pages" > "$work/pages"
jq -e '.build_type == "legacy" and .source.path == "/docs"' "$work/pages" >/dev/null
branch=$(jq -er '.source.branch' "$work/pages")
site=$(jq -er '.html_url' "$work/pages")
gh api "$api/releases/tags/$TAG" > "$work/release"
gh api -X GET "$api/contents/Info.plist" -f "ref=$TAG" --jq .content | base64 --decode > "$work/Info.plist"
gh release download "$TAG" --repo "$GITHUB_REPOSITORY" --pattern "InkLeaf-${TAG#v}.dmg" --output "$work/update.dmg"
actual_sha=$(shasum -a 256 "$work/update.dmg" | cut -d' ' -f1)
expected_sha=$(jq -er '.sha256 | ascii_downcase' "$work/receipt.json")
[[ "$actual_sha" == "$expected_sha" ]] || { echo 'The downloaded DMG does not match the receipt digest.' >&2; exit 1; }
public_key=$(cat Dependencies/sparkle-public-key.txt)
signature=$(jq -er '.signature | strings' "$work/receipt.json")
if [[ $(uname -s) == Darwin ]]; then
    /usr/bin/swift Scripts/verify-update.swift "$public_key" "$work/update.dmg" "$signature"
else
    # The 12-byte Ed25519 SubjectPublicKeyInfo header ends on a Base64 boundary.
    printf 'MCowBQYDK2VwAyEA%s' "$public_key" | base64 --decode > "$work/public.der"
    printf '%s' "$signature" | base64 --decode > "$work/signature"
    openssl pkeyutl -verify -rawin -pubin -inkey "$work/public.der" -keyform DER \
        -in "$work/update.dmg" -sigfile "$work/signature"
fi
args=(--repository "$GITHUB_REPOSITORY" --info-plist "$work/Info.plist" --release-json "$work/release" --signature-file "$work/receipt.json")
file="$api/contents/docs/appcast.xml"
for attempt in 1 2 3 4 5; do
    gh api -X GET "$file" -f "ref=$branch" > "$work/file"
    jq -er '.content' "$work/file" | base64 --decode > "$work/current"
    cp "$work/current" "$work/updated"
    python3 Scripts/update-appcast.py "${args[@]}" --appcast "$work/updated"
    if cmp -s "$work/current" "$work/updated"; then break; fi
    base64 < "$work/updated" | tr -d '\n' > "$work/base64"
    jq -n --arg branch "$branch" --arg tag "$TAG" --rawfile content "$work/base64" --slurpfile file "$work/file" \
        '{branch:$branch,sha:$file[0].sha,message:("Publish signed Mac update for " + $tag),content:$content}' > "$work/commit"
    if gh api -X PUT "$file" --input "$work/commit" --silent 2>"$work/error"; then break; fi
    cat "$work/error" >&2
    if [[ $attempt == 5 ]] || ! grep -q 'HTTP 409' "$work/error"; then exit 1; fi
    sleep "$attempt"
done

live() {
    curl -fsSL --max-time 15 "${site%/}/appcast.xml?verify=$TAG-$1" -o "$work/live" &&
        python3 Scripts/update-appcast.py "${args[@]}" --check --appcast "$work/live"
}
if live initial; then exit 0; fi
# Commits made with GITHUB_TOKEN do not start a branch-source Pages build.
if ! gh api -X POST "$api/pages/builds" --silent 2>"$work/error"; then
    cat "$work/error" >&2
    if ! grep -q 'HTTP 409' "$work/error"; then exit 1; fi
fi
for attempt in {1..45}; do
    sleep 8
    if live "$attempt"; then exit 0; fi
done
echo "Pages has not served the update for $TAG yet" >&2
exit 1

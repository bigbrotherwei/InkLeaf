#!/usr/bin/env bash
# The desktop release already exists. Retrying this job only reconciles Pages.
set -euo pipefail
: "${GITHUB_REPOSITORY:?}" "${TAG:?}"
api="repos/$GITHUB_REPOSITORY"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
gh api "$api/pages" > "$work/pages"
jq -e '.build_type == "legacy" and .source.path == "/docs"' "$work/pages" >/dev/null
branch=$(jq -er '.source.branch' "$work/pages")
site=$(jq -er '.html_url' "$work/pages")
gh api "$api/releases/tags/$TAG" > "$work/release"
args=(--repository "$GITHUB_REPOSITORY" --info-plist Info.plist --release-json "$work/release")
file="$api/contents/docs/appcast.xml"
for attempt in 1 2 3 4 5; do
    gh api -X GET "$file" -f "ref=$branch" > "$work/file"
    jq -er '.content' "$work/file" | base64 --decode > "$work/current"
    cp "$work/current" "$work/updated"
    python3 Scripts/update-appcast.py "${args[@]}" --appcast "$work/updated"
    if cmp -s "$work/current" "$work/updated"; then break; fi
    base64 < "$work/updated" | tr -d '\n' > "$work/base64"
    jq -n --arg branch "$branch" --arg tag "$TAG" --rawfile content "$work/base64" --slurpfile file "$work/file" \
        '{branch:$branch,sha:$file[0].sha,message:("Publish Mac update notice for " + $tag),content:$content}' > "$work/commit"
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

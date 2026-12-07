#!/usr/bin/env bash
# Reconcile a public desktop release with the README and branch-source GitHub Pages.
set -euo pipefail
: "${GITHUB_REPOSITORY:?}" "${TAG:?}"
api="repos/$GITHUB_REPOSITORY"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/docs"
gh api "$api/releases/tags/$TAG" > "$work/release.json"
tool=(python3 Scripts/release_downloads.py)
args=("$GITHUB_REPOSITORY" "$TAG" "$work/release.json")
"${tool[@]}" manifest "${args[@]}" > "$work/assets"
while IFS=$'\t' read -r url size sha; do
    curl -fsSL --retry 3 --retry-all-errors --max-time 90 "$url" -o "$work/package"
    [[ $(wc -c < "$work/package") -eq $size ]]
    actual=$(shasum -a 256 "$work/package" | cut -d' ' -f1)
    [[ $actual == "$sha" ]] || { echo "Incorrect digest for $url" >&2; exit 1; }
    echo "Verified ${url##*/} ($size bytes)"
done < "$work/assets"

gh api "$api/pages" > "$work/pages"
jq -e '.build_type == "legacy" and .source.path == "/docs"' "$work/pages" >/dev/null
branch=$(jq -er '.source.branch' "$work/pages")
site=$(jq -er '.html_url' "$work/pages")
[[ $(gh api "$api" --jq .default_branch) == "$branch" ]] || { echo 'The README and Pages must use the same branch.' >&2; exit 1; }

head_oid() { gh api "$api/git/ref/heads/$branch" --jq .object.sha; }
# One optimistic commit updates both files and cannot overwrite a concurrent change.
for attempt in 1 2 3 4 5; do
    head=$(head_oid)
    for file in README.md docs/index.html; do
        gh api -X GET "$api/contents/$file" -f "ref=$head" --jq .content | base64 --decode > "$work/$file"
    done
    additions=$("${tool[@]}" changes "${args[@]}" "$work") || {
        rc=$?
        if [[ $rc == 3 ]]; then echo "A newer release is already pinned; skipping $TAG"; exit 0; fi
        exit "$rc"
    }
    if [[ $additions == '[]' ]]; then break; fi
    query='mutation ($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }'
    jq -n --arg q "$query" --arg repo "$GITHUB_REPOSITORY" --arg branch "$branch" \
        --arg head "$head" --arg message "Sync $TAG desktop downloads" --argjson files "$additions" \
        '{query:$q,variables:{input:{branch:{repositoryNameWithOwner:$repo,branchName:$branch},
        expectedHeadOid:$head,message:{headline:$message},fileChanges:{additions:$files}}}}' > "$work/mutation"
    if gh api graphql --input "$work/mutation" --jq .data.createCommitOnBranch.commit.oid; then break; fi
    [[ $attempt != 5 && $(head_oid) != "$head" ]] || exit 1
done

for attempt in {1..45}; do
    if curl -fsSL --max-time 15 "${site%/}/?release-check=$TAG-$attempt" -o "$work/live" &&
        "${tool[@]}" live "${args[@]}" "$work/live"; then
        echo "Verified public homepage: $site"
        exit 0
    fi
    # Token-created commits need an explicit Pages build. Another build can temporarily return 409.
    if (( (attempt - 1) % 10 == 0 )); then
        if ! gh api -X POST "$api/pages/builds" --silent 2>"$work/error"; then
            cat "$work/error" >&2
            grep -q 'HTTP 409' "$work/error" || exit 1
        fi
    fi
    sleep 8
done
echo "GitHub Pages has not served the expected installers for $TAG" >&2
exit 1

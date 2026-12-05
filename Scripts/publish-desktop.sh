#!/usr/bin/env bash
# Called after all three desktop platforms have independently tested their downloadable packages.
set -euo pipefail
: "${VERSION:?}" "${BUILD_NUMBER:?}" "${GITHUB_SHA:?}" "${GITHUB_REPOSITORY:?}"
tag=$(python3 Scripts/release_version.py tag "$VERSION" "$BUILD_NUMBER")
title=$(python3 Scripts/release_version.py title "$VERSION" "$BUILD_NUMBER")
changes=$(python3 Scripts/release_notes.py "$tag")
mac="InkLeaf-${tag#v}.dmg"
windows="InkLeaf-${tag#v}-windows-x64.zip"
linux="InkLeaf-${tag#v}-linux-amd64.deb"
assets=("$mac" "$windows" "$linux")
marker="<!-- inkleaf-desktop:$GITHUB_SHA -->"
for name in "${assets[@]}"; do test -s "dist/$name"; done

# A manual run on main may precede the tag. Never attach this commit's build to a different tag.
refs=$(git ls-remote --tags origin "refs/tags/$tag" "refs/tags/$tag^{}")
if [[ -n "$refs" ]]; then
  tagged_sha=$(tail -1 <<<"$refs" | cut -f1)
  [[ "$tagged_sha" == "$GITHUB_SHA" ]] || { echo "Tag $tag belongs to $tagged_sha" >&2; exit 1; }
fi

# Include drafts: only a matching unpublished release created by this workflow can be resumed.
release=$(gh api "repos/$GITHUB_REPOSITORY/releases?per_page=100" --paginate --slurp |
  jq -c --arg tag "$tag" '[.[][] | select(.tag_name == $tag)] | first // empty')
if [[ -z "$release" ]]; then
  notes=$(mktemp)
  trap 'rm -f "$notes"' EXIT
  cat > "$notes" <<EOF
$title

$changes

## 首次安装

- macOS 13 及以上：下载 \`$mac\`，打开后按「安装说明.txt」将轻页拖入「应用程序」。
- Windows x64：下载 \`$windows\`，完整解压后运行 \`InkLeaf.exe\`。
- Ubuntu 20.04 / 22.04 / 24.04（x86_64）：下载 \`$linux\`，在下载目录运行 \`sudo apt install ./$linux\`，然后从应用菜单打开轻页。

$marker
EOF
  release=$(gh api --method POST "repos/$GITHUB_REPOSITORY/releases" \
    -f "tag_name=$tag" -f "target_commitish=$GITHUB_SHA" -f "name=$title" \
    -F "body=@$notes" -F draft=true -F prerelease=true)
fi
if ! jq -e --arg marker "$marker" '.draft and (.body | contains($marker))' <<<"$release" >/dev/null; then
  echo "Release $tag already exists. Its published assets and any unrelated draft are preserved." >&2
  exit 1
fi
id=$(jq -r .id <<<"$release")
for name in "${assets[@]}"; do
  if ! jq -e --arg name "$name" '.assets[] | select(.name == $name)' <<<"$release" >/dev/null; then
    curl --fail-with-body --silent --show-error --output /dev/null \
      --header "Authorization: Bearer $GH_TOKEN" --header 'Content-Type: application/octet-stream' \
      --data-binary "@dist/$name" "https://uploads.github.com/repos/$GITHUB_REPOSITORY/releases/$id/assets?name=$name"
  fi
done

# Retries can encounter a new local build with different bytes. Preserve the old draft for review.
release=$(gh api "repos/$GITHUB_REPOSITORY/releases/$id")
jq -e '.draft and (.assets | length == 3)' <<<"$release" >/dev/null
for name in "${assets[@]}"; do
  hash=$(sha256sum "dist/$name" | cut -d' ' -f1)
  jq -e --arg n "$name" --arg d "sha256:$hash" \
    '.assets[] | select(.name == $n and .state == "uploaded" and .digest == $d)' <<<"$release" >/dev/null
done
gh api --silent --method PATCH "repos/$GITHUB_REPOSITORY/releases/$id" \
  -F draft=false -F prerelease=true -f make_latest=false

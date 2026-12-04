#!/bin/zsh
set -eu
cd "${0:A:h}/.."

# The SHA-256 is published with this tarball on Sparkle's official release.
version=2.10.1
digest=1a856d2a9edb8e628de88121d7be04cf0e2167f8641650b78fca00b14244cf27
parent="$PWD/.build/sparkle"
distribution="$parent/$version"
if [[ ! -x "$distribution/Sparkle.framework/Sparkle" || ! -x "$distribution/bin/sign_update" ]]; then
    mkdir -p "$parent"
    stage=$(mktemp -d "$parent/.fetch.XXXXXXXX")
    trap 'rm -rf -- "$stage"' EXIT
    archive="${INKLEAF_SPARKLE_ARCHIVE:-$stage/Sparkle.tar.xz}"
    if [[ -z "${INKLEAF_SPARKLE_ARCHIVE:-}" ]]; then
        curl --fail --show-error --silent --location --proto '=https' --proto-redir '=https' \
            --retry 2 --connect-timeout 15 --max-time 180 \
            "https://github.com/sparkle-project/Sparkle/releases/download/$version/Sparkle-$version.tar.xz" -o "$archive"
    fi
    actual=$(shasum -a 256 < "$archive")
    [[ "${actual%% *}" == "$digest" ]] || { print -u2 "Sparkle $version 校验失败"; exit 1; }
    mkdir "$stage/dist"
    tar -xf "$archive" -C "$stage/dist" ./LICENSE ./Sparkle.framework ./bin
    python3 - "$stage/dist" "$distribution" <<'PY'
import errno, os, sys
try:
    os.rename(sys.argv[1], sys.argv[2])
except OSError as error:
    if error.errno not in (errno.EEXIST, errno.ENOTEMPTY):
        raise
PY
fi
[[ -x "$distribution/Sparkle.framework/Sparkle" && -x "$distribution/bin/sign_update" ]] || {
    print -u2 "Sparkle 缓存不完整：$distribution"; exit 1
}
print -r -- "$distribution"

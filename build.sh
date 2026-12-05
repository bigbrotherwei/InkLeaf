#!/bin/zsh
set -eu
cd "${0:A:h}"
mode=${1:---development}
if (( $# > 1 )) || [[ "$mode" != --release && "$mode" != --development ]]; then
    print -u2 "用法：./build.sh [--development | --release]"; exit 2
fi
output=${INKLEAF_OUTPUT_DIR:-$PWD}
mkdir -p "$output" .build
output=${output:A}
stage_parent="$output"
[[ "$output" != "$PWD" ]] || stage_parent="$PWD/.build"
stage=$(mktemp -d "$stage_parent/.inkleaf-build.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
bundle="$stage/轻页.app"
app="$bundle/Contents"
mkdir -p "$app/MacOS" "$app/Resources"
cp Info.plist "$app/Info.plist"
cp LICENSE NOTICE "$app/Resources/"
[[ -z "${INKLEAF_VERSION:-}" ]] || plutil -replace CFBundleShortVersionString -string "$INKLEAF_VERSION" "$app/Info.plist"
[[ -z "${INKLEAF_BUILD_NUMBER:-}" ]] || plutil -replace CFBundleVersion -string "$INKLEAF_BUILD_NUMBER" "$app/Info.plist"
link_args=()
if [[ "$mode" == --release ]]; then
    : "${INKLEAF_FEED_URL:?发行构建需要 HTTPS appcast 地址 INKLEAF_FEED_URL}"
    : "${INKLEAF_UPDATE_PUBLIC_KEY:?发行构建需要 Ed25519 公钥 INKLEAF_UPDATE_PUBLIC_KEY}"
    python3 - "$INKLEAF_FEED_URL" "$INKLEAF_UPDATE_PUBLIC_KEY" "$app/Info.plist" <<'PY'
import base64, binascii, plistlib, sys
from urllib.parse import urlsplit
feed, key, path = sys.argv[1:]
url = urlsplit(feed)
if url.scheme != "https" or not url.hostname or url.username or url.password or url.fragment:
    sys.exit("发行更新源必须是有效的 HTTPS 地址")
try:
    public_key = base64.b64decode(key, validate=True)
except (binascii.Error, ValueError):
    public_key = b""
if len(public_key) != 32:
    sys.exit("更新公钥必须是 Base64 编码的 32 字节 Ed25519 公钥")
with open(path, "rb") as stream:
    info = plistlib.load(stream)
if not info["CFBundleVersion"].isascii() or not info["CFBundleVersion"].isdecimal() or int(info["CFBundleVersion"]) < 1:
    sys.exit("发行构建号必须是正整数")
info.update(SUFeedURL=feed, SUPublicEDKey=key, SUEnableAutomaticChecks=False, SUAllowsAutomaticUpdates=False)
with open(path, "wb") as stream:
    plistlib.dump(info, stream, sort_keys=False)
PY
    sparkle=$(./Dependencies/fetch-sparkle.sh)
    link_args=(-D INKLEAF_UPDATES -F "$sparkle" -framework Sparkle -Xlinker -rpath -Xlinker '@executable_path/../Frameworks' -Xlinker -x)
    mkdir -p "$app/Frameworks"
    ditto "$sparkle/Sparkle.framework" "$app/Frameworks/Sparkle.framework"
    cp "$sparkle/LICENSE" "$app/Resources/Sparkle-LICENSE"
fi
for arch in arm64 x86_64; do
    swiftc -swift-version 5 -O -target "$arch-apple-macos13.0" -module-cache-path "$stage/modules" \
        "${link_args[@]}" Sources/*.swift -o "$stage/InkLeaf-$arch"
done
lipo -create "$stage/InkLeaf-arm64" "$stage/InkLeaf-x86_64" -output "$app/MacOS/InkLeaf"
ditto Web "$app/Resources/Web"
ditto Resources "$app/Resources"

# The editor uses KaTeX, the light document theme, Chinese controls and GitHub highlighting.
# Keep every configured diagram engine, language grammar, KaTeX WOFF2 face and license.
for asset in Vendor/**/*(.); do
    case "$asset" in
        *LICENSE*|*/i18n/zh_CN.js|*/icons/ant.js|*/content-theme/light.css|*/styles/github.min.css) ;;
        */js/mathjax/*|*/js/i18n/*|*/js/icons/*|*/css/content-theme/*|*/highlight.js/styles/*) continue ;;
        */katex/fonts/*.woff|*/katex/fonts/*.ttf) continue ;;
    esac
    dest="$app/Resources/$asset"
    mkdir -p "${dest:h}"
    case "$asset" in
        *.js|*.css) compression_tool -encode -a lzfse -i "$asset" -o "$dest.lzfse" ;;
        *) cp "$asset" "$dest" ;;
    esac
done
identity=${INKLEAF_SIGN_IDENTITY:--}
sign_args=(--force --sign "$identity")
if [[ "$identity" != "-" ]]; then
    sign_args+=(--options runtime --timestamp)
    if [[ "$mode" == --release ]]; then
        contents="$app/Frameworks/Sparkle.framework/Versions/B"
        for nested in "$contents"/XPCServices/*.xpc "$contents/Autoupdate" "$contents/Updater.app" "$app/Frameworks/Sparkle.framework"; do
            codesign "${sign_args[@]}" --preserve-metadata=identifier,entitlements "$nested"
        done
    fi
fi
codesign "${sign_args[@]}" "$bundle"
codesign --verify --deep --strict "$bundle"

# Exchange complete bundles on the same volume. Failed builds leave the previous app usable.
swift -module-cache-path "$stage/modules" - "$bundle" "$output/轻页.app" <<'SWIFT'
import Darwin
let new = CommandLine.arguments[1], destination = CommandLine.arguments[2]
if renamex_np(new, destination, UInt32(RENAME_SWAP)) != 0 {
    guard errno == ENOENT && renamex_np(new, destination, UInt32(RENAME_EXCL)) == 0 else {
        perror("Installing built app")
        exit(1)
    }
}
SWIFT

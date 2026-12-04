#!/bin/zsh
set -eu
if (( $# != 2 )); then
    print -u2 '用法：Scripts/make-dmg.sh 路径/轻页.app 输出.dmg'
    exit 2
fi
bundle=${1:A}
image=${2:a}
[[ ${bundle:t} == 轻页.app && -f "$bundle/Contents/Info.plist" && ${image:e} == dmg ]] || {
    print -u2 '需要已构建的轻页.app 和以 .dmg 结尾的输出路径'; exit 2
}
[[ ! -e "$image" && ! -L "$image" && "$image" != "$bundle/"* ]] || {
    print -u2 '请选择应用包外尚未使用的输出路径'; exit 2
}

info="$bundle/Contents/Info.plist"
[[ "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$info")" == local.inkleaf.editor ]] || {
    print -u2 '应用标识不匹配'; exit 1
}
version=$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$info")
build=$(/usr/bin/plutil -extract CFBundleVersion raw -o - "$info")
executable=$(/usr/bin/plutil -extract CFBundleExecutable raw -o - "$info")
/usr/bin/codesign --verify --deep --strict "$bundle"
slices=$(/usr/bin/lipo -archs "$bundle/Contents/MacOS/$executable")
[[ " $slices " == *" arm64 "* && " $slices " == *" x86_64 "* ]] || {
    print -u2 '需要同时支持 Apple 芯片与 Intel 的通用程序'; exit 1
}

mkdir -p "${image:h}"
stage=$(mktemp -d "${TMPDIR:-/tmp}/inkleaf-dmg.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
contents="$stage/contents"
mkdir "$contents"
/usr/bin/ditto "$bundle" "$contents/轻页.app"
ln -s /Applications "$contents/Applications"
cat > "$contents/安装说明.txt" <<TXT
轻页 $version（构建 $build）

将「轻页」拖到本窗口的 Applications 文件夹。
复制完成后，推出磁盘映像，从「应用程序」中打开轻页。
TXT
/usr/bin/hdiutil create -quiet -fs HFS+ -format UDZO -imagekey zlib-level=9 \
    -volname "轻页 $version" -srcfolder "$contents" "$stage/InkLeaf.dmg"
/usr/bin/hdiutil verify -quiet "$stage/InkLeaf.dmg"
# A hard link publishes only a complete image and never overwrites an existing release.
publish=$(mktemp -d "${image:h}/.inkleaf-publish.XXXXXXXX")
trap 'rm -rf -- "$stage" "$publish"' EXIT
cp "$stage/InkLeaf.dmg" "$publish/InkLeaf.dmg"
ln "$publish/InkLeaf.dmg" "$image"
print -r -- "$image"
/usr/bin/shasum -a 256 "$image"

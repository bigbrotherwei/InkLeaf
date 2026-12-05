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
title=$(python3 "${0:A:h}/release_version.py" title "$version" "$build")
cat > "$contents/安装说明.txt" <<TXT
$title

安装与首次打开

1. 将本窗口里的「轻页」拖到旁边的 Applications（应用程序）文件夹。
2. 等待复制完成，推出磁盘映像。在访达的「应用程序」中双击「轻页」。

后续更新

从「应用程序」打开轻页，点「轻页 → 检查更新」。点「安装更新」，下载完成后再点「安装并重启应用」，轻页会在原位置更新。

如果提示「Apple 无法验证是否包含恶意软件」

确认此安装包来自轻页官网或项目的 GitHub 发布页，并且文件保持完整，再按以下步骤操作。

1. 在刚才的提示中点「完成」。
2. 打开苹果菜单  →「系统设置」→「隐私与安全性」，向下找到关于「轻页」的提示，点「仍要打开」。
3. 按系统提示确认身份，然后点「打开」。这项许可只适用于轻页，以后可以照常双击启动。

如果系统明确提示「将损坏你的电脑」或「包含恶意软件」，请停止打开并将该副本移到废纸篓。

轻页官网
https://bigbrotherwei.github.io/InkLeaf/
官方发布页
https://github.com/bigbrotherwei/InkLeaf/releases
Apple 图文说明
https://support.apple.com/zh-cn/102445
TXT
/usr/bin/hdiutil create -quiet -fs HFS+ -format UDRO \
    -volname "轻页 $version" -srcfolder "$contents" "$stage/volume.dmg"
/usr/bin/hdiutil convert -quiet "$stage/volume.dmg" -format ULMO -o "$stage/InkLeaf.dmg"
/usr/bin/hdiutil verify -quiet "$stage/InkLeaf.dmg"
# A hard link publishes only a complete image and never overwrites an existing release.
publish=$(mktemp -d "${image:h}/.inkleaf-publish.XXXXXXXX")
trap 'rm -rf -- "$stage" "$publish"' EXIT
cp "$stage/InkLeaf.dmg" "$publish/InkLeaf.dmg"
ln "$publish/InkLeaf.dmg" "$image"
print -r -- "$image"
/usr/bin/shasum -a 256 "$image"

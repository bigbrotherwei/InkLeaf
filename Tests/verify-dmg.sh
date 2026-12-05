#!/bin/zsh
set -eu
if (( $# != 3 )); then
    print -u2 '用法：Tests/verify-dmg.sh 文件.dmg 版本号 构建号'; exit 2
fi
image=${1:A}
root=${0:A:h:h}
work=$(mktemp -d "${TMPDIR:-/tmp}/inkleaf-dmg-check.XXXXXXXX")
mount="$work/mount"
mounted=0
cleanup() {
    if (( mounted )); then
        /usr/bin/hdiutil detach -quiet "$mount" || { print -u2 "请卸载测试卷：$mount"; return 1; }
    fi
    rm -rf -- "$work"
}
trap cleanup EXIT
mkdir "$mount" "$work/copy" "$work/sample"
cp "$image" "$work/image.dmg"
cmp -s "$image" "$work/image.dmg"
/usr/bin/hdiutil verify -quiet "$work/image.dmg"
/usr/bin/hdiutil attach -readonly -nobrowse -noautoopen -quiet -mountpoint "$mount" "$work/image.dmg"
mounted=1
[[ -L "$mount/Applications" && "$(readlink "$mount/Applications")" == /Applications ]] || {
    print -u2 '安装镜像缺少 Applications 拖动入口'; exit 1
}
guide="$mount/安装说明.txt"
[[ -f "$guide" ]] || { print -u2 '镜像缺少安装说明'; exit 1; }
title=$(python3 "$root/Scripts/release_version.py" title "$2" "$3")
[[ "$(head -n 1 "$guide")" == "$title" ]] || { print -u2 "镜像安装说明版本标题不匹配"; exit 1; }
for expected in '隐私与安全性' '仍要打开' '将损坏你的电脑' 'https://github.com/bigbrotherwei/InkLeaf/releases'; do
    /usr/bin/grep -Fq -- "$expected" "$guide" || { print -u2 "安装说明缺少：$expected"; exit 1; }
done
bundle="$work/copy/轻页.app"
/usr/bin/ditto "$mount/轻页.app" "$bundle"
/usr/bin/hdiutil detach -quiet "$mount"
mounted=0
info="$bundle/Contents/Info.plist"
[[ "$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$info")" == "$2" &&
   "$(/usr/bin/plutil -extract CFBundleVersion raw -o - "$info")" == "$3" &&
   "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$info")" == local.inkleaf.editor ]] || {
    print -u2 '复制出的程序标识或版本不符'; exit 1
}
/usr/bin/codesign --verify --deep --strict "$bundle"
slices=$(/usr/bin/lipo -archs "$bundle/Contents/MacOS/InkLeaf")
[[ " $slices " == *" arm64 "* && " $slices " == *" x86_64 "* ]] || { print -u2 '架构不完整'; exit 1; }
/usr/bin/swiftc -parse-as-library -swift-version 5 -module-cache-path "$work/modules" \
    "$root/Tests/dmg-open.swift" -o "$work/open-test"
"$work/open-test" "$bundle" "$work/sample"
print "PASS · 只读挂载、Applications 入口、复制后签名、通用架构和版本 $2 ($3)"

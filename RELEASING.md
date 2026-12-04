# 发布轻页

本仓库的官网使用 GitHub Pages，安装包使用 GitHub Releases。供手动安装的 DMG 可以单独发布。进入 Sparkle 更新通道的版本按下文制作并发布更新清单。

## 源码与官网

仓库根目录为 `InkLeaf/`。在 GitHub 的 Settings → Pages 中选择 Deploy from a branch，分支选 `main`，目录选 `/docs`。官网通过 `https://bigbrotherwei.github.io/InkLeaf/` 访问。在其他账户部署时，将下文的仓库名和更新地址改成自己的地址。

## 首次配置发行密钥

1. 在发行 Mac 安装包含私钥的 Developer ID Application 证书，使用 `security find-identity -v -p codesigning` 核对身份。
2. 使用 `xcrun notarytool store-credentials` 为公证服务保存一个钥匙串配置，下面使用名称 `InkLeaf-notary`。
3. 运行以下命令，为轻页创建专用的 Sparkle 更新签名密钥。私钥保存在本机钥匙串。后续版本沿用这把密钥。

```zsh
sdk_dir=$(./Dependencies/fetch-sparkle.sh)
"$sdk_dir/bin/generate_keys" --account InkLeaf
```

## 构建、公证与打包

以下以 `1.0.1`、构建号 `22` 为例。每次发行应选择大于线上已有版本的构建号，并在构建发行包前提交该版本的源码。

```zsh
export INKLEAF_VERSION=1.0.1 INKLEAF_BUILD_NUMBER=22
export INKLEAF_FEED_URL='https://bigbrotherwei.github.io/InkLeaf/appcast.xml'
export INKLEAF_OUTPUT_DIR="$PWD/.build/distribution"
export INKLEAF_SIGN_IDENTITY='Developer ID Application: 此处填写签名身份全名'
sdk_dir=$(./Dependencies/fetch-sparkle.sh)
export INKLEAF_UPDATE_PUBLIC_KEY=$("$sdk_dir/bin/generate_keys" --account InkLeaf -p)
./build.sh --release

bundle="$INKLEAF_OUTPUT_DIR/轻页.app"
ditto -c -k --sequesterRsrc --keepParent "$bundle" .build/notarization.zip
xcrun notarytool submit .build/notarization.zip --keychain-profile InkLeaf-notary --wait
```

确认公证结果为 `Accepted` 后，装订票据并生成供用户下载的归档。

```zsh
xcrun stapler staple "$bundle"
python3 Scripts/prepare-release.py --app "$bundle" --repository bigbrotherwei/InkLeaf --account InkLeaf --first-release
```

第二次及以后发布时，将 `--first-release` 换为 `--previous-appcast docs/appcast.xml`。脚本验证正式签名、公证票据、应用内更新源、构建号与更新包签名，并将文件写到 `.build/releases/v版本-构建号/`。

## 上传顺序

1. 为已验证的源码提交建立形如 `v1.0.1-22` 的 Git 标签，推送标签并创建 GitHub Release。将刚生成的两个 ZIP 和 `appcast.xml` 作为附件上传。清单使用带版本和构建号的永久 ZIP 地址，另一个 `InkLeaf-macOS.zip` 提供固定文件名。
2. 公开 Release 后，先检查清单中列出的 ZIP 可以下载，再把同一份 `appcast.xml` 复制到 `docs/appcast.xml` 并提交至 Pages 的发布分支。
3. 在官网测试下载按钮。打开此前安装的、带有 Sparkle 的旧版本，通过轻页菜单检查更新，并验证新构建号。

## 手动安装用的 DMG

从已编译的应用生成只读磁盘映像。以下以 1.0、构建号 23 为例，版本号应与应用的 `Info.plist` 一致。

```zsh
mkdir -p .build/release-assets
bundle="$PWD/轻页.app"
dmg=.build/release-assets/InkLeaf-1.0-23.dmg
./Scripts/make-dmg.sh "$bundle" "$dmg"
./Tests/verify-dmg.sh "$dmg" 1.0 23
shasum -a 256 "$dmg"
```

核对应用和校验和后，把 DMG 作为同一源码版本的 Release 附件上传。先通过公开附件地址下载并确认校验和，再更新官网的下载链接。打开 DMG 后，将“轻页”拖到“应用程序”即可安装。发布手动下载的预览版本时，正式更新清单继续指向已进入更新通道的版本。

首次从官网手动安装带更新器的版本后，后续可以在应用内升级。需要在发行前演练时，运行 `python3 Tests/release-update.py`。它使用临时签名与隔离的应用副本。

有关接入、签名与发布清单的细节见 [Sparkle 官方文档](https://sparkle-project.org/documentation/publishing/) 和 [Apple Developer ID 文档](https://developer.apple.com/developer-id/)。

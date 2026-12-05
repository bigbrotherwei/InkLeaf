# 发布轻页

本仓库的官网使用 GitHub Pages。每次桌面发布在同一个 GitHub Release 中提供 macOS 通用 DMG、Windows x64 便携 ZIP 和适用于 Ubuntu 20.04、22.04 和 24.04（amd64）的 DEB 包。

## 发布三个平台的测试版

1. 更新 `Info.plist` 中的 `CFBundleShortVersionString` 和 `CFBundleVersion`。保留版本号时也要递增构建号。提交改动并推送到默认分支。
2. 打开 GitHub Actions 的 **Build desktop releases**，点 **Run workflow**。保留默认选项可演练三个平台，勾选发布选项会在构建和测试成功后公开测试版。也可以推送形如 `v1.0-29` 的标签触发同一流程。标签内版本号和构建号必须与该次提交一致。
3. 在 Release 确认 `InkLeaf-1.0-29.dmg`、`InkLeaf-1.0-29-windows-x64.zip` 和 `InkLeaf-1.0-29-linux-amd64.deb` 可以下载，再检查官网的三个下载入口。Windows 用户解压整个 ZIP 后运行 `InkLeaf.exe`，macOS 用户打开 DMG 里的「安装说明.txt」。

macOS 构建包含 Apple 芯片和 Intel 两套可执行代码。工作流挂载 DMG，复制并启动 App，确认能显示含相对路径图片的文档。Windows 构建在 Windows runner 上解压交付的 ZIP，以桌面 EXE 打开 Markdown，实际输入文字并用 Ctrl+S 保存，再退出重开。Linux 构建生成一份 DEB，在 Ubuntu 20.04、22.04 和 24.04 分别安装同一文件及其依赖，20.04 使用 Canonical 的 x86_64 虚拟机和 5.4 内核。三个环境都在虚拟显示器中启动桌面程序，验证流程图节点与连线、表格操作、代码复制、设置和保存重开。三个平台均通过后才进入发布任务。三份附件会先进入草稿，待 GitHub 返回的 SHA-256 与测试包逐一匹配，再公开此 Release。工作流不会覆盖已经公开的文件；上传意外中断时可在同次运行中重试失败的任务。

本流程沿用轻页 Mac 测试包的本地签名，Sparkle 的发行公钥随程序分发。测试包使用的手动下载安装流程与后面的正式更新通道独立。

## 源码与官网

仓库根目录为 `InkLeaf/`。在 GitHub 的 Settings → Pages 中选择 Deploy from a branch，分支选 `main`，目录选 `/docs`。官网通过 `https://bigbrotherwei.github.io/InkLeaf/` 访问。在其他账户部署时，将下文的仓库名和更新地址改成自己的地址。

## 为正式 macOS 更新配置发行密钥

1. 在发行 Mac 安装包含私钥的 Developer ID Application 证书，使用 `security find-identity -v -p codesigning` 核对身份。
2. 使用 `xcrun notarytool store-credentials` 为公证服务保存一个钥匙串配置，下面使用名称 `InkLeaf-notary`。
3. 运行以下命令，为轻页创建专用的 Sparkle 更新签名密钥。私钥保存在本机钥匙串。后续版本沿用这把密钥。

```zsh
sdk_dir=$(./Dependencies/fetch-sparkle.sh)
"$sdk_dir/bin/generate_keys" --account InkLeaf
```

## 制作 macOS 正式更新包

以下以 `1.0.1`、构建号 `25` 为例。每次发行应选择大于线上已有版本的构建号，并在构建发行包前提交该版本的源码。

```zsh
export INKLEAF_VERSION=1.0.1 INKLEAF_BUILD_NUMBER=25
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

1. 等该版本的桌面 Release 发布后，再将同一提交生成的两个 Mac 更新 ZIP 和 `appcast.xml` 附加到这一版。清单使用带版本和构建号的永久 ZIP 地址，另一个 `InkLeaf-macOS.zip` 提供固定文件名。Windows 便携 ZIP 保留独立的文件名。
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

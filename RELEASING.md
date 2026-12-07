# 发布轻页

本仓库的官网使用 GitHub Pages。每次桌面发布在同一个 GitHub Release 中提供 macOS 通用 DMG、Windows x64 便携 ZIP 和适用于 Ubuntu 20.04、22.04 和 24.04（amd64）的 DEB 包。

新增功能优先让 macOS、Windows 和 Linux 支持相同的操作和结果。如果平台限制会影响其中一端，在确定实现方式前与项目负责人沟通。

## 发布三个平台的测试版

1. 在 `Info.plist` 中设置公开版本号 `CFBundleShortVersionString` 和内部构建号 `CFBundleVersion`。例如，`1.0.33` 对应构建 `34`。下一版同时递增公开版本和内部构建号，Sparkle 依靠后者判断能否升级。
2. 在与发布标签同名的说明文件中写更新要点，例如 `ReleaseNotes/v1.0.33.md`。按 `## 功能更新` 和 `## 问题修复` 分组，每条用 `- ` 开头，只写有内容的分组。Mac 更新窗口和 GitHub 发布页共用这份说明。
3. 提交本次发行的源码，打开 GitHub Actions 的 **Build desktop releases**，点 **Run workflow**。默认选项可演练三个平台，勾选发布选项会在构建和测试成功后公开测试版。也可以推送与公开版本一致的标签，例如 `v1.0.33`。
4. 在 Release 确认 `InkLeaf-1.0.33.dmg`、`InkLeaf-1.0.33-windows-x64.zip` 和 `InkLeaf-1.0.33-linux-amd64.deb` 均可公开下载，再提交官网和 README 中的新下载链接。Windows 用户解压整个 ZIP 后运行 `InkLeaf.exe`，macOS 用户打开 DMG 里的「安装说明.txt」。

公开下载从 `v1.0.33` 开始。早期使用连字符的标签和安装包已下架，发行说明仍保存在源码历史中。官网比较新旧标签，等同一版的三端安装包齐全再切换下载入口。GitHub API 暂时不可用时，首页仍提供 HTML 中已验证的三个下载地址。

macOS 构建包含 Apple 芯片和 Intel 两套可执行代码。工作流挂载 DMG，复制并启动 App，确认能显示含相对路径图片的文档。Windows 构建在 Windows runner 上解压交付的 ZIP，以桌面 EXE 打开 Markdown，实际输入文字并用 Ctrl+S 保存，再退出重开。Linux 构建生成一份 DEB，在 Ubuntu 20.04、22.04 和 24.04 分别安装同一文件及其依赖，20.04 使用 Canonical 的 x86_64 虚拟机和 5.4 内核。三个环境都在虚拟显示器中启动桌面程序，验证流程图节点与连线、表格操作、代码复制、设置和保存重开。三个平台均通过后才进入发布任务。三份附件会先进入草稿，待 GitHub 返回的 SHA-256 与测试包逐一匹配，再公开此 Release。工作流不会覆盖已经公开的文件；上传意外中断时可在同次运行中重试失败的任务。

### 发布 Mac 应用内更新

首次安装和应用内更新使用同一份 DMG。Sparkle 用旧版轻页内置的公钥校验更新签名，随后下载的应用会替换原有副本。发行用公钥在 `Dependencies/sparkle-public-key.txt`。

使用发布 Mac 的钥匙串账号 `InkLeaf` 时，在与待发布版本号一致的工作区执行以下命令。签名前，将下载文件的 SHA-256 与本次通过测试的构建产物核对。签名脚本会先用内置公钥验签，发布脚本会核对公开附件的大小和 SHA-256，再检查线上更新源。

```sh
export GITHUB_REPOSITORY=bigbrotherwei/InkLeaf TAG=v1.0.33
mkdir -p ".build/published/$TAG"
gh release download "$TAG" --repo "$GITHUB_REPOSITORY" --pattern '*.dmg' --dir ".build/published/$TAG"
export SIGNATURE_FILE="$PWD/.build/published/$TAG/update-signature.json"
python3 Scripts/sign-mac-update.py --dmg ".build/published/$TAG/InkLeaf-1.0.33.dmg" --output "$SIGNATURE_FILE"
bash Scripts/publish-appcast.sh
```

若发布者已在仓库配置对应的 Actions secret `INKLEAF_SPARKLE_PRIVATE_KEY`，发布工作流会在 macOS runner 上签署通过测试的 DMG。三端安装包公开后，`appcast` 任务使用公开签名发布更新源；部署失败可以重试该任务。采用本机钥匙串发布时，工作流先发布三端安装包，更新源在上述本地签名步骤完成后生效。

## 源码与官网

仓库根目录为 `InkLeaf/`。在 GitHub 的 Settings → Pages 中选择 Deploy from a branch，分支选 `main`，目录选 `/docs`。官网通过 `https://bigbrotherwei.github.io/InkLeaf/` 访问。在其他账户部署时，将下文的仓库名和更新地址改成自己的地址。

## 为正式 macOS 更新配置发行密钥

1. 在发行 Mac 安装包含私钥的 Developer ID Application 证书，使用 `security find-identity -v -p codesigning` 核对身份。
2. 使用 `xcrun notarytool store-credentials` 为公证服务保存一个钥匙串配置，下面使用名称 `InkLeaf-notary`。
3. 沿用已发布版本的 Sparkle 密钥。用下面的命令读取公钥，并和 `Dependencies/sparkle-public-key.txt` 核对。

```zsh
sdk_dir=$(./Dependencies/fetch-sparkle.sh)
"$sdk_dir/bin/generate_keys" --account InkLeaf -p
```

## 制作 macOS 正式更新包

以下以 `1.0.33`、构建号 `34` 为例。每次发行应选择大于线上已有版本的构建号，并在构建发行包前提交该版本的源码。

```zsh
export INKLEAF_VERSION=1.0.33 INKLEAF_BUILD_NUMBER=34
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
python3 Scripts/prepare-release.py --app "$bundle" --repository bigbrotherwei/InkLeaf --account InkLeaf --previous-appcast docs/appcast.xml
```

先同步 Pages 分支上的最新清单。当前构建已发布手动下载提示时，签名包会将它升级为可安装条目。已有签名包的构建号必须递增。脚本验证正式签名、公证票据、应用内更新源与归档签名，并将合并后的清单和更新包写到 `.build/releases/v版本/`。

## 上传顺序

1. 等该版本的桌面 Release 发布后，再将同一提交生成的两个 Mac 更新 ZIP 和 `appcast.xml` 附加到这一版。清单使用带公开版本号的永久 ZIP 地址，另一个 `InkLeaf-macOS.zip` 提供固定文件名。Windows 便携 ZIP 保留独立的文件名。
2. 公开 Release 后，先检查清单中列出的 ZIP 可以下载，确认 Pages 上的清单与生成时的底稿一致，再将生成的清单提交到发布分支的 `docs/appcast.xml`。如果清单已更改，请先用最新底稿重新生成。
3. 在官网测试下载按钮。打开此前安装的、带有 Sparkle 的旧版本，通过轻页菜单检查更新，并验证新构建号。

## 手动安装用的 DMG

从已编译的应用生成只读磁盘映像。以下以 1.0.33、构建号 34 为例，版本号应与应用的 `Info.plist` 一致。

```zsh
mkdir -p .build/release-assets
bundle="$PWD/轻页.app"
dmg=.build/release-assets/InkLeaf-1.0.33.dmg
./Scripts/make-dmg.sh "$bundle" "$dmg"
./Tests/verify-dmg.sh "$dmg" 1.0.33 34
shasum -a 256 "$dmg"
```

核对应用和校验和后，把 DMG 作为同一源码版本的 Release 附件上传。先通过公开附件地址下载并确认校验和，再更新官网的下载链接。打开 DMG 后，将“轻页”拖到“应用程序”即可安装。工作流也会把此 DMG 的固定下载地址发布给已安装轻页的 Mac 用户。

首次从官网手动安装带更新器的版本后，后续可以在应用内升级。需要在发行前演练时，运行 `python3 Tests/release-update.py`。它使用临时签名与隔离的应用副本。

有关接入、签名与发布清单的细节见 [Sparkle 官方文档](https://sparkle-project.org/documentation/publishing/) 和 [Apple Developer ID 文档](https://developer.apple.com/developer-id/)。

## Windows 与 Ubuntu 的应用内更新

自 1.1.3 起，客户端从官方 GitHub Releases 查询同平台的新版本（包括仓库的公开测试版），读取分组说明并核对安装包大小与 SHA-256。Windows 发布完整的 x64 ZIP，Ubuntu 发布 amd64 DEB。发布目录保留对应源码标签、完整许可证和原作者署名。Windows 和 Ubuntu 的 1.1.2 及更早版本需要手动完成首次升级。

# 发布轻页

本仓库的官网使用 GitHub Pages。每次桌面发布在同一个 GitHub Release 中提供 macOS 通用 DMG、Windows x64 便携 ZIP 和适用于 Ubuntu 20.04、22.04 和 24.04（amd64）的 DEB 包。

新增功能优先让 macOS、Windows 和 Linux 支持相同的操作和结果。如果平台限制会影响其中一端，在确定实现方式前与项目负责人沟通。

## 用 GitHub Actions 发布

在 `Info.plist` 里递增公开版本和内部构建号，在 `ReleaseNotes/v版本.md` 填写「功能更新」或「问题修复」，然后将发布提交合入 `main`。例如 `1.1.7` 对应构建号 `41` 和 `ReleaseNotes/v1.1.7.md`。三端安装包、GitHub Release 和 Mac 更新窗口沿用同一个版本号和这份更新说明。

打开 **Actions → Build desktop releases → Run workflow**，选 `main`、验证范围，勾选发布。发布正式版时再勾选「发布为正式版并设为 Latest」，或在命令行加上 `-f stable=true`。使用 GitHub CLI 可执行同样的操作。以 Ubuntu 20.04 滚轮修复为例：

```sh
gh workflow run desktop-release.yml --ref main -f validation=wheel -f publish=true
gh run list --workflow desktop-release.yml --branch main --limit 3
```

| 验证范围 | 用途 |
| --- | --- |
| `editor` | 用打包后的 Windows 和 Ubuntu 应用验证刷新、全选后点大纲、复制图片、双击预览和图片设置。独立分支预检跳过 Mac 构建，正式发布时一并构建和校验 Mac 安装包。 |
| `wheel` | 验证三个可交付安装包。Ubuntu 20.04 在 5.4 内核中安装待发布 DEB，用相同文档和滚轮输入对照 1.1.6，检查正文、边距和表格位移。 |
| `update-restore` | 验证三端更新后恢复文档窗口，以及图文混排文档全选复制后单击继续编辑。在 Ubuntu 20.04 的正式 DEB 上同时覆盖代码块字号与滚动。 |
| `export-preflight` | 开发时通过 `preflight_os` 选择 Windows、Ubuntu 或两者，验证原生保存对话框和 PDF 打印。仅运行预检。 |
| `tables-export` | 在 Windows 和三个 Ubuntu 版本上验证文件名悬停、表格冻结、跨目录图片及保存和打印。独立分支预检时跳过 Mac 构建，正式发布时校验三端安装包。 |
| `export` | 在 Windows 和三个 Ubuntu 版本上验证同名换图、预览布局、跨目录图片、保存窗口和 PDF 打印。独立分支预检跳过 Mac 构建，正式发布时校验三端安装包。 |
| `desktop` | 完整桌面冒烟测试。手动运行时可选，直接推送匹配 `Info.plist` 的版本标签时也走此范围。 |

如果 GitHub 的 Apple 芯片构建机长时间排队或未能接单，手动运行时可加 `-f mac_runner=macos-15-intel`。两种主机都会构建并核验同时支持 Intel 和 Apple 芯片的通用安装包。

日常修改滚轮相关代码时，**Ubuntu 20.04 wheel distance** 会对相关的 PR 和合入 `main` 的改动执行源代码对照。也可以单独运行 `gh workflow run ubuntu-wheel.yml --ref main`。只想演练打包时，在桌面工作流里保留 `publish=false`。

### 下载、官网与应用内更新

- **下载包**。工作流把 macOS 通用 DMG、Windows x64 ZIP 和一个适用于 Ubuntu 20.04、22.04、24.04 的 amd64 DEB 上传到同一份草稿 Release。三个附件在 GitHub 上的 SHA-256 与通过验证的产物逐一匹配后，工作流公开该版本。默认发布为 Pre-release，手动勾选正式版时会标为 Latest。
- **官网和 README**。`downloads` 任务在安装包公开后核验附件并更新下载链接，随后确认 GitHub Pages 已提供新版页面。Pages 设置为 **Deploy from a branch → main → /docs**。[轻页官网](https://bigbrotherwei.github.io/InkLeaf/)
- **Windows 和 Ubuntu 应用内更新**。1.1.3 起可从该 GitHub Release 找到新版本。客户端显示本次更新说明，下载并核验本平台安装包的大小与 SHA-256。1.1.2 及更早版本需要手动完成首次升级。
- **Mac 应用内更新**。当仓库配置了 `INKLEAF_SPARKLE_PRIVATE_KEY` 这个 Actions secret，macOS runner 会签署通过验证的 DMG，`appcast` 任务负责生成并发布更新源。如果发行密钥保存在发布 Mac 的钥匙串，用下一节的一条命令收尾。

### 发布 Mac 上的钥匙串签名

在对应发行版本的代码目录中运行。发布 Mac 需要登录 GitHub CLI，并能使用钥匙串中的 Sparkle 账号 `InkLeaf`。

```sh
bash Scripts/finish-mac-update.sh v1.1.7
```

脚本从 Release 下载 DMG，先与 GitHub 记录的大小和 SHA-256 核对，再调用 Sparkle 的 `sign_update`。如遇系统钥匙串提示，发行者在本机点「允许」。脚本以应用内置公钥验证签名，并等待网站上的 `appcast.xml` 提供这份已签名的 DMG。用户的 Mac 使用内置公钥验证更新，整个过程不需要发行者的密码。

签名回执保存在 `.build/published/v版本/update-signature.json`。如 Pages 部署或网络暂时失败，重新执行同一条命令就会复用回执并再次验签。

### 查看进度和恢复失败任务

在 Actions 运行页查看各平台的状态、产物和日志。命令行可使用 `gh run watch 运行编号 --exit-status`。失败时先检查对应任务的日志，然后选择 **Re-run failed jobs**，或执行 `gh run rerun 运行编号 --failed`。在同一次运行重试可以继续使用已通过的构建产物。

若 Release 已经公开，只需补同步下载入口，可执行以下命令。它会校验公开附件并等待线上页面生效。

```sh
GITHUB_REPOSITORY=bigbrotherwei/InkLeaf TAG=v1.1.7 bash Scripts/publish-downloads.sh
```

公开的旧版本可从 [GitHub Releases](https://github.com/bigbrotherwei/InkLeaf/releases) 下载。

## 可选的 macOS Developer ID 签名与公证

1. 在发行 Mac 安装包含私钥的 Developer ID Application 证书，使用 `security find-identity -v -p codesigning` 核对身份。
2. 使用 `xcrun notarytool store-credentials` 为公证服务保存一个钥匙串配置，下面使用名称 `InkLeaf-notary`。
3. 沿用已发布版本的 Sparkle 密钥。用下面的命令读取公钥，并和 `Dependencies/sparkle-public-key.txt` 核对。

```zsh
sdk_dir=$(./Dependencies/fetch-sparkle.sh)
"$sdk_dir/bin/generate_keys" --account InkLeaf -p
```

### 制作公证更新包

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

### 上传公证 ZIP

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

核对应用和校验和后，把 DMG 作为同一源码版本的 Release 附件上传。官网同步任务在附件公开后校验下载并更新链接。打开 DMG 后，将“轻页”拖到“应用程序”即可安装。工作流也会把此 DMG 的固定下载地址发布给已安装轻页的 Mac 用户。

首次从官网手动安装带更新器的版本后，后续可以在应用内升级。需要在发行前演练时，运行 `python3 Tests/release-update.py`。它使用临时签名与隔离的应用副本。

有关接入、签名与发布清单的细节见 [Sparkle 官方文档](https://sparkle-project.org/documentation/publishing/) 和 [Apple Developer ID 文档](https://developer.apple.com/developer-id/)。

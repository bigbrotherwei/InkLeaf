<p align="center"><img src="docs/assets/lightpage.png" width="76" height="76" alt="轻页图标"></p>

<h1 align="center">轻页 · InkLeaf</h1>
<p align="center">直接在正文里写 Markdown。改一格表格、贴一张照片，或把几行 Mermaid 画成流程图。</p>

<p align="center">
  <a href="https://bigbrotherwei.github.io/InkLeaf/">官网与最新版下载</a> ·
  <a href="#下载与安装">下载与安装</a> ·
  <a href="https://github.com/bigbrotherwei/InkLeaf/releases">历史版本</a>
</p>

[![轻页 Mac 实机界面，品牌与三个文档标签齐平，左侧是大纲，正文中有踏勘表格、引用和待办](docs/assets/editor.webp)](https://bigbrotherwei.github.io/InkLeaf/#features)

## 下载与安装

| 平台 | 下载 1.0.34 | 第一次打开 |
| --- | --- | --- |
| macOS 13 及以上，Apple 芯片和 Intel 通用 | [下载 Mac 版 DMG](https://github.com/bigbrotherwei/InkLeaf/releases/download/v1.0.34/InkLeaf-1.0.34.dmg) | 打开 DMG，把「轻页」拖入「应用程序」，再从访达启动。 |
| Windows 10 / 11，x64 | [下载 Windows 版 ZIP](https://github.com/bigbrotherwei/InkLeaf/releases/download/v1.0.34/InkLeaf-1.0.34-windows-x64.zip) | 先解压整个文件夹，再双击里面的 `InkLeaf.exe`。 |
| Linux，Ubuntu 20.04 / 22.04 / 24.04（x86_64） | [下载 Linux 版 DEB](https://github.com/bigbrotherwei/InkLeaf/releases/download/v1.0.34/InkLeaf-1.0.34-linux-amd64.deb) | 在下载目录运行 `sudo apt install ./InkLeaf-1.0.34-linux-amd64.deb`，然后在应用菜单搜索「轻页」。 |

Mac 后续更新可在「应用程序」里的轻页中完成。从「轻页 → 检查更新」进入更新窗口，点「安装更新」。下载完成后点「安装并重启应用」。新版会替换原位置的轻页。首次安装后，可以从访达推出名为「轻页 1.0.34」的安装盘。

Windows 版每份文档使用独立窗口，运行时使用 .NET Framework 4.8 和 Microsoft Edge WebView2。如果应用提示缺少组件，可以从 Microsoft 安装。[Windows 使用说明](Windows/使用说明.txt) · [.NET Framework 4.8](https://dotnet.microsoft.com/download/dotnet-framework/net48) · [WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)

Linux 版使用系统的 GTK 3 和 WebKitGTK。当前安装包已在 Ubuntu 20.04、22.04 和 24.04 的 x86_64 桌面验证，安装时 apt 会一并处理桌面组件依赖。Ubuntu 20.04 可先运行 `sudo apt update`，从官方更新源取得对应版本的 WebKitGTK。

<details>
<summary>Mac 第一次提示「Apple 无法验证是否包含恶意软件」，如何打开？</summary>

确认安装包来自轻页官网或本仓库的 Releases，且文件完整。先尝试从「应用程序」打开轻页，在提示里点「完成」。再到 **系统设置 → 隐私与安全性**，找到「轻页」，点 **仍要打开**，按提示确认。这项许可只适用于轻页。安装包内的《安装说明.txt》也有完整步骤。[Apple 图文说明](https://support.apple.com/zh-cn/102445)

</details>

## 用一份笔记试试

打开一份 `.md`，或新建空白文档。选中一段文字，在左上角把「正文」改为「标题 1」，左侧大纲就会出现这一节。保存时，Mac 按 <kbd>⌘</kbd> + <kbd>S</kbd>，Windows 和 Linux 按 <kbd>Ctrl</kbd> + <kbd>S</kbd>。

点窗口左下角的齿轮即可打开设置。收起大纲后，齿轮依然可用。

### 用表格排本周的工作

从 Excel 或 Numbers 复制几行任务，点轻页表格的起始格粘贴。按住鼠标从「负责人」栏拖到「截止日」栏，松开鼠标，在指针旁的格式面板里选一个底色，就能把即将到期的项目一起标出来。把表格右边线拖到窗口边缘，按住即可继续加宽。单元格内也可以直接选中文字、加粗或换色。[观看表格演示](https://bigbrotherwei.github.io/InkLeaf/#table-heading)

### 边改步骤，边看流程图

在空白段落输入 `/流程图` 并按回车。点图表左上角、类型名称旁的「编辑代码」，例如把「检查」改成「评审」，预览中的节点会同步变化。宽窗口里，源码和图左右排列。[观看流程图演示](https://bigbrotherwei.github.io/InkLeaf/#flow-heading)

[![轻页中的 Mermaid 发布流程，编辑器和实时预览并排显示](docs/assets/demos/diagram.webp?v=26)](https://bigbrotherwei.github.io/InkLeaf/#flow-heading)

### 查一段代码，给笔记配图

- **查找** · 在长文档里搜索「缓存策略」，按回车逐处查看，再按 <kbd>Esc</kbd> 回到原阅读位置。[观看查找演示](https://bigbrotherwei.github.io/InkLeaf/#search-heading)
- **写代码** · 插入代码块，把左上角语言设为 C++。点「复制」可将整段代码带回 IDE，保留缩进和换行。[观看代码演示](https://bigbrotherwei.github.io/InkLeaf/#code-heading)
- **图文笔记** · 把现场照片拖入正文，拖动右下角调整大小；输入 `/链接` 补上资料的名称和网址。[观看图文演示](https://bigbrotherwei.github.io/InkLeaf/#notes-heading)

更多操作，包括表格换列、章节折叠、文字颜色和查找替换，见 [macOS 使用手册](Documentation/mac-guide.md)。

## 本地构建

**macOS** · 安装 Xcode Command Line Tools，在仓库根目录运行以下命令。

```sh
./build.sh
./Tests/verify.sh
```

构建产物为仓库根目录的 `轻页.app`。Mac 发行版使用系统 WebKit，可在轻页菜单或「设置 → 软件更新」中检查新版，并从更新提示下载当前测试版。

**Windows** · 安装 .NET SDK 和 PowerShell 7 后，在仓库根目录运行以下命令。便携版 ZIP 会生成在 `dist` 目录。Windows 用户可从官网或历史版本页下载新版 ZIP。

```powershell
pwsh ./Windows/build.ps1 -Version 1.0.34 -Build 35 -OutputDir dist
```

**Linux** · 在 Ubuntu 20.04 / 22.04 / 24.04（x86_64）仓库根目录运行以下命令构建并安装，之后可以用 `inkleaf 笔记.md` 打开文件。

```sh
python3 Linux/build.py --version 1.0.34 --build 35 --output dist
sudo apt install ./dist/InkLeaf-1.0.34-linux-amd64.deb
```

Markdown 编辑器基于 [Vditor 4.0.1](https://github.com/Vanessa219/vditor)。图表引擎、代码高亮和 KaTeX 字体随应用分发，便于离线编辑；文档引用的远程图片需要联网。[Vditor 许可证](Vendor/vditor/LICENSE) · [构建与发布指南](RELEASING.md)

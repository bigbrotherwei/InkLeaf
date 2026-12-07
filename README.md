<p align="center"><img src="docs/assets/lightpage.png" width="80" height="80" alt="轻页图标"></p>
<h1 align="center">轻页 · InkLeaf</h1>
<p align="center">直接在排版好的 Markdown 里写作。整理一张表、改几行代码、画一段流程，都在同一页完成。</p>

<p align="center">
  <a href="https://bigbrotherwei.github.io/InkLeaf/"><strong>官网与演示</strong></a> &nbsp;·&nbsp;
  <a href="#下载与安装">下载 1.1.7</a> &nbsp;·&nbsp;
  <a href="https://bigbrotherwei.github.io/InkLeaf/guide/">使用指南</a> &nbsp;·&nbsp;
  <a href="#已支持的功能">功能清单</a> &nbsp;·&nbsp;
  <a href="#下一阶段">下一阶段</a> &nbsp;·&nbsp;
  <a href="https://github.com/bigbrotherwei/InkLeaf/releases">历史版本</a>
</p>

[![轻页实机窗口。三个文件标签与轻页图标齐平，左侧是《海岸步道踏勘笔记》的大纲，正文包含表格、引用和待办。](docs/assets/editor.webp)](https://bigbrotherwei.github.io/InkLeaf/)

## 下载与安装

| 平台 | 1.1.7 安装包 | 第一次打开 |
| --- | --- | --- |
| macOS 13 及以上 · Apple 芯片和 Intel | [下载 Mac 版](https://github.com/bigbrotherwei/InkLeaf/releases/download/v1.1.7/InkLeaf-1.1.7.dmg) | 约 5 MiB。打开磁盘映像，把「轻页」拖进「应用程序」，从访达启动。 |
| Windows 10 / 11 · x64 | [下载 Windows 版](https://github.com/bigbrotherwei/InkLeaf/releases/download/v1.1.7/InkLeaf-1.1.7-windows-x64.zip) | 解压整个文件夹，再双击 `InkLeaf.exe`。 |
| Ubuntu 20.04 / 22.04 / 24.04 · x86_64 | [下载 Linux 版](https://github.com/bigbrotherwei/InkLeaf/releases/download/v1.1.7/InkLeaf-1.1.7-linux-amd64.deb) | 在下载目录运行 `sudo apt install ./InkLeaf-1.1.7-linux-amd64.deb`。 |

三端都可在 **设置 → 软件更新 → 检查更新** 查看版本说明、下载并原地升级。Windows 和 Ubuntu 的 1.1.2 及更早版本需要先从上表手动升级一次。Ubuntu 使用系统安装授权，Windows 便携版请放在自己可写入的文件夹。

<details>
<summary>首次安装时，macOS 提示「Apple 无法验证是否包含恶意软件」</summary>

确认安装包来自上方官网或本仓库的 Releases。尝试打开一次轻页，在弹窗点「完成」，然后前往 **系统设置 → 隐私与安全性**，找到「轻页」并点「仍要打开」。安装包里的《安装说明.txt》也有这份指引。[Apple 图文说明](https://support.apple.com/zh-cn/102445)

</details>

<details>
<summary>Windows 提示缺少运行组件</summary>

Windows 版使用 .NET Framework 4.8 和 Microsoft Edge WebView2。按系统提示安装缺少的组件，再从解压目录启动轻页。[Windows 使用说明](Windows/使用说明.txt) · [.NET Framework 4.8](https://dotnet.microsoft.com/download/dotnet-framework/net48) · [WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)

</details>

## 从一份笔记开始

1. **打开文件。** 把一份或多份 Markdown 文档拖进轻页。每份文档会出现在同一窗口的标签栏里；再次打开同一文件会切回已有标签。要把独立窗口合回来，按住文件标签，拖到另一个轻页窗口顶部的标签栏后松手。
2. **在正文里修改。** 选中一句话，在工具栏把「正文」改成「标题 2」，左侧大纲随即多出一节。在空白段落输入 `/`，可以选图片、链接、表格或流程图。
3. **保存或分享。** 按保存会写回原稿。要把带现场照片的笔记交给同事继续改，点工具栏「导出」，选择 Markdown 并开启「嵌入本地图片」，把生成的一个文件发给对方即可。

同一份《海岸步道踏勘笔记》，可以在轻页里继续改、在浏览器里读，也可以拿去打印。[看 Markdown 原稿](docs/assets/examples/coastal-notes.md) · [看 HTML 网页](https://bigbrotherwei.github.io/InkLeaf/assets/examples/coastal-notes.html) · [看 PDF 打印稿](docs/assets/examples/coastal-notes.pdf)

**关闭文档与退出轻页**　点标签上的 × 关闭当前文档。Mac 也可按 <kbd>⌘W</kbd>，Windows 和 Ubuntu 可按 <kbd>Ctrl+W</kbd>。点窗口标题栏的关闭按钮会退出整个轻页，有未保存的文档时会逐份询问，每份都可以保存、放弃或取消退出。

## 在轻页里做什么

| 整理一张观察表 | 把步骤画成流程图 |
| --- | --- |
| [![拖选矩形单元格区域，在选区旁调整格式](docs/assets/demos/table.webp)](https://bigbrotherwei.github.io/InkLeaf/#table-heading) | [![左侧修改 Mermaid，右侧同时查看图形](docs/assets/demos/diagram.webp)](https://bigbrotherwei.github.io/InkLeaf/#flow-heading) |
| 从电子表格粘贴记录，再从第一行的「看到了什么」跨格拖到第二行的「记录方式」，把需要复查的几行一起填色。[看表格演示](https://bigbrotherwei.github.io/InkLeaf/#table-heading) | 输入 `/流程图`，在类型旁点「编辑代码」。把「检查」改成「评审」，可以直接在旁边看到节点文字变化。[看流程图演示](https://bigbrotherwei.github.io/InkLeaf/#flow-heading) |

## 已支持的功能

### 阅读与写作

- [x] **原位排版**　正文、六级标题、粗体、斜体、删除线、文字颜色、引用、嵌套列表、任务清单和脚注。
- [x] **图片和链接**　拖入照片或粘贴截图时，用相对路径引用文档旁的图片文件。拖动图片边缘可调整尺寸。选中文字插入链接，可分别设置网址、显示文字和悬停提示。
- [x] **大纲与阅读位置**　按标题跳转、折叠章节、拖动大纲宽度。Mac 版重新打开同一路径的文件可回到上次阅读处。
- [x] **查找替换**　在当前文档的正文、代码和表格中查找，支持逐项替换和全部替换。[看查找演示](https://bigbrotherwei.github.io/InkLeaf/#search-heading)

### 表格、代码与图表

- [x] **表格选区**　在一个单元格里拖动可选择文字；跨格拖动可框选矩形，也可选中整行、整列或整表。
- [x] **表格格式**　批量设置对齐、字色和底色；插入、删除或移动行列，拖动列线改宽，从 Excel 或 Numbers 粘贴多格数据。
- [x] **代码块**　按语言高亮，支持 C、C++、Shell、YAML、XML、JSON、Protobuf、INI、PHP 等。复制整段代码会保留原有缩进和换行。[看代码演示](https://bigbrotherwei.github.io/InkLeaf/#code-heading)
- [x] **流程图与公式**　编辑 Mermaid 时实时预览，放大图表后可以平移和缩放；数学公式使用 KaTeX 排版。

### 文件与偏好

- [x] **拖入打开**　可一次打开多份 Markdown 文档。把照片拖到正文则会插入图片。
- [x] **Markdown、HTML 与 PDF 导出**　从工具栏导出副本。Markdown 和 HTML 可嵌入本地图片，PDF 可选是否包含正文插图。
- [x] **显示与快捷键**　在左下角设置中调整字体、字号、行距，以及大纲和查找的快捷键。
- [x] **本地保存**　保存成功后显示提示；文档沿用原来的编码和换行风格。应用内更新后，轻页会重新打开更新前已保存的文档。Mac 从 1.1.8 起记录这份清单。

## 下一阶段

以下是候选设计，按优先顺序排列。

- [ ] **最近文档与固定**　从入口直接重开最近读过的笔记，把常用文档固定在顶部。
- [ ] **本地恢复草稿**　保留尚未手动保存的编辑内容，异常退出后可比较草稿和磁盘版本，再决定恢复哪一份。
- [ ] **导出样式设置**　导出前预览纸张尺寸、页边距和分页效果，记住上次使用的选项。
- [ ] **文件夹与跨文档查找**　打开一份笔记目录，按文件名或正文检索，点击结果跳到对应章节。

[macOS 使用手册](Documentation/mac-guide.md) · [完整演示](https://bigbrotherwei.github.io/InkLeaf/#features) · [反馈问题或建议](https://github.com/bigbrotherwei/InkLeaf/issues)

## 开源许可与原作者

轻页原作者为 **bigbrotherwei**。本项目原创代码基于 **GNU Affero General Public License v3.0（AGPL-3.0-only）** 开源。分发原版或修改版时须保留适用的版权、许可和作者声明，修改版还应标注改动及日期。[许可证全文](LICENSE) · [原作者署名](NOTICE)

如果你修改轻页并通过网络提供服务，且用户可通过网络与修改版交互，须向这些用户显著提供免费获取该运行版本完整对应源代码的途径。随软件分发的第三方组件遵循其各自的许可证。

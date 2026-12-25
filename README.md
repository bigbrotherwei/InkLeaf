<h1 align="center"><img src="Documentation/assets/readme-cover.webp" width="100%" alt="轻页 · InkLeaf"></h1>

**轻页是一款本地 Markdown 编辑器。** 打开一份 `.md`，直接在排版好的正文里写字、改表格、看流程图。写作和阅读都在同一页，断网也能继续。

<p align="center">
  <a href="https://bigbrotherwei.github.io/InkLeaf/"><strong>官网与演示</strong></a> &nbsp;·&nbsp;
  <a href="#下载与安装">下载 1.2.3</a> &nbsp;·&nbsp;
  <a href="https://bigbrotherwei.github.io/InkLeaf/guide/">使用指南</a> &nbsp;·&nbsp;
  <a href="https://github.com/bigbrotherwei/InkLeaf/releases">历史版本</a>
</p>

## 下载与安装

| 平台 | 1.2.3 安装包 | 安装方式 |
| --- | --- | --- |
| **macOS** 13+ · Apple 芯片与 Intel | [下载 Mac 版](https://github.com/bigbrotherwei/InkLeaf/releases/download/v1.2.3/InkLeaf-1.2.3.dmg) | 将「轻页」拖入「应用程序」。 |
| **Windows** 10 / 11 · x64 | [下载 Windows 版](https://github.com/bigbrotherwei/InkLeaf/releases/download/v1.2.3/InkLeaf-1.2.3-windows-x64.zip) | 解压后运行 `InkLeaf.exe`。 |
| **Ubuntu** 20.04 / 22.04 / 24.04 · x86_64 | [下载 Linux 版](https://github.com/bigbrotherwei/InkLeaf/releases/download/v1.2.3/InkLeaf-1.2.3-linux-amd64.deb) | 使用系统的软件安装器打开。 |

<details>
<summary>安装提示与应用内更新</summary>

- **Mac 首次启动。** 如果系统提示「Apple 无法验证是否包含恶意软件」，先确认安装包来自本仓库的 Releases 或官网，再尝试打开一次。前往「系统设置 → 隐私与安全性」，找到「轻页」，点击「仍要打开」。安装包内附有《安装说明.txt》。[Apple 操作说明](https://support.apple.com/zh-cn/102445)
- **Windows 运行组件。** 轻页使用 .NET Framework 4.8 和 Microsoft Edge WebView2，系统提示缺少组件时可按说明安装。[Windows 使用说明](Windows/使用说明.txt) · [.NET Framework 4.8](https://dotnet.microsoft.com/download/dotnet-framework/net48) · [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)
- **Ubuntu 终端安装。** 在下载目录运行 `sudo apt install ./InkLeaf-1.2.3-linux-amd64.deb`。
- **获取新版本。** 三端都可在「设置 → 软件更新 → 检查更新」查看改动并原地升级。Windows 和 Ubuntu 的 1.1.2 及更早版本需先手动升级一次。Windows 便携版需放在可写的文件夹，Ubuntu 安装时会请求系统授权。

</details>

## 1.2.4 有什么新变化

**看宽表时，表头和行名留在眼前。** 在表格里点右键，设置需要冻结的顶部行数和左侧列数。比如固定第一行的日期和第一列的站点名，滚到右下角也能读出是哪一天、哪个站点的记录。[查看操作步骤](https://bigbrotherwei.github.io/InkLeaf/guide/#tables)

**同名文档也能分清。** 春季和秋季的文件夹里各有一份 `路线.md`？把鼠标停在顶部标签上，就能看到完整文件名和所在文件夹。

**放在上级目录的图片也能带走。** 现在可以正常显示和导出 `../photos/bay.jpg`、`../../maps/route.png` 等相对路径的图片。导出 Markdown 或 HTML 时开启「嵌入本地图片」，就能把图文一起发给同伴。[查看更新记录](https://github.com/bigbrotherwei/InkLeaf/releases)

## 打开一份笔记试试看

[![轻页的实际编辑窗口。左侧大纲和右侧的路线表格、引用、待办属于同一份海岸步道踏勘笔记。](docs/assets/editor.webp)](https://bigbrotherwei.github.io/InkLeaf/guide/)

1. 打开示例《海岸步道踏勘笔记》，从左侧大纲跳到「路线与停靠点」。点进单元格就能修改现场记录。[获取 Markdown 示例](https://bigbrotherwei.github.io/InkLeaf/assets/examples/coastal-notes.md)
2. 在「下次出发前」末尾新起一段，输入 `/`，选「图片」放一张照片，或选「链接」贴上路线网址。也可以直接把本地照片拖进正文。
3. 要把笔记发给同行的人，点工具栏「导出」。选 Markdown 并开启「嵌入本地图片」，对方拿到一个文件就能看图、接着改。选 HTML 可以在浏览器里读，PDF 则适合打印。[查看 HTML 样例](https://bigbrotherwei.github.io/InkLeaf/assets/examples/coastal-notes.html) · [查看 PDF 样例](docs/assets/examples/coastal-notes.pdf)

## 已支持的功能

### 整理一张表，再画清楚步骤

- [x] **从电子表格粘贴记录。** 把 Excel 或 Numbers 里的多行数据粘进正文。在单元格里拖动可选字，拖过相邻单元格可选中一块区域，一次设置底色、文字颜色或对齐方式。[看表格演示](https://bigbrotherwei.github.io/InkLeaf/#table-heading)
- [x] **冻结行列。** 顶部行和左侧列可以单独或同时冻结，也可一键取消。每张表的设置保存在本机，原始 Markdown 保持不变。
- [x] **调整表格结构。** 拖列线调宽，选中整行、整列或整表，再插入、删除或移动行列。改动后可以撤销。
- [x] **边改 Mermaid 边看图。** 选流程图的「编辑代码」，在左边改一个节点名称，右边同步预览。图上细节太密时可以放大、平移。[看流程图演示](https://bigbrotherwei.github.io/InkLeaf/#flow-heading)
- [x] **代码高亮与数学公式。** 在代码块左上角选 C、C++、Shell、YAML、JSON、XML、Protobuf、INI、PHP 等语言。一键复制保留缩进和换行，公式由 KaTeX 排版。[看代码演示](https://bigbrotherwei.github.io/InkLeaf/#code-heading)

### 写长文，或在几份文件间来回对照

- [x] **在正文里排版。** 选中文字就能加粗、改颜色，或把所在段落设为标题。支持六级标题、引用、嵌套列表、待办和脚注。按住 Ctrl 点击链接可跳转，Mac 也支持 ⌘ 点击。
- [x] **配图和看图。** 拖入或粘贴图片，拖动右下角调整大小。单击后可用快捷键复制，双击可放大查看。滚轮缩放、拖动平移都不会改变正文排版。
- [x] **顺着大纲读。** 按标题跳转、折叠章节，拖动大纲边缘调整宽度。Mac 重新打开同一路径的文件会恢复阅读位置。
- [x] **查找和替换。** 查找会覆盖正文、表格和代码。改项目名称时，可以逐处确认，也可以全部替换。[看查找演示](https://bigbrotherwei.github.io/InkLeaf/#search-heading)
- [x] **多份文件放在同一窗口。** 分次双击或一次拖入多份 Markdown，在已有窗口中切换标签。悬停查看完整文件名和所在文件夹。只有手动拖出标签才会分窗，拖回标签栏就能合并。点标签上的 × 关闭一份，点窗口关闭按钮退出轻页，退出前可逐份保存改动。

### 保存原稿，把副本交给别人

- [x] **按原文件保存。** 编辑时可用相对路径引用本地图片，包括上级目录中的图片。保存时沿用文档原有的编码和换行风格。保存成功会有提示，应用内更新重启后能重开更新前已保存的文档。
- [x] **把相关文档分组。** 把一个标签拖到另一个上，或右键标签选「加入或编辑分组」。可以一次选几份文档，给分组起名、换色。点击顶部组名可收起或展开，取消分组会保留文档。
- [x] **回到之前的内容。** 点击左下角「本地历史」，可预览旧版本、另存副本或恢复正文。每份文件按路径在本机保留最近 30 份记录。恢复后手动保存才会写入原文件。清理前会再次确认范围，原文件和未保存的修改都会保留。
- [x] **从磁盘刷新。** 点「刷新」或外部修改提示中的「重新加载」，也可以按 `⌘R`（Mac）或 `Ctrl+R`（Windows、Linux）。有未保存的修改时，轻页会先询问是否放弃。
- [x] **按用途导出。** Markdown 和 HTML 都可选择嵌入本地图片。PDF 默认包含正文插图，打印纯文字清单时可以关闭。网络图片仍使用原网址。
- [x] **调成习惯的样子。** 在左下角的设置里调整字体、字号和行距，或为大纲、查找等常用操作设置快捷键。

[完整使用指南](https://bigbrotherwei.github.io/InkLeaf/guide/) · [macOS 使用手册](Documentation/mac-guide.md) · [反馈问题或建议](https://github.com/bigbrotherwei/InkLeaf/issues)

## 下一阶段

以下是按优先级排列的候选功能。

- [ ] **最近文档与固定**　从入口重开最近的笔记，把常用文件固定在顶部。
- [ ] **本地草稿恢复**　意外退出后，先比较草稿和磁盘版本，再选择要保留的内容。
- [ ] **导出样式设置**　导出前预览纸张、页边距和分页效果，记住常用设置。
- [ ] **文件夹与跨文档查找**　打开笔记目录，按文件名或正文搜索，直接跳到对应章节。

## 许可与原作者

轻页由 **bigbrotherwei** 创作。项目原创代码采用 **GNU Affero General Public License v3.0（AGPL-3.0-only）**。分发原版或修改版须保留适用的版权、许可和作者声明，修改版还须标明改动及日期。[许可证全文](LICENSE) · [原作者署名](NOTICE)

如果你修改轻页，并以网络服务形式运行修改版，须向通过网络与它交互的用户显著提供免费获取该运行版本完整对应源代码的途径。第三方组件适用各自的许可证。

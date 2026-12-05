# Mermaid 离线资源

轻页随 Vditor 4.0.1 分发 Mermaid 11.17.2。Ubuntu 20.04 的公开仓库提供 WebKitGTK 2.38.6，其 JavaScript 引擎无法解析原始发行文件中的类静态初始化块。仓库中的脚本使用 esbuild 0.25.12 将相同版本转换到 Safari 16.0 的语法目标。该 WebKit 也缺少可构造的 CSS 样式表，因此在构建时将一个兼容构造器绑定到 Mermaid 内部。支持原生构造器的浏览器继续使用原生实现，旧引擎使用不影响页面样式的临时样式表，生成 SVG 规则后即清理。所有平台共用这一份文件，日常构建和用户安装都可以直接使用它。

原始输入来自本仓库首次纳入的 Vditor 发行资源，其 SHA-256 为 `581ed7d74bd9048d0e3a91363927d72ef22942d7722546b27f7cc29e35390eb8`。如需复现，在仓库根目录准备 esbuild 0.25.12，执行以下命令：

```sh
asset=Vendor/vditor/dist/js/mermaid/mermaid.min.js
git show "e3a04fa3eff036fed63c902c70644b6bef084512:$asset" > /tmp/inkleaf-mermaid-11.17.2-original.js
esbuild /tmp/inkleaf-mermaid-11.17.2-original.js --target=safari16.0 --inject:./Dependencies/mermaid-stylesheet.js \
  --minify-whitespace --legal-comments=inline --charset=utf8 --outfile="$asset"
shasum -a 256 "$asset"
```

输出 SHA-256 为 `f7ab3838ac28d61a851f6385bc644c6244c43af42c5a2abd3f4b594565c9fbff`。转换保留内嵌的第三方许可证声明和供编辑器调用的全局 `mermaid` 导出。[Mermaid 11.17.2 上游许可证](https://github.com/mermaid-js/mermaid/blob/mermaid%4011.17.2/LICENSE) 的副本随脚本一起打包。

// Run the same long-document scroll in installed WebView2 and WebKitGTK builds.
// Record layout queries alongside timings so the result is meaningful on CI VMs.
(async () => {
  const body = editor.vditor.wysiwyg.element;
  const original = window.ink.snapshot();
  const frame = () => new Promise(requestAnimationFrame);
  const sections = Array.from({length: 120}, (_, i) => {
    const text = "在正文中检查长段落、表格和代码滚动时的连续性。".repeat(4);
    const blocks = ["## 记录 " + i, text, text];
    if (i % 4 === 0) blocks.push("| 地点 | 状态 |\n| --- | --- |\n| 南湾 | 已确认 |");
    if (i % 6 === 0) blocks.push("~~~text\nfirst line\nsecond line\nthird line\n~~~");
    return blocks.join("\n\n");
  });
  const rect = Element.prototype.getBoundingClientRect;
  let reads = 0;
  try {
    window.ink.load(sections.join("\n\n"));
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 450));
    const step = Math.max(40, Math.floor(body.clientHeight / 5));
    if (body.scrollHeight - body.clientHeight < 48 * step) throw Error("滚动测试文档高度不足");
    Element.prototype.getBoundingClientRect = function () {
      reads++;
      return rect.call(this);
    };
    const intervals = [];
    let last = await frame();
    for (let i = 1; i <= 96; i++) {
      const index = i <= 48 ? i : 96 - i;
      body.scrollTop = index * step;
      const now = await frame();
      intervals.push(now - last);
      last = now;
      if (Math.abs(body.scrollTop - index * step) > 2) throw Error("滚动未到达预期位置");
    }
    intervals.sort((a, b) => a - b);
    return {frames: intervals.length, rectReads: reads, medianMs: +intervals[47].toFixed(1),
      p95Ms: +intervals[91].toFixed(1), framesOver32ms: intervals.filter(ms => ms > 32).length};
  } finally {
    Element.prototype.getBoundingClientRect = rect;
    window.ink.load(original);
  }
})().then(result => window.inkScrollReport = result, error => window.inkScrollReport = {error:String(error)});
true;

// Commands operate on the same editor, popovers and Markdown serialization used by the app.
window.movie = (() => {
  const rich = editor.vditor.wysiwyg.element;
  const $ = (selector, within = document) => within.querySelector(selector);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const require = (condition, message) => { if (!condition) throw Error(message); };
  const point = (element, fx = .5, fy = .5) => {
    require(element?.getClientRects().length, 'Missing visible target');
    const r = element.getBoundingClientRect();
    return [r.x + r.width * fx, r.y + r.height * fy];
  };
  const value = (input, content) => {
    input.value = content;
    input.dispatchEvent(new Event('input', {bubbles:true}));
  };
  const key = (name, element = rich) => element.dispatchEvent(new KeyboardEvent('keydown', {key:name,bubbles:true,cancelable:true}));
  const cursorAt = (element, end = true) => {
    rich.focus({preventScroll:true});
    const range = document.createRange(); range.selectNodeContents(element); range.collapse(!end);
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
  };
  const selectText = (node, word) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let text;
    while ((text = walker.nextNode())) {
      const index = text.data.indexOf(word);
      if (index < 0) continue;
      const r = document.createRange();
      r.setStart(text, index); r.setEnd(text, index + word.length);
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(r);
      return;
    }
    throw Error('找不到选词 ' + word);
  };
  const Q = (time, run, options = {}) => ({time,run,...options});
  const click = selector => {
    const item = $(selector), p = point(item);
    item.click(); return p;
  };
  const codeText = 'int distance(int steps, int stride) {\n    return steps * stride;\n}';
  const field = () => $('#document-find [name=query]');
  const search = query => { value(field(), query); return point(field()); };
  const stages = {
    table: () => {
      const cell = (row, col) => $('table',rich).rows[row].cells[col];
      const fire = (type, row, col) => {
        const item = cell(row,col), p = point(item,.29,.55);
        item.dispatchEvent(new MouseEvent(type, {button:0,buttons:type === 'mouseup' ? 0 : 1,bubbles:true,cancelable:true,clientX:p[0],clientY:p[1]}));
        return p;
      };
      const swatch = () => [...document.querySelectorAll('.table-axis-menu button[data-color^="#"]')].filter(b=>b.offsetWidth)[5];
      return [
        Q(0,()=>point(cell(1,0),.12,.7)),
        Q(.8,()=>fire('mousedown',1,0),{click:true}),
        Q(1.45,()=>fire('mousemove',1,1)),
        Q(1.9,()=>fire('mousemove',2,1)),
        Q(2.35,()=>fire('mouseup',2,1),{wait:210,verify:()=>require(tableSelection.cells().length===4,'拖选未覆盖四格')}),
        Q(3.55,()=>point(swatch())),
        Q(4.15,()=>{const button=swatch(),p=point(button);button.click();return p;},{click:true,verify:()=>require(rich.querySelectorAll('[data-ink-fill]').length === 4,'四格填色失败')}),
        Q(5.1,()=>{const p = point($('h1',rich),.88,.6);tableSelection.reset();return p;},{poster:true}),
        Q(6.3,()=>null,{duration:7})
      ];
    },
    diagram: () => {
      const graphic = () => $('.language-mermaid svg',rich);
      const edit = '.diagram-edit-toggle';
      const src = () => $('.vditor-wysiwyg__pre code',rich);
      const previewHas = text => {
        require(graphic()?.textContent.includes(text),'缺少图表结点 ' + text);
        const type = $('.code-language-toggle', rich).getBoundingClientRect();
        const editBox = $(edit).getBoundingClientRect();
        require(editBox.left >= type.right - 1 && editBox.left - type.right <= 18 &&
          Math.abs(editBox.top + editBox.height / 2 - type.top - type.height / 2) <= 2,
          '流程图编辑按钮应紧邻左侧的类型选择器');
      };
      return [
        Q(0,()=>point($(edit),.8,.8),{verify:()=>previewHas('草稿')}),
        Q(.8,()=>click(edit),{click:true,wait:280}),
        Q(1.65,()=>{selectText(src(),'检查'); return point(src(),.60,.66);}),
        Q(2.6,()=>{document.execCommand('insertText',false,'评审');return point(src(),.60,.66);},{wait:950, verify:()=>previewHas('评审')}),
        Q(3.65,()=>point(graphic(),.52,.54),{poster:true}),
        Q(4.85,()=>click(edit),{click:true,wait:280}),
        Q(5.85,()=>point(graphic(),.85,.53)),
        Q(6.55,()=>null,{duration:7.2})
      ];
    },
    search: () => [
      Q(0,()=>point($('h1',rich),.62,.7)),
      Q(.8,()=>{window.ink.find.open(false);return point(field());},{wait:170}),
      Q(1.45,()=>search('缓')),
      Q(1.95,()=>search('缓存')),
      Q(2.5,()=>search('缓存策略'),{wait:250,verify:()=>require($('#document-find output').textContent.includes('2'),'搜索命中错误')}),
      Q(3.35,()=>point($('#document-find [data-find=next]'))),
      Q(3.9,()=>click('#document-find [data-find=next]'),{click:true,wait:240,poster:true}),
      Q(4.95,()=>point($('#document-find [data-find=close]'))),
      Q(5.45,()=>{const p=point($('#document-find [data-find=close]')); key('Escape',field()); return p;},{wait:250,verify:()=>require($('#document-find').hidden && rich.scrollTop < 5,'未回到原处')}),
      Q(6.4,()=>null,{duration:7.1})
    ],
    code: () => {
      const toggle = '.code-language-toggle', option = () => [...document.querySelectorAll('#code-languages [role=option]')].find(el=>el.textContent.trim() === 'C++' || el.textContent.trim().startsWith('C++'));
      const copy = () => $('.code-copy',rich);
      return [
        Q(0,()=>point($(toggle),1,1)),
        Q(.85,()=>click(toggle),{click:true}),
        Q(1.75,()=>point(option())),
        Q(2.45,()=>{const row=option(),p=point(row);row.click();return p;},{click:true,wait:500,verify:()=>require($('.vditor-wysiwyg__preview code.language-cpp',rich)?.querySelector('span'),'缺少 C++ 高亮')}),
        Q(3.3,()=>point(copy()),{poster:true}),
        Q(4.2,()=>point(copy()),{click:true,nativeClick:true,wait:120,verify:()=>require(copy().getAttribute('aria-label')==='已复制','复制未成功')}),
        Q(5.15,()=>point(copy(),.4,.55)),
        Q(6.1,()=>null,{duration:6.75})
      ];
    },
    notes: () => {
      const linkFields = () => [...editor.vditor.wysiwyg.popover.querySelectorAll('input')];
      const p = () => [...rich.querySelectorAll('p')].find(el=>el.textContent.startsWith('参考资料'));
      return [
        Q(0,()=>point($('p',rich),.50,.5)),
        Q(.85,()=>{
          cursorAt($('p',rich));
          document.execCommand('insertParagraph');
          rememberSelection();
          window.ink.insertImage('coast-sample.jpg','海岸步道现场');
          return point($('p',rich),.48,.6);
        },{wait:260,verify:()=>require($('img',rich)?.naturalWidth > 0,'没有显示现场照片')}),
        Q(1.45,()=>point($('img',rich),.66,.55)),
        Q(2.05,()=>{cursorAt(p());document.execCommand('insertText',false,'/');return point(p(),.18,.5);},{wait:150}),
        Q(2.65,()=>{document.execCommand('insertText',false,'链接');return point(p(),.23,.5);},{wait:200}),
        Q(3.30,()=>{const option=$('#slash-menu [data-command=link]'), coords=point(option);key('Enter');return coords;},{click:true,wait:230}),
        Q(4.10,()=>{value(linkFields()[0],'海岸步道地图');return point(linkFields()[0],.35,.5);}),
        Q(5.00,()=>{value(linkFields()[1],'https://www.openstreetmap.org/');return point(linkFields()[1],.55,.5);}),
        Q(5.95,()=>{cursorAt($('h1',rich));rich.dispatchEvent(new KeyboardEvent('keyup',{key:'ArrowRight',bubbles:true}));return point($('h1',rich),.78,.5);},
          {wait:330,verify:()=>require($('a',p())?.getAttribute('href')==='https://www.openstreetmap.org/','链接地址错误')}),
        Q(6.80,()=>point($('a',p())),{poster:true}),
        Q(7.65,()=>null,{duration:8.30})
      ];
    }
  };
  const searchDocument = ['# 设计笔记','## 阅读起点','这次评审关注页面打开速度，以及离线时的数据读取。','### 需要确认的两件事','- 首次打开文档时，先展示正文。\n- 切换文档时，保留上一次的阅读位置。','## 资源加载','先读本地副本，再同步远端。','图片按需读取，避免等待不在屏幕里的内容。','## 缓存策略','打开笔记时，先检查最近访问过的文件。','### 刷新时机','内容有变化时，再获取新的版本。','## 验收记录','这周将缓存策略加入测试清单。','### 复查结果','离线和在线两种模式均已核对。','### 返回阅读','关闭查找后继续查看原来的章节。'].join('\n\n');
  const fixtures = {
    table:'# 本周工作进度\n\n| 任务 | 负责人 | 截止日 |\n| --- | --- | --- |\n| 整理访谈记录 | 小林 | 周三 |\n| 校对设计稿 | 阿南 | 周四 |\n| 发布周报 | 小周 | 周五 |\n\n周四前，前两项需要完成交接。',
    diagram:'# 新版本发布流程\n\n```mermaid\nflowchart LR\n  A[草稿] --> B[检查]\n  B --> C[发布]\n```\n\n通过评审后，即可发布给团队。',
    code:'# 步道里程换算\n\n根据步数和平均步幅，估算本次行走距离。\n\n```text\n' + codeText + '\n```\n\n步数和步幅使用整数传入。',
    search:searchDocument,
    notes:'# 海岸踏勘笔记\n\n周六清晨，我们沿着海岸走了一段。\n\n参考资料：'
  };
  let timeline, cropTop;
  return {
    async start(scene) {
      window.ink.load(fixtures[scene]);
      if ($('#document-outline').getClientRects().length) $('button[data-type=outline]').click();
      await wait(scene === 'diagram' ? 1400 : 440);
      cropTop = Math.floor(editor.vditor.toolbar.element.getBoundingClientRect().bottom);
      rich.scrollTop = 0;
      timeline = stages[scene]();
      return timeline.length;
    },
    async next(index) {
      const step=timeline[index], xy=await step.run();
      return {time:step.time,point:xy,top:cropTop,wait:step.wait??110,click:!!step.click,nativeClick:!!step.nativeClick,...(step.poster?{poster:true}:{}),...(step.duration?{duration:step.duration}:{})};
    },
    verify(index) { timeline[index].verify?.(); return true; }
  };
})();
true

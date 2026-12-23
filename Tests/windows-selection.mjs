// Drive real keyboard and pointer events in the packaged Edge WebView2.
// Read the native clipboard only after clicking and typing, so it cannot give the editor time to recover.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';

const imageName = i => 'garden-view-'+String(i).padStart(2,'0')+'.svg';

export async function writeSelectionImages(directory) {
  // Distinct, document-local images exercise the normal Windows resource loader.
  for (let i=1; i<20; i++) {
    const circleX=80+(i*31)%430, color=['#538776','#d1a861','#9f8aaf'][i%3];
    const svg='<svg xmlns="http://www.w3.org/2000/svg" width="600" height="240"><rect width="600" height="240" fill="#f3f6ec"/>'+
      '<circle cx="'+circleX+'" cy="116" r="'+(26+i)+'" fill="'+color+'"/><text x="18" y="215">Garden '+i+'</text></svg>';
    await writeFile(path.join(directory,imageName(i)),svg);
  }
}

export function selectionDocument(mixed) {
  const blocks=['# 中文工作记录', 'GardenFirst 观测手记', 'TypingTarget 此处继续输入。'];
  if (!mixed) {
    blocks.push('| 阶段 | 说明 |\n| --- | --- |\n| 记录 | GridRose |', '~~~js\nconst codeTulip = 42;\n~~~', '![相对图片](sample.png)');
    for (let i=0; i<480; i++) blocks.push('TrailSample'+String(i).padStart(4,'0')+' 纸上花园的一段观测笔记。这里记录晨光、石径、花瓣的颜色和风向。');
    return [...blocks,'GardenLast 收笔。',''].join('\n\n');
  }
  let cell=0, image=0;
  for (let table=0; table<8; table++) {
    blocks.push('## 第'+(table+1)+'组观察');
    const cols=3+table%4;
    const rows=[Array.from({length:cols},(_,i)=>'色号'+(i+1)),Array(cols).fill('---')];
    for (let row=0;row<19;row++) rows.push(Array.from({length:cols},()=>
      (cell===0?'记录 ':'')+'ThymeCell'+String(cell++).padStart(4,'0')+' 花影'));
    blocks.push(rows.map(fields=>'| '+fields.join(' | ')+' |').join('\n'));
    if (table===2 || table===6) blocks.push('~~~js\nconst PeonyCode000'+table+' = 4;\n~~~');
    for (let j=0;j<(table%2===0?3:2);j++,image++) {
      blocks.push(image===0?'![相对图片](sample.png)':'![GardenImage'+String(image).padStart(2,'0')+']('+imageName(image)+')');
    }
  }
  const prose=[];
  function output(){return [...blocks,...prose,'GardenLast 收笔。'].join('\n\n')+'\n';}
  while (output().split('\n').length+2<=365) prose.push('TrailSample'+String(prose.length).padStart(4,'0')+' 花园随记。');
  if (output().split('\n').length===364) prose[0]+='\n园圃。';
  const needed=21385-output().length;
  const filler='纸鸢落在石桥边，阳光沿着温室的窗框移过。读数和素描都记在同一页，留待下一次比较。';
  for (let i=0,remaining=needed;i<prose.length && remaining>0;i++) {
    const size=Math.ceil(remaining/(prose.length-i));
    prose[i]+=filler.repeat(Math.ceil(size/filler.length)).slice(0,size);
    remaining-=size;
  }
  return output();
}

function readSystemClipboard() {
  const result=execFileSync('powershell.exe',['-NoProfile','-STA','-NonInteractive','-Command',
    'Add-Type -AssemblyName System.Windows.Forms; $text=[Windows.Forms.Clipboard]::GetText(); [Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)))'],
    {encoding:'utf8',timeout:10000,maxBuffer:4*1024*1024});
  return Buffer.from(result.trim(),'base64').toString('utf8').replace(/\r\n/g,'\n');
}

async function checkClickAfterScroll(send,evaluate,shortcut,until,click) {
  const picture='img[alt="GardenImage10"]';
  const root='editor.vditor.wysiwyg.element';
  const before=await evaluate(`(() => {
    const body=${root}, view=body.getBoundingClientRect(), img=body.querySelector('${picture}').getBoundingClientRect();
    return {x:view.left+35,y:view.top+30,top:body.scrollTop,deltaY:img.top+img.height/2-view.top-view.height/2};
  })()`);
  assert(Math.abs(before.deltaY)>450,'Expected a real scroll to the middle image');
  await shortcut(send,'a','KeyA',65);
  await shortcut(send,'c','KeyC',67);
  await send('Input.dispatchMouseEvent',{type:'mouseWheel',x:before.x,y:before.y,deltaX:0,deltaY:Math.round(before.deltaY)});
  const image=await until('Wheel did not reveal the middle of the document',()=>evaluate(`(async () => {
    const body=${root}, old=body.scrollTop, img=body.querySelector('${picture}');
    await new Promise(done=>setTimeout(done,90));
    const rect=img.getBoundingClientRect(), x=rect.left+rect.width/2, y=rect.top+rect.height/2;
    return body.scrollTop===old && Math.abs(old-${before.top})>300 && document.elementFromPoint(x,y)===img && {x,y};
  })()`),10000);
  assert(await evaluate('!getSelection().isCollapsed'),'Full selection vanished on wheel before the click');
  await click(image);
  assert(await evaluate("getSelection().isCollapsed && !document.querySelector('#image-settings').open"),
    'First click on image after scrolling and copying must release the selection without opening image settings');
  await shortcut(send,'c','KeyC',67);
  await until('Image copy did not complete',()=>evaluate(
    "document.querySelector('#saved-notice').textContent.includes('图片已复制')"));
  const dimensions=execFileSync('powershell.exe',['-NoProfile','-STA','-NonInteractive','-Command',
    'Add-Type -AssemblyName System.Windows.Forms; $pic=[Windows.Forms.Clipboard]::GetImage(); if($pic){[Console]::Write("$($pic.Width)x$($pic.Height)")}'],
    {encoding:'utf8',timeout:10000});
  assert.equal(dimensions.trim(),'600x240');
  for(const type of ['mousePressed','mouseReleased']) {
    await send('Input.dispatchMouseEvent',{type,x:image.x,y:image.y,button:'left',clickCount:2});
  }
  await until('Double click did not open viewer',()=>evaluate("!!document.querySelector('#diagram-viewer[open]')"));
  await evaluate("document.querySelector('#diagram-viewer [data-view=settings]').click()");
  await until('Viewer did not open image settings',()=>evaluate(
    "document.querySelector('#image-settings').open && document.querySelector('#image-alt').value==='GardenImage10'"));
  await shortcut(send,'Escape','Escape',27,0);
  await until('Image settings did not close',()=>evaluate("!document.querySelector('#image-settings').open"));

  const drag=await evaluate(`(async () => {
    const body=${root}, p=[...body.querySelectorAll('p')].find(row=>row.textContent.startsWith('TrailSample0004'));
    p.scrollIntoView({block:'center'});
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    const node=p.firstChild;
    function point(offset) {
      const range=document.createRange();range.setStart(node,offset);range.collapse(true);
      const box=range.getBoundingClientRect();return {x:box.left+.2,y:box.top+box.height/2};
    }
    const start=point(2),end=point(10);
    const a=document.caretRangeFromPoint(start.x,start.y),b=document.caretRangeFromPoint(end.x,end.y);
    return {start,end,expected:a.startContainer===node && b.startContainer===node && node.data.slice(a.startOffset,b.startOffset)};
  })()`);
  assert(drag.expected && drag.expected.length>=5,'Could not locate a readable text fragment');
  await click(drag.start);
  await shortcut(send,'a','KeyA',65);
  await shortcut(send,'c','KeyC',67);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',...drag.start,button:'left',buttons:1,clickCount:1});
  for (let i=1;i<=5;i++) {
    const x=drag.start.x+(drag.end.x-drag.start.x)*i/5;
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y:drag.start.y,button:'left',buttons:1});
  }
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',...drag.end,button:'left',buttons:0,clickCount:1});
  assert.equal(await evaluate('getSelection().toString()'),drag.expected,'The first mouse drag after full copy must select just the fragment');
  await shortcut(send,'c','KeyC',67);
  assert.equal(readSystemClipboard().trimEnd(),drag.expected,'Partial copy included text outside the mouse selection');
  console.log('PASS wheel, image copy, viewer, settings, mouse drag and native clipboard after full copy');
}

async function checkHeadingWhitespace(send,evaluate,shortcut,until,click,documentPath) {
  const fixture=['# 园圃观察手册',...Array.from({length:38},(_,i)=>'沿途记录 '+i),
    '## 雨后观察','### 石径样点','| 植物 | 样点 |\n| --- | --- |\n| 桔梗 | 南坡 |',
    ...Array.from({length:20},(_,i)=>'附录记录 '+i)].join('\n\n')+'\n';
  await evaluate('window.ink.load('+JSON.stringify(fixture)+')');
  const root='editor.vditor.wysiwyg.element';
  const tests=[['h2','Overcast'],['h3','Footpath'],['gap','Brook']];
  const link=await until('No visible outline link',()=>evaluate(`(() => {
    const section=document.querySelectorAll('#document-outline [role=link]')[1];
    if(!section?.getClientRects().length || !section.textContent.includes("雨后观察"))return false;
    const body=${root},box=section.getBoundingClientRect();
    body.focus();getSelection().collapse(body.querySelector('h1').firstChild,0);
    return {x:box.left+62,y:box.top+box.height/2};
  })()`));
  await shortcut(send,'a','KeyA',65);
  assert(await evaluate("!getSelection().isCollapsed"),"Not selected before outline click");
  await click(link);
  await until('First outline click did not navigate after select all',()=>evaluate(
    "getSelection().isCollapsed && editor.vditor.wysiwyg.element.scrollTop>150 && document.querySelector('#document-outline [aria-current]')?.textContent.includes('雨后观察')"),3000);
  for (const [target,marker] of tests) {
    const start=await evaluate(`(() => {
      const body=${root};body.scrollTop=0;
      const r=body.querySelector('h1').getBoundingClientRect();
      return {x:r.left+5,y:r.top+r.height/2};
    })()`);
    await click(start);
    await shortcut(send,'a','KeyA',65);
    await shortcut(send,'c','KeyC',67);
    const wheel=await evaluate(`(() => {
      const body=${root},view=body.getBoundingClientRect(),r=body.querySelector('h2').getBoundingClientRect();
      return {x:view.left+40,y:view.top+45,deltaY:Math.round(r.top-view.top-view.height/2)};
    })()`);
    assert(wheel.deltaY>350,'Headings should start below the visible viewport');
    await send('Input.dispatchMouseEvent',{type:'mouseWheel',...wheel,deltaX:0});
    const point=await until('Wheel did not reveal heading whitespace for '+target,()=>evaluate(`(async () => {
      const body=${root}, headings=[body.querySelector('h2'),body.querySelector('h3')];
      const old=body.scrollTop;await new Promise(done=>setTimeout(done,90));
      const [h2,h3]=headings.map(h=>h.getBoundingClientRect()),view=body.getBoundingClientRect();
      if(old!==body.scrollTop || h2.top<view.top+8 || h3.bottom>view.bottom-8) return false;
      const range=document.createRange(),ends=headings.map(h=>{range.selectNodeContents(h);return range.getBoundingClientRect().right;});
      const x=Math.min(h2.right,h3.right)-36;
      const target=${JSON.stringify(target)},r=target==='h2'?h2:h3;
      const y=target==='gap'?(h2.bottom+h3.top)/2:r.top+r.height/2;
      const hit=document.elementFromPoint(x,y);
      return {x,y,rightOfText:x-Math.max(...ends),gap:h3.top-h2.bottom,
        hits:target==='gap' ? hit===body : hit?.closest(target)===body.querySelector(target)};
    })()`),8000);
    assert(point.rightOfText>40 && point.gap>2 && point.hits,'Invalid '+target+' whitespace target: '+JSON.stringify(point));
    assert(await evaluate('!getSelection().isCollapsed'),'Scroll lost the full selection before clicking '+target);
    await click(point);
    const caret=await evaluate(`(() => {
      const s=getSelection(),node=s.anchorNode?.nodeType===1?s.anchorNode:s.anchorNode?.parentElement;
      return {collapsed:s.isCollapsed,heading:node?.closest('h2,h3')?.tagName};
    })()`);
    assert(caret.collapsed && (target==='gap' || caret.heading===target.toUpperCase()),'Could not place caret in '+target+': '+JSON.stringify(caret));
    await send('Input.insertText',{text:marker});
    const heading=await evaluate(`(() => {
      const body=${root};
      return {h2:body.querySelector('h2').textContent,h3:body.querySelector('h3').textContent};
    })()`);
    const allowed=target==='gap' ? [heading.h2,heading.h3] : [heading[target]];
    assert(allowed.some(text=>text.endsWith(marker)),
      'Typing after clicking '+target+' blank space missed the clicked heading: '+JSON.stringify(heading));
  }
  await shortcut(send,'s','KeyS',83);
  await until('Save typed heading text',async ()=>(await readFile(documentPath,'utf8')).includes('Brook'));
  console.log('PASS full copy, native wheel, first click and typing in H2/H3 right whitespace and between the headings above a table');
}

export async function checkWindowsSelection(send, evaluate, shortcut, until, documentPath, mixed) {
  const initial=selectionDocument(mixed), typed='FreshLeaf';
  const nativeSelectAll=await evaluate("typeof window.ink.selectDocumentContents === 'function'");
  if (process.argv.includes('--require-exact-copy')) assert(nativeSelectAll,'Candidate is missing whole-document copy support');
  const directText="editor.vditor.wysiwyg.element";
  execFileSync('powershell.exe',['-NoProfile','-STA','-NonInteractive','-Command',
    "Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Clipboard]::SetText('InkLeaf clipboard control')"],{timeout:10000});
  await send('Page.bringToFront');
  const geometry=await evaluate(`(() => {
    const root=${directText};
    root.scrollTop=0;
    function point(prefix) {
      const p=[...root.querySelectorAll('p')].find(e=>e.textContent.startsWith(prefix));
      const range=document.createRange(); range.setStart(p.firstChild,2); range.setEnd(p.firstChild,3);
      const r=range.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2};
    }
    window.selectionProbe={longest:0,last:performance.now(),track:true,trusted:[]};
    function frame(now){const s=window.selectionProbe;if(!s.track)return;s.longest=Math.max(s.longest,now-s.last);s.last=now;requestAnimationFrame(frame);}
    requestAnimationFrame(frame);
    window.addEventListener('copy',e=>window.selectionProbe.trusted.push(['copy',e.isTrusted]),{capture:true,once:true});
    return {start:point('GardenFirst'),target:point('TypingTarget')};
  })()`);
  const click=async ({x,y}) => {
    await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1});
  };
  await click(geometry.start);
  const t0=performance.now();
  await shortcut(send,'a','KeyA',65);
  const t1=performance.now();
  await shortcut(send,'c','KeyC',67);
  const t2=performance.now();
  await click(geometry.target);
  const t3=performance.now();
  const afterClick=await evaluate(`(() => {
    const s=getSelection(), node=s.anchorNode?.parentElement?.closest('p');
    return {collapsed:s.isCollapsed, target:node?.textContent?.includes('TypingTarget') || false,
      size:s.isCollapsed ? 0 : s.toString().length};
  })()`);
  await send('Input.insertText',{text:typed});
  const t4=performance.now();
  const result=await evaluate(`(async () => {
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    const probe=window.selectionProbe;probe.track=false;
    const root=${directText}, text=await window.ink.flush();
    return {retained:text.includes('GardenFirst') && text.includes('GardenLast'),
      target:[...root.querySelectorAll('p')].some(p=>p.textContent.includes('FreshLeaf') && p.textContent.replace('FreshLeaf','').includes('TypingTarget')),
      trusted:probe.trusted, longestFrame:Math.round(probe.longest)};
  })()`);
  const clipboard=readSystemClipboard();
  const required=initial.match(/GardenFirst|TypingTarget|GridRose|codeTulip|GardenLast|(?:TrailSample|ThymeCell|PeonyCode)\d{4}|GardenImage\d{2}/g);
  const missing=required.filter(m=>!clipboard.includes(m));
  let offset=0, ordered=true;
  for (const token of required) {
    const position=clipboard.indexOf(token,offset);
    if (position<0) { ordered=false;break; }
    offset=position+token.length;
  }
  const summary={characters:initial.length,lines:initial.split('\n').length,tables:mixed ? 8 : 1,images:mixed ? 20 : 1, markers:required.length,ordered,clipboardChars:clipboard.length,missingMarkers:missing.length,firstMissing:missing.slice(0,3),
    selection:afterClick,selectMs:Math.round(t1-t0),copyMs:Math.round(t2-t1),clickMs:Math.round(t3-t2),
    copyToCaretMs:Math.round(t3-t1),inputMs:Math.round(t4-t3),...result};
  console.log('Windows selection and clipboard:',JSON.stringify(summary));
  assert.deepEqual(result.trusted,[['copy',true]],'Trusted WebView copy event missing');
  assert.equal(missing.length,0,'Native Windows clipboard omitted document content');
  assert(ordered,'Text, table or code was copied out of order');
  assert(afterClick.collapsed && afterClick.target,'Click after Copy did not place the caret in the chosen paragraph');
  assert(result.retained && result.target,'Typing immediately after Copy failed to edit the chosen paragraph');
  if (nativeSelectAll) {
    assert.equal(clipboard,initial,'Full copy must match the original Markdown including image paths and final newline');
    // Type again and copy before flushing, saving, querying the DOM or yielding to another UI action.
    await send('Input.insertText',{text:'NewPetal'});
    await shortcut(send,'a','KeyA',65);
    await shortcut(send,'c','KeyC',67);
    const editedClipboard=readSystemClipboard();
    assert(editedClipboard.includes(typed+'NewPetal'),'Copy used stale Markdown immediately after typing');
    await shortcut(send,'s','KeyS',83);
    const saved=await until('Saving latest typed text',async ()=>{
      const text=await readFile(documentPath,'utf8');
      return text.includes(typed+'NewPetal') && text;
    });
    assert.equal(editedClipboard,saved,'Edited clipboard must equal the subsequently saved Markdown');
    console.log('PASS exact original Markdown and immediately edited content in the Windows clipboard');
    if (mixed) {
      await checkClickAfterScroll(send,evaluate,shortcut,until,click);
      await checkHeadingWhitespace(send,evaluate,shortcut,until,click,documentPath);
    }
  } else {
    await shortcut(send,'s','KeyS',83);
    await until('Saved selection test edit',async ()=>(await readFile(documentPath,'utf8')).includes(typed));
  }
}

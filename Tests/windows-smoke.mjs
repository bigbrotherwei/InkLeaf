// Run on Windows against the extracted download, with Node 22+ and the Edge WebView2 runtime.
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

assert.equal(process.platform, 'win32', 'This test needs an actual Windows desktop');
const exe = path.resolve(process.argv[2]);
const scratch = await mkdtemp(path.join(os.tmpdir(), 'InkLeaf smoke '));
const work = process.argv.includes('--export-only') ? path.join(scratch,'project','docs') : scratch;
const documentPath = path.join(work, '工作记录.md');
const marker = ' 已在 Windows 验证保存';
const body = ['# 中文工作记录', '', '| 阶段 | 说明 |', '| --- | --- |', '| 记录 | 已打开 |',
  '', '~~~mermaid', 'flowchart LR', 'A --> B', '~~~', '', '![相对图片](sample.png)', '', '测试目标段落', '',
  ...Array.from({length:36}, (_, i) => '阅读段落 ' + i + '\r\n'), 'ExportEndMarker', ''].join('\r\n');
const source = Buffer.from('\uFEFF' + body);
const notes = [];

async function until(description, check, timeout = 30000) {
  const deadline = Date.now() + timeout;
  let detail;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) { detail = error.message; }
    await sleep(200);
  }
  throw Error(description + (detail ? ': ' + detail : '') + '\n' + notes.slice(-12).join('\n'));
}

async function availablePort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const {port} = listener.address();
  await new Promise(resolve => listener.close(resolve));
  return port;
}

function cdpConnection(socket) {
  const pending = new Map();
  let id = 0;
  socket.addEventListener('message', ({data}) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') {
      const exception = message.params.exceptionDetails;
      notes.push(exception.exception?.description || exception.text);
    }
    const reply = pending.get(message.id);
    if (!reply) return;
    pending.delete(message.id);
    clearTimeout(reply.timer);
    if (message.error) reply.reject(Error(JSON.stringify(message.error)));
    else reply.resolve(message.result);
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    const seq = ++id;
    const timer = setTimeout(() => { pending.delete(seq); reject(Error('Timed out: ' + method)); }, 6000);
    pending.set(seq, {resolve, reject, timer});
    socket.send(JSON.stringify({id: seq, method, params}));
  });
}

async function checkRefreshButton(pid, evaluate, external) {
    const refreshed = external + '\r\n灯塔亮灯\r\n';
    await writeFile(documentPath, refreshed);
    workspace(pid, 'refresh');
    await until('Header button did not reload the current file', () =>
      evaluate("window.ink.snapshot().includes('灯塔亮灯') && document.querySelector('#status').textContent === '已保存'"));
    assert.equal(await readFile(documentPath,'utf8'), refreshed);
    console.log('PASS Windows header button reloads the current file');
}

async function launchAndCheck(round, verify) {
  const port = await availablePort();
  const app = spawn(exe, [documentPath], {
    cwd: path.dirname(exe),
    env: {...process.env, INKLEAF_HISTORY_DIR: path.join(work, 'snapshots'), WEBVIEW2_USER_DATA_FOLDER: path.join(work, 'profile-' + round),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port},
    stdio: 'inherit'
  });
  const appExit = once(app, 'exit');
  let socket;
  try {
    const page = await until('WebView2 did not open the Markdown document', async () => {
      if (app.exitCode !== null) throw Error('Application exited with ' + app.exitCode);
      const response = await fetch('http://127.0.0.1:' + port + '/json/list', {signal: AbortSignal.timeout(1500)});
      const pages = await response.json();
      return pages.find(item => item.type === 'page' && item.url && item.url !== 'about:blank' && item.webSocketDebuggerUrl);
    }, 45000);
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await once(socket, 'open');
    const send = cdpConnection(socket);
    await send('Runtime.enable');
    const evaluate = async expression => {
      const reply = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
      if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
      return reply.result.value;
    };
    await until('Document content or relative image did not render', () => evaluate(`
      !!window.ink?.ready &&
      document.querySelector('.vditor-wysiwyg h1')?.textContent.includes('中文工作记录') &&
      document.querySelector('.vditor-wysiwyg table td')?.textContent.includes('记录') &&
      [...document.querySelectorAll('.vditor-wysiwyg img')].some(img => img.alt === '相对图片' && img.naturalWidth > 0)
    `));
    const quitThroughTest = await verify(send, evaluate, app.pid, port, page.id);
    socket.close();
    if (!quitThroughTest) execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'if (-not (Get-Process -Id ' + app.pid + ').CloseMainWindow()) { exit 1 }']);
    await until('Application did not close its clean window', () => app.exitCode !== null, 12000);
    assert.equal(app.exitCode, 0);
  } finally {
    socket?.close();
    if (app.exitCode === null && !app.signalCode) app.kill();
    await appExit;
  }
}

async function scrollOnTableDivider(send, evaluate) {
  const pos = await evaluate(`(() => {
    const table = document.querySelector('.vditor-wysiwyg table');
    table.scrollIntoView({block:'center'});
    const cell = table.rows[1].cells[0].getBoundingClientRect();
    return {x:cell.right - 1, y:cell.top + cell.height / 2, top:table.closest('[contenteditable=true]').scrollTop};
  })()`);
  await send('Input.dispatchMouseEvent', {type:'mouseMoved', x:pos.x, y:pos.y});
  await until('Hover did not reach the column divider', () => evaluate("!document.querySelector('#table-column-resize').hidden"));
  await send('Input.dispatchMouseEvent', {type:'mouseWheel', x:pos.x, y:pos.y, deltaX:0, deltaY:160});
  await until('The table divider blocked vertical scrolling', () => evaluate(
    "document.querySelector('.vditor-wysiwyg table').closest('[contenteditable=true]').scrollTop > " + (pos.top + 24)), 4000);
}

async function widenTableAtEdge(send, evaluate) {
  await send('Page.bringToFront');
  const geometry = await evaluate(`(() => {
    const table = document.querySelector('.vditor-wysiwyg table');
    table.scrollIntoView({block:'center'});
    table.scrollLeft = table.scrollWidth;
    const last = table.rows[1].lastElementChild.getBoundingClientRect();
    const box = table.getBoundingClientRect();
    const start = Math.min(last.right, box.right) - 5, y = last.top + last.height / 2;
    const hit = document.elementFromPoint(start, y);
    return {start, end:innerWidth - 2, y, hit:hit?.id || hit?.tagName, lastRight:last.right, tableRight:box.right};
  })()`);
  const mouse = (type, x, buttons) => send('Input.dispatchMouseEvent',
    {type, x, y:geometry.y, button:type === 'mouseMoved' && buttons === 0 ? 'none' : 'left', buttons, clickCount:type === 'mouseMoved' ? 0 : 1});
  const metrics = `(() => { const t = document.querySelector('.vditor-wysiwyg table'); return [t.scrollWidth, t.scrollLeft]; })()`;
  const handle = "document.getElementById('table-column-resize')";
  await mouse('mouseMoved',geometry.start,0);
  assert(await evaluate('!' + handle + '.hidden'), 'Divider did not receive hover: ' + JSON.stringify(geometry));
  await mouse('mousePressed',geometry.start,1);
  try {
    assert(await evaluate(handle + ".hasAttribute('data-dragging')"), 'Divider did not capture the press: ' + JSON.stringify(geometry));
    await mouse('mouseMoved',geometry.end,1);
    const arrived = await evaluate(metrics);
    await until('Holding the resize handle at the right edge', async () => {
      const current = await evaluate(metrics);
      if (current[0] > arrived[0] + 28 && current[1] > arrived[1] + 12) return true;
      throw Error(JSON.stringify({geometry, arrived, current}));
    }, 8000);
  } finally {
    await mouse('mouseReleased',geometry.end,0);
  }
  const stopped = await evaluate(metrics);
  await sleep(220);
  assert.deepEqual(await evaluate(metrics), stopped, 'Table continued resizing after releasing the mouse');
}

function respondToSaveDialog(pid, name, {cancel = false, chosenName = ''} = {}) {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'windows-save-dialog.ps1');
  const args = ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,
    '-ProcessId',String(pid),'-InitialName',name];
  if (cancel) args.push('-Cancel');
  if (chosenName) args.push('-ChosenName', chosenName);
  execFileSync('powershell.exe', args, {timeout:30000, stdio:'inherit'});
}

async function exportFromPanel(send, evaluate, pid, format, name, images, dialog = {}) {
  if (format === 'markdown') {
    const point = await evaluate("(() => { const button = document.querySelector('button[data-type=ink-export]'); button.scrollIntoView({block:'nearest',inline:'nearest'}); const r = button.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()");
    await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...point});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',buttons:0,clickCount:1,...point});
  } else {
    const key = format === 'pdf' ? 'P' : 'E';
    await shortcut(send, key, 'Key' + key, key.charCodeAt(0), 10);
  }
  await until('Export panel did not select ' + format, () => evaluate(
    "document.querySelector('#export-panel').open && document.querySelector('#export-panel input[name=format]:checked').value === " + JSON.stringify(format)));
  await evaluate(`(() => {
    document.querySelector('#export-name').value = ${JSON.stringify(name)};
    const images = document.querySelector('#export-images');
    if (images.checked !== ${images}) images.click();
    document.querySelector('#export-panel button[type=submit]').click();
  })()`);
  respondToSaveDialog(pid, name, dialog);
  const target = path.join(work, dialog.chosenName || name);
  if (dialog.cancel) {
    await assert.rejects(readFile(target), {code:'ENOENT'}, 'Canceling the native dialog wrote a file');
    return;
  }
  try {
    return await until('File was not exported as ' + target, () => readFile(target), 50000);
  } catch (error) {
    console.error('Native export directory:', await readdir(work));
    throw error;
  }
}

async function checkExports(send, evaluate, pid, expectedText) {
  for (const ext of ['html', 'pdf']) {
    const file = await exportFromPanel(send, evaluate, pid, ext, '工作记录.' + ext, true);
    if (ext === 'html') {
      const html = file.toString();
      for (const fragment of ['中文工作记录', expectedText, '<table', 'data:image/svg+xml', 'data:image/png']) assert(html.includes(fragment), fragment);
      assert(!html.includes('contenteditable='));
    } else {
      assert(file.subarray(0, 5).toString() === '%PDF-');
      assert([...file.toString('latin1').matchAll(/\/Type\s*\/Page\b/g)].length >= 2, 'PDF should have multiple pages');
    }
  }
}

async function checkExportOptions(send, evaluate, pid) {
  const test = await readFile(new URL('./relative-images.js', import.meta.url), 'utf8');
  const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMIaXgAAALgAbWLJyRIAAAAAElFTkSuQmCC';
  const file = path.join(work, 'sample.png');
  const photo = await readFile(file, 'base64');
  const samples = await evaluate(await readFile(new URL('./image-refresh.js', import.meta.url), 'utf8'));
  for (const color of ['blue','red']) {
    await writeFile(file, Buffer.from(samples[color], 'base64'));
    workspace(pid, 'refresh');
    await until('Stale inline image or preview: ' + color, () => evaluate("imageReloadCheck.ready('" + color + "')"));
    assert(await evaluate('imageReloadCheck.compact()'), 'Unexpected space below the image controls');
  }
  await writeFile(file, Buffer.from(photo, 'base64'));
  workspace(pid, 'refresh');
  await until('Restoring the photo changed the document', () => evaluate('imageReloadCheck.restored()'));
  assert.deepEqual(await readFile(documentPath), source);
  console.log('PASS Windows native refresh, same-size replacement pixels, open preview and compact footer');
  for (const [prefix, bytes] of [['..',dot],['../..',photo]]) {
    const folder = path.join(work,prefix,'maps');
    await mkdir(folder,{recursive:true});
    await writeFile(path.join(folder,'图 #1.png'), Buffer.from(bytes,'base64'));
  }
  await writeFile(path.join(scratch,'maps','note.txt'), 'sample');
  // Hold the promise in the page while WebView2 decodes the images. The CDP
  // awaitPromise handle alone can be collected between asynchronous requests.
  await evaluate('window.parentImageTest = (' + test + ')(...' + JSON.stringify([dot,photo]) +
    ').then(ok=>window.parentImageResult={ok},e=>window.parentImageResult={error:String(e)}); true');
  const parents = await until('Parent image display and export in WebView2', () => evaluate('window.parentImageResult'));
  assert.equal(parents.ok, true, parents.error);
  console.log('PASS WebView2 relative parent images, same names and embedded originals');
  await until('Diagram illustration did not render', () => evaluate("!!document.querySelector('.vditor-wysiwyg__preview svg')"));
  const canceled = '取消保存.md';
  await exportFromPanel(send, evaluate, pid, 'markdown', canceled, true, {cancel:true});
  await checkExports(send, evaluate, pid, '相对图片');
  const expected = await readFile(path.join(work, 'sample.png'));
  const copy = await exportFromPanel(send, evaluate, pid, 'markdown', '带图副本.md', true);
  await assert.rejects(readFile(path.join(work, canceled)), {code:'ENOENT'});
  assert(copy.toString().includes('data:image/png;base64,' + expected.toString('base64')), 'Standalone Markdown lost the original picture');
  const linked = await exportFromPanel(send, evaluate, pid, 'markdown', canceled, false, {chosenName:'保留路径.md'});
  assert.deepEqual(linked, source, 'Linked Markdown changed source text, BOM or newlines');
  const html = await exportFromPanel(send, evaluate, pid, 'html', '路径版.html', false);
  assert.match(html.toString(), /src="(?:\.\/)?sample\.png"/);
  const noPictures = await exportFromPanel(send, evaluate, pid, 'pdf', '无插图.pdf', false);
  assert.equal(noPictures.subarray(0, 5).toString(), '%PDF-');
  execFileSync('python', [fileURLToPath(new URL('./windows-export-pdf.py', import.meta.url)),
    path.join(work, '工作记录.pdf'), path.join(work, '无插图.pdf')], {stdio:'inherit'});
  assert.deepEqual(await readFile(documentPath), source, 'An export edited the source file');

  // A trusted document can send a paste event with a File but no native path.
  // This exercises the shared FileReader, WebView2 bridge and native asset writer together.
  await evaluate(`(() => {
    const body = document.querySelector('.vditor-wysiwyg [contenteditable=true]');
    body.focus();
    const range = document.createRange(); range.setStart(body.lastElementChild,0); range.collapse(true);
    getSelection().removeAllRanges(); getSelection().addRange(range);
    const transfer = new DataTransfer();
    const bytes = Uint8Array.from(atob(${JSON.stringify(expected.toString('base64'))}), c => c.charCodeAt(0));
    transfer.items.add(new File([bytes], '粘贴 #照片.png', {type:'image/png'}));
    body.dispatchEvent(new ClipboardEvent('paste', {clipboardData:transfer, bubbles:true, cancelable:true}));
  })()`);
  const relative = await until('Pasted image was not stored as a relative file', () => evaluate(`
    [...document.querySelectorAll('.vditor-wysiwyg img')].find(img => img.alt.includes('粘贴') && img.naturalWidth > 0)?.getAttribute('src')`));
  assert(decodeURIComponent(relative).startsWith('工作记录.assets/'), relative);
  assert.deepEqual(await readFile(path.join(work, decodeURIComponent(relative))), expected);
  await shortcut(send, 's', 'KeyS', 83);
  await until('Saved Markdown does not contain the pasted relative image', async () => {
    const saved = (await readFile(documentPath)).toString();
    return saved.includes('.assets/') && !saved.includes('data:image/');
  });
  console.log('PASS Windows export panel, Markdown/HTML/PDF options, original file preservation and relative pasted images');
}

function workspace(pid, action='state', decisions='') {
  const args = ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
    path.join(path.dirname(fileURLToPath(import.meta.url)),'windows-workspace.ps1'), '-ProcessId',String(pid),'-Action',action];
  if (decisions) args.push('-Decisions',decisions);
  const output = execFileSync('powershell.exe', args, {encoding:'utf8', timeout:45000});
  if (['tear','dropBody','dropForeign','dropOwnBody','merge'].includes(action)) console.log(action, output.trim());
  return action === 'state' || action === 'placement' ? JSON.parse(output.trim()) : undefined;
}

async function shortcut(send, key, code, vk, modifiers=2) {
  const event = {key,code,windowsVirtualKeyCode:vk,modifiers};
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',...event});
  await send('Input.dispatchKeyEvent',{type:'keyUp',...event});
}

async function checkWorkspace(send, pid, port, originalId) {
  const names = ['Drop A.md','Drop B.markdown'];
  const files = names.map(name => path.join(work,name));
  const paragraphs = Array.from({length:52}, (_, i) => 'Paragraph ' + i + ' for the window test.').join('\n\n');
  await Promise.all(files.map((file,i) => writeFile(file,'# ' + names[i] + '\n\n' + paragraphs + '\n')));
  const listPages = async () => (await (await fetch('http://127.0.0.1:'+port+'/json/list')).json())
    .filter(p => p.type === 'page' && p.url.startsWith('https://document.inkleaf.invalid/'));
  const data = {items:[],files,dragOperationsMask:1};
  for (const type of ['dragEnter','dragOver','drop']) await send('Input.dispatchDragEvent',{type,x:510,y:260,data});
  const pages = await until('Dragging two files did not create two tabs', async () => {
    const pages = (await listPages()).filter(p => p.id !== originalId);
    return pages.length === 2 && pages;
  });
  const sockets = [];
  async function attach(page) {
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    sockets.push(socket); await once(socket,'open');
    return cdpConnection(socket);
  }
  const evaluate = async (rpc,expression) => (await rpc('Runtime.evaluate',{expression,returnByValue:true})).result.value;
  const assertActive = async name => {
    await until('The one native window did not select '+name, () => {
      const titles = workspace(pid);
      return titles.length === 1 && titles[0].includes(name);
    });
  };
  const selectFromExplorer = file => execFileSync(exe,[file],{timeout:15000});
  try {
    const tabs = new Map();
    for (const page of pages) {
      const rpc = await attach(page);
      const title = await until('Dragged file did not render', () => evaluate(rpc,"document.querySelector('.vditor-wysiwyg h1')?.textContent"));
      tabs.set(title,rpc);
    }
    assert(tabs.has(names[0]) && tabs.has(names[1]));
    await assertActive(names[1]);
    workspace(pid,'group');
    console.log('PASS native Windows drag to group, collapse, expand');
    selectFromExplorer(files[0]);
    await assertActive(names[0]);
    assert.equal((await listPages()).length,3,'Opening an existing file duplicated a tab');
    await shortcut(tabs.get(names[0]),'Tab','Tab',9);
    await assertActive(names[1]);
    await shortcut(tabs.get(names[1]),'w','KeyW',87);
    await until('Ctrl+W must close only the selected tab',async () => (await listPages()).length === 2);
    await assertActive(names[0]);
    selectFromExplorer(files[1]);
    await assertActive(names[1]);
    const reopened = await until('Closed document could not reopen',async () => {
      const current=await listPages();
      return current.find(p => p.id!==originalId && !pages.some(old => old.id===p.id));
    });
    tabs.set(names[1],await attach(reopened));
    for (let i=0;i<2;i++) {
      selectFromExplorer(files[i]);
      await assertActive(names[i]);
      const rpc=tabs.get(names[i]);
      await until('Cannot edit reopened tab', () => evaluate(rpc,"window.ink?.ready && !!document.querySelector('.vditor-wysiwyg h1')"));
      await evaluate(rpc,`(() => { const h=document.querySelector('.vditor-wysiwyg h1'), area=h.closest('[contenteditable=true]');
        area.focus(); const range=document.createRange(); range.selectNodeContents(h); range.collapse(false);
        const sel=getSelection(); sel.removeAllRanges(); sel.addRange(range); return true; })()`);
      await rpc('Input.insertText',{text:' pending'});
      await until('Unsaved edit missing from tab', () => evaluate(rpc,"window.ink.snapshot().includes(' pending')"));
    }
    // Send mouse messages to the real Win32 tab strip even on unattended runners.
    // Keep this same CDP connection across the move to detect a recreated WebView.
    const moving=tabs.get(names[1]);
    workspace(pid,'arrange');
    await evaluate(moving,`(() => {
      const area=editor.vditor.wysiwyg.element,p=area.querySelectorAll('p')[25];
      p.scrollIntoView({block:'center'}); area.focus({preventScroll:true});
      getSelection().collapse(p.firstChild,p.firstChild.length);
    })()`);
    await moving('Input.insertText',{text:' merge-test-edit'});
    const readState=() => evaluate(moving,`({
      selected:getSelection().toString(), top:editor.vditor.wysiwyg.element.scrollTop,
      edited:window.ink.snapshot().includes(' merge-test-edit')})`);
    await until('Missing edit before detaching tab',async () => (await readState()).edited);
    await sleep(280);
    await evaluate(moving,`(() => {
      const node=[...editor.vditor.wysiwyg.element.querySelectorAll('p')].find(p=>p.textContent.includes('merge-test-edit')).firstChild;
      getSelection().setBaseAndExtent(node,0,node,9);
    })()`);
    const savedState=await readState();
    assert(savedState.top>50 && savedState.selected.length>0);
    workspace(pid,'tear');
    await until('Dragging a live tab to the desktop did not detach it',() => workspace(pid).length===2);
    workspace(pid,'arrange');
    workspace(pid,'dropBody');
    assert.equal(workspace(pid).length,2,'Dropping over a document body should cancel the move');
    workspace(pid,'dropForeign');
    assert.equal(workspace(pid).length,2,'Dropping over another application should cancel the move');
    workspace(pid,'merge');
    await assertActive(names[1]);
    const moved=await readState();
    assert.equal(moved.selected,savedState.selected,'Moving cleared the selection');
    assert(moved.edited && Math.abs(moved.top-savedState.top)<=3,'Moving reset text or reading position');
    assert((await listPages()).some(page => page.id===reopened.id),'Moving replaced the live WebView');
    workspace(pid,'maximize');
    await until('Could not maximize merged workspace', () => workspace(pid,'placement').maximized);
    workspace(pid,'dropOwnBody');
    assert.equal(workspace(pid).length,1,'Dropping in a maximized document should cancel the move');
    workspace(pid,'restore');
    await shortcut(moving,'z','KeyZ',90);
    await until('Moving cleared the undo history',async () => !(await readState()).edited);
    assert(await evaluate(moving,"window.ink.snapshot().includes(' pending')"),'Undo removed an unrelated edit');
    console.log('PASS native tab tear-off and merge retain the same live document, selection, scroll and undo');
    workspace(pid,'close','no,cancel');
    await until('Cancelling exit must preserve all three documents', async () => (await listPages()).length === 3);
    assert(await evaluate(tabs.get(names[0]),"window.ink.snapshot().includes(' pending')"),'Falsely discarded an earlier tab before exit completed');
    assert(!(await readFile(files[0],'utf8')).includes(' pending'));
    workspace(pid,'close','yes,no');
    await until('App exit did not save the chosen document',async () => (await readFile(files[0],'utf8')).includes(' pending'));
    assert(!(await readFile(files[1],'utf8')).includes(' pending'));
  } finally { for (const socket of sockets) socket.close(); }
}

async function checkDocumentEditing() {
  const diagramPosition = await readFile(new URL('./diagram-toolbar-position.js', import.meta.url), 'utf8');
  let originalSize, changedSize;
  await launchAndCheck(1, async (send, evaluate, pid) => {
    const links = await readFile(new URL('./link-panel.js', import.meta.url), 'utf8');
    await evaluate(`window.linkDraftTest = (async () => { const doc = window.ink.snapshot();
      try { return await (async () => { ${links} })(); } finally { window.ink.load(doc); }
    })().then(ok => window.linkCheck = {ok}, error => window.linkCheck = {error:String(error)}); true`);
    const result = await until('Editing and cancelling links in WebView2', () => evaluate('window.linkCheck'), 45000);
    assert.equal(result.ok, true, result.error);
    console.log('PASS link drafts, empty confirmations and undo in WebView2');
    await evaluate(await readFile(new URL('./document-scroll.js', import.meta.url), 'utf8'));
    const scroll = await until('Scrolling the benchmark document', () => evaluate('window.inkScrollReport'), 45000);
    assert(!scroll.error, scroll.error);
    console.log('Document scroll:', JSON.stringify(scroll));
    const before = workspace(pid, 'placement');
    await evaluate("document.querySelector('.vditor-wysiwyg [contenteditable=true],.vditor-wysiwyg[contenteditable=true]').focus()");
    await shortcut(send,'F11','F11',122,0);
    await until('F11 did not enter native fullscreen', () => !workspace(pid,'placement').caption);
    await evaluate("window.ink.find.open(false)");
    await shortcut(send,'Escape','Escape',27,0);
    await until('Escape did not close Find', () => evaluate("document.getElementById('document-find').hidden"));
    assert.equal(workspace(pid,'placement').caption,false,'Escape closed Find and fullscreen together');
    await shortcut(send,'Escape','Escape',27,0);
    await until('Escape did not restore the window', () => workspace(pid,'placement').caption);
    assert.deepEqual(workspace(pid,'placement'),before,'Fullscreen lost the original window placement');
    workspace(pid,'maximize');
    await until('Could not maximize the window', () => workspace(pid,'placement').maximized);
    await shortcut(send,'Escape','Escape',27,0);
    assert(workspace(pid,'placement').maximized,'Escape restored an ordinarily maximized window');
    await shortcut(send,'F11','F11',122,0);
    await until('Could not fullscreen a maximized window', () => !workspace(pid,'placement').caption);
    await shortcut(send,'Escape','Escape',27,0);
    await until('Escape lost the maximized state', () => workspace(pid,'placement').maximized);
    workspace(pid,'restore');
    await until('Could not restore the normal window', () => !workspace(pid,'placement').maximized);
    console.log('PASS Windows full-screen Escape, editor popover priority and normal/maximized window placement');
    for (const label of ['编辑代码', '收起代码']) {
      await until('Diagram toolbar placement: ' + label, () => evaluate(diagramPosition + '(' + JSON.stringify(label) + ')'));
      await evaluate("document.querySelector('.diagram-edit-toggle').click()");
    }
    await evaluate("document.querySelector('#open-settings').click()");
    assert(await evaluate("document.querySelector('#app-settings').open"), 'Settings did not open from the footer');
    await until('Settings did not load', () => evaluate("!document.querySelector('#setting-font-size').disabled"));
    if (process.env.ASSET_VERSION) {
      await until('Settings did not show the release version', async () =>
        (await evaluate("document.querySelector('#settings-version').textContent")) === '当前版本 ' + process.env.ASSET_VERSION);
    }
    originalSize = await evaluate("document.querySelector('#setting-font-size').value");
    changedSize = originalSize === '18' ? '16' : '18';
    await evaluate(`(() => {
      const field = document.querySelector('#setting-font-size');
      field.value = ${JSON.stringify(changedSize)};
      field.dispatchEvent(new Event('change', {bubbles:true}));
      document.querySelector('#app-settings').close();
    })()`);
    assert.deepEqual(await readFile(documentPath), source, 'Opening changed the document');
    await widenTableAtEdge(send, evaluate);
    await evaluate(`(() => {
      const area = document.querySelector('.vditor-wysiwyg [contenteditable=true]') || document.querySelector('.vditor-wysiwyg[contenteditable=true]');
      const p = [...area.querySelectorAll('p')].find(p => p.textContent.includes('测试目标段落'));
      area.focus();
      const range = document.createRange(); range.selectNodeContents(p); range.collapse(false);
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
    })()`);
    await send('Input.insertText', {text: marker});
    await until('Editor did not accept typed text', () => evaluate('window.ink.snapshot().includes(' + JSON.stringify(marker) + ')'));
    await checkExports(send, evaluate, pid, marker.trim());
    const key = {key: 's', code: 'KeyS', modifiers: 2, windowsVirtualKeyCode: 83};
    await send('Input.dispatchKeyEvent', {type:'rawKeyDown', ...key});
    await send('Input.dispatchKeyEvent', {type:'keyUp', ...key});
    await until('Ctrl+S did not update the file on disk', async () => (await readFile(documentPath, 'utf8')).includes(marker));
    const saved = await readFile(documentPath, 'utf8');
    assert(saved.startsWith('\uFEFF') && saved.includes('\r\n') && !/(?<!\r)\n/.test(saved), 'Encoding/newlines changed');
    for (const part of ['中文工作记录', '已打开', 'sample.png', '测试目标段落' + marker]) assert(saved.includes(part), part);
    const external = saved + '\r\n\r\n潮汐记录已更新\r\n';
    await writeFile(documentPath, external);
    await until('External modification not detected', () => evaluate(
      "!document.getElementById('external-file').hidden && !ink.snapshot().includes('潮汐记录已更新')"));
    assert(await evaluate(`(() => {
      const panel = document.getElementById('document-outline').getBoundingClientRect();
      const notice = document.getElementById('external-file').getBoundingClientRect();
      const top = editor.vditor.toolbar.element.getBoundingClientRect().bottom;
      return (!panel.width || (panel.top === top && notice.left >= panel.right)) &&
        notice.bottom <= editor.vditor.wysiwyg.element.parentElement.getBoundingClientRect().top;
    })()`), 'External change notice displaced the outline or covered the document');
    for (const type of ['rawKeyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', {type, key:'r', code:'KeyR', modifiers:2, windowsVirtualKeyCode:82});
    }
    await until('Ctrl+R did not reload the original file', () =>
      evaluate("window.ink.snapshot().includes('潮汐记录已更新') && document.querySelector('#status').textContent === '已保存'"));
    assert.equal(await readFile(documentPath,'utf8'), external);
    await checkRefreshButton(pid, evaluate, external);
    await evaluate("document.getElementById('open-history').click()");
    await until('No versions after saving and refreshing', () =>
      evaluate("document.querySelectorAll('#local-history nav button').length >= 3"));
    await evaluate("document.querySelectorAll('#local-history nav button')[1].click()");
    await until('Missing preview of the previous version', () =>
      evaluate("!document.querySelector('#local-history .ws-confirm').disabled"));
    await evaluate("document.getElementById('manage-history').click()");
    await until('Missing history usage', () => evaluate(`(() => {
      const box = document.getElementById('history-storage');
      return box.open && !box.textContent.includes('正在统计') && box.innerText;
    })()`)).then(usage => {
      assert.match(usage, /[1-9]\d* 份 · [0-9.,]+ (?:[KMG]i)?B/, usage);
    });
    assert(await evaluate("!document.querySelector('#history-storage [data-scope=current]').disabled"),
      await evaluate("document.getElementById('history-storage').innerText"));
    const confirmPoint = await evaluate(`(() => {
      const box = document.getElementById('history-storage');
      box.querySelector('[data-scope=all]').click();
      box.querySelector('.ws-foot button').click();
      box.querySelector('[data-scope=current]').click();
      const r = box.querySelector('.ws-foot button:last-child').getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...confirmPoint});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',buttons:0,clickCount:1,...confirmPoint});
    await until('Current history not cleared', () => evaluate("document.querySelectorAll('#local-history nav button').length===1 && document.querySelector('#history-storage [role=status]').textContent.includes('已清理')"));
    await evaluate("document.getElementById('history-storage').close(); document.getElementById('local-history').close()");
    console.log('PASS image viewer, Ctrl-click and current-file history cleanup');
  });
  await launchAndCheck(2, async (send, evaluate) => {
    await evaluate("document.querySelector('#open-settings').click()");
    await until('Preferences did not survive relaunch', () => evaluate(
      "document.querySelector('#setting-font-size').value === " + JSON.stringify(changedSize)));
    await evaluate(`(() => {
      const field = document.querySelector('#setting-font-size');
      field.value = ${JSON.stringify(originalSize)};
      field.dispatchEvent(new Event('change', {bubbles:true}));
      document.querySelector('#app-settings').close();
    })()`);
    assert(await evaluate('window.ink.snapshot().includes(' + JSON.stringify(marker) + ')'));
    assert(await evaluate("document.querySelector('.vditor-wysiwyg table').scrollWidth > document.querySelector('.vditor-wysiwyg table').clientWidth + 20"), 'Wider table did not survive save and reopen');
    await scrollOnTableDivider(send, evaluate);
  });
  console.log('PASS: packaged Windows x64 EXE opened, rendered, edited, saved, closed and reopened the Markdown file');
}

try {
  await mkdir(work,{recursive:true});
  await writeFile(documentPath, source);
  await writeFile(path.join(work, 'sample.png'), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAFMAAAApCAIAAADGaYLwAAAAdUlEQVR4nO3PwQnAMAwEQRfid7pLSW4n/aQDNyD8iogEA/c92Bnvug6b93NY6+/4vYCcnJycnPwzefG+vC95z3pycnJy8lBevC/vS96znpycnJw8lBfvy/uS96wnJycnJw/lxfvyvuQ968nJycnJQ3nxvrzvBsqvCcIlY3rZAAAAAElFTkSuQmCC', 'base64'));
  if (process.argv.includes('--selection-only')) {
    const {selectionDocument,writeSelectionImages,checkWindowsSelection}=await import('./windows-selection.mjs');
    await launchAndCheck('refresh', (send, evaluate, pid) => checkRefreshButton(pid, evaluate, source.toString()));
    await writeSelectionImages(work);
    for (const mixed of [false,true]) {
      await writeFile(documentPath,selectionDocument(mixed));
      await launchAndCheck('selection-'+mixed,(send,evaluate)=>checkWindowsSelection(send,evaluate,shortcut,until,documentPath,mixed));
    }
  } else if (process.argv.includes('--freeze-only')) {
    const test = await readFile(new URL('./table-freeze.js', import.meta.url), 'utf8');
    await launchAndCheck('freeze', async (send, evaluate, pid) => {
      workspace(pid, 'hover');
      await until('Windows tab did not show the full filename', async () =>
        await evaluate("document.querySelector('#document-tab-tip:not([hidden]) strong')?.textContent") === path.basename(documentPath));
      await evaluate('window.freezeTask = (async()=>{const doc=ink.snapshot();try{return await (async()=>{' +
        test + '})()} finally {ink.load(doc)}})().then(ok=>window.freezeTest={ok},e=>window.freezeTest={error:String(e)}); true');
      const result = await until('Frozen table test did not finish', () => evaluate('window.freezeTest'), 25000);
      assert.equal(result.ok, true, result.error);
      console.log('PASS tab tooltip, frozen rows and columns in WebView2');
    });
  } else if (process.argv.includes('--wheel-only')) {
    await launchAndCheck('wheel', scrollOnTableDivider);
  } else if (process.argv.includes('--export-only')) {
    await launchAndCheck('export', checkExportOptions);
  } else if (process.argv.includes('--workspace-only')) {
    await launchAndCheck(1, async (send, evaluate, pid, port, originalId) => {
      await checkWorkspace(send, pid, port, originalId);
      return true;
    });
  } else {
    await checkDocumentEditing();
  }
} finally {
  await rm(scratch, {recursive: true, force: true, maxRetries: 8, retryDelay: 300});
}

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace InkLeaf.Windows {
    internal sealed class EditorWindow : Form {
        private readonly MarkdownFile file;
        private readonly Action<string,string> open;
        private readonly DocumentResources resources;
        private readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = Int32.MaxValue };
        private readonly SemaphoreSlim saves = new SemaphoreSlim(1);
        private bool booted, ready, closing, mayClose, failed, wasReady;
        private string current, flushId;
        private TaskCompletionSource<string> pendingFlush;
        private TaskCompletionSource<string> pendingExport;
        private string exportId;
        private readonly string markdownFilter = "Markdown 文档|*.md;*.markdown;*.mdown;*.mkd;*.mkdn;*.mdwn|所有文件|*.*";
        internal EditorWindow(string path, string draft, Action<string,string> openDocument) {
            open = openDocument;
            file = new MarkdownFile(path);
            resources = new DocumentResources(file);
            current = draft ?? file.Saved;
            Width=1150; Height=800; MinimumSize=new Size(570,400);
            AutoScaleMode=AutoScaleMode.Dpi;
            StartPosition=FormStartPosition.CenterScreen;
            Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            Controls.Add(view);
            var menu = new MenuStrip();
            var docs = new ToolStripMenuItem("文件(&F)");
            Add(docs,"新建","Ctrl+N",() => open(null,null));
            Add(docs,"打开…","Ctrl+O",OpenDialog);
            Add(docs,"保存","Ctrl+S",() => Run(() => SaveDocumentAsync(false)));
            Add(docs,"另存为…","Ctrl+Shift+S",() => Run(() => SaveDocumentAsync(true)));
            docs.DropDownItems.Add(new ToolStripSeparator());
            Add(docs,"导出为 &HTML…","Ctrl+Shift+E",() => Run(() => ExportDocumentAsync(false)));
            Add(docs,"导出为 &PDF…","Ctrl+Shift+P",() => Run(() => ExportDocumentAsync(true)));
            docs.DropDownItems.Add(new ToolStripSeparator());
            Add(docs,"关闭","Ctrl+W",Close);
            var edit = new ToolStripMenuItem("编辑(&E)");
            Add(edit,"撤销","Ctrl+Z",() => Run(() => Script("window.ink.history('undo')")));
            Add(edit,"重做","Ctrl+Y",() => Run(() => Script("window.ink.history('redo')")));
            Add(edit,"查找…","Ctrl+F",() => Run(() => Script("window.ink.find.open(false)")));
            Add(edit,"替换…","Ctrl+H",() => Run(() => Script("window.ink.find.open(true)")));
            edit.DropDownItems.Add(new ToolStripSeparator());
            Add(edit,"设置…","Ctrl+,",() => Run(() => Script("window.ink?.settings?.open()")));
            var help = new ToolStripMenuItem("帮助(&H)");
            Add(help,"打开使用指南","",() => {
                open(null,File.ReadAllText(Path.Combine(resources.Assets,"Windows","快速上手.md")));
            });
            Add(help,"历史版本与下载","",() => External(new Uri("https://github.com/bigbrotherwei/InkLeaf/releases")));
            menu.Items.AddRange(new ToolStripItem[]{docs,edit,help}); Controls.Add(menu); MainMenuStrip=menu;
            FormClosing += OnClosing; Shown += (_, __) => Run(Initialize);
            UpdateInfo();
        }
        private static void Add(ToolStripMenuItem group,string label,string shortcut,Action invoke) {
            var item = new ToolStripMenuItem(label) { ShortcutKeyDisplayString = shortcut };
            item.Click += (_, __) => invoke(); group.DropDownItems.Add(item);
        }
        private async void Run(Func<Task> action) {
            try { await action(); } catch (Exception e) { if (!IsDisposed) MessageBox.Show(this,e.Message,"轻页",MessageBoxButtons.OK,MessageBoxIcon.Warning); }
        }
        private Task<string> Script(string code) {
            if (view.CoreWebView2 == null) throw new InvalidOperationException("编辑器尚未打开。");
            return view.CoreWebView2.ExecuteScriptAsync(code);
        }
        private async Task Initialize() {
            try {
                var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"InkLeaf","WebView2");
                var env = await CoreWebView2Environment.CreateAsync(null,profile);
                if (IsDisposed) return;
                await view.EnsureCoreWebView2Async(env);
                var core = view.CoreWebView2;
                core.Settings.AreHostObjectsAllowed=false;
                core.Settings.AreBrowserAcceleratorKeysEnabled=false;
                core.Settings.IsStatusBarEnabled=false;
                core.Settings.AreDefaultContextMenusEnabled=false;
                core.Settings.IsZoomControlEnabled=false;
                core.Settings.IsBuiltInErrorPageEnabled=false;
                resources.Install(core);
                core.NavigationStarting += (_, e) => { if (e.Uri != DocumentResources.Page || booted) e.Cancel=true; };
                core.FrameNavigationStarting += (_, e) => e.Cancel=true;
                core.NewWindowRequested += (_, e) => e.Handled=true;
                core.DownloadStarting += (_, e) => e.Cancel=true;
                core.PermissionRequested += (_, e) => {
                    e.State = e.Uri == DocumentResources.Page && e.IsUserInitiated && e.PermissionKind == CoreWebView2PermissionKind.ClipboardRead
                        ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
                    e.SavesInProfile = false;
                };
                core.ProcessFailed += (_, e) => {
                    if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                        e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) {
                        failed=true; ready=false;
                        pendingFlush?.TrySetException(new IOException("编辑器进程意外退出。"));
                        pendingExport?.TrySetException(new IOException("编辑器进程意外退出。"));
                        MessageBox.Show(this,"编辑器意外退出。可以使用「文件 → 另存为」保存已接收的文字。","轻页");
                    }
                };
                core.WebMessageReceived += (_, e) => {
                    if (e.Source != DocumentResources.Page || IsDisposed) return;
                    var message = e.WebMessageAsJson;
                    if (message == "\"openDropped\"") {
                        var files = (e.AdditionalObjects ?? Array.Empty<object>()).OfType<CoreWebView2File>().Select(f => f.Path)
                            .Where(p => File.Exists(p) && IsMarkdown(p)).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
                        BeginInvoke((Action)(() => { foreach (var path in files) open(path,null); }));
                        return;
                    }
                    BeginInvoke((Action)(() => Run(() => Receive(message))));
                };
                core.Navigate(DocumentResources.Page);
            } catch (WebView2RuntimeNotFoundException) {
                failed=true;
                if (MessageBox.Show(this,"轻页需要 Microsoft Edge WebView2 运行时。要打开微软官方下载页吗？","轻页",MessageBoxButtons.YesNo) == DialogResult.Yes)
                    External(new Uri("https://developer.microsoft.com/microsoft-edge/webview2/"));
                Close();
            } catch { failed=true; throw; }
        }
        private void OpenDialog() {
            using (var dialog=new OpenFileDialog { Filter=markdownFilter, Multiselect=true, CheckFileExists=true }) {
                if (dialog.ShowDialog(this) == DialogResult.OK) foreach (var p in dialog.FileNames) open(p,null);
            }
        }
        private async Task Receive(string message) {
            var data=json.Deserialize<Dictionary<string,object>>(message);
            if (data == null || !data.TryGetValue("type", out var kind)) return;
            string get(string name) => data.TryGetValue(name,out var value) ? value as string : null;
            switch (kind as string) {
                case "boot":
                    if (booted) return; booted=true;
                    var loaded=await Script("(() => {window.ink.load("+json.Serialize(current)+");return window.ink.ready})()");
                    if (loaded!="true") throw new InvalidOperationException("文档未能载入编辑器。");
                    ready=wasReady=true; UpdateInfo(); view.Focus(); break;
                case "flushed":
                    if (get("id")==flushId && get("value")!=null) pendingFlush?.TrySetResult(get("value"));
                    break;
                case "flushError":
                    if (get("id")==flushId) pendingFlush?.TrySetException(new IOException(get("message")??"编辑器暂时无法保存。"));
                    break;
                case "exported":
                    if (get("id")==exportId && get("value")!=null) pendingExport?.TrySetResult(get("value"));
                    break;
                case "exportError":
                    if (get("id")==exportId) pendingExport?.TrySetException(new IOException(get("message")??"无法导出文档。"));
                    break;
                case "edit":
                    if (ready && get("value")!=null) {
                        bool before=current!=file.Saved;
                        current=get("value");
                        if (before!=(current!=file.Saved)) UpdateInfo();
                    }
                    break;
                case "settingsGet": await RefreshSettings(); break;
                case "settingsSave":
                    if (data.TryGetValue("value", out var prefs) && prefs is Dictionary<string,object>) {
                        string serialized=json.Serialize(prefs);
                        if (serialized.Length > 1024) break;
                        using (var key=Registry.CurrentUser.CreateSubKey(@"Software\InkLeaf")) {
                            key.SetValue("EditorPreferences",serialized,RegistryValueKind.String);
                        }
                        foreach (var window in Application.OpenForms.OfType<EditorWindow>().ToArray()) {
                            if (window.booted && !window.IsDisposed) await window.RefreshSettings();
                        }
                    }
                    break;
                case "settingsCheckUpdates": External(new Uri("https://github.com/bigbrotherwei/InkLeaf/releases")); break;
                case "new": open(null,null); break;
                case "open": OpenDialog(); break;
                case "close": Close(); break;
                case "save": await SaveDocumentAsync(false); break;
                case "saveAs": await SaveDocumentAsync(true); break;
                case "exportHTML": case "exportPDF": await ExportDocumentAsync(Equals(kind,"exportPDF")); break;
                case "image": if (ready) await PickImage(); break;
                case "link":
                    if (Uri.TryCreate(get("url"),UriKind.Absolute,out var uri)) {
                        if (uri.Host == DocumentResources.Host) {
                            var local=resources.LocalPath(uri);
                            if (local!=null && IsMarkdown(local)) open(local,null);
                        } else External(uri);
                    }
                    break;
                case "zoomIn": case "zoomOut": case "zoomReset":
                    var factor=view.ZoomFactor;
                    view.ZoomFactor=Equals(kind,"zoomReset") ? 1 : Math.Max(.5,Math.Min(2,Math.Round(factor + (Equals(kind,"zoomIn")?.1:-.1),1)));
                    UpdateInfo(); break;
            }
        }
        private async Task RefreshSettings() {
            using (var key=Registry.CurrentUser.OpenSubKey(@"Software\InkLeaf")) {
                string stored=key?.GetValue("EditorPreferences") as string;
                var prefs=new Dictionary<string,object>();
                if (!String.IsNullOrEmpty(stored) && stored.Length <= 1024) {
                    try { prefs=json.Deserialize<Dictionary<string,object>>(stored) ?? prefs; }
                    catch (ArgumentException) { /* An invalid preference falls back to the editor defaults. */ }
                    catch (InvalidOperationException) { }
                }
                var host=new {version=Application.ProductVersion.Split('+')[0],updates="releases"};
                await Script("window.ink?.settings?.apply("+json.Serialize(prefs)+","+json.Serialize(host)+")");
            }
        }
        private static void External(Uri url) {
            if ((url.Scheme=="https" || url.Scheme=="http") && String.IsNullOrEmpty(url.UserInfo) || url.Scheme=="mailto")
                Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute=true });
        }
        private async Task PickImage() {
            using (var dialog = new OpenFileDialog { Filter="图片文件|*.png;*.jpg;*.jpeg;*.gif;*.webp;*.bmp;*.avif",CheckFileExists=true }) {
                if (dialog.ShowDialog(this)!=DialogResult.OK) return;
                var path=dialog.FileName;
                if (!DocumentResources.ImageTypes.TryGetValue(Path.GetExtension(path),out var mime)) return;
                string source=null;
                if (file.PathName!=null) {
                    string folder=Path.GetDirectoryName(file.PathName).TrimEnd('\\')+"\\";
                    if (path.StartsWith(folder,StringComparison.OrdinalIgnoreCase)) {
                        string relative=path.Substring(folder.Length).Replace('\\','/');
                        var uri=new Uri(new Uri(DocumentResources.Page),String.Join("/",relative.Split('/').Select(Uri.EscapeDataString)));
                        if (resources.LocalPath(uri)!=null) source=relative;
                    }
                }
                if (source==null) source="data:"+mime+";base64,"+Convert.ToBase64String(File.ReadAllBytes(path));
                await Script("window.ink.insertImage("+json.Serialize(source)+","+json.Serialize(Path.GetFileNameWithoutExtension(path))+")");
            }
        }
        private void UpdateInfo() {
            string name=file.PathName==null?"未命名":Path.GetFileName(file.PathName);
            bool dirty=current!=file.Saved;
            Text=(dirty?"* ":"")+name+" — 轻页";
            if (ready) Run(()=>Script("window.ink.setDocumentInfo("+json.Serialize(name)+","+(dirty?"false":file.PathName==null?"null":"true")+","+Math.Round(view.ZoomFactor*100)+")"));
        }
        private async Task<string> Flush() {
            if (failed) throw new IOException("编辑器已关闭。请通过「另存为」保存已经同步的文字副本。");
            if (!ready) throw new InvalidOperationException("正在打开文档，请稍后保存。");
            var reply=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            pendingFlush=reply; flushId=Guid.NewGuid().ToString("N");
            try {
                view.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { type="flush",id=flushId }));
                if (await Task.WhenAny(reply.Task,Task.Delay(15000))!=reply.Task) throw new TimeoutException("编辑器尚未准备好，请稍后重试。");
                return await reply.Task;
            } finally { flushId=null; pendingFlush=null; }
        }
        private async Task<bool> SaveDocumentAsync(bool saveAs) {
            await saves.WaitAsync();
            try {
                if (failed && (!saveAs || !wasReady)) throw new IOException("编辑器当前不可用。已同步的文字可通过「另存为」恢复。");
                string name=file.PathName;
                if (saveAs || name==null) {
                    using (var dialog=new SaveFileDialog { Filter=markdownFilter,DefaultExt="md",FileName=name==null?"未命名.md":Path.GetFileName(name),
                                InitialDirectory=name==null?"":Path.GetDirectoryName(name),OverwritePrompt=true }) {
                        if (dialog.ShowDialog(this)!=DialogResult.OK) return false;
                        name=dialog.FileName;
                    }
                }
                if (file.HasExternalChanges(name) && MessageBox.Show(this,"磁盘上的文档已经改变。覆盖它吗？","轻页",MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes) return false;
                string content=failed ? current : await Flush();
                file.Save(name,content);
                UpdateInfo();
                if (ready) await Script("window.ink.showSavedNotice()");
                return true;
            } finally { saves.Release(); }
        }
        private static bool IsMarkdown(string path) =>
            new[]{".md",".markdown",".mdown",".mkd",".mkdn",".mdwn"}.Contains(Path.GetExtension(path),StringComparer.OrdinalIgnoreCase);

        private async Task ExportDocumentAsync(bool pdf) {
            if (!ready || failed || pendingExport!=null) return;
            string ext=pdf ? "pdf" : "html", title=Path.GetFileNameWithoutExtension(file.PathName) ?? "未命名";
            using (var dialog=new SaveFileDialog { Filter=ext.ToUpperInvariant()+" 文件|*."+ext, DefaultExt=ext, FileName=title+"."+ext,
                    InitialDirectory=file.PathName==null ? "" : Path.GetDirectoryName(file.PathName), OverwritePrompt=true }) {
                if (dialog.ShowDialog(this)!=DialogResult.OK) return;
                var destination=dialog.FileName;
                if (!String.Equals(Path.GetExtension(destination),"."+ext,StringComparison.OrdinalIgnoreCase) ||
                    String.Equals(destination,file.PathName,StringComparison.OrdinalIgnoreCase)) throw new IOException("请选择独立的 ."+ext+" 文件。");
                var reply=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
                pendingExport=reply; exportId=Guid.NewGuid().ToString("N");
                string temp=Path.Combine(Path.GetDirectoryName(destination),".inkleaf-"+Guid.NewGuid().ToString("N")+"."+ext);
                try {
                    view.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { type="export",id=exportId,title }));
                    if (await Task.WhenAny(reply.Task,Task.Delay(60000))!=reply.Task) throw new IOException("导出文档超时。");
                    string html=await reply.Task;
                    if (pdf) await PrintDocumentAsync(html,temp);
                    else File.WriteAllText(temp,html,new System.Text.UTF8Encoding(false));
                    if (File.Exists(destination)) File.Replace(temp,destination,null);
                    else File.Move(temp,destination);
                } finally {
                    pendingExport=null; exportId=null;
                    if (File.Exists(temp)) File.Delete(temp);
                }
            }
        }

        private async Task PrintDocumentAsync(string html, string output) {
            const string page="https://export.inkleaf.invalid/document";
            using (var print=new WebView2 { Size=new Size(800,1060), TabStop=false, Location=new Point(-2000,0) }) {
                Controls.Add(print);
                await print.EnsureCoreWebView2Async(view.CoreWebView2.Environment);
                var core=print.CoreWebView2;
                core.Settings.IsScriptEnabled=false;
                core.Settings.AreHostObjectsAllowed=false;
                core.Settings.IsWebMessageEnabled=false;
                ulong? navigation=null;
                core.NavigationStarting+=(_,e)=> { if (e.Uri==page) navigation=e.NavigationId; else e.Cancel=true; };
                core.FrameNavigationStarting+=(_,e)=>e.Cancel=true;
                core.NewWindowRequested+=(_,e)=>e.Handled=true;
                core.AddWebResourceRequestedFilter(page,CoreWebView2WebResourceContext.Document);
                core.WebResourceRequested+=(_,e)=>e.Response=core.Environment.CreateWebResourceResponse(
                    new MemoryStream(System.Text.Encoding.UTF8.GetBytes(html)),200,"OK","Content-Type: text/html; charset=utf-8");
                var loaded=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                core.NavigationCompleted+=(_,e)=> { if (e.NavigationId==navigation) loaded.TrySetResult(e.IsSuccess); };
                core.Navigate(page);
                if (await Task.WhenAny(loaded.Task,Task.Delay(45000))!=loaded.Task || !await loaded.Task) throw new IOException("PDF 排版未完成。");
                // CDP waits for the print document's actual fonts rather than the editor's fonts.
                await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate","{\"expression\":\"document.fonts.ready.then(() => true)\",\"awaitPromise\":true,\"returnByValue\":true}");
                var settings=core.Environment.CreatePrintSettings();
                settings.ShouldPrintBackgrounds=true; settings.ShouldPrintHeaderAndFooter=false;
                var printing=core.PrintToPdfAsync(output,settings);
                if (await Task.WhenAny(printing,Task.Delay(120000))!=printing || !await printing) throw new IOException("无法生成 PDF 文件。");
            }
        }
        private async void OnClosing(object sender, FormClosingEventArgs e) {
            if (mayClose || (!wasReady && (!booted || failed))) return;
            e.Cancel=true;
            if (closing || pendingExport!=null) return;
            closing=true;
            try {
                await saves.WaitAsync();
                string content;
                try { content=failed ? current : await Flush(); } finally { saves.Release(); }
                if (failed || content!=file.Saved) {
                    var prompt = failed ? "编辑器异常退出，最后的输入可能尚未同步。要另存已经收到的文字吗？" : "保存对「"+(Path.GetFileName(file.PathName)??"未命名")+"」的更改吗？";
                    var answer=MessageBox.Show(this,prompt,"轻页",MessageBoxButtons.YesNoCancel,MessageBoxIcon.Question);
                    if (answer==DialogResult.Cancel || (answer==DialogResult.Yes && !await SaveDocumentAsync(failed))) return;
                }
                mayClose=true;
                BeginInvoke((Action)Close);
            } catch (Exception error) { MessageBox.Show(this,error.Message,"轻页"); }
            finally { closing=false; }
        }
    }
}

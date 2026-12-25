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
    internal sealed class EditorPage : UserControl {
        private readonly MarkdownFile file;
        internal readonly string TabKey = Guid.NewGuid().ToString("N");
        internal EditorWindow.TabGroup Group;
        private string checkedStamp;
        internal Task ShowGroups(object data) => Script("ink.workspace.showGroups(" + json.Serialize(data) + ")");
        internal EditorWindow Host { get; set; }
        internal string PathName => file.PathName;
        private static int untitledCount;
        private readonly string untitledName;
        internal string NameInTabs => Path.GetFileName(file.PathName) ?? untitledName;
        private string freezeState = "";
        private const string FreezeKey = @"Software\InkLeaf\TableFreeze";
        private string FreezePreference(string value = null) {
            if (PathName == null) return "";
            try {
                using (var sha = System.Security.Cryptography.SHA256.Create()) {
                    var bytes = System.Text.Encoding.UTF8.GetBytes(Path.GetFullPath(PathName).ToUpperInvariant());
                    var id = BitConverter.ToString(sha.ComputeHash(bytes));
                    if (value == null) {
                        using (var key = Registry.CurrentUser.OpenSubKey(FreezeKey))
                            return key?.GetValue(id) as string ?? "";
                    }
                    using (var key = Registry.CurrentUser.CreateSubKey(FreezeKey)) {
                        if (value == "") key.DeleteValue(id, false);
                        else key.SetValue(id, value, RegistryValueKind.String);
                    }
                }
            } catch (Exception e) when (e is IOException || e is UnauthorizedAccessException || e is System.Security.SecurityException) {
                // Keep view preferences in memory if this profile is read-only.
            }
            return "";
        }
        internal void ShowTabTip(EditorPage page, double x = 0) {
            if (!ready || IsDisposed || Disposing) return;
            var folder = page?.PathName == null ? "" : Path.GetDirectoryName(page.PathName);
            var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            if (home.Length > 0 && (folder.Equals(home, StringComparison.OrdinalIgnoreCase) ||
                folder.StartsWith(home + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)))
                folder = "~" + folder.Substring(home.Length);
            var args = json.Serialize(new object[]{page?.NameInTabs, folder, x});
            Run(() => Script("window.ink?.tabTip?.(..." + args + ")"));
        }
        internal bool IsDirty => current != file.Saved;
        private readonly DocumentResources resources;
        private readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = Int32.MaxValue };
        private readonly SemaphoreSlim saves = new SemaphoreSlim(1);
        private bool booted, ready, failed, wasReady;
        private string current, flushId;
        private TaskCompletionSource<string> pendingFlush;
        private TaskCompletionSource<string> pendingExport;
        private string exportId;
        private readonly string markdownFilter = "Markdown 文档|*.md;*.markdown;*.mdown;*.mkd;*.mkdn;*.mdwn|所有文件|*.*";
        internal EditorPage(EditorWindow host, string path, string draft) {
            Host = host;
            file = new MarkdownFile(path);
            if (path == null) {
                int number = ++untitledCount;
                untitledName = number == 1 ? "未命名" : "未命名 " + number;
            }
            resources = new DocumentResources(file);
            current = draft ?? file.Saved;
            Dock = DockStyle.Fill;
            Controls.Add(view);
        }
        internal void Start() => Run(Initialize);
        internal void FocusEditor() { if (ready && !IsDisposed) view.Focus(); }
        private async void Run(Func<Task> action) {
            try { await action(); } catch (Exception e) { if (!IsDisposed) MessageBox.Show(Host,e.Message,"轻页",MessageBoxButtons.OK,MessageBoxIcon.Warning); }
        }
        internal Task<string> Script(string code) {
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
                        MessageBox.Show(Host,"编辑器意外退出。可以使用「文件 → 另存为」保存已接收的文字。","轻页");
                    }
                };
                core.WebMessageReceived += (_, e) => {
                    if (e.Source != DocumentResources.Page || IsDisposed) return;
                    var message = e.WebMessageAsJson;
                    if (message == "\"openDropped\"") {
                        var files = (e.AdditionalObjects ?? Array.Empty<object>()).OfType<CoreWebView2File>().Select(f => f.Path)
                            .Where(p => File.Exists(p) && IsMarkdown(p)).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
                        BeginInvoke((Action)(() => { foreach (var path in files) Host.Open(path); }));
                        return;
                    }
                    BeginInvoke((Action)(() => Run(() => Receive(message))));
                };
                core.Navigate(DocumentResources.Page);
            } catch (WebView2RuntimeNotFoundException) {
                failed=true;
                if (MessageBox.Show(Host,"轻页需要 Microsoft Edge WebView2 运行时。要打开微软官方下载页吗？","轻页",MessageBoxButtons.YesNo) == DialogResult.Yes)
                    External(new Uri("https://developer.microsoft.com/microsoft-edge/webview2/"));
                Host.CloseDocument(this);
            } catch { failed=true; throw; }
        }
        internal void OpenDialog() {
            using (var dialog=new OpenFileDialog { Filter=markdownFilter, Multiselect=true, CheckFileExists=true }) {
                if (dialog.ShowDialog(Host) == DialogResult.OK) foreach (var p in dialog.FileNames) Host.Open(p);
            }
        }
        private async Task Receive(string message) {
            var data=json.Deserialize<Dictionary<string,object>>(message);
            if (data == null || !data.TryGetValue("type", out var kind)) return;
            string get(string name) => data.TryGetValue(name,out var value) ? value as string : null;
            switch (kind as string) {
                case "boot":
                    if (booted) return; booted=true;
                    freezeState = FreezePreference();
                    var loaded=await Script("(() => {window.ink.load("+json.Serialize(current)+",null,0,"+json.Serialize(freezeState)+");return window.ink.ready})()");
                    if (loaded!="true") throw new InvalidOperationException("文档未能载入编辑器。");
                    ready=wasReady=true; UpdateInfo(); if (Host.ActiveDocument == this && Host.ContainsFocus) FocusEditor(); break;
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
                case "tableFreeze":
                    var freezes = get("value");
                    if (freezes != null && freezes.Length <= 65536) {
                        freezeState = freezes;
                        FreezePreference(freezeState);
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
                        foreach (var page in EditorWindow.Documents.ToArray()) {
                            if (page.booted && !page.IsDisposed) await page.RefreshSettings();
                        }
                    }
                    break;
                case "settingsCheckUpdates": await DesktopUpdater.CheckAsync(Host); break;
                case "settingsAutoUpdates":
                    if (data.TryGetValue("enabled", out var enabled) && enabled is bool setting) {
                        DesktopUpdater.Automatic = setting;
                        foreach (var page in EditorWindow.Documents.ToArray())
                            if (page.booted && !page.IsDisposed) await page.RefreshSettings();
                    }
                    break;
                case "new": Host.Open(null); break;
                case "open": OpenDialog(); break;
                case "close": Host.CloseDocument(this); break;
                case "nextTab": Host.Cycle(1); break;
                case "previousTab": Host.Cycle(-1); break;
                case "toggleFullscreen": if (Host.ActiveDocument == this) Host.ToggleFullscreen(); break;
                case "exitFullscreen": if (Host.ActiveDocument == this) Host.ExitFullscreen(); break;
                case "save": await SaveDocumentAsync(false); break;
                case "reload": await ReloadDocumentAsync(); break;
                case "tabGroups":
                    if (Host.ActiveDocument == this && data.TryGetValue("color",out var tint) && tint is int color &&
                        data.TryGetValue("keys",out var keys) && keys is System.Collections.IEnumerable values)
                        Host.AssignGroup(get("id"),get("name"),color,values.OfType<string>().ToArray());
                    break;
                case "checkFile":
                    if (PathName == null || saves.CurrentCount == 0 || Host.ActiveDocument != this) break;
                    try {
                        var info = new FileInfo(PathName);
                        if (!info.Exists) break;
                        string stamp = info.LastWriteTimeUtc.Ticks + "-" + info.Length;
                        if (stamp != checkedStamp) {
                            var external = file.HasExternalChanges(PathName);
                            checkedStamp = stamp;
                            await Script("ink.workspace.changed(" + json.Serialize(external ? stamp : null) + ")");
                        }
                    } catch (IOException) { } catch (UnauthorizedAccessException) { }
                    break;
                case "historyStorage": {
                    var storedPath = PathName;
                    if (storedPath == null) break;
                    var remove = get("remove");
                    object usage = null;
                    try { usage = await Task.Run(() => new LocalVersions(storedPath).Storage(remove)); }
                    catch (IOException) { } catch (UnauthorizedAccessException) { }
                    if (!IsDisposed && PathName == storedPath)
                        await Script("ink.workspace.historyStorage(" + json.Serialize(usage) + ")");
                    break;
                }
                case "historyList": case "historyRead": case "historyBackup":
                    if (PathName == null) break;
                    var versions = new LocalVersions(PathName);
                    string versionId = get("id");
                    if ((string)kind == "historyList")
                        await Script("ink.workspace.historyData(" + json.Serialize(versions.Ids()) + ")");
                    else if ((string)kind == "historyRead")
                        await Script("ink.workspace.showVersion(" + json.Serialize(versionId) + "," +
                                     json.Serialize(versions.Read(versionId)) + ")");
                    else {
                        bool success = false;
                        try {
                            if (get("value") != null && versions.Ids().Contains(versionId)) {
                                versions.Record(get("value"),"restore");
                                success = true;
                            }
                        } catch (IOException) { } catch (UnauthorizedAccessException) { }
                        await Script("ink.workspace.backedUp(" + json.Serialize(versionId) + "," + json.Serialize(success) + ")");
                    }
                    break;
                case "saveAs": await SaveDocumentAsync(true); break;
                case "exportHTML": case "exportPDF": await OpenExport(Equals(kind,"exportPDF") ? "pdf" : "html"); break;
                case "exportDocument":
                    if (data.TryGetValue("images", out var images) && images is bool include)
                        await ExportDocumentAsync(get("format"), get("name"), include);
                    break;
                case "prepareImageDocument":
                    bool prepared = false;
                    try { prepared = file.PathName != null || await SaveDocumentAsync(false); }
                    finally { await Script("window.ink.imageDocumentReady(" + json.Serialize(get("id")) + "," + json.Serialize(prepared) + ")"); }
                    break;
                case "storeImage":
                    string relative = null, error = null;
                    try { relative = await Task.Run(() => resources.StoreTransferredImage(get("name"), get("data"))); }
                    catch (Exception e) { error = e.Message; }
                    await Script("window.ink.imageStored(" + json.Serialize(get("id")) + "," + json.Serialize(relative) + "," + json.Serialize(error) + ")");
                    break;
                case "image": if (ready) await PickImage(); break;
                case "link":
                    if (Uri.TryCreate(get("url"),UriKind.Absolute,out var uri)) {
                        if (uri.Host == DocumentResources.Host) {
                            var local=resources.LocalPath(uri);
                            if (local!=null && IsMarkdown(local)) Host.Open(local);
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
                var host=new {version=Application.ProductVersion.Split('+')[0],updates="desktop",automaticUpdates=DesktopUpdater.Automatic};
                await Script("window.ink?.settings?.apply("+json.Serialize(prefs)+","+json.Serialize(host)+")");
            }
        }
        internal static void External(Uri url) {
            if ((url.Scheme=="https" || url.Scheme=="http") && String.IsNullOrEmpty(url.UserInfo) || url.Scheme=="mailto")
                Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute=true });
        }
        private async Task PickImage() {
            using (var dialog = new OpenFileDialog { Filter="图片文件|" + String.Join(";",DocumentResources.InsertableImages.Select(type => "*" + type.Key)),CheckFileExists=true }) {
                if (dialog.ShowDialog(Host)!=DialogResult.OK) return;
                if (file.PathName == null && !await SaveDocumentAsync(false)) return;
                var path=dialog.FileName;
                string source=await Task.Run(() => resources.ImportPickedImage(path));
                await Script("window.ink.insertImage("+json.Serialize(source)+","+json.Serialize(Path.GetFileNameWithoutExtension(path))+")");
            }
        }
        private void UpdateInfo() {
            string name=NameInTabs;
            bool dirty=current!=file.Saved;
            Host.UpdateCaption(this);
            if (ready) Run(()=>Script("window.ink.setDocumentInfo("+json.Serialize(name)+","+(dirty?"false":file.PathName==null?"null":"true")+","+Math.Round(view.ZoomFactor*100)+","+json.Serialize(file.PathName != null)+")"));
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
        internal async Task ReloadDocumentAsync() {
            if (!ready || !await saves.WaitAsync(0)) return;
            try {
                string path = file.PathName;
                if (path == null) {
                    MessageBox.Show(Host, "请先保存当前文档，保存后就可以从磁盘重新加载。", "轻页");
                    return;
                }
                string expected = await Flush();
                if (expected != file.Saved && MessageBox.Show(Host,
                    "重新加载「" + Path.GetFileName(path) + "」？未保存的修改将丢失，此操作无法撤销。",
                    "轻页", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2)
                    != DialogResult.Yes) return;
                var fresh = await Task.Run(() => new MarkdownFile(path));
                if (fresh.Saved != expected) new LocalVersions(path).Record(expected,"reload");
                var applied = await Script("window.ink.reloadFromDisk(" + json.Serialize(fresh.Saved)
                                           + "," + json.Serialize(expected) + ")");
                if (applied != "true") throw new IOException("文档有新的编辑或编辑器未就绪，已停止重新加载。");
                checkedStamp = null;
                file.Adopt(fresh);
                current = file.Saved;
                UpdateInfo();
            } finally { saves.Release(); }
        }

        internal async Task<bool> SaveDocumentAsync(bool saveAs) {
            await saves.WaitAsync();
            try {
                if (failed && (!saveAs || !wasReady)) throw new IOException("编辑器当前不可用。已同步的文字可通过「另存为」恢复。");
                string name=file.PathName;
                if (saveAs || name==null) {
                    using (var dialog=new SaveFileDialog { Filter=markdownFilter,DefaultExt="md",FileName=name==null?"未命名.md":Path.GetFileName(name),
                                InitialDirectory=name==null?"":Path.GetDirectoryName(name),OverwritePrompt=true }) {
                        if (dialog.ShowDialog(Host)!=DialogResult.OK) return false;
                        name=dialog.FileName;
                    }
                }
                if (file.HasExternalChanges(name) && MessageBox.Show(Host,"磁盘上的文档已经改变。覆盖它吗？","轻页",MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes) return false;
                string content=failed || !wasReady ? current : await Flush();
                if (file.PathName == name && file.Saved != content) new LocalVersions(name).Record(file.Saved,"save");
                var oldPath = file.PathName;
                file.Save(name,content);
                if (oldPath != file.PathName) FreezePreference(freezeState);
                checkedStamp = null;
                UpdateInfo();
                if (ready) await Script("window.ink.showSavedNotice()");
                return true;
            } finally { saves.Release(); }
        }
        internal static bool IsMarkdown(string path) =>
            new[]{".md",".markdown",".mdown",".mkd",".mkdn",".mdwn"}.Contains(Path.GetExtension(path),StringComparer.OrdinalIgnoreCase);

        internal Task OpenExport(string format) => !ready || failed ? Task.CompletedTask :
            Script("window.ink.openExport(" + json.Serialize(format) + ")");

        private async Task ExportDocumentAsync(string format, string name, bool images) {
            if (!ready || failed || pendingExport!=null) return;
            string ext;
            switch (format) {
                case "markdown": ext = "md"; break;
                case "html": case "pdf": ext = format; break;
                default: throw new InvalidDataException("请选择有效的导出格式。");
            }
            if (String.IsNullOrWhiteSpace(name) || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                throw new InvalidDataException("请输入有效的文件名。");
            using (var dialog=new SaveFileDialog { Filter=ext.ToUpperInvariant()+" 文件|*."+ext, DefaultExt=ext, FileName=name,
                    InitialDirectory=file.PathName==null ? "" : Path.GetDirectoryName(file.PathName), OverwritePrompt=true }) {
                if (dialog.ShowDialog(Host)!=DialogResult.OK) return;
                var destination=dialog.FileName;
                if (!String.Equals(Path.GetExtension(destination),"."+ext,StringComparison.OrdinalIgnoreCase) ||
                    file.IsSource(destination)) throw new IOException("请选择独立的 ."+ext+" 文件，以保留原稿。");
                var reply=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
                pendingExport=reply; exportId=Guid.NewGuid().ToString("N");
                string temp=Path.Combine(Path.GetDirectoryName(destination),".inkleaf-"+Guid.NewGuid().ToString("N")+"."+ext);
                try {
                    string title = Path.GetFileNameWithoutExtension(destination);
                    string relativeBase = ExportRelativeBase(file.PathName, destination);
                    view.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { type="export",id=exportId,format,title,images,relativeBase }));
                    if (await Task.WhenAny(reply.Task,Task.Delay(60000))!=reply.Task) throw new IOException("导出文档超时。");
                    string content=await reply.Task;
                    if (format=="pdf") await PrintDocumentAsync(content,temp);
                    else if (format=="markdown") File.WriteAllBytes(temp,file.Encode(content));
                    else File.WriteAllText(temp,content,new System.Text.UTF8Encoding(false));
                    if (File.Exists(destination)) File.Replace(temp,destination,null);
                    else File.Move(temp,destination);
                } finally {
                    pendingExport=null; exportId=null;
                    if (File.Exists(temp)) File.Delete(temp);
                }
            }
        }

        internal static string ExportRelativeBase(string document, string destination) {
            if (document == null) return "";
            string source = Path.GetDirectoryName(Path.GetFullPath(document));
            string target = Path.GetDirectoryName(Path.GetFullPath(destination));
            if (String.Equals(source, target, StringComparison.OrdinalIgnoreCase)) return "";
            var sourceFolder = new Uri(source.TrimEnd('\\') + "\\");
            if (!String.Equals(Path.GetPathRoot(source), Path.GetPathRoot(target), StringComparison.OrdinalIgnoreCase))
                return sourceFolder.AbsoluteUri;
            var targetFolder = new Uri(target.TrimEnd('\\') + "\\");
            return targetFolder.MakeRelativeUri(sourceFolder).OriginalString;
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
        internal async Task<bool> ReviewCloseAsync() {
            if (pendingExport != null) {
                MessageBox.Show(Host,"导出正在进行，请完成后再关闭。","轻页");
                return false;
            }
            if (ready) {
                await saves.WaitAsync();
                try { current = await Flush(); } finally { saves.Release(); }
            }
            if (!IsDirty && !(failed && wasReady)) return true;
            Host.SelectDocument(this);
            string prompt = failed && wasReady ? "编辑器异常退出。要另存已经收到的文字吗？" :
                "保存对「" + NameInTabs + "」的更改吗？";
            var answer = MessageBox.Show(Host, prompt, "轻页", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question);
            if (answer == DialogResult.No) return true;
            return answer == DialogResult.Yes && await SaveDocumentAsync(failed);
        }
    }
}

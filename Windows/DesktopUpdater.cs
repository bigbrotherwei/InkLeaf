using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using InkLeaf.Update;

namespace InkLeaf.Windows {
    internal static class DesktopUpdater {
        private const string Api = "https://api.github.com/repos/bigbrotherwei/InkLeaf/releases?per_page=100";
        private const string Downloads = "https://github.com/bigbrotherwei/InkLeaf/releases/download/";
        private const string Preferences = @"Software\InkLeaf";
        private static readonly HttpClient Http = new HttpClient(new HttpClientHandler {AllowAutoRedirect=false}) {Timeout=TimeSpan.FromSeconds(90)};
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer {MaxJsonLength=8*1024*1024};
        private static bool busy;

        internal static bool Automatic {
            get { using (var key=Registry.CurrentUser.OpenSubKey(Preferences)) return Equals(key?.GetValue("AutomaticUpdates",0),1); }
            set { using (var key=Registry.CurrentUser.CreateSubKey(Preferences)) key.SetValue("AutomaticUpdates",value ? 1 : 0); }
        }
        private static bool Due() {
            using (var key=Registry.CurrentUser.OpenSubKey(Preferences)) {
                long last=key?.GetValue("LastUpdateCheck") is long ticks ? ticks : 0;
                long now=DateTime.UtcNow.Ticks;
                return last>now || now-last>=TimeSpan.TicksPerDay;
            }
        }
        private static void CheckedNow() {
            using (var key=Registry.CurrentUser.CreateSubKey(Preferences)) key.SetValue("LastUpdateCheck",DateTime.UtcNow.Ticks,RegistryValueKind.QWord);
        }
        internal sealed class Release {
            public string tag_name { get; set; }
            public bool draft { get; set; }
            public string body { get; set; }
            public Asset[] assets { get; set; }
        }
        internal sealed class Asset {
            public string name { get; set; }
            public string state { get; set; }
            public string browser_download_url { get; set; }
            public string digest { get; set; }
            public long size { get; set; }
        }
        internal sealed class Offer {
            internal Version Version;
            internal Asset Asset;
            internal string Notes;
        }
        internal static Offer Newest(string json,Version installed) {
            Offer best=null;
            foreach (var release in Json.Deserialize<Release[]>(json)) {
                if (release.draft || !Regex.IsMatch(release.tag_name ?? "", @"^v[0-9]+\.[0-9]+\.[0-9]+$") ||
                    !Version.TryParse(release.tag_name.Substring(1),out var version) || version<=installed ||
                    (best!=null && version<=best.Version)) continue;
                string name="InkLeaf-" + version + "-windows-x64.zip";
                var asset=release.assets?.FirstOrDefault(a => a.name==name && a.state=="uploaded" &&
                    a.browser_download_url==Downloads+release.tag_name+"/"+name && a.size>0 && a.size<=128L*1024*1024 &&
                    Regex.IsMatch(a.digest ?? "", "^sha256:[a-f0-9]{64}$"));
                if (asset!=null) best=new Offer {Version=version,Asset=asset,Notes=FormatNotes(release.body)};
            }
            return best;
        }
        private static string FormatNotes(string body) {
            var lines=new List<string>();
            bool section=false;
            foreach (var raw in (body ?? "").Split('\n')) {
                string line=raw.Trim();
                if (line.StartsWith("## ",StringComparison.Ordinal)) {
                    section=line=="## 功能更新" || line=="## 问题修复";
                    if (section) {
                        if (lines.Count>0) lines.Add("");
                        lines.Add(line.Substring(3));
                    }
                } else if (section && line.StartsWith("- ",StringComparison.Ordinal)) lines.Add("• " + line.Substring(2));
            }
            return lines.Count==0 ? "此版本提供新的 Windows 安装包。" : string.Join(Environment.NewLine,lines);
        }
        private static async Task<HttpResponseMessage> Get(string address,CancellationToken token) {
            var uri=new Uri(address);
            for (int count=0;count<6;count++) {
                using (var request=new HttpRequestMessage(HttpMethod.Get,uri)) {
                    request.Headers.UserAgent.ParseAdd("InkLeaf-Desktop-Updater/1.0");
                    var reply=await Http.SendAsync(request,HttpCompletionOption.ResponseHeadersRead,token);
                    if ((int)reply.StatusCode>=300 && (int)reply.StatusCode<400) {
                        var next=reply.Headers.Location;
                        reply.Dispose();
                        if (next==null) break;
                        uri=new Uri(uri,next);
                        if (uri.Scheme!=Uri.UriSchemeHttps || !uri.IsDefaultPort || uri.UserInfo!="" ||
                            !uri.IdnHost.EndsWith(".githubusercontent.com",StringComparison.OrdinalIgnoreCase)) break;
                        continue;
                    }
                    if (reply.IsSuccessStatusCode) return reply;
                    var code=(int)reply.StatusCode;
                    reply.Dispose();
                    throw new IOException(code==403 || code==429 ? "GitHub 限制了检查频率，请稍后重试。" : "更新服务返回 HTTP " + code + "。");
                }
            }
            throw new IOException("更新服务的地址无效。");
        }
        private static async Task<string> Catalog(CancellationToken token) {
            using (var response=await Get(Api,token))
            using (var data=await response.Content.ReadAsStreamAsync())
            using (var saved=new MemoryStream()) {
                byte[] buffer=new byte[32768];
                int count;
                while ((count=await data.ReadAsync(buffer,0,buffer.Length,token))>0) {
                    if (saved.Length+count>Json.MaxJsonLength) throw new IOException("版本列表过大，请稍后再试。");
                    saved.Write(buffer,0,count);
                }
                return Encoding.UTF8.GetString(saved.ToArray());
            }
        }
        private static string CheckWithDialog(Form owner) {
            using (var dialog=new Form {Text="轻页软件更新",ClientSize=new Size(344,115),StartPosition=FormStartPosition.CenterParent,
                    FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=false,ShowInTaskbar=false})
            using (var cancel=new CancellationTokenSource(TimeSpan.FromSeconds(30))) {
                var label=new Label {Text="正在检查新版本…",AutoSize=true,Location=new Point(16,12)};
                var progress=new ProgressBar {Style=ProgressBarStyle.Marquee,Location=new Point(16,40),Size=new Size(312,10)};
                var stop=new Button {Text="取消",Location=new Point(242,68),Size=new Size(86,28),DialogResult=DialogResult.Cancel};
                dialog.Controls.AddRange(new Control[]{label,progress,stop}); dialog.CancelButton=stop;
                string result=null;
                Exception problem=null;
                bool running=true, dismissed=false;
                dialog.FormClosing+=(_,e)=>{ if (running) { e.Cancel=true; dismissed=true; cancel.Cancel(); } };
                dialog.Shown+=async (_,__) => {
                    try { result=await Catalog(cancel.Token); }
                    catch (Exception error) { if (!dismissed) problem=error; }
                    finally { running=false; dialog.Close(); }
                };
                dialog.ShowDialog(owner);
                if (problem!=null) throw new IOException("未能取得版本信息。" + problem.Message,problem);
                return dismissed ? null : result;
            }
        }
        private static async Task Download(Offer offer,string path,IProgress<int> progress,CancellationToken token) {
            using (var response=await Get(offer.Asset.browser_download_url,token))
            using (var data=await response.Content.ReadAsStreamAsync())
            using (var output=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None,65536,true))
            using (var sha=SHA256.Create()) {
                using (var cancel=token.Register(data.Dispose)) {
                    byte[] buffer=new byte[65536];
                    long received=0;
                    int count, shown=-1;
                    while ((count=await data.ReadAsync(buffer,0,buffer.Length,token))>0) {
                        received+=count;
                        if (received>offer.Asset.size) throw new IOException("下载长度与官方发布记录不符。");
                        sha.TransformBlock(buffer,0,count,buffer,0);
                        await output.WriteAsync(buffer,0,count,token);
                        int percent=(int)(received*100/offer.Asset.size);
                        if (percent!=shown) { progress.Report(percent); shown=percent; }
                    }
                    sha.TransformFinalBlock(new byte[0],0,0);
                    string hash=BitConverter.ToString(sha.Hash).Replace("-","").ToLowerInvariant();
                    if (received!=offer.Asset.size || offer.Asset.digest!="sha256:"+hash)
                        throw new IOException("下载不完整或校验失败，请重新检查更新。");
                }
            }
        }
        private static bool Confirm(IWin32Window owner,Offer offer,string installed) {
            using (var dialog=new Form {Text="轻页软件更新",ClientSize=new Size(460,330),StartPosition=FormStartPosition.CenterParent,
                    MaximizeBox=false, MinimizeBox=false, ShowInTaskbar=false, BackColor=SystemColors.Window, MinimumSize=new Size(360,280)}) {
                var layout=new TableLayoutPanel {Dock=DockStyle.Fill,ColumnCount=1,RowCount=4,Padding=new Padding(18)};
                layout.RowStyles.Add(new RowStyle(SizeType.AutoSize)); layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                layout.RowStyles.Add(new RowStyle(SizeType.Percent,100)); layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                layout.Controls.Add(new Label {Text="轻页 " + offer.Version + " 可供更新",Font=new Font(dialog.Font.FontFamily,15),AutoSize=true});
                layout.Controls.Add(new Label {Text="当前版本 " + installed,AutoSize=true,Margin=new Padding(3,4,3,12)});
                layout.Controls.Add(new TextBox {Text=offer.Notes, ReadOnly=true,Multiline=true,ScrollBars=ScrollBars.Vertical,Dock=DockStyle.Fill,
                    BackColor=SystemColors.Window, BorderStyle=BorderStyle.None, TabStop=false});
                var buttons=new FlowLayoutPanel {Dock=DockStyle.Fill,AutoSize=true,FlowDirection=FlowDirection.RightToLeft};
                var install=new Button {Text="下载更新",AutoSize=true,DialogResult=DialogResult.OK};
                var cancel=new Button {Text="稍后",AutoSize=true,DialogResult=DialogResult.Cancel};
                buttons.Controls.Add(install); buttons.Controls.Add(cancel); layout.Controls.Add(buttons);
                dialog.AcceptButton=install; dialog.CancelButton=cancel; dialog.Controls.Add(layout);
                return dialog.ShowDialog(owner)==DialogResult.OK;
            }
        }
        private static bool DownloadAndConfirm(Form owner,Offer offer,string path) {
            using (var dialog=new Form {Text="轻页软件更新",ClientSize=new Size(392,128),StartPosition=FormStartPosition.CenterParent,
                    FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=false,ShowInTaskbar=false})
            using (var cancel=new CancellationTokenSource(TimeSpan.FromMinutes(5))) {
                var label=new Label {Text="正在下载轻页 " + offer.Version,AutoSize=true,Location=new Point(16,16)};
                var bar=new ProgressBar {Location=new Point(16,44),Size=new Size(360,14)};
                var install=new Button {Text="安装并重启",Enabled=false,Location=new Point(260,82),Size=new Size(116,28),DialogResult=DialogResult.OK};
                var later=new Button {Text="取消",Location=new Point(164,82),Size=new Size(86,28),DialogResult=DialogResult.Cancel};
                dialog.Controls.AddRange(new Control[]{label,bar,install,later}); dialog.CancelButton=later;
                bool running=true;
                Exception problem=null;
                dialog.FormClosing+=(_,e)=>{ if (running) { e.Cancel=true; cancel.Cancel(); label.Text="正在取消…"; } };
                dialog.Shown+=async (_,__) => {
                    try {
                        var progress=new Progress<int>(value=>{ if (!bar.IsDisposed) bar.Value=value; });
                        await Download(offer,path,progress,cancel.Token);
                        running=false; label.Text="下载已校验。重启后将重新打开已保存的文档。";
                        install.Enabled=true; dialog.AcceptButton=install;
                    } catch (Exception error) {
                        running=false; if (!cancel.IsCancellationRequested) problem=error;
                        dialog.DialogResult=DialogResult.Cancel; dialog.Close();
                    }
                };
                bool approved=dialog.ShowDialog(owner)==DialogResult.OK;
                if (problem!=null) throw new IOException("未能下载更新。" + problem.Message,problem);
                return approved;
            }
        }
        internal static async Task CheckAsync(EditorWindow owner,bool automatic=false) {
            if (busy || owner==null || owner.IsDisposed || (automatic && (!Automatic || !Due()))) return;
            busy=true;
            string temp=null;
            try {
                string installed=Application.ProductVersion.Split('+')[0];
                string catalog;
                if (automatic) {
                    using (var cancel=new CancellationTokenSource(TimeSpan.FromSeconds(30))) catalog=await Catalog(cancel.Token);
                } else {
                    catalog=CheckWithDialog(owner);
                    if (catalog==null) return;
                }
                var offer=Newest(catalog,Version.Parse(installed));
                CheckedNow();
                if (owner.IsDisposed || !owner.Visible) return;
                if (offer==null) {
                    if (!automatic) MessageBox.Show(owner,"当前版本 " + installed + " 已是最新版本。","轻页软件更新");
                    return;
                }
                if (!Confirm(owner,offer,installed)) return;
                // Once a user accepts an offer, also surface errors from an automatic check.
                automatic=false;
                string root=AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
                using (var identity=WindowsIdentity.GetCurrent()) {
                    if (new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
                        throw new IOException("请退出轻页，以普通用户身份打开后再更新。若当前目录需要管理员权限，请先将整个轻页文件夹复制到自己的「文档」目录。");
                }
                Install.EnsureWritable(root);
                string cache=UpdateWorkspace.Cache;
                Directory.CreateDirectory(cache);
                foreach (string dir in Directory.GetDirectories(cache)) {
                    if (!Guid.TryParseExact(Path.GetFileName(dir),"N",out _) || (File.GetAttributes(dir) & FileAttributes.ReparsePoint)!=0 ||
                        Directory.GetLastWriteTimeUtc(dir)>DateTime.UtcNow.AddDays(-1)) continue;
                    // The helper may still be running. Remove only our known temporary files.
                    foreach (string name in new[] {"request.json","InkLeaf.Update.exe","update.zip",UpdateWorkspace.Filename}) try {File.Delete(Path.Combine(dir,name));} catch (IOException){} catch (UnauthorizedAccessException){}
                    try {Directory.Delete(dir);} catch (IOException){} catch (UnauthorizedAccessException){}
                }
                temp=Path.Combine(cache,Guid.NewGuid().ToString("N")); Directory.CreateDirectory(temp);
                if (!DownloadAndConfirm(owner,offer,Path.Combine(temp,"update.zip"))) return;
                string runner=Path.Combine(temp,"InkLeaf.Update.exe");
                File.Copy(Path.Combine(root,"InkLeaf.Update.exe"),runner);
                bool quit=await EditorWindow.QuitForUpdateAsync(workspace=>{
                    workspace.Save(temp);
                    var request=new {Parent=Process.GetCurrentProcess().Id,Directory=root,Digest=offer.Asset.digest.Substring(7),
                        Version=offer.Version.ToString(),WorkspaceId=Path.GetFileName(temp)};
                    File.WriteAllText(Path.Combine(temp,"request.json"),Json.Serialize(request),new UTF8Encoding(false));
                    using (var helper=Process.Start(new ProcessStartInfo(runner) {WorkingDirectory=temp,UseShellExecute=false})) {
                        if (helper==null) throw new IOException("未能启动更新程序。");
                    }
                },owner);
                if (quit) temp=null; // The helper owns and removes its download after the editor exits.
            } catch (Exception error) {
                if (!automatic && !owner.IsDisposed) MessageBox.Show(owner,"无法更新轻页。\n" + error.Message,"轻页软件更新",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            } finally {
                if (temp!=null) try {Directory.Delete(temp,true);} catch (IOException){} catch (UnauthorizedAccessException){}
                busy=false;
            }
        }
    }
}

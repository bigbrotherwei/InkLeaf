using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: System.Runtime.CompilerServices.InternalsVisibleTo("InkLeaf")]

namespace InkLeaf.Update {
    internal static class Install {
        internal const string Manifest = "InkLeaf.files";
        internal const string RestoreOption = "--restore-update";
        private const long Limit = 256L * 1024 * 1024;
        private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

        private static string FileHash(string path) {
            using (var stream = File.OpenRead(path)) return Hash(stream);
        }
        private static string Hash(Stream stream) {
            using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }
        internal static string Quote(string value) {
            // CommandLineToArgvW doubles backslashes before the closing quote.
            if (value.IndexOf('"') >= 0) throw new IOException("文件名包含无效字符。");
            return "\"" + value + new string('\\', value.Length - value.TrimEnd('\\').Length) + "\"";
        }
        internal static string RestartArguments(string[] documents) {
            string result = string.Join(" ", documents.Where(File.Exists).Select(p => Quote(Path.GetFullPath(p))));
            if (result.Length > 30000) throw new IOException("打开的文件过多，请关闭部分标签后重试。");
            return result;
        }
        private static string CheckedPath(string root, string relative) {
            if (string.IsNullOrEmpty(relative) || relative.Length > 512 || relative.Contains("\\"))
                throw new InvalidDataException("安装包的文件路径无效。");
            string path = root;
            foreach (string part in relative.Split('/')) {
                if (part.Length == 0 || part == "." || part == ".." || part.TrimEnd(' ', '.') != part ||
                    part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                    Regex.IsMatch(part.Split('.')[0], @"^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$", RegexOptions.IgnoreCase))
                    throw new InvalidDataException("安装包的文件名无效。");
                path = Path.Combine(path, part);
                if (ExistsAsReparsePoint(path)) throw new IOException("安装目录含符号链接或重解析点，请将轻页解压到普通文件夹。");
            }
            return path;
        }
        private static bool ExistsAsReparsePoint(string path) {
            try { return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0; }
            catch (FileNotFoundException) { return false; }
            catch (DirectoryNotFoundException) { return false; }
        }
        private static Dictionary<string, string> ReadManifest(string root) {
            var files = new Dictionary<string,string>(Names);
            foreach (string line in File.ReadAllLines(CheckedPath(root, Manifest), Encoding.UTF8)) {
                if (line.Length < 67 || line.Substring(64,2) != "  " || !Regex.IsMatch(line.Substring(0,64), "^[a-f0-9]{64}$"))
                    throw new InvalidDataException("轻页的文件清单无效，请完整解压安装包。");
                string name = line.Substring(66);
                CheckedPath(root,name);
                if (Names.Equals(name,Manifest)) throw new InvalidDataException("文件清单无效。");
                files.Add(name,line.Substring(0,64));
            }
            if (!files.ContainsKey("InkLeaf.exe") || !files.ContainsKey("InkLeaf.Update.exe") || !files.ContainsKey("assets/Web/index.html"))
                throw new InvalidDataException("安装文件不完整。");
            return files;
        }
        private static Dictionary<string,string> Extract(string archive, string digest, string stage, string version) {
            using (var input = new FileStream(archive, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                if (!Names.Equals(Hash(input),digest)) throw new InvalidDataException("更新包 SHA-256 校验失败。");
                input.Position = 0;
                var entries = new HashSet<string>(Names);
                long expanded = 0;
                using (var zip = new ZipArchive(input,ZipArchiveMode.Read)) {
                    if (zip.Entries.Count > 10000) throw new InvalidDataException("更新包文件过多。");
                    foreach (var entry in zip.Entries) {
                        string name = entry.FullName.Replace('\\','/');
                        if (name.EndsWith("/",StringComparison.Ordinal)) { CheckedPath(stage,name.TrimEnd('/')); continue; }
                        string destination = CheckedPath(stage,name);
                        if (!entries.Add(name) || entry.Length > Limit - expanded) throw new InvalidDataException("更新包内容无效。");
                        expanded += entry.Length;
                        Directory.CreateDirectory(Path.GetDirectoryName(destination));
                        using (var file = new FileStream(destination,FileMode.CreateNew))
                        using (var source = entry.Open()) {
                            source.CopyTo(file);
                            if (file.Length != entry.Length) throw new InvalidDataException("更新包长度不匹配。");
                        }
                    }
                }
                var files = ReadManifest(stage);
                entries.Remove(Manifest);
                if (!entries.SetEquals(files.Keys)) throw new InvalidDataException("更新包与文件清单不一致。");
                foreach (var item in files) if (!Names.Equals(FileHash(CheckedPath(stage,item.Key)),item.Value))
                    throw new InvalidDataException("更新文件损坏：" + item.Key);
                if (FileVersionInfo.GetVersionInfo(Path.Combine(stage,"InkLeaf.exe")).ProductVersion != version)
                    throw new InvalidDataException("更新包内的版本与发布信息不符。");
                return files;
            }
        }
        internal static void EnsureWritable(string root) {
            try {
                string probe = Path.Combine(root,".inkleaf-write-" + Guid.NewGuid().ToString("N"));
                using (new FileStream(probe,FileMode.CreateNew,FileAccess.Write,FileShare.None,1,FileOptions.DeleteOnClose)) { }
            } catch (Exception e) when (e is UnauthorizedAccessException || e is IOException) {
                throw new IOException("轻页所在文件夹不可写。请关闭软件，将整个轻页文件夹复制到自己的「文档」目录，从那里打开后重新检查更新。", e);
            }
        }
        internal static void CloseAndInstall(int parentId, string root, string archive, string digest, string version, string[] paths, string workspaceId) {
            string exe = Path.Combine(root, "InkLeaf.exe");
            string reopen;
            if (workspaceId == null) reopen = RestartArguments(paths ?? Array.Empty<string>());
            else {
                if (!Guid.TryParseExact(workspaceId, "N", out _) ||
                    !Names.Equals(Path.GetFileName(Path.GetDirectoryName(archive)),workspaceId))
                    throw new InvalidDataException("无法识别更新的文档会话。");
                reopen = RestoreOption + " " + workspaceId;
            }
            string previous = FileVersionInfo.GetVersionInfo(exe).ProductVersion;
            if (!Version.TryParse(previous,out var old) || !Version.TryParse(version,out var target) || target <= old)
                throw new InvalidDataException("更新版本必须高于已安装版本。");
            Process parent = null;
            try { parent = Process.GetProcessById(parentId); } catch (ArgumentException) { }
            if (parent != null) {
                using (parent) {
                    if (!parent.HasExited && !Names.Equals(parent.MainModule.FileName,exe)) throw new IOException("发布更新的进程已改变。");
                    if (!parent.WaitForExit(90000)) throw new IOException("轻页仍在运行，请退出后重试。");
                }
            }
            try { ReplaceFiles(root,archive,digest,version,() => Start(exe,reopen)); }
            catch {
                // The editor has already closed. After rollback, restore its files and tabs.
                if (File.Exists(exe) && FileVersionInfo.GetVersionInfo(exe).ProductVersion == previous) Start(exe,reopen);
                throw;
            }
        }
        private static void Start(string exe,string args) {
            Process.Start(new ProcessStartInfo(exe,args) { WorkingDirectory=Path.GetDirectoryName(exe), UseShellExecute=false })?.Dispose();
        }
        internal static void ReplaceFiles(string root, string archive, string digest, string version, Action launch) {
            EnsureWritable(root);
            string work = Path.Combine(root,".inkleaf-update-" + Guid.NewGuid().ToString("N"));
            string stage = Path.Combine(work,"new"), backup = Path.Combine(work,"previous");
            Directory.CreateDirectory(stage);
            var moved = new List<string>();
            var installed = new List<string>();
            bool cleanup = true;
            try {
                var next = Extract(archive,digest,stage,version);
                var old = ReadManifest(root);
                foreach (var item in old) {
                    string path = CheckedPath(root,item.Key);
                    if (File.Exists(path) && !Names.Equals(FileHash(path),item.Value))
                        throw new IOException("安装文件已被修改，请先备份后恢复原安装文件再更新：" + item.Key);
                }
                foreach (string name in next.Keys) {
                    string path = CheckedPath(root,name);
                    if (Directory.Exists(path) || (!old.ContainsKey(name) && File.Exists(path)))
                        throw new IOException("同名的现有文件阻止更新：" + name);
                }
                var changes = old.Keys.Union(next.Keys,Names).Where(n =>
                    !next.TryGetValue(n,out var newHash) || !old.TryGetValue(n,out var oldHash) ||
                    newHash != oldHash || !File.Exists(CheckedPath(root,n))).ToList();
                changes.RemoveAll(n => Names.Equals(n, "InkLeaf.exe"));
                changes.Add(Manifest);
                changes.Add("InkLeaf.exe");
                foreach (string name in changes) {
                    string dest = CheckedPath(root,name);
                    string incoming = CheckedPath(stage,name);
                    string copy = CheckedPath(backup,name);
                    if (File.Exists(dest)) {
                        Directory.CreateDirectory(Path.GetDirectoryName(copy));
                        File.Move(dest,copy); moved.Add(name);
                    }
                    if (File.Exists(incoming)) {
                        Directory.CreateDirectory(Path.GetDirectoryName(dest));
                        File.Move(incoming,dest); installed.Add(name);
                    }
                }
                launch();
            } catch {
                try {
                    for (int i=installed.Count-1;i>=0;i--) File.Delete(CheckedPath(root,installed[i]));
                    for (int i=moved.Count-1;i>=0;i--) File.Move(CheckedPath(backup,moved[i]),CheckedPath(root,moved[i]));
                } catch (Exception problem) {
                    cleanup=false;
                    throw new IOException("未能完成恢复。原安装文件仍保存在 " + backup,problem);
                }
                throw;
            } finally {
                if (cleanup) try { Directory.Delete(work,true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        }
        [STAThread]
        private static int Main(string[] args) {
            if (args.Length != 0) return 2;
            string temporary=AppDomain.CurrentDomain.BaseDirectory;
            string config=Path.Combine(temporary,"request.json");
            if (!File.Exists(config)) return 2;
            try {
                var request = new JavaScriptSerializer().Deserialize<Request>(File.ReadAllText(config));
                string root = Path.GetFullPath(request.Directory).TrimEnd(Path.DirectorySeparatorChar);
                if (!Regex.IsMatch(request.Digest, "^[a-f0-9]{64}$") || !Regex.IsMatch(request.Version, @"^\d+\.\d+\.\d+$"))
                    throw new InvalidDataException("更新请求无效。");
                string scope;
                using (var sha=SHA256.Create()) scope=BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(root.ToUpperInvariant()))).Replace("-","");
                using (var guard = new Mutex(false,"Local\\InkLeaf.Update." + scope)) {
                    bool acquired;
                    try { acquired=guard.WaitOne(0); } catch (AbandonedMutexException) { acquired=true; }
                    if (!acquired) throw new IOException("此目录已有更新正在运行。");
                    try { CloseAndInstall(request.Parent, root, Path.Combine(temporary,"update.zip"), request.Digest,request.Version,request.Documents,request.WorkspaceId); }
                    finally { guard.ReleaseMutex(); }
                }
                return 0;
            } catch (Exception error) {
                MessageBox.Show("更新未完成。\n" + error.Message,"轻页更新",MessageBoxButtons.OK,MessageBoxIcon.Warning);
                return 1;
            } finally {
                foreach (string file in new[] {config,Path.Combine(temporary,"update.zip")}) {
                    try { File.Delete(file); } catch (IOException) { } catch (UnauthorizedAccessException) { }
                }
            }
        }
        private sealed class Request {
            public int Parent { get; set; }
            public string Directory { get; set; }
            public string Digest { get; set; }
            public string Version { get; set; }
            public string[] Documents { get; set; }
            public string WorkspaceId { get; set; }
        }
    }
}

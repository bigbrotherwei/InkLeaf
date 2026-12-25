using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Microsoft.Web.WebView2.Core;

namespace InkLeaf.Windows {
    internal sealed class DocumentResources {
        internal const string Host = "document.inkleaf.invalid";
        internal const string AssetsHost = "assets.inkleaf.invalid";
        internal const string Page = "https://" + Host + "/__inkleaf__.html";
        internal readonly string Assets = Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"assets");
        private readonly MarkdownFile document;
        internal static readonly Dictionary<string,string> ImageTypes = new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase) {
            {".png","image/png"}, {".jpg","image/jpeg"}, {".jpeg","image/jpeg"}, {".jfif","image/jpeg"}, {".gif","image/gif"},
            {".webp","image/webp"}, {".bmp","image/bmp"}, {".avif","image/avif"}, {".svg","image/svg+xml"}, {".ico","image/x-icon"}
        };
        internal static IEnumerable<KeyValuePair<string,string>> InsertableImages =>
            ImageTypes.Where(type => type.Key != ".ico");
        internal DocumentResources(MarkdownFile file) { document = file; }
        internal string ImportPickedImage(string path) {
            var extension = Path.GetExtension(path);
            if (!InsertableImages.Any(type => String.Equals(type.Key, extension, StringComparison.OrdinalIgnoreCase)))
                throw new InvalidDataException("不支持这种图片格式。");
            string folder = Path.GetDirectoryName(document.PathName).TrimEnd('\\') + "\\";
            if (path.StartsWith(folder, StringComparison.OrdinalIgnoreCase)) {
                var relative = path.Substring(folder.Length).Replace('\\', '/');
                var escaped = String.Join("/", relative.Split('/').Select(Uri.EscapeDataString));
                if (LocalPath(new Uri(new Uri(Page), escaped)) != null) return relative;
            }
            using (var input = File.OpenRead(path)) {
                return StoreImage(input, Path.GetFileNameWithoutExtension(path), extension);
            }
        }
        internal string StoreTransferredImage(string name, string data) {
            int comma = data?.IndexOf(',') ?? -1;
            if (comma < 0 || comma > 70) throw new InvalidDataException("无法读取这张图片。");
            string header = data.Substring(0, comma);
            string extension = InsertableImages.FirstOrDefault(type =>
                String.Equals(header, "data:" + type.Value + ";base64", StringComparison.OrdinalIgnoreCase)).Key;
            if (extension == null) throw new InvalidDataException("不支持这种图片格式。");
            var bytes = Convert.FromBase64String(data.Substring(comma + 1));
            if (bytes.Length == 0) throw new InvalidDataException("图片内容为空。");
            using (var input = new MemoryStream(bytes, false)) {
                return StoreImage(input, Path.GetFileNameWithoutExtension(name), extension);
            }
        }
        private string StoreImage(Stream input, string stem, string extension) {
            if (document.PathName == null) throw new InvalidOperationException("请先保存 Markdown 文档。");
            string parent = Path.GetDirectoryName(document.PathName);
            string assets = Path.GetFileNameWithoutExtension(document.PathName) + ".assets";
            string folder = Path.Combine(parent, assets);
            Directory.CreateDirectory(folder);
            if ((File.GetAttributes(folder) & FileAttributes.ReparsePoint) != 0) throw new IOException("图片目录是链接，请选择普通目录。");
            var invalid = Path.GetInvalidFileNameChars();
            var safe = new string((stem ?? "").Where(ch => !invalid.Contains(ch)).Take(50).ToArray()).Trim(' ', '.').Replace('.', '-');
            if (safe.Length > 0 && Char.IsHighSurrogate(safe[safe.Length - 1])) safe = safe.Substring(0, safe.Length - 1);
            if (safe.Length == 0) safe = "image";
            string name = safe + "-" + Guid.NewGuid().ToString("N").Substring(0, 12) + extension.ToLowerInvariant();
            string destination = Path.Combine(folder, name);
            using (var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                try { input.CopyTo(output); output.Flush(true); }
                catch { output.Close(); File.Delete(destination); throw; }
            }
            return assets + "/" + name;
        }
        // Parent steps are carried separately for image requests. Links and
        // application assets retain their original directory boundary.
        // Reject alternate streams, UNC, device paths, and junctions before any disk access.
        internal string LocalPath(Uri uri, bool image = false) {
            if (document.PathName == null || uri.Scheme != "https" || uri.Host != Host || !uri.IsDefaultPort || uri.UserInfo != "") return null;
            var rel = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/'));
            if (rel.Length == 0 || rel.Contains('\\')) return null;
            var parts = rel.Split('/');
            var folder = Path.GetDirectoryName(document.PathName);
            // A user-opened network document may resolve its own managed image folder.
            if (folder.StartsWith(@"\\",StringComparison.Ordinal) && !String.Equals(parts[0],
                Path.GetFileNameWithoutExtension(document.PathName) + ".assets",StringComparison.OrdinalIgnoreCase)) return null;
            int start = 0;
            if (image && parts[0] == ".inkleaf-relative") {
                if (parts.Length < 3 || !Int32.TryParse(parts[1], out int up) || up < 1 || up.ToString() != parts[1] ||
                    !ImageTypes.ContainsKey(Path.GetExtension(parts[parts.Length-1]))) return null;
                for (int i = 0; i < up; i++) {
                    folder = Path.GetDirectoryName(folder);
                    if (String.IsNullOrEmpty(folder)) return null;
                }
                start = 2;
            }
            for (int i = start; i < parts.Length; i++) {
                var part = parts[i];
                if (part == "" || part == "." || part == ".." || part.EndsWith(".") || part.EndsWith(" ") ||
                    part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return null;
                var stem = part.Split('.')[0].TrimEnd();
                if (System.Text.RegularExpressions.Regex.IsMatch(stem,@"^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$",System.Text.RegularExpressions.RegexOptions.IgnoreCase)) return null;
                folder = Path.Combine(folder,part);
                if ((!File.Exists(folder) && !Directory.Exists(folder)) || (File.GetAttributes(folder) & FileAttributes.ReparsePoint) != 0) return null;
            }
            return File.Exists(folder) ? folder : null;
        }
        internal void Install(CoreWebView2 core) {
            core.SetVirtualHostNameToFolderMapping(AssetsHost,Assets,CoreWebView2HostResourceAccessKind.Allow);
            core.AddWebResourceRequestedFilter("https://" + Host + "/*",CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (_, e) => {
                try {
                    var uri = new Uri(e.Request.Uri);
                    bool exportedImage = (e.ResourceContext == CoreWebView2WebResourceContext.XmlHttpRequest ||
                        e.ResourceContext == CoreWebView2WebResourceContext.Fetch) &&
                        uri.Query.TrimStart('?').Split('&').Contains("inkleaf-export-image=1");
                    string path = null, mime = null;
                    if (e.Request.Method == "GET" && e.ResourceContext == CoreWebView2WebResourceContext.Document && uri.AbsoluteUri == Page) {
                        path = Path.Combine(Assets,"Web","index.html"); mime = "text/html; charset=utf-8";
                    } else if (e.Request.Method == "GET" && (e.ResourceContext == CoreWebView2WebResourceContext.Image || exportedImage)) {
                        path = LocalPath(uri, image:true);
                        if (path != null) ImageTypes.TryGetValue(Path.GetExtension(path),out mime);
                    }
                    if (path != null && mime != null) {
                        // WebView2 owns the response stream until the request completes.
                        var stream = File.Open(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite | FileShare.Delete);
                        e.Response = core.Environment.CreateWebResourceResponse(stream,200,"OK","Content-Type: " + mime + "\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store");
                    } else e.Response = core.Environment.CreateWebResourceResponse(null,404,"Not Found","");
                } catch (Exception) { e.Response = core.Environment.CreateWebResourceResponse(null,404,"Not Found",""); }
            };
        }
    }
}

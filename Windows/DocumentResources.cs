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
        internal DocumentResources(MarkdownFile file) { document = file; }
        // Only local paths beneath the document's directory may be resolved by its Markdown.
        // Reject alternate streams, UNC, device paths, and junctions before any disk access.
        internal string LocalPath(Uri uri) {
            if (document.PathName == null || uri.Scheme != "https" || uri.Host != Host || !uri.IsDefaultPort || uri.UserInfo != "") return null;
            var rel = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/'));
            if (rel.Length == 0 || rel.Contains('\\')) return null;
            var parts = rel.Split('/');
            var folder = Path.GetDirectoryName(document.PathName);
            if (folder.StartsWith(@"\\",StringComparison.Ordinal)) return null;
            foreach (var part in parts) {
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
                        path = LocalPath(uri);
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

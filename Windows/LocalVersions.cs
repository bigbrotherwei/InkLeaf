using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Security.Cryptography;

namespace InkLeaf.Windows {
    internal sealed class LocalVersions {
        private readonly string folder;
        internal LocalVersions(string path) {
            string root = Environment.GetEnvironmentVariable("INKLEAF_HISTORY_DIR") ??
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"InkLeaf","History");
            using (var sha = SHA256.Create()) {
                var digest = sha.ComputeHash(Encoding.UTF8.GetBytes(Path.GetFullPath(path).ToUpperInvariant()));
                folder = Path.Combine(root,BitConverter.ToString(digest).Replace("-",""));
            }
        }
        internal string[] Ids() => Directory.Exists(folder)
            ? Directory.GetFiles(folder,"*.md").Select(Path.GetFileName)
                .Where(id => id.Length > 13 && id.Take(13).All(char.IsDigit))
                .OrderByDescending(id => id,StringComparer.Ordinal).ToArray()
            : Array.Empty<string>();
        internal string Read(string id) => Ids().Contains(id) ? File.ReadAllText(Path.Combine(folder,id)) : null;
        internal void Record(string text, string kind) {
            Directory.CreateDirectory(folder);
            var existing = Ids();
            if (existing.Length > 0 && Read(existing[0]) == text) return;
            long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (existing.Length > 0) now = Math.Max(now, long.Parse(existing[0].Substring(0,13)) + 1);
            string path = Path.Combine(folder, now + "-" + kind + "-" + Guid.NewGuid().ToString("N") + ".md");
            File.WriteAllText(path + ".tmp", text, new UTF8Encoding(false));
            File.Move(path + ".tmp",path);
            foreach (var old in existing.Skip(29)) File.Delete(Path.Combine(folder,old));
        }
    }
}

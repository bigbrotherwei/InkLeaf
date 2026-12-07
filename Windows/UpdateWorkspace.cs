using System;
using System.IO;
using System.Web.Script.Serialization;

namespace InkLeaf.Windows {
    internal sealed class UpdateWorkspace {
        public sealed class Group {
            public string[] Documents { get; set; }
            public string Selected { get; set; }
        }

        public Group[] Windows { get; set; }
        public int ActiveWindow { get; set; }

        internal static readonly string Cache = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "InkLeaf", "Updates");
        internal const string Filename = "workspace.json";

        internal void Save(string directory) {
            // The updater gives each attempt its own new, user-local directory.
            File.WriteAllText(Path.Combine(directory, Filename), new JavaScriptSerializer().Serialize(this));
        }

        internal static UpdateWorkspace Take(string token) {
            if (!Guid.TryParseExact(token, "N", out _)) return null;
            string path = Path.Combine(Cache, token, Filename);
            try {
                return new JavaScriptSerializer().Deserialize<UpdateWorkspace>(File.ReadAllText(path));
            } catch (Exception error) when (error is IOException || error is UnauthorizedAccessException ||
                                            error is ArgumentException || error is InvalidOperationException) {
                return null;
            } finally {
                try { File.Delete(path); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        }
    }
}

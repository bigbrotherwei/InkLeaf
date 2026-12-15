using System;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace InkLeaf.Windows {
    internal sealed class MarkdownFile {
        internal string PathName { get; private set; }
        internal string Saved { get; private set; } = "";
        private byte[] original = new byte[0];
        private Encoding encoding = new UTF8Encoding(false, true);
        private string newline = "\r\n";
        private static readonly Encoding[] WithBom = {
            new UTF32Encoding(false, true, true), new UTF32Encoding(true, true, true),
            new UTF8Encoding(true, true), new UnicodeEncoding(false, true, true), new UnicodeEncoding(true, true, true)
        };
        internal MarkdownFile(string path) {
            if (path == null) return;
            PathName = Path.GetFullPath(path);
            original = File.ReadAllBytes(PathName);
            int offset = 0;
            foreach (var candidate in WithBom) {
                var marker = candidate.GetPreamble();
                if (!original.Take(marker.Length).SequenceEqual(marker)) continue;
                encoding = candidate; offset = marker.Length; break;
            }
            var raw = encoding.GetString(original, offset, original.Length - offset);
            if (raw.IndexOf('\0') >= 0) throw new InvalidDataException("这个文件不是支持的 Markdown 文本。");
            var index = raw.IndexOfAny(new[] { '\n', '\r' });
            if (index >= 0) newline = raw[index] == '\n' ? "\n" : (index+1 < raw.Length && raw[index+1] == '\n' ? "\r\n" : "\r");
            Saved = raw.Replace("\r\n","\n").Replace("\r","\n");
        }
        // DocumentResources keeps a reference to this file for relative images.
        internal void Adopt(MarkdownFile fresh) {
            original = fresh.original;
            encoding = fresh.encoding;
            newline = fresh.newline;
            Saved = fresh.Saved;
        }
        internal bool HasExternalChanges(string destination) {
            return String.Equals(destination, PathName, StringComparison.OrdinalIgnoreCase)
                && (!File.Exists(destination) || !original.SequenceEqual(File.ReadAllBytes(destination)));
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct FileInformation {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
            public uint VolumeSerial, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }
        [DllImport("kernel32.dll", SetLastError=true)]
        private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation info);
        internal bool IsSource(string path) {
            if (PathName == null) return false;
            if (String.Equals(path, PathName, StringComparison.OrdinalIgnoreCase)) return true;
            if (!File.Exists(path) || !File.Exists(PathName)) return false;
            using (var source = File.Open(PathName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var target = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
                if (!GetFileInformationByHandle(source.SafeFileHandle, out var a) || !GetFileInformationByHandle(target.SafeFileHandle, out var b))
                    throw new IOException("无法核对目标文件，请选择新的文件名。");
                return a.VolumeSerial == b.VolumeSerial && a.IndexHigh == b.IndexHigh && a.IndexLow == b.IndexLow;
            }
        }
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
        private static extern bool MoveFileEx(string source, string destination, uint flags);
        internal byte[] Encode(string text) =>
            text == Saved ? original : encoding.GetPreamble().Concat(encoding.GetBytes(text.Replace("\n",newline))).ToArray();
        internal void Save(string path, string text) {
            byte[] bytes = Encode(text);
            string pending = Path.Combine(Path.GetDirectoryName(path), ".inkleaf-" + Guid.NewGuid().ToString("N") + ".tmp");
            try {
                using (var output = new FileStream(pending,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                    output.Write(bytes,0,bytes.Length);
                    output.Flush(true);
                }
                if (!MoveFileEx(pending,path,0x1 | 0x8)) throw new Win32Exception(Marshal.GetLastWin32Error());
            } finally { if (File.Exists(pending)) File.Delete(pending); }
            PathName = path;
            Saved = text;
            original = bytes;
        }
    }
}

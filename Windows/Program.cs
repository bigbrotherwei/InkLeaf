using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using Microsoft.VisualBasic.ApplicationServices;
using InkLeaf.Update;

namespace InkLeaf.Windows {
    // Route files received from Explorer or a second command line into the existing workspace.
    internal sealed class InkLeafApplication : WindowsFormsApplicationBase {
        private InkLeafApplication() {
            IsSingleInstance = true;
            EnableVisualStyles = true;
            ShutdownStyle = ShutdownMode.AfterAllFormsClose;
        }
        [STAThread] internal static void Main(string[] args) {
            var app = new InkLeafApplication();
            var restore = args.Length == 2 && args[0] == Install.RestoreOption;
            app.Run(restore ? args : args.Select(Path.GetFullPath).ToArray());
        }
        protected override void OnCreateMainForm() {
            var paths = CommandLineArgs.ToArray();
            var host = IsFileOpen(paths) ? CreateOn(Screen.FromPoint(Cursor.Position)) : new EditorWindow();
            MainForm = host;
            host.Shown += (_, __) => Open(host, paths);
        }
        private static bool IsFileOpen(IList<string> paths) =>
            paths.Count > 0 && paths[0] != Install.RestoreOption;

        private static EditorWindow CreateOn(Screen screen) {
            var area = screen.WorkingArea;
            var host = new EditorWindow { StartPosition = FormStartPosition.Manual };
            host.Size = new Size(Math.Min(area.Width, host.Width), Math.Min(area.Height, host.Height));
            host.Location = new Point(area.Left + (area.Width - host.Width) / 2, area.Top + (area.Height - host.Height) / 2);
            return host;
        }
        protected override void OnStartupNextInstance(StartupNextInstanceEventArgs e) {
            base.OnStartupNextInstance(e);
            e.BringToForeground = false;
            var windows = Application.OpenForms.OfType<EditorWindow>().Where(w => !w.IsDisposed).ToArray();
            var host = Form.ActiveForm as EditorWindow ?? windows.FirstOrDefault();
            if (host == null) return;
            if (IsFileOpen(e.CommandLine)) {
                var screen = Screen.FromPoint(Cursor.Position);
                EditorWindow destination = null;
                foreach (var path in e.CommandLine) {
                    var existing = EditorWindow.Documents.FirstOrDefault(p =>
                        String.Equals(path, p.PathName, StringComparison.OrdinalIgnoreCase));
                    if (existing != null) { existing.Host.SelectDocument(existing); continue; }
                    if (destination == null) {
                        destination = windows.Where(w => w.Visible && w.Enabled)
                            .OrderBy(w => w.WindowState == FormWindowState.Minimized)
                            .ThenByDescending(w => Screen.FromControl(w).DeviceName == screen.DeviceName)
                            .ThenByDescending(w => w == host).FirstOrDefault();
                        if (destination == null) {
                            destination = CreateOn(screen);
                            destination.Show();
                        }
                        if (destination.WindowState == FormWindowState.Minimized) destination.WindowState = FormWindowState.Normal;
                    }
                    destination.Activate();
                    destination.Open(path);
                }
                if (destination != null && destination.ActiveDocument == null) destination.Open(null);
                return;
            }
            if (host.WindowState == FormWindowState.Minimized) host.WindowState = FormWindowState.Normal;
            host.Activate();
            Open(host,e.CommandLine);
        }
        private static void Open(EditorWindow host, IEnumerable<string> paths) {
            var files = paths.ToArray();
            if (files.Length == 2 && files[0] == Install.RestoreOption) {
                var session = UpdateWorkspace.Take(files[1]);
                if (session?.Windows != null) Restore(host, session);
            } else if (files.Length == 0) host.Open(null);
            else foreach (var file in files) host.Open(file);
            if (host.ActiveDocument == null) host.Open(null);
        }

        private static void Restore(EditorWindow first, UpdateWorkspace session) {
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            EditorWindow foreground = null;
            for (int i = 0; i < session.Windows.Length; i++) {
                var group = session.Windows[i];
                var paths = (group?.Documents ?? Array.Empty<string>()).Where(File.Exists).Where(seen.Add).ToArray();
                if (paths.Length == 0) continue;
                var window = first.ActiveDocument == null ? first : new EditorWindow();
                if (window != first) window.Show();
                EditorPage selected = null;
                foreach (var path in paths) {
                    var page = window.Open(path, restoring:true);
                    if (String.Equals(path,group.Selected,StringComparison.OrdinalIgnoreCase)) selected = page;
                }
                if (selected != null) selected.Host.SelectDocument(selected);
                if (window.ActiveDocument == null && window != first) window.Dispose();
                else if (i == session.ActiveWindow) foreground = window;
            }
            foreground?.Activate();
        }
    }
}

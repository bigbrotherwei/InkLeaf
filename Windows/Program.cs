using System;
using System.Collections.Generic;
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
            var host = new EditorWindow();
            MainForm = host;
            var paths = CommandLineArgs.ToArray();
            host.Shown += (_, __) => Open(host, paths);
        }
        protected override void OnStartupNextInstance(StartupNextInstanceEventArgs e) {
            base.OnStartupNextInstance(e);
            var host = Form.ActiveForm as EditorWindow ?? Application.OpenForms.OfType<EditorWindow>().FirstOrDefault();
            if (host == null) return;
            e.BringToForeground = false;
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

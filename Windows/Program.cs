using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using Microsoft.VisualBasic.ApplicationServices;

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
            app.Run(args.Select(Path.GetFullPath).ToArray());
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
            if (files.Length == 0) host.Open(null);
            else foreach (var file in files) host.Open(file);
            if (host.ActiveDocument == null) host.Open(null);
        }
    }
}

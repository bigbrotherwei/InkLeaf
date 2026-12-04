using System;
using System.IO;
using System.Windows.Forms;

namespace InkLeaf.Windows {
    internal static class Program {
        [STAThread]
        public static void Main(string[] args) {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var workspace = new ApplicationContext();
            int count = 0;
            Action<string> open = null;
            open = path => {
                try {
                    var window = new EditorWindow(path, open);
                    count++;
                    window.FormClosed += (_, __) => { if (--count == 0) workspace.ExitThread(); };
                    window.Show();
                } catch (Exception error) {
                    MessageBox.Show(error.Message, "轻页", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
            };
            if (args.Length == 0) open(null);
            else foreach (var path in args) open(Path.GetFullPath(path));
            if (count > 0) Application.Run(workspace);
        }
    }
}

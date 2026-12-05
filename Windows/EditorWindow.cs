using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace InkLeaf.Windows {
    internal sealed class EditorWindow : Form {
        private readonly TabControl tabs = new TabControl {
            Dock = DockStyle.Fill, DrawMode = TabDrawMode.OwnerDrawFixed, SizeMode = TabSizeMode.Fixed,
            ItemSize = new Size(150, 29), ShowToolTips = true, AccessibleName = "文档标签"
        };
        private readonly Panel pages = new Panel { Dock = DockStyle.Fill };
        private readonly Button addTab = new Button { Text = "+", AccessibleName = "新建文档", Dock = DockStyle.Right, Width = 40, FlatStyle = FlatStyle.Flat };
        private readonly MenuStrip menu = new MenuStrip();
        private readonly Timer updateTimer = new Timer { Interval = 6000 };
        private static bool reviewing;
        private bool allowClose;
        private bool fullscreen;
        private Rectangle restoredBounds;
        private FormWindowState restoredState;
        internal EditorPage ActiveDocument => tabs.SelectedTab?.Tag as EditorPage;
        private IEnumerable<EditorPage> Members => tabs.TabPages.Cast<TabPage>().Select(tab => (EditorPage)tab.Tag);
        private static EditorWindow[] Windows => Application.OpenForms.OfType<EditorWindow>().Where(w => !w.IsDisposed).ToArray();
        internal static IEnumerable<EditorPage> Documents => Windows.SelectMany(window => window.Members);

        internal EditorWindow() {
            Text = "轻页";
            Width = 1150; Height = 800; MinimumSize = new Size(570,400);
            AutoScaleMode = AutoScaleMode.Dpi;
            StartPosition = FormStartPosition.CenterScreen;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            addTab.FlatAppearance.BorderSize = 0;
            addTab.Click += (_, __) => Open(null);
            var header = new Panel { Dock = DockStyle.Top, Height = 34, BackColor = SystemColors.Window };
            header.Controls.Add(tabs); header.Controls.Add(addTab);
            Controls.Add(pages); Controls.Add(header); Controls.Add(menu);
            MainMenuStrip = menu;
            BuildMenu();
            tabs.DrawItem += DrawTab;
            tabs.SelectedIndexChanged += (_, __) => PresentActive();
            tabs.MouseDown += TabMouseDown;
            AllowDrop = true;
            DragEnter += (_, e) => { if (DroppedFiles(e) != null) e.Effect = DragDropEffects.Copy; };
            DragDrop += (_, e) => { var files = DroppedFiles(e); if (files != null) foreach (var file in files) Open(file); };
            FormClosing += (_, e) => {
                if (allowClose) return;
                e.Cancel = true;
                // Finish this WM_CLOSE before closing any Form (including the sender).
                if (!reviewing) BeginInvoke((Action)(() => Run(() => QuitForUpdateAsync(null))));
            };
            Shown += (_, __) => updateTimer.Start();
            updateTimer.Tick += (_, __) => {
                updateTimer.Interval = 24 * 60 * 60 * 1000;
                if (!reviewing) Run(() => DesktopUpdater.CheckAsync(this, automatic:true));
            };
            FormClosed += (_, __) => updateTimer.Dispose();
        }

        private static string[] DroppedFiles(DragEventArgs e) {
            var files = e.Data.GetData(DataFormats.FileDrop) as string[];
            return files != null && files.Length > 0 && files.All(path => File.Exists(path) && EditorPage.IsMarkdown(path)) ? files : null;
        }
        private void BuildMenu() {
            var file = new ToolStripMenuItem("文件(&F)");
            var edit = new ToolStripMenuItem("编辑(&E)");
            var window = new ToolStripMenuItem("窗口(&W)");
            var help = new ToolStripMenuItem("帮助(&H)");
            Add(file,"新建","Ctrl+N",() => Open(null));
            Add(file,"打开…","Ctrl+O",() => ActiveDocument?.OpenDialog());
            Add(file,"保存","Ctrl+S",() => OnPage(p => p.SaveDocumentAsync(false)));
            Add(file,"另存为…","Ctrl+Shift+S",() => OnPage(p => p.SaveDocumentAsync(true)));
            file.DropDownItems.Add(new ToolStripSeparator());
            Add(file,"导出为 &HTML…","Ctrl+Shift+E",() => OnPage(p => p.ExportDocumentAsync(false)));
            Add(file,"导出为 &PDF…","Ctrl+Shift+P",() => OnPage(p => p.ExportDocumentAsync(true)));
            file.DropDownItems.Add(new ToolStripSeparator());
            Add(file,"关闭当前文档","Ctrl+W",() => CloseDocument(ActiveDocument));
            Add(file,"退出轻页","Alt+F4",Close);
            Add(edit,"撤销","Ctrl+Z",() => OnPage(p => p.Script("window.ink.history('undo')")));
            Add(edit,"重做","Ctrl+Shift+Z",() => OnPage(p => p.Script("window.ink.history('redo')")));
            Add(edit,"查找…","Ctrl+F",() => OnPage(p => p.Script("window.ink.find.open(false)")));
            Add(edit,"替换…","Ctrl+H",() => OnPage(p => p.Script("window.ink.find.open(true)")));
            edit.DropDownItems.Add(new ToolStripSeparator());
            Add(edit,"设置…","Ctrl+,",() => OnPage(p => p.Script("window.ink.settings.open()")));
            var full = Add(window,"进入全屏","F11",ToggleFullscreen);
            window.DropDownOpening += (_, __) => full.Text = fullscreen ? "退出全屏" : "进入全屏";
            window.DropDownItems.Add(new ToolStripSeparator());
            Add(window,"上一个标签","Ctrl+Shift+Tab",() => Cycle(-1));
            Add(window,"下一个标签","Ctrl+Tab",() => Cycle(1));
            var detach = Add(window,"移到独立窗口","",() => Detach(ActiveDocument));
            window.DropDownOpening += (_, __) => detach.Enabled = tabs.TabPages.Count > 1;
            Add(help,"打开使用指南","",() => Open(null, File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"assets","Windows","快速上手.md"))));
            Add(help,"检查更新","",() => Run(() => DesktopUpdater.CheckAsync(this)));
            Add(help,"历史版本与下载","",() => EditorPage.External(new Uri("https://github.com/bigbrotherwei/InkLeaf/releases")));
            menu.Items.AddRange(new ToolStripItem[]{file,edit,window,help});
        }
        private static ToolStripMenuItem Add(ToolStripMenuItem group, string name, string shortcut, Action action) {
            var item = new ToolStripMenuItem(name) { ShortcutKeyDisplayString = shortcut };
            item.Click += (_, __) => action();
            group.DropDownItems.Add(item);
            return item;
        }
        private void OnPage(Func<EditorPage,Task> action) {
            var page = ActiveDocument;
            if (page != null) Run(() => action(page));
        }
        private async void Run(Func<Task> action) {
            try { await action(); } catch (Exception error) {
                if (!IsDisposed) MessageBox.Show(this,error.Message,"轻页",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            }
        }
        internal void Open(string path, string draft=null) {
            if (reviewing) return;
            try {
                if (path != null) {
                    path = Path.GetFullPath(path);
                    var existing = Documents.FirstOrDefault(p => String.Equals(path, p.PathName, StringComparison.OrdinalIgnoreCase));
                    if (existing != null) { existing.Host.SelectDocument(existing); return; }
                }
                var page = new EditorPage(this, path, draft);
                Attach(page);
                page.Start();
            } catch (Exception error) { MessageBox.Show(this,error.Message,"轻页",MessageBoxButtons.OK,MessageBoxIcon.Warning); }
        }
        private TabPage TabOf(EditorPage page) => tabs.TabPages.Cast<TabPage>().FirstOrDefault(tab => tab.Tag == page);
        private void Attach(EditorPage page) {
            page.Host = this;
            pages.Controls.Add(page);
            var tab = new TabPage { Text = page.NameInTabs, Tag = page, ToolTipText = page.PathName ?? page.NameInTabs };
            tabs.TabPages.Add(tab);
            tabs.SelectedTab = tab;
            PresentActive();
        }
        internal void SelectDocument(EditorPage page) {
            var tab = TabOf(page);
            if (tab == null) return;
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            tabs.SelectedTab = tab;
            PresentActive();
        }
        internal void Cycle(int by) {
            int count = tabs.TabPages.Count;
            if (!reviewing && count > 1) tabs.SelectedIndex = (tabs.SelectedIndex + count + by) % count;
        }
        private void PresentActive() {
            var active = ActiveDocument;
            if (active == null) return;
            foreach (var member in Members) member.Visible = member == active;
            active.BringToFront();
            UpdateCaption(active);
            if (!reviewing) active.FocusEditor();
        }
        internal void UpdateCaption(EditorPage page) {
            var tab = TabOf(page);
            if (tab == null) return;
            tab.Text = (page.IsDirty ? "* " : "") + page.NameInTabs;
            tab.ToolTipText = page.PathName ?? page.NameInTabs;
            tabs.Invalidate();
            if (ActiveDocument == page) Text = tab.Text + " — 轻页";
        }
        private Rectangle CloseRect(Rectangle tab) {
            int size = Math.Min(tab.Height, 22 * DeviceDpi / 96);
            return new Rectangle(tab.Right-size-3, tab.Top+(tab.Height-size)/2, size, size);
        }
        private void DrawTab(object sender, DrawItemEventArgs e) {
            var tab = tabs.TabPages[e.Index];
            bool active = tabs.SelectedIndex == e.Index;
            e.Graphics.FillRectangle(active ? SystemBrushes.Window : SystemBrushes.Control, e.Bounds);
            var close = CloseRect(e.Bounds);
            var text = Rectangle.FromLTRB(e.Bounds.Left+8, e.Bounds.Top, close.Left, e.Bounds.Bottom);
            TextRenderer.DrawText(e.Graphics,tab.Text,tabs.Font,text, SystemColors.ControlText,
                TextFormatFlags.Left|TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix);
            TextRenderer.DrawText(e.Graphics,"×",tabs.Font,close,SystemColors.GrayText,
                TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPadding);
            if (active) e.Graphics.FillRectangle(SystemBrushes.Highlight,e.Bounds.Left,e.Bounds.Bottom-2,e.Bounds.Width,2);
        }
        private void TabMouseDown(object sender, MouseEventArgs e) {
            for (int i=0; i<tabs.TabPages.Count; i++) {
                var bounds = tabs.GetTabRect(i);
                if (!bounds.Contains(e.Location)) continue;
                var page = (EditorPage)tabs.TabPages[i].Tag;
                if (e.Button == MouseButtons.Middle || (e.Button == MouseButtons.Left && CloseRect(bounds).Contains(e.Location))) CloseDocument(page);
                else if (e.Button == MouseButtons.Right) {
                    var actions = new ContextMenuStrip();
                    actions.Items.Add("移到独立窗口",null,(_, __) => Detach(page)).Enabled = tabs.TabPages.Count > 1;
                    actions.Items.Add("关闭文档",null,(_, __) => CloseDocument(page));
                    actions.Closed += (_, __) => actions.Dispose();
                    actions.Show(tabs,e.Location);
                }
                return;
            }
        }
        internal void ToggleFullscreen() {
            if (fullscreen) { ExitFullscreen(); return; }
            var display = Screen.FromHandle(Handle).Bounds;
            restoredState = WindowState;
            restoredBounds = restoredState == FormWindowState.Normal ? Bounds : RestoreBounds;
            fullscreen = true;
            WindowState = FormWindowState.Normal;
            FormBorderStyle = FormBorderStyle.None;
            Bounds = display;
        }
        internal void ExitFullscreen() {
            if (!fullscreen) return;
            fullscreen = false;
            WindowState = FormWindowState.Normal;
            FormBorderStyle = FormBorderStyle.Sizable;
            Bounds = restoredBounds;
            WindowState = restoredState;
        }
        protected override bool ProcessCmdKey(ref Message msg, Keys key) {
            if (key == Keys.F11) { ToggleFullscreen(); return true; }
            // An editor popup or an open native menu gets its own Escape first.
            if (key == Keys.Escape && fullscreen && !menu.ContainsFocus && ActiveDocument?.ContainsFocus != true) {
                ExitFullscreen(); return true;
            }
            if (key == (Keys.Control|Keys.W)) { CloseDocument(ActiveDocument); return true; }
            if (key == (Keys.Control|Keys.Tab) || key == (Keys.Control|Keys.Shift|Keys.Tab)) {
                Cycle((key & Keys.Shift) != 0 ? -1 : 1); return true;
            }
            return base.ProcessCmdKey(ref msg,key);
        }
        private void RemoveTab(EditorPage page) {
            var tab = TabOf(page);
            if (tab == null) return;
            var selected = tabs.SelectedTab;
            int index = tabs.TabPages.IndexOf(tab);
            tabs.TabPages.Remove(tab);
            tab.Dispose();
            if (selected != tab && selected != null) tabs.SelectedTab = selected;
            else if (tabs.TabPages.Count > 0) tabs.SelectedIndex = Math.Min(index,tabs.TabPages.Count-1);
        }
        private void Detach(EditorPage page) {
            if (reviewing || page == null || tabs.TabPages.Count < 2) return;
            var target = new EditorWindow { StartPosition = FormStartPosition.Manual, Location = new Point(Left+26, Top+26), Size = Size };
            target.Show();
            RemoveTab(page);
            target.Attach(page);
            target.Activate();
        }

        private static void SetReviewing(bool value) {
            reviewing = value;
            foreach (var window in Windows) {
                window.pages.Enabled = window.menu.Enabled = window.tabs.Enabled = window.addTab.Enabled = !value;
            }
        }
        internal void CloseDocument(EditorPage page) {
            if (reviewing || page == null || TabOf(page) == null) return;
            Run(async () => {
                SetReviewing(true);
                try {
                    if (!await page.ReviewCloseAsync()) return;
                    RemoveTab(page);
                    page.Dispose();
                    if (tabs.TabPages.Count == 0) { allowClose = true; Close(); }
                } finally { SetReviewing(false); }
            });
        }
        internal static async Task<bool> QuitForUpdateAsync(Action<string[]> startInstaller) {
            if (reviewing) return false;
            var windows = Windows;
            SetReviewing(true);
            try {
                var docs = windows.SelectMany(window => window.Members).ToArray();
                foreach (var page in docs)
                    if (!await page.ReviewCloseAsync()) return false;
                startInstaller?.Invoke(docs.Select(p => p.PathName).Where(path => path != null).ToArray());
                foreach (var window in windows) { window.allowClose = true; window.Close(); }
                return true;
            } finally { SetReviewing(false); }
        }
    }
}

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace InkLeaf.Windows {
    internal sealed class EditorWindow : Form {
        // Windows paints individual tab items with separate clip regions.
        // Paint each continuous group contour after the native strip has finished.
        private sealed class DocumentStrip : TabControl {
            internal Action<Graphics> DrawContours;
            protected override void WndProc(ref Message message) {
                const int WM_PAINT = 0x000F, WM_PRINTCLIENT = 0x0318;
                base.WndProc(ref message);
                if (DrawContours == null || !IsHandleCreated || IsDisposed) return;
                if (message.Msg == WM_PAINT || (message.Msg == WM_PRINTCLIENT && message.WParam != IntPtr.Zero)) {
                    using (var canvas = message.Msg == WM_PAINT ? CreateGraphics() : Graphics.FromHdc(message.WParam))
                        DrawContours(canvas);
                }
            }
        }
        private readonly DocumentStrip tabs = new DocumentStrip {
            Dock = DockStyle.Fill, DrawMode = TabDrawMode.OwnerDrawFixed, SizeMode = TabSizeMode.Fixed,
            ItemSize = new Size(150, 29), AccessibleName = "文档标签"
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
        private EditorPage pressedTab;
        private Point pressPoint;
        private bool draggingTab;
        internal EditorPage ActiveDocument => tabs.SelectedTab?.Tag as EditorPage;
        internal sealed class TabGroup {
            public string id { get; set; } = Guid.NewGuid().ToString("N");
            public string name { get; set; } = "新分组";
            public int color { get; set; }
            internal bool Folded;
        }

        // Keep collapsed pages in the document lifecycle even when absent from the native strip.
        private readonly List<TabPage> allTabs = new List<TabPage>();
        private readonly Button openFile = new Button { Text="打开", Dock=DockStyle.Right, Width=62, FlatStyle=FlatStyle.Flat };
        private readonly Button reloadFile = new Button { Name="reloadDocument", Text="↻ 刷新", AccessibleName="刷新，重新加载原文件", Dock=DockStyle.Right, Width=74, FlatStyle=FlatStyle.Flat };
        private readonly ToolTip fileTips = new ToolTip();
        private IEnumerable<EditorPage> Members => allTabs.Select(tab => (EditorPage)tab.Tag);
        private bool rebuilding;
        private static readonly int[] accents = {0xff9946,0x679bf1,0x5ab884,0x9975e6,0xe978a2,0xe5b839,0x3eb5c0};

        private void EditGroup(EditorPage page, int x) {
            var data = new { key=page.TabKey, x=x*96/DeviceDpi, tabs=Members.Select(
                p => new {key=p.TabKey, title=p.NameInTabs, group=p.Group}).ToArray() };
            OnPage(p => p.ShowGroups(data));
        }

        internal void AssignGroup(string id, string name, int color, string[] keys) {
            if (id == null || name == null || color < 0 || color >= accents.Length ||
                (id.Length > 0 && !Members.Any(p => p.Group?.id == id))) return;
            var group = new TabGroup {name=name.Substring(0,Math.Min(24,name.Length)),color=color};
            if (id.Length > 0) group.id=id;
            foreach (var page in Members) {
                if (keys.Contains(page.TabKey)) page.Group=group;
                else if (page.Group?.id == id) page.Group=null;
            }
            DrawGroups(ActiveDocument);
        }

        private void DrawGroups(EditorPage active) {
            var order = allTabs.GroupBy(tab => (object)((EditorPage)tab.Tag).Group ?? tab)
                               .SelectMany(block => block).ToList();
            allTabs.Clear();
            allTabs.AddRange(order);
            rebuilding=true;
            tabs.SuspendLayout();
            try {
                tabs.TabPages.Clear();
                foreach (var tab in order) {
                    var page=(EditorPage)tab.Tag;
                    var group=page.Group;
                    if (group != null && group.Folded) {
                        var leader = active?.Group == group ? active : Members.First(p => p.Group == group);
                        if (page != leader) continue;
                    }
                    tabs.TabPages.Add(tab);
                }
                if (active != null) tabs.SelectedTab=TabOf(active);
            } finally {
                tabs.ResumeLayout();
                rebuilding=false;
            }
            PresentActive();
            tabs.Invalidate();
        }
        private Rectangle Chip(EditorPage page, Rectangle bounds) {
            var group = page.Group;
            if (group == null || (!group.Folded && Members.First(p => p.Group == group) != page)) return Rectangle.Empty;
            var area=Rectangle.Inflate(bounds,-5,-4);
            area.Width=group.Folded ? area.Width-24 : Math.Min(area.Width/2,TextRenderer.MeasureText(group.name,tabs.Font).Width+8);
            return area;
        }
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
            openFile.FlatAppearance.BorderSize=0;
            openFile.Click += (_, __) => ActiveDocument?.OpenDialog();
            reloadFile.FlatAppearance.BorderSize=0;
            reloadFile.Click += (_, __) => OnPage(page => page.ReloadDocumentAsync());
            fileTips.SetToolTip(reloadFile, "重新加载原文件 Ctrl+R");
            Disposed += (_, __) => fileTips.Dispose();
            header.Controls.Add(tabs); header.Controls.Add(addTab); header.Controls.Add(openFile); header.Controls.Add(reloadFile);
            Controls.Add(pages); Controls.Add(header); Controls.Add(menu);
            MainMenuStrip = menu;
            BuildMenu();
            tabs.DrawItem += DrawTab;
            tabs.DrawContours = DrawContours;
            tabs.SelectedIndexChanged += (_, __) => { HideTabTip(); PresentActive(); };
            tabs.MouseLeave += (_, __) => HideTabTip();
            Deactivate += (_, __) => HideTabTip();
            tabs.MouseDown += TabMouseDown;
            tabs.MouseMove += TabMouseMove;
            tabs.MouseUp += TabMouseUp;
            tabs.MouseCaptureChanged += (_, __) => {
                if (tabs.Capture || pressedTab == null || Disposing || !IsHandleCreated) return;
                // The native tab strip can release capture inside WM_LBUTTONUP,
                // before WinForms raises MouseUp for that very release.
                var pending = pressedTab;
                BeginInvoke((Action)(() => { if (pressedTab == pending && !tabs.Capture) CancelTabDrag(); }));
            };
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
            Add(file,"重新加载原文件","Ctrl+R",() => OnPage(p => p.ReloadDocumentAsync()));
            Add(file,"保存","Ctrl+S",() => OnPage(p => p.SaveDocumentAsync(false)));
            Add(file,"另存为…","Ctrl+Shift+S",() => OnPage(p => p.SaveDocumentAsync(true)));
            file.DropDownItems.Add(new ToolStripSeparator());
            Add(file,"导出为 &HTML…","Ctrl+Shift+E",() => OnPage(p => p.OpenExport("html")));
            Add(file,"导出为 &PDF…","Ctrl+Shift+P",() => OnPage(p => p.OpenExport("pdf")));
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
        internal EditorPage Open(string path, string draft=null, bool restoring=false) {
            if (reviewing) return null;
            try {
                if (path != null) {
                    path = Path.GetFullPath(path);
                    var existing = Documents.FirstOrDefault(p => String.Equals(path, p.PathName, StringComparison.OrdinalIgnoreCase));
                    if (existing != null) { existing.Host.SelectDocument(existing); return existing; }
                }
                var page = new EditorPage(this, path, draft);
                Attach(page);
                page.Start();
                return page;
            } catch (Exception error) {
                if (!restoring) MessageBox.Show(this,error.Message,"轻页",MessageBoxButtons.OK,MessageBoxIcon.Warning);
                return null;
            }
        }
        private TabPage TabOf(EditorPage page) => allTabs.FirstOrDefault(tab => tab.Tag == page);
        private void Attach(EditorPage page, int index=-1) {
            page.Host = this;
            pages.Controls.Add(page);
            var tab = new TabPage { Text = page.NameInTabs, Tag = page };
            int before = index < 0 || index >= tabs.TabPages.Count ? allTabs.Count : allTabs.IndexOf(tabs.TabPages[index]);
            allTabs.Insert(before,tab);
            if (index < 0 || index >= tabs.TabPages.Count) tabs.TabPages.Add(tab);
            else tabs.TabPages.Insert(index, tab);
            tabs.SelectedTab = tab;
            PresentActive();
        }
        internal void SelectDocument(EditorPage page) {
            var tab = TabOf(page);
            if (tab == null) return;
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            if (page.Group?.Folded == true) { page.Group.Folded=false; DrawGroups(page); }
            tabs.SelectedTab = tab;
            PresentActive();
        }
        internal void Cycle(int by) {
            int count = allTabs.Count;
            if (reviewing || count < 2) return;
            int index = allTabs.IndexOf(tabs.SelectedTab);
            SelectDocument((EditorPage)allTabs[(index + count + by) % count].Tag);
        }
        private void PresentActive() {
            if (rebuilding) return;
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
            tabs.Invalidate();
            if (ActiveDocument == page) Text = tab.Text + " — 轻页";
        }
        private Rectangle CloseRect(Rectangle tab) {
            int size = Math.Min(tab.Height, 22 * DeviceDpi / 96);
            return new Rectangle(tab.Right-size-3, tab.Top+(tab.Height-size)/2, size, size);
        }
        private void DrawContours(Graphics canvas) {
            if (rebuilding || tabs.TabCount == 0) return;
            float scale = DeviceDpi / 96f;
            float bottom = Math.Min(tabs.ClientSize.Height-2*scale,tabs.ItemSize.Height);
            float top = 2*scale;
            if (bottom-top < 16*scale) return;
            canvas.SmoothingMode = SmoothingMode.AntiAlias;
            for (int start=0; start<tabs.TabCount; start++) {
                var first=(EditorPage)tabs.TabPages[start].Tag;
                var group=first.Group;
                if (group == null || group.Folded) continue;
                int end=start;
                while (end+1 < tabs.TabCount && ((EditorPage)tabs.TabPages[end+1].Tag).Group == group) end++;
                var head=tabs.GetTabRect(start);
                var tail=tabs.GetTabRect(end);
                float x=head.Left+3*scale, finish=tail.Right-2*scale;
                var tint=Color.FromArgb(accents[group.color] | unchecked((int)0xff000000));
                using (var pen=new Pen(tint,2*scale) { StartCap=LineCap.Round, EndCap=LineCap.Round })
                using (var path=new GraphicsPath()) {
                    if (tabs.SelectedIndex >= start && tabs.SelectedIndex <= end) {
                        var active=tabs.GetTabRect(tabs.SelectedIndex);
                        float left=tabs.SelectedIndex == start ? Chip(first,head).Right+4*scale : active.Left+scale;
                        float right=active.Right-6*scale;
                        float foot=4*scale, cap=9*scale;
                        path.AddLine(x,bottom,left-foot,bottom);
                        path.AddArc(left-2*foot,bottom-2*foot,2*foot,2*foot,90,-90);
                        path.AddArc(left,top,2*cap,2*cap,180,90);
                        path.AddArc(right-2*cap,top,2*cap,2*cap,270,90);
                        path.AddArc(right,bottom-2*foot,2*foot,2*foot,180,-90);
                        x=right+foot;
                    }
                    path.AddLine(x,bottom,finish,bottom);
                    canvas.DrawPath(pen,path);
                }
                start=end;
            }
        }
        private void DrawTab(object sender, DrawItemEventArgs e) {
            if (rebuilding || e.Index < 0 || e.Index >= tabs.TabCount) return;
            var tab = tabs.TabPages[e.Index];
            bool active = tabs.SelectedIndex == e.Index;
            e.Graphics.FillRectangle(active ? SystemBrushes.Window : SystemBrushes.Control, e.Bounds);
            var close = CloseRect(e.Bounds);
            var text = Rectangle.FromLTRB(e.Bounds.Left+8, e.Bounds.Top, close.Left, e.Bounds.Bottom);
            var owner=(EditorPage)tab.Tag;
            var group=owner.Group;
            if (group != null) {
                var tint=Color.FromArgb(accents[group.color] | unchecked((int)0xff000000));
                var chip=Chip(owner,e.Bounds);
                if (!chip.IsEmpty) {
                    using (var fill=new SolidBrush(Color.FromArgb(76,tint))) e.Graphics.FillRectangle(fill,chip);
                    string label=group.name + (group.Folded ? "  "+Members.Count(p => p.Group == group) : "");
                    using (var normal = new Font(tabs.Font,FontStyle.Regular))
                        TextRenderer.DrawText(e.Graphics,label,normal,chip,Color.FromArgb(57,60,66),
                            TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix);
                    text=Rectangle.FromLTRB(chip.Right+10*DeviceDpi/96,text.Top,text.Right,text.Bottom);
                }
            }
            if (group != null && !group.Folded) text.Width = Math.Max(1,text.Width-3*DeviceDpi/96);
            if (group?.Folded != true) TextRenderer.DrawText(e.Graphics,tab.Text,tabs.Font,text, SystemColors.ControlText,
                TextFormatFlags.Left|TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix);
            TextRenderer.DrawText(e.Graphics,"×",tabs.Font,close,SystemColors.GrayText,
                TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPadding);
            if (active && group == null) e.Graphics.FillRectangle(SystemBrushes.Highlight,e.Bounds.Left,e.Bounds.Bottom-2,e.Bounds.Width,2);
        }
        private void TabMouseDown(object sender, MouseEventArgs e) {
            HideTabTip();
            if (reviewing) return;
            for (int i=0; i<tabs.TabPages.Count; i++) {
                var bounds = tabs.GetTabRect(i);
                if (!bounds.Contains(e.Location)) continue;
                var page = (EditorPage)tabs.TabPages[i].Tag;
                if (e.Button == MouseButtons.Left && Chip(page,bounds).Contains(e.Location)) {
                    page.Group.Folded = !page.Group.Folded;
                    DrawGroups(ActiveDocument);
                    return;
                }
                if (e.Button == MouseButtons.Middle || (e.Button == MouseButtons.Left && CloseRect(bounds).Contains(e.Location))) CloseDocument(page);
                else if (e.Button == MouseButtons.Left) {
                    pressedTab = page;
                    pressPoint = e.Location;
                    tabs.Capture = true;
                }
                else if (e.Button == MouseButtons.Right) {
                    var actions = new ContextMenuStrip();
                    actions.Items.Add("加入或编辑分组…", null, (_, __) => EditGroup(page,e.X));
                    actions.Items.Add("关闭文档",null,(_, __) => CloseDocument(page));
                    actions.Closed += (_, __) => actions.Dispose();
                    actions.Show(tabs,e.Location);
                }
                return;
            }
        }
        [DllImport("user32")] private static extern IntPtr WindowFromPoint(Point point);
        [DllImport("user32")] private static extern IntPtr GetAncestor(IntPtr window, uint mode);
        [DllImport("user32")] private static extern IntPtr GetDesktopWindow();
        [DllImport("user32")] private static extern IntPtr GetShellWindow();
        [DllImport("user32", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
        private static EditorWindow TabDestination(Point point, out bool desktop) {
            var root = GetAncestor(WindowFromPoint(point), 2); // GA_ROOT finds the uncovered top-level HWND.
            var name = new StringBuilder(128);
            GetClassName(root, name, name.Capacity);
            desktop = Screen.AllScreens.Any(display => display.Bounds.Contains(point)) &&
                (root == IntPtr.Zero || root == GetDesktopWindow() || root == GetShellWindow() ||
                    name.ToString() == "Progman" || name.ToString() == "WorkerW");
            var host = Control.FromHandle(root) as EditorWindow;
            return host != null && host.tabs.Parent.RectangleToScreen(host.tabs.Parent.ClientRectangle).Contains(point) ? host : null;
        }
        private EditorPage tipOwner, tipPage;
        private void HideTabTip() {
            tipOwner?.ShowTabTip(null);
            tipOwner = tipPage = null;
        }
        private void TabMouseMove(object sender, MouseEventArgs e) {
            if (e.Button == MouseButtons.None && !reviewing) {
                for (int i = 0; i < tabs.TabCount; i++) {
                    var bounds = tabs.GetTabRect(i);
                    if (!bounds.Contains(e.Location)) continue;
                    var page = (EditorPage)tabs.TabPages[i].Tag;
                    var chip = Chip(page, bounds);
                    var close = CloseRect(bounds);
                    if (chip.Contains(e.Location) || close.Contains(e.Location) || page.Group?.Folded == true) break;
                    if (page != tipPage) {
                        HideTabTip();
                        tipOwner = ActiveDocument;
                        tipPage = page;
                        double x = (Math.Max(bounds.Left, chip.Right) + close.Left) / (2.0 * Math.Max(1, tabs.ClientSize.Width));
                        tipOwner?.ShowTabTip(page, x);
                    }
                    return;
                }
                HideTabTip();
            }
            if (pressedTab == null || reviewing) return;
            if (!draggingTab) {
                var size = SystemInformation.DragSize;
                if (new Rectangle(pressPoint.X-size.Width/2, pressPoint.Y-size.Height/2,size.Width,size.Height).Contains(e.Location)) return;
                draggingTab = true;
                tabs.Focus(); // Escape should cancel even when the WebView previously had the keyboard.
            }
            var target = TabDestination(tabs.PointToScreen(e.Location), out var desktop);
            tabs.Cursor = target != null || (desktop && allTabs.Count > 1) ? Cursors.SizeAll : Cursors.No;
        }
        private void CancelTabDrag() {
            pressedTab = null;
            draggingTab = false;
            tabs.Cursor = Cursors.Default;
            if (tabs.Capture) tabs.Capture = false;
        }
        private void TabMouseUp(object sender, MouseEventArgs e) {
            if (e.Button != MouseButtons.Left || pressedTab == null) return;
            var page = pressedTab;
            var move = draggingTab && !reviewing;
            var point = tabs.PointToScreen(e.Location);
            CancelTabDrag();
            if (!move || TabOf(page) == null) return;
            var target = TabDestination(point, out var desktop);
            if (target == null) {
                if (desktop && allTabs.Count > 1) Detach(page, point);
                else ActiveDocument?.FocusEditor();
                return;
            }
            if (target == this) {
                for (int i=0; i<tabs.TabCount; i++) {
                    var area=tabs.GetTabRect(i);
                    var peer=(EditorPage)tabs.TabPages[i].Tag;
                    // Leave both edges available for ordinary tab reordering.
                    if (peer == page || (!Rectangle.Inflate(area,-12,0).Contains(e.Location) &&
                                         !Chip(peer,area).Contains(e.Location))) continue;
                    page.Group = peer.Group ?? (peer.Group = new TabGroup());
                    page.Group.Folded=false;
                    DrawGroups(page);
                    return;
                }
            }
            int x = target.tabs.PointToClient(point).X, index = 0;
            for (; index < target.tabs.TabCount; index++) {
                var bounds = target.tabs.GetTabRect(index);
                if (x < bounds.Left + bounds.Width / 2) break;
            }
            if (target == this) {
                int old = tabs.TabPages.IndexOf(TabOf(page));
                if (old < index) index--;
                if (old == index) { ActiveDocument?.FocusEditor(); return; }
            }
            MoveTab(page, target, index);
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
            if (key == Keys.Escape && pressedTab != null) { CancelTabDrag(); ActiveDocument?.FocusEditor(); return true; }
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
            int logicalIndex = allTabs.IndexOf(tab);
            allTabs.Remove(tab);
            if (page.Group != null) {
                // TabControl selects index zero on removal. Resolve the neighbour
                // against the full order before rebuilding any collapsed groups.
                page.Group = null;
                var next = selected != tab ? selected?.Tag as EditorPage : null;
                if (next == null && allTabs.Count > 0)
                    next = (EditorPage)allTabs[Math.Min(logicalIndex,allTabs.Count-1)].Tag;
                DrawGroups(next);
                tab.Dispose();
                return;
            }
            tabs.TabPages.Remove(tab);
            tab.Dispose();
            if (selected != tab && selected != null) tabs.SelectedTab = selected;
            else if (tabs.TabPages.Count > 0) tabs.SelectedIndex = Math.Min(index,tabs.TabPages.Count-1);
        }
        private void MoveTab(EditorPage page, EditorWindow target, int index=-1) {
            RemoveTab(page);
            target.Attach(page, index);
            target.Activate();
            if (target != this && tabs.TabCount == 0) { allowClose = true; Close(); }
        }
        private void Detach(EditorPage page, Point p) {
            if (reviewing || page == null || allTabs.Count < 2) return;
            var area = Screen.FromPoint(p).WorkingArea;
            var size = new Size(Math.Min(Width,area.Width), Math.Min(Height,area.Height));
            var origin = new Point(Math.Max(area.Left, Math.Min(p.X-64, area.Right-size.Width)),
                Math.Max(area.Top, Math.Min(p.Y-menu.Height, area.Bottom-size.Height)));
            var target = new EditorWindow { StartPosition = FormStartPosition.Manual, Location = origin, Size = size };
            target.Show();
            MoveTab(page, target);
        }

        private static void SetReviewing(bool value) {
            reviewing = value;
            foreach (var window in Windows) {
                window.pages.Enabled = window.menu.Enabled = window.tabs.Enabled = window.addTab.Enabled =
                    window.openFile.Enabled = window.reloadFile.Enabled = !value;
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
        internal static async Task<bool> QuitForUpdateAsync(Action<UpdateWorkspace> startInstaller, EditorWindow initiatingWindow=null) {
            if (reviewing) return false;
            var windows = Windows;
            // ReviewCloseAsync selects dirty tabs while asking whether to save them.
            var selected = windows.Select(window => window.ActiveDocument).ToArray();
            int front = Array.IndexOf(windows, Form.ActiveForm as EditorWindow ?? initiatingWindow);
            SetReviewing(true);
            try {
                var docs = windows.SelectMany(window => window.Members).ToArray();
                foreach (var page in docs)
                    if (!await page.ReviewCloseAsync()) return false;
                startInstaller?.Invoke(new UpdateWorkspace {
                    ActiveWindow = front,
                    Windows = windows.Select((window, i) => new UpdateWorkspace.Group {
                        Documents = window.Members.Select(p => p.PathName).Where(path => path != null).ToArray(),
                        Selected = selected[i]?.PathName
                    }).ToArray()
                });
                foreach (var window in windows) { window.allowClose = true; window.Close(); }
                return true;
            } finally { SetReviewing(false); }
        }
    }
}

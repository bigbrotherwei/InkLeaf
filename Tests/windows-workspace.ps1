param(
    [Parameter(Mandatory)][int]$ProcessId,
    [ValidateSet('state','tabs','close','placement','maximize','restore','arrange','tear','dropBody','dropForeign','dropOwnBody','merge','group','refresh','hover')][string]$Action = 'state',
    [string]$Decisions = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public class WorkspaceProbe {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
    [DllImport("user32")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32", EntryPoint="GetWindowLongW")] static extern int GetWindowLong(IntPtr window,int index);
    [DllImport("user32")] public static extern bool IsZoomed(IntPtr window);
    [DllImport("user32")] public static extern bool ShowWindowAsync(IntPtr window,int mode);
    [DllImport("user32")] public static extern bool MoveWindow(IntPtr window,int x,int y,int width,int height,bool repaint);
    [DllImport("user32")] static extern bool EnumChildWindows(IntPtr parent, Visitor callback, IntPtr data);
    [DllImport("user32")] static extern IntPtr SendMessage(IntPtr window,int msg,IntPtr wparam,IntPtr lparam);
    [DllImport("user32")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32")] static extern bool ScreenToClient(IntPtr window,ref Point p);
    [DllImport("user32")] static extern bool ClientToScreen(IntPtr window,ref Point p);
    [DllImport("user32")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32")] static extern bool GetCursorPos(out Point position);
    [DllImport("user32")] static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extra);
    [DllImport("user32")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr window,uint mode);
    [DllImport("user32")] static extern IntPtr GetDesktopWindow();
    [DllImport("user32")] static extern IntPtr GetShellWindow();
    [StructLayout(LayoutKind.Sequential)] struct GuiInfo {
        public int Size,Flags; public IntPtr Active,Focus,Capture,Menu,Move,Caret; public Rect CaretRect;
    }
    [DllImport("user32")] static extern bool GetGUIThreadInfo(uint id,ref GuiInfo info);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; }
    public static IntPtr TabStrip(IntPtr host) {
        IntPtr tab = IntPtr.Zero;
        EnumChildWindows(host, delegate(IntPtr w,IntPtr data) {
            var cls=new StringBuilder(128); GetClassName(w,cls,cls.Capacity);
            if (cls.ToString().IndexOf("SysTabControl32",StringComparison.OrdinalIgnoreCase)<0) return true;
            tab = w; return false;
        },IntPtr.Zero);
        if (tab == IntPtr.Zero) throw new InvalidOperationException("No native tab strip");
        return tab;
    }
    public static int TabCount(IntPtr host) { return SendMessage(TabStrip(host),0x1304,IntPtr.Zero,IntPtr.Zero).ToInt32(); }
    public static int Selected(IntPtr host) { return SendMessage(TabStrip(host),0x130B,IntPtr.Zero,IntPtr.Zero).ToInt32(); }
    static IntPtr Coords(int x,int y) { return new IntPtr((y<<16)|(x&65535)); }
    static string Class(IntPtr w) { var name=new StringBuilder(128); GetClassName(w,name,name.Capacity); return name.ToString(); }
    public static bool DesktopAt(int x,int y) {
        IntPtr root=GetAncestor(WindowFromPoint(new Point {X=x,Y=y}),2);
        return root == IntPtr.Zero || root == GetDesktopWindow() || root == GetShellWindow() || Class(root)=="WorkerW" || Class(root)=="Progman";
    }
    static void ShowCursor(IntPtr tab,string phase) {
        Point p; GetCursorPos(out p); IntPtr hit=WindowFromPoint(p);
        GuiInfo info=new GuiInfo(); info.Size=Marshal.SizeOf(typeof(GuiInfo)); uint pid;
        GetGUIThreadInfo(GetWindowThreadProcessId(tab,out pid),ref info);
        Console.WriteLine("{0} at {1},{2}: hit={3}, root={4}, capture={5} (tab={6}), focus={7}",
            phase,p.X,p.Y,Class(hit),Class(GetAncestor(hit,2)),info.Capture,tab,Class(info.Focus));
    }
    public static void HoverTab(IntPtr host) {
        IntPtr tab=TabStrip(host);
        int dpi=(int)GetDpiForWindow(tab);
        int x=45*dpi/96, y=12*dpi/96;
        Point p=new Point {X=x,Y=y};
        ClientToScreen(tab,ref p);
        if (WindowFromPoint(p)!=tab || !SetCursorPos(p.X,p.Y))
            SendMessage(tab,0x0200,IntPtr.Zero,Coords(x,y));
    }
    public static void TestGroup(IntPtr host) {
        IntPtr tab=TabStrip(host);
        int dpi=(int)GetDpiForWindow(tab);
        Point point=new Point {X=212*dpi/96,Y=12*dpi/96};
        ClientToScreen(tab,ref point);
        DragSelected(host,point.X,point.Y);
        Thread.Sleep(200);
        for (int i=0;i<2;i++) {
            IntPtr xy=Coords(168*dpi/96,12*dpi/96);
            SendMessage(tab,0x0201,new IntPtr(1),xy);
            SendMessage(tab,0x0202,IntPtr.Zero,xy);
            Thread.Sleep(200);
            int count=TabCount(host);
            if (count!=2+i) throw new InvalidOperationException("Expected tab group toggle, tab count="+count);
        }
    }
    public static void DragSelected(IntPtr host, int screenX, int screenY) {
        IntPtr tab=TabStrip(host);
        int index=SendMessage(tab,0x130B,IntPtr.Zero,IntPtr.Zero).ToInt32(); // TCM_GETCURSEL
        int dpi=(int)GetDpiForWindow(tab);
        int x=(index*150+40)*dpi/96, y=12*dpi/96;
        Point start=new Point {X=x,Y=y}, cursor;
        ClientToScreen(tab,ref start);
        if (WindowFromPoint(start)==tab && SetCursorPos(start.X,start.Y) && GetCursorPos(out cursor) && cursor.X==start.X && cursor.Y==start.Y) {
            Console.WriteLine("Using system mouse to drag the native tab");
            Thread.Sleep(55);
            mouse_event(2,0,0,0,UIntPtr.Zero);
            try {
                Thread.Sleep(45);
                ShowCursor(tab,"down");
                for (int step=1;step<=8;step++) {
                    SetCursorPos(start.X+(screenX-start.X)*step/8,start.Y+(screenY-start.Y)*step/8);
                    Thread.Sleep(22);
                }
                ShowCursor(tab,"drop point");
            } finally { mouse_event(4,0,0,0,UIntPtr.Zero); }
            Thread.Sleep(60);
            return;
        }
        Console.WriteLine("Test desktop has no system cursor; delivering native tab mouse messages");
        Point target=new Point {X=screenX,Y=screenY}; ScreenToClient(tab,ref target);
        SendMessage(tab,0x0201,new IntPtr(1),Coords(x,y));
        for (int step=1;step<=8;step++) {
            SendMessage(tab,0x0200,new IntPtr(1),Coords(x+(target.X-x)*step/8,y+(target.Y-y)*step/8));
            Thread.Sleep(12);
        }
        SendMessage(tab,0x0202,IntPtr.Zero,Coords(target.X,target.Y));
    }
    public static bool Active(IntPtr window) {
        uint pid; var info=new GuiInfo(); info.Size=Marshal.SizeOf(typeof(GuiInfo));
        return GetGUIThreadInfo(GetWindowThreadProcessId(window,out pid),ref info) && info.Active==window;
    }
    public static bool Caption(IntPtr window) { return (GetWindowLong(window,-16) & 0x00C00000)!=0; }
    delegate bool Visitor(IntPtr w, IntPtr data);
    [DllImport("user32")] static extern bool EnumThreadWindows(int thread, Visitor callback, IntPtr data);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr w, StringBuilder name, int size);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder name, int size);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr w);
    [DllImport("user32", EntryPoint="SendMessageW", CharSet=CharSet.Unicode)] static extern IntPtr ReadText(IntPtr w,int msg,IntPtr size,StringBuilder text);
    public static void ClickRefresh(IntPtr host) {
        // WinForms on .NET Framework doesn't consistently expose Control.Name as a UIA AutomationId.
        IntPtr button=IntPtr.Zero;
        var captions=new List<string>();
        EnumChildWindows(host,delegate(IntPtr w,IntPtr data) {
            if (!IsWindowVisible(w) || Class(w).IndexOf("BUTTON",StringComparison.OrdinalIgnoreCase)<0) return true;
            var text=new StringBuilder(128);
            ReadText(w,0x000D,new IntPtr(text.Capacity),text); // WM_GETTEXT across processes
            captions.Add(text.ToString());
            if (!text.ToString().EndsWith("\u5237\u65b0",StringComparison.Ordinal)) return true;
            button=w;
            return false;
        },IntPtr.Zero);
        if (button==IntPtr.Zero) throw new InvalidOperationException("Missing visible refresh button. Found: "+String.Join(", ",captions));
        Rect r,frame;
        if (!IsWindowEnabled(button) || !GetWindowRect(button,out r) || !GetWindowRect(host,out frame) ||
            r.Right<=r.Left || r.Bottom<=r.Top || r.Left<frame.Left || r.Right>frame.Right || r.Top<frame.Top || r.Bottom>frame.Bottom)
            throw new InvalidOperationException("Refresh button disabled or outside the editor");
        SendMessage(button,0x00F5,IntPtr.Zero,IntPtr.Zero); // BM_CLICK
    }
    [DllImport("user32")] static extern IntPtr GetDlgItem(IntPtr w, int id);
    [DllImport("user32")] public static extern bool PostMessage(IntPtr w, int msg, IntPtr wp, IntPtr lp);
    public static string Text(IntPtr w) {
        var value = new StringBuilder(1024); GetWindowText(w,value,value.Capacity); return value.ToString();
    }
    public static IntPtr[] Windows(int pid, bool dialogs) {
        var found = new List<IntPtr>();
        foreach (ProcessThread t in Process.GetProcessById(pid).Threads) {
            EnumThreadWindows(t.Id, delegate(IntPtr w, IntPtr data) {
                var cls = new StringBuilder(128); GetClassName(w,cls,cls.Capacity);
                bool match = dialogs ? cls.ToString()=="#32770" && GetDlgItem(w,6)!=IntPtr.Zero :
                    cls.ToString().StartsWith("WindowsForms10.Window.") && Text(w).EndsWith(" \u2014 \u8f7b\u9875");
                if (match && IsWindowVisible(w)) found.Add(w);
                return true;
            },IntPtr.Zero);
        }
        return found.ToArray();
    }
}
'@
$hosts = @([WorkspaceProbe]::Windows($ProcessId,$false))
if ($Action -eq 'hover') {
    if ($hosts.Count -ne 1) { throw 'Expected one editor workspace' }
    [WorkspaceProbe]::HoverTab($hosts[0])
    exit
}
if ($Action -eq 'refresh') {
    if ($hosts.Count -ne 1) { throw 'Expected one editor workspace' }
    [WorkspaceProbe]::ClickRefresh($hosts[0])
    exit
}
if ($Action -eq 'group') {
    if ($hosts.Count -ne 1) {throw 'Expected one editor workspace'}
    [WorkspaceProbe]::TestGroup($hosts[0])
    exit
}
if ($Action -eq 'tabs') {
    $groups=@($hosts | ForEach-Object {
        @{title=[WorkspaceProbe]::Text($_);count=[WorkspaceProbe]::TabCount($_);selected=[WorkspaceProbe]::Selected($_);active=[WorkspaceProbe]::Active($_)}
    })
    ConvertTo-Json -InputObject $groups -Compress
    exit
}
if ($Action -eq 'state') {
    $titles = @($hosts | ForEach-Object { [WorkspaceProbe]::Text($_) })
    ConvertTo-Json -InputObject $titles -Compress
    exit
}
if ($Action -in @('placement','maximize','restore')) {
    if ($hosts.Count -ne 1) {throw 'Expected one editor workspace'}
    $handle=$hosts[0]
    if ($Action -eq 'placement') {
        $r=New-Object WorkspaceProbe+Rect
        [void][WorkspaceProbe]::GetWindowRect($handle,[ref]$r)
        @{caption=[WorkspaceProbe]::Caption($handle);maximized=[WorkspaceProbe]::IsZoomed($handle);rect=@($r.Left,$r.Top,$r.Right,$r.Bottom)} | ConvertTo-Json -Compress
    } else {
        $mode=if ($Action -eq 'maximize') {3} else {9}
        [void][WorkspaceProbe]::ShowWindowAsync($handle,$mode)
    }
    exit
}
if ($Action -in @('arrange','tear','dropBody','dropForeign','dropOwnBody','merge')) {
    Add-Type -AssemblyName System.Windows.Forms
    $area=[Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $single=@($hosts | Where-Object { [WorkspaceProbe]::Text($_).Contains('Drop B.markdown') })
    if ($single.Count -ne 1) {throw 'Expected one active Drop B tab'}
    $other=@($hosts | Where-Object { $_ -ne $single[0] })
    if ($Action -eq 'arrange') {
        $y=if ($other.Count) {$area.Top+164} else {$area.Top+10}
        [void][WorkspaceProbe]::MoveWindow($single[0],$area.Left+8,$y,610,400,$true)
        if ($other.Count) {[void][WorkspaceProbe]::MoveWindow($other[0],$area.Left+8,$area.Top+10,610,400,$true)}
    } elseif ($Action -eq 'tear') {
        # A hosted runner can have its console over the first candidate.
        # Select an exposed desktop pixel just as a person would.
        foreach ($x in ($area.Right-22)..$area.Left) {
            foreach ($y in @(($area.Top+100),($area.Bottom-22),($area.Top+24))) {
                if ([WorkspaceProbe]::DesktopAt($x,$y)) {
                    [WorkspaceProbe]::DragSelected($single[0],$x,$y)
                    exit
                }
            }
        }
        throw 'There is no uncovered desktop pixel for the native tear-off test'
    } elseif ($Action -eq 'dropForeign') {
        $cover=New-Object Windows.Forms.Form
        $cover.StartPosition='Manual'
        $cover.TopMost=$true
        $cover.SetBounds($area.Left+370,$area.Top+18,220,100)
        $cover.Show()
        try {
            [Windows.Forms.Application]::DoEvents()
            [WorkspaceProbe]::DragSelected($single[0],$cover.Left+85,$cover.Top+55)
        } finally { $cover.Dispose() }
    } else {
        $destination=if ($Action -eq 'dropOwnBody') {$single[0]} elseif ($other.Count -eq 1) {$other[0]} else {throw 'Expected one other editor window'}
        $tab=[WorkspaceProbe]::TabStrip($destination)
        $r=New-Object WorkspaceProbe+Rect
        [void][WorkspaceProbe]::GetWindowRect($tab,[ref]$r)
        $y=if ($Action -eq 'merge') {$r.Top+12} else {$r.Bottom+24}
        [WorkspaceProbe]::DragSelected($single[0],$r.Right-6,$y)
    }
    exit
}
if ($hosts.Count -eq 0 -or -not [WorkspaceProbe]::PostMessage($hosts[0],0x10,[IntPtr]::Zero,[IntPtr]::Zero)) { throw 'Workspace could not be closed' }
$previous = [IntPtr]::Zero
foreach ($answer in $Decisions.Split(',')) {
    $found=$false
    for ($i=0; $i -lt 150; $i++) {
        foreach ($dialog in [WorkspaceProbe]::Windows($ProcessId,$true)) {
            if ($dialog -eq $previous) { continue }
            $id=@{ 'yes'=6; 'no'=7; 'cancel'=2 }[$answer]
            if (-not $id) { throw 'Unexpected test decision' }
            $found=[WorkspaceProbe]::PostMessage($dialog,0x111,[IntPtr]$id,[IntPtr]::Zero)
            if ($found) { $previous=$dialog; break }
        }
        if ($found) { break }
        Start-Sleep -Milliseconds 100
    }
    if (-not $found) { throw "Missing save prompt ($answer)" }
}

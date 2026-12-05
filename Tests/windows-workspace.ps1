param(
    [Parameter(Mandatory)][int]$ProcessId,
    [ValidateSet('state','close','placement','maximize','restore')][string]$Action = 'state',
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
public class WorkspaceProbe {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
    [DllImport("user32")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32", EntryPoint="GetWindowLongW")] static extern int GetWindowLong(IntPtr window,int index);
    [DllImport("user32")] public static extern bool IsZoomed(IntPtr window);
    [DllImport("user32")] public static extern bool ShowWindowAsync(IntPtr window,int mode);
    public static bool Caption(IntPtr window) { return (GetWindowLong(window,-16) & 0x00C00000)!=0; }
    delegate bool Visitor(IntPtr w, IntPtr data);
    [DllImport("user32")] static extern bool EnumThreadWindows(int thread, Visitor callback, IntPtr data);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr w, StringBuilder name, int size);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder name, int size);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr w);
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

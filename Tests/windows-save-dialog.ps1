param(
    [Parameter(Mandatory)][int]$ProcessId,
    [Parameter(Mandatory)][string]$InitialName,
    [string]$ChosenName = '',
    [switch]$Cancel
)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public class NativeSavePrompt {
    delegate bool Visit(IntPtr window, IntPtr data);
    [DllImport("user32")] static extern bool EnumThreadWindows(int id, Visit visitor, IntPtr data);
    [DllImport("user32")] static extern bool EnumChildWindows(IntPtr window, Visit visitor, IntPtr data);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int length);
    [DllImport("user32")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32")] static extern IntPtr GetDlgItem(IntPtr window, int id);
    [DllImport("user32", EntryPoint="SendMessageW", CharSet=CharSet.Unicode)] static extern IntPtr ReadText(IntPtr edit, uint message, IntPtr size, StringBuilder text);
    [DllImport("user32", EntryPoint="SendMessageW")] static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wp, IntPtr lp);
    [DllImport("user32")] static extern bool PostMessage(IntPtr window, uint message, IntPtr wp, IntPtr lp);

    static string ClassName(IntPtr window) {
        var name = new StringBuilder(128); GetClassName(window, name, name.Capacity); return name.ToString();
    }
    public static IntPtr Respond(int pid, string initial, string chosen, bool cancel) {
        IntPtr found = IntPtr.Zero;
        foreach (ProcessThread thread in Process.GetProcessById(pid).Threads) {
            EnumThreadWindows(thread.Id, delegate(IntPtr window, IntPtr data) {
                if (!IsWindowVisible(window) || ClassName(window) != "#32770") return true;
                int command = cancel ? 2 : 1;
                var button = GetDlgItem(window, command);
                if (button == IntPtr.Zero) return true;
                EnumChildWindows(window, delegate(IntPtr child, IntPtr unused) {
                    if (!IsWindowVisible(child) || ClassName(child) != "Edit") return true;
                    var text = new StringBuilder(1024);
                    ReadText(child, 0x000D, (IntPtr)text.Capacity, text);
                    if (text.ToString() != initial && text.ToString() != Path.GetFileNameWithoutExtension(initial)) return true;
                    if (chosen.Length > 0) {
                        // WM_SETTEXT changes the edit control visually but does not simulate typing
                        // for the shell filename combo. Deliver WM_CHAR to its actual edit control.
                        SendMessage(child, 0x00B1, IntPtr.Zero, (IntPtr)(-1)); // EM_SETSEL: select all
                        foreach (char ch in chosen) SendMessage(child, 0x0102, (IntPtr)(int)ch, (IntPtr)1);
                        text.Clear();
                        ReadText(child, 0x000D, (IntPtr)text.Capacity, text);
                        if (text.ToString() != chosen) throw new IOException("Native filename field contains: " + text);
                    }
                    if (PostMessage(window, 0x0111, (IntPtr)command, button)) found = window;
                    return found == IntPtr.Zero;
                }, IntPtr.Zero);
                return found == IntPtr.Zero;
            }, IntPtr.Zero);
            if (found != IntPtr.Zero) break;
        }
        return found;
    }
}
'@
for ($i = 0; $i -lt 100; $i++) {
    $window = [NativeSavePrompt]::Respond($ProcessId, $InitialName, $ChosenName, $Cancel.IsPresent)
    if ($window -ne [IntPtr]::Zero) {
        for ($j = 0; $j -lt 80; $j++) {
            if (![NativeSavePrompt]::IsWindowVisible($window)) {
                Write-Output "Native Save dialog closed (cancel=$($Cancel.IsPresent), renamed=$([bool]$ChosenName))"
                exit 0
            }
            Start-Sleep -Milliseconds 100
        }
        throw 'The native Save dialog did not close'
    }
    Start-Sleep -Milliseconds 125
}
throw "No native Save dialog with the expected filename: $InitialName"

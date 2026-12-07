// Build a pair of native editor windows using the packaged application types.
// Attach their pages before WebView startup, which also exercises update during document loading.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

public static class UpdateSessionProbe {
    const BindingFlags Instance = BindingFlags.Instance | BindingFlags.NonPublic;
    static string cache;

    static object Attach(Form host, string path, string draft) {
        var page = host.GetType().Assembly.GetType("InkLeaf.Windows.EditorPage");
        object editor = Activator.CreateInstance(page, Instance, null, new object[]{host,path,draft}, null);
        host.GetType().GetMethod("Attach",Instance).Invoke(host,new object[]{editor,-1});
        return editor;
    }
    delegate bool Visit(IntPtr hwnd, IntPtr data);
    [DllImport("kernel32")] static extern uint GetCurrentThreadId();
    [DllImport("user32")] static extern bool EnumThreadWindows(uint threadId,Visit visit,IntPtr data);
    [DllImport("user32")] static extern IntPtr GetDlgItem(IntPtr window,int id);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window,StringBuilder text,int length);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window,StringBuilder text,int length);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32")] static extern bool PostMessage(IntPtr window,int msg,IntPtr wp,IntPtr lp);

    static bool Review(MethodInfo quit, Form initiating, Delegate save, int decision) {
        // The native save review runs its own dialog message loop.
        uint uiThread=GetCurrentThreadId();
        Console.WriteLine("Reviewing native editor windows, requested decision " + decision);
        using (var timeout=new System.Threading.Timer(delegate {
            Console.Error.WriteLine("Timed out during native update review " + decision);
            EnumThreadWindows(uiThread,delegate(IntPtr dialog,IntPtr unused) {
                if (!IsWindowVisible(dialog)) return true;
                var text=new StringBuilder(256);
                GetClassName(dialog,text,text.Capacity);
                string cls=text.ToString();
                GetWindowText(dialog,text,text.Capacity);
                Console.Error.WriteLine("Visible window: {0} {1}",cls,text);
                return true;
            },IntPtr.Zero);
            // The probe runs inside a dedicated Windows PowerShell child of the CI job.
            Environment.Exit(23);
        },null,45000,System.Threading.Timeout.Infinite))
        using (var timer=new Timer {Interval=60}) {
            timer.Tick += delegate {
                EnumThreadWindows(GetCurrentThreadId(),delegate(IntPtr dialog,IntPtr unused) {
                    if (!IsWindowVisible(dialog) || GetDlgItem(dialog,6)==IntPtr.Zero || GetDlgItem(dialog,7)==IntPtr.Zero)
                        return true;
                    timer.Stop();
                    Console.WriteLine("Answered native save review " + decision);
                    PostMessage(dialog,0x111,(IntPtr)decision,GetDlgItem(dialog,decision));
                    return false;
                },IntPtr.Zero);
            };
            timer.Start();
            return ((Task<bool>)quit.Invoke(null,new object[]{save,initiating})).GetAwaiter().GetResult();
        }
    }
    static void Save(object session) {
        session.GetType().GetMethod("Save",Instance).Invoke(session,new object[]{cache});
    }
    public static void Run(Type app, string directory, string first, string second, string third, string missing) {
        cache=directory;
        var window=app.Assembly.GetType("InkLeaf.Windows.EditorWindow");
        var quit=window.GetMethod("QuitForUpdateAsync",BindingFlags.Static|BindingFlags.NonPublic);
        var save=Delegate.CreateDelegate(quit.GetParameters()[0].ParameterType,
            typeof(UpdateSessionProbe).GetMethod("Save",BindingFlags.Static|BindingFlags.NonPublic));
        using (var left=(Form)Activator.CreateInstance(window,true))
        using (var right=(Form)Activator.CreateInstance(window,true)) {
            left.Show();
            var original=Attach(left,first,null);
            Attach(left,second,null);
            Attach(left,null,null);
            window.GetMethod("SelectDocument",Instance).Invoke(left,new object[]{original});
            right.Show();
            Attach(right,missing,null);
            Attach(right,null,"# Saved during update review");
            var thirdPage=Attach(right,third,null);
            left.Activate();
            if (Review(quit,left,save,2) || left.IsDisposed || right.IsDisposed ||
                File.Exists(Path.Combine(directory,"workspace.json")))
                throw new Exception("Cancel changed open windows or wrote an update session");
            window.GetMethod("SelectDocument",Instance).Invoke(right,new object[]{thirdPage});
            left.Activate();
            if (!Review(quit,left,save,6) || !left.IsDisposed || !right.IsDisposed)
                throw new Exception("Update did not finish its document review");
        }
    }
}

using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

// Throwaway: records what Windows tells apps during a shut down.
class Probe : Form {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool ShutdownBlockReasonCreate(IntPtr h, string r);
  [DllImport("user32.dll")] static extern bool LockWorkStation();
  [DllImport("user32.dll", SetLastError = true)] static extern bool ExitWindowsEx(uint f, uint r);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetProcessShutdownParameters(uint l, uint f);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool InitiateSystemShutdownEx(string m, string msg, uint t, bool force, bool reboot, uint reason);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint a, out IntPtr t);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool LookupPrivilegeValue(string s, string n, out long l);
  [StructLayout(LayoutKind.Sequential, Pack = 1)] struct TP { public int c; public long l; public int a; }
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool AdjustTokenPrivileges(IntPtr t, bool d, ref TP n, int l, IntPtr p, IntPtr r);

  static string job, role; static int n; static readonly DateTime t0 = DateTime.UtcNow;
  static void Say(string what) {
    int i = Interlocked.Increment(ref n);
    string line = DateTime.UtcNow.ToString("HH:mm:ss.fff") + " " + what;
    Console.WriteLine(role + ": " + line);
    for (int tries = 0; tries < 2; tries++) try {
      ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
      var r = (HttpWebRequest)WebRequest.Create("https://api.github.com/repos/" + Environment.GetEnvironmentVariable("GITHUB_REPOSITORY") + "/statuses/" + Environment.GetEnvironmentVariable("PROBE_SHA"));
      r.Method = "POST"; r.UserAgent = "probe"; r.Timeout = 3000;
      r.Headers["Authorization"] = "Bearer " + Environment.GetEnvironmentVariable("GH_TOKEN");
      byte[] b = Encoding.UTF8.GetBytes("{\"state\":\"success\",\"context\":\"" + job + "/" + role + "/" + i.ToString("00") + "\",\"description\":\"" + line.Replace("\"", "'") + "\"}");
      r.ContentLength = b.Length; using (var s = r.GetRequestStream()) s.Write(b, 0, b.Length);
      using (r.GetResponse()) {} return;
    } catch (Exception e) { Console.WriteLine("  post failed: " + e.Message); }
  }
  protected override void WndProc(ref Message m) {
    if (m.Msg == 0x11) {
      Say("asked to close (QUERYENDSESSION lParam=0x" + m.LParam.ToInt64().ToString("X") + ")");
      m.Result = role == "blocker" ? IntPtr.Zero : (IntPtr)1; return;
    }
    if (m.Msg == 0x16) {
      Say("ENDSESSION wParam=" + m.WParam + " lParam=0x" + m.LParam.ToInt64().ToString("X"));
      if (role == "saver" && m.WParam != IntPtr.Zero) { Thread.Sleep(2000); Say("finished saving 2 s after being told"); }
      m.Result = IntPtr.Zero; return;
    }
    base.WndProc(ref m);
  }
  static void Privilege() {
    IntPtr t; OpenProcessToken(Process.GetCurrentProcess().Handle, 0x28, out t);
    var p = new TP { c = 1, a = 2 }; LookupPrivilegeValue(null, "SeShutdownPrivilege", out p.l);
    AdjustTokenPrivileges(t, false, ref p, 0, IntPtr.Zero, IntPtr.Zero);
  }
  static void Main(string[] a) {
    job = a[0]; role = a[1];
    if (role == "starter") {
      Privilege();
      if (a[3] == "locked") { Say("lock: " + LockWorkStation()); Thread.Sleep(4000); }
      bool force = a[2] == "forced";
      bool ok = InitiateSystemShutdownEx(null, "probe", 10, force, false, 0x80000000);
      Say("InitiateSystemShutdownEx force=" + force + " 10 s: " + ok + " error=" + (ok ? 0 : Marshal.GetLastWin32Error()));
      return;
    }
    if (role == "watcher") {
      // Last in line, so it lives while other apps are still closing.
      SetProcessShutdownParameters(0x100, 0); Privilege();
      for (int i = 0; i < 40; i++) {
        Thread.Sleep(5000); Say("PC still on after " + (i + 1) * 5 + " s, shutting down=" + (SystemInformation.TerminalServerSession ? "ts" : "") + GetSystemMetrics(0x2000));
        if (i == 11) { bool ok = InitiateSystemShutdownEx(null, "probe", 0, true, false, 0x80000000); Say("push 1, forced InitiateSystemShutdownEx: " + ok + " error=" + (ok ? 0 : Marshal.GetLastWin32Error())); }
        if (i == 15) { bool ok = ExitWindowsEx(0x8 | 0x4, 0x80000000); Say("push 2, ExitWindowsEx POWEROFF+FORCE: " + ok + " error=" + (ok ? 0 : Marshal.GetLastWin32Error())); }
      }
      return;
    }
    Application.EnableVisualStyles();
    var f = new Probe { Text = role, ShowInTaskbar = true };
    f.Shown += delegate { if (role == "blocker") ShutdownBlockReasonCreate(f.Handle, "unsaved"); Say("running, session " + Process.GetCurrentProcess().SessionId); if (role == "hung") Thread.Sleep(Timeout.Infinite); };
    Application.Run(f);
  }
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
}

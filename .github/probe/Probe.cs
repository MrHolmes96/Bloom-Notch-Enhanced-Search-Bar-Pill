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

  static string job, role;
  static readonly object gate = new object();
  static void Say(string what) {
    string line = DateTime.UtcNow.ToString("HH:mm:ss.fff") + "\t" + role + "\t" + what;
    Console.WriteLine(line);
    // Straight to disk; the recorder (a system process outside this session) sends it on.
    lock (gate) using (var f = new FileStream("C:\\probe\\" + role + ".log", FileMode.Append, FileAccess.Write, FileShare.ReadWrite, 256, FileOptions.WriteThrough)) {
      byte[] b = Encoding.UTF8.GetBytes(line + "\n"); f.Write(b, 0, b.Length); f.Flush(true);
    }
  }
  static void Post(int i, string text) {
    for (int tries = 0; tries < 3; tries++) try {
      ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
      var cfg = File.ReadAllLines("C:\\probe\\cfg.txt");
      var r = (HttpWebRequest)WebRequest.Create("https://api.github.com/repos/" + cfg[0] + "/statuses/" + cfg[1]);
      r.Method = "POST"; r.UserAgent = "probe"; r.Timeout = 4000; r.Headers["Authorization"] = "Bearer " + cfg[2];
      byte[] b = Encoding.UTF8.GetBytes("{\"state\":\"success\",\"context\":\"v2/" + job + "/" + i.ToString("000") + "\",\"description\":\"" + text.Replace("\t", " ").Replace("\"", "'") + "\"}");
      r.ContentLength = b.Length; using (var st = r.GetRequestStream()) st.Write(b, 0, b.Length);
      using (r.GetResponse()) {} return;
    } catch (Exception) { Thread.Sleep(150); }
  }
  static void Record() {
    var at = new System.Collections.Generic.Dictionary<string, long>(); int i = 0; int beat = Environment.TickCount;
    while (true) {
      var fresh = new System.Collections.Generic.List<string>();
      foreach (var p in Directory.GetFiles("C:\\probe", "*.log")) {
        long from; at.TryGetValue(p, out from);
        using (var f = new FileStream(p, FileMode.Open, FileAccess.Read, FileShare.ReadWrite)) {
          if (f.Length <= from) continue; f.Position = from; var buf = new byte[f.Length - from]; f.Read(buf, 0, buf.Length); at[p] = f.Length;
          fresh.AddRange(Encoding.UTF8.GetString(buf).Split(new[] {'\n'}, StringSplitOptions.RemoveEmptyEntries));
        }
      }
      if (Environment.TickCount - beat > 10000) { beat = Environment.TickCount; string alive = ""; foreach (var q in Process.GetProcessesByName("probe")) alive += " " + q.Id + "@s" + q.SessionId; fresh.Add(DateTime.UtcNow.ToString("HH:mm:ss.fff") + "\trecorder\tPC on; probes:" + alive); }
      fresh.Sort();
      // Several lines per status (140 characters each at most).
      string text = "";
      foreach (var l in fresh) { if (text.Length > 0 && text.Length + l.Length > 132) { Post(++i, text); text = ""; } text += (text == "" ? "" : " | ") + l; }
      if (text != "") Post(++i, text.Length > 138 ? text.Substring(0, 138) : text);
      Thread.Sleep(60);
    }
  }
  protected override void WndProc(ref Message m) {
    if (m.Msg == 0x11) {
      Say("asked to close (QUERYENDSESSION lParam=0x" + m.LParam.ToInt64().ToString("X") + ")");
      m.Result = role == "blocker" ? IntPtr.Zero : (IntPtr)1; return;
    }
    if (m.Msg == 0x16) {
      Say("ENDSESSION wParam=" + m.WParam + " lParam=0x" + m.LParam.ToInt64().ToString("X"));
      if (role == "saver" && m.WParam != IntPtr.Zero) { Thread.Sleep(2000); Say("SAVED, 2 s after being told"); }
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
    if (role == "recorder") { Record(); return; }
    if (role == "starter") {
      Privilege();
      if (a[3] == "locked") { Say("lock: " + LockWorkStation()); Thread.Sleep(4000); }
      bool force = a[2] == "forced";
      if (a[2].StartsWith("exit")) {
        uint how = a[2] == "exitsoft" ? 0x8u : a[2] == "exithung" ? 0x18u : 0xCu;
        bool k = ExitWindowsEx(how, 0x80000000); Say("ExitWindowsEx 0x" + how.ToString("X") + ": " + k + " error=" + (k ? 0 : Marshal.GetLastWin32Error())); return;
      }
      bool ok = InitiateSystemShutdownEx(null, "probe", 10, force, false, 0x80000000);
      Say("InitiateSystemShutdownEx force=" + force + " 10 s: " + ok + " error=" + (ok ? 0 : Marshal.GetLastWin32Error()));
      return;
    }
    if (role == "watcher") {
      // Last in line, so it lives while other apps are still closing.
      SetProcessShutdownParameters(0x100, 0); Privilege();
      for (int i = 0; i < 40; i++) {
        Thread.Sleep(5000); Say("PC still on after " + (i + 1) * 5 + " s, shutting down=" + (SystemInformation.TerminalServerSession ? "ts" : "") + GetSystemMetrics(0x2000));
        if (i == 9) { bool ok = InitiateSystemShutdownEx(null, "probe", 0, true, false, 0x80000000); Say("push 1, forced InitiateSystemShutdownEx: " + ok + " error=" + (ok ? 0 : Marshal.GetLastWin32Error())); }
        if (i == 12) { bool ok = ExitWindowsEx(0x8 | 0x4, 0x80000000); Say("push 2, ExitWindowsEx POWEROFF+FORCE: " + ok + " error=" + (ok ? 0 : Marshal.GetLastWin32Error())); }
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

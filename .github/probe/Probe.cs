using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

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

  static string job, role; static int boot;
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
      byte[] b = Encoding.UTF8.GetBytes("{\"state\":\"success\",\"context\":\"v3/" + job + "/" + (Environment.TickCount / 1000 < 0 ? 0 : boot) + "/" + i.ToString("000") + "\",\"description\":\"" + text.Replace("\t", " ").Replace("\"", "'") + "\"}");
      r.ContentLength = b.Length; using (var st = r.GetRequestStream()) st.Write(b, 0, b.Length);
      using (r.GetResponse()) {} return;
    } catch (Exception) { Thread.Sleep(150); }
  }
  static string Run(string exe, string args) {
    var i = new ProcessStartInfo(exe, args) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
    using (var p = Process.Start(i)) { string o = p.StandardOutput.ReadToEnd() + p.StandardError.ReadToEnd(); p.WaitForExit(); return System.Text.RegularExpressions.Regex.Replace(o, "\\s+", " ").Trim(); }
  }
  const string RUN = "Software\\Microsoft\\Windows\\CurrentVersion\\Run", APPROVED = "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
  // A startup entry, on or off, as an app and Settings write them.
  static void SetStartup(string name, bool on) {
    using (var k = Registry.CurrentUser.CreateSubKey(RUN)) k.SetValue(name, "\"C:\\probe\\" + name + ".exe\"");
    using (var k = Registry.CurrentUser.CreateSubKey(APPROVED)) k.SetValue(name, on ? new byte[] {2,0,0,0,0,0,0,0,0,0,0,0} : new byte[] {3,0,0,0,1,2,3,4,5,6,7,8}, RegistryValueKind.Binary);
  }
  static void AfterRestart() {
    role = "after"; Say("PC restarted; saved files: " + string.Join(",", Array.ConvertAll(Directory.GetFiles("C:\\probe", "saved-*"), Path.GetFileName)));
    string root = null;
    foreach (var n in Registry.Users.GetSubKeyNames()) if (n.StartsWith("S-1-5-21") && !n.EndsWith("_Classes")) root = n;
    if (root == null) { Run("reg.exe", "load HKU\\P C:\\Users\\runneradmin\\NTUSER.DAT"); root = "P"; }
    foreach (var name in new[] { "KeepOn", "KeepOff", "LateOn" }) {
      object r, a; using (var k = Registry.Users.OpenSubKey(root + "\\" + RUN)) r = k == null ? null : k.GetValue(name);
      using (var k = Registry.Users.OpenSubKey(root + "\\" + APPROVED)) a = k == null ? null : k.GetValue(name);
      Say("startup " + name + ": entry " + (r != null ? "there" : "GONE") + ", " + (a == null ? "no switch" : ((byte[])a)[0] % 2 == 0 ? "ON" : "OFF"));
    }
  }
  static void Record() {
    if (File.Exists("C:\\probe\\armed.txt")) { boot = 1; File.Delete("C:\\probe\\armed.txt"); try { AfterRestart(); } catch (Exception e) { Say("after: " + e.Message); } }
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
      if (role == "saver" && m.WParam != IntPtr.Zero) { Thread.Sleep(2000); SetStartup("LateOn", true); File.WriteAllText("C:\\probe\\saved-2s", "1"); Say("SAVED, 2 s after being told"); }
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
      // Set an hour before in real life; here right before, which is harder on Windows.
      SetStartup("KeepOn", true); SetStartup("KeepOff", false);
      using (var d = Registry.CurrentUser.OpenSubKey("Control Panel\\Desktop")) Say("AutoEndTasks=" + d.GetValue("AutoEndTasks") + " HungAppTimeout=" + d.GetValue("HungAppTimeout") + " WaitToKillAppTimeout=" + d.GetValue("WaitToKillAppTimeout"));
      File.WriteAllText("C:\\probe\\armed.txt", "1");
      if (a[2] == "native") { Say("shutdown /r /t 0 (as Start > Restart)"); Process.Start("shutdown.exe", "/r /t 0"); return; }
      if (a[3] == "locked") { Say("lock: " + LockWorkStation()); Thread.Sleep(4000); }
      bool force = a[2] == "forced";
      if (a[2].StartsWith("exit")) {
        uint how = a[2] == "exitsoft" ? 0x2u : a[2] == "exithung" ? 0x12u : 0x6u;
        bool k = ExitWindowsEx(how, 0x80000000); Say("ExitWindowsEx 0x" + how.ToString("X") + ": " + k + " error=" + (k ? 0 : Marshal.GetLastWin32Error())); return;
      }
      bool ok = InitiateSystemShutdownEx(null, "probe", 10, force, true, 0x80000000);
      Say("InitiateSystemShutdownEx force=" + force + " 10 s: " + ok + " error=" + (ok ? 0 : Marshal.GetLastWin32Error()));
      return;
    }
    if (role == "watcher") {
      // Last in line, so it lives while other apps are still closing.
      SetProcessShutdownParameters(0x100, 0); Privilege();
      for (int i = 0; i < 40; i++) {
        Thread.Sleep(5000); Say("PC still on after " + (i + 1) * 5 + " s, shutting down=" + (SystemInformation.TerminalServerSession ? "ts" : "") + GetSystemMetrics(0x2000));
        if (i == 9) { bool ok = InitiateSystemShutdownEx(null, "probe", 0, true, true, 0x80000000); Say("push 1, forced InitiateSystemShutdownEx: " + ok + " error=" + (ok ? 0 : Marshal.GetLastWin32Error())); }
        if (i == 12) { bool ok = ExitWindowsEx(0x2 | 0x4, 0x80000000); Say("push 2, ExitWindowsEx POWEROFF+FORCE: " + ok + " error=" + (ok ? 0 : Marshal.GetLastWin32Error())); }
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

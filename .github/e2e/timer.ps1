# Runs the real Bloom and checks what its sleep timer, its ending with the
# session and its startup-apps log do. Throwaway branch.
param([string]$exe, [string]$which)
$data = "$env:APPDATA\com.mrholmes.bloom"
Add-Type @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class W {
  public delegate bool E(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(E e, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr r);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, IntPtr e);
  public static List<IntPtr> Of(uint pid) { var l = new List<IntPtr>(); EnumWindows((h, x) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid) l.Add(h); return true; }, IntPtr.Zero); return l; }
  // As Windows ends a session: every window is asked, then every window is told.
  public static string EndSession(uint pid) { var w = Of(pid); IntPtr r; int ok = 0, told = 0; foreach (var h in w) if (SendMessageTimeout(h, 0x11, IntPtr.Zero, IntPtr.Zero, 2, 3000, out r) != IntPtr.Zero && r != IntPtr.Zero) ok++; foreach (var h in w) if (SendMessageTimeout(h, 0x16, (IntPtr)1, IntPtr.Zero, 2, 3000, out r) != IntPtr.Zero) told++; return w.Count + " windows, " + ok + " agreed, " + told + " answered being told"; }
}
"@
function Ms { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
function Say($t) { Write-Host "`n##### $t" }
function Show($f, $n = 40) { if (Test-Path "$data\$f") { Get-Content "$data\$f" -Tail $n | ForEach-Object { "   $_" } } else { "   (no $f)" } }
function Clear-Logs { "awake.log","crash.log","startup-apps.log" | ForEach-Object { Remove-Item "$data\$_" -ErrorAction SilentlyContinue } }
function Stop-Bloom { Get-Process bloom -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 2; Get-Process bloom -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 1 }
function Timer([string]$action, [int]$inSeconds, [int]$setBefore) { New-Item -ItemType Directory -Force $data | Out-Null; $n = Ms
  [IO.File]::WriteAllText("$data\awake.json", (@{ keep = $null; countdown = $null; timer = @{ at = $n + $inSeconds * 1000; action = $action; label = $null; started = $n - $setBefore * 1000 } } | ConvertTo-Json -Compress)) }
function Start-Bloom { $p = Start-Process $exe -PassThru; $p }

Say "$which 1. Ending with the session"
Clear-Logs; $p = Start-Bloom; Start-Sleep 25
"   running: $(-not $p.HasExited)"
"   $([W]::EndSession($p.Id))"
$p.WaitForExit(10000) | Out-Null
"   ended: $($p.HasExited), exit code $($p.ExitCode)"; Show crash.log 5
"   startup log:"; Show startup-apps.log 5
Stop-Bloom

Say "$which 2. Shut down timer; the countdown is aborted from outside, nobody is there"
Clear-Logs; Timer shutdown 20 0; $p = Start-Bloom; Start-Sleep 45
Show awake.log
"   abort:"; shutdown /a 2>&1 | ForEach-Object { "   $_" }; "   abort code $LASTEXITCODE (0: there was a shut down to abort)"
Start-Sleep 100; Show awake.log
"   second abort:"; shutdown /a 2>&1; "   abort code $LASTEXITCODE"
"   somebody moves the mouse"; Start-Sleep 5; [W]::mouse_event(1, 30, 30, 0, [IntPtr]::Zero)
Start-Sleep 125; Show awake.log
shutdown /a 2>&1 | Out-Null; "   a third countdown was running: $($LASTEXITCODE -eq 0)"
Stop-Bloom

Say "$which 3. Shut down timer that came due 5 minutes ago (PC slept), somebody shows up"
Clear-Logs; Timer -action shutdown -inSeconds (-300) -setBefore 400; $p = Start-Bloom; Start-Sleep 30; [W]::mouse_event(1, 5, 5, 0, [IntPtr]::Zero); Start-Sleep 80; Show awake.log
shutdown /a 2>&1 | Out-Null; "   a countdown was running: $($LASTEXITCODE -eq 0)"; Stop-Bloom

if ($which -eq "new") {
  Say "$which 4. The same, nobody shows up"
  Clear-Logs; Timer -action shutdown -inSeconds (-300) -setBefore 400; $p = Start-Bloom; Start-Sleep 115; Show awake.log
  shutdown /a 2>&1 | Out-Null; "   a countdown was running: $($LASTEXITCODE -eq 0)"; Stop-Bloom
}

Say "$which 5. Sleep timer on a PC that can't sleep"
Clear-Logs; Timer sleep 15 0; $p = Start-Bloom; Start-Sleep 160; Show awake.log
[W]::mouse_event(1, 5, 5, 0, [IntPtr]::Zero); Start-Sleep 5; "   after the mouse moved:"; Show awake.log 3; Stop-Bloom

if ($which -eq "new") {
  Say "$which 6. Startup entries: changed while Bloom runs, and while it doesn't"
  $run = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"; $ok = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
  New-Item $run -Force -ErrorAction SilentlyContinue | Out-Null; New-Item $ok -Force -ErrorAction SilentlyContinue | Out-Null
  Clear-Logs; Remove-Item "$data\startup-apps.json" -ErrorAction SilentlyContinue; $p = Start-Bloom; Start-Sleep 15
  Set-ItemProperty $run TestSound '"C:\Program Files\Test\TestSound.exe" --quiet'; Start-Sleep 2
  $off = [byte[]](3,0,0,0) + [BitConverter]::GetBytes([DateTime]::UtcNow.ToFileTimeUtc()); "   switched off at $(Get-Date -Format 'HH:mm:ss')"
  New-ItemProperty $ok -Name TestSound -PropertyType Binary -Value $off -Force | Out-Null; Start-Sleep 2
  New-ItemProperty $ok -Name TestSound -PropertyType Binary -Value ([byte[]](2,0,0,0,0,0,0,0,0,0,0,0)) -Force | Out-Null; Start-Sleep 2
  $cpu = $p.TotalProcessorTime; Stop-Bloom
  New-ItemProperty $ok -Name TestSound -PropertyType Binary -Value $off -Force | Out-Null
  $p = Start-Bloom; Start-Sleep 12; Remove-ItemProperty $run TestSound; Start-Sleep 2; Show startup-apps.log
  "   the entry's switch is still as the test left it: $(((Get-ItemProperty $ok).TestSound)[0] -eq 3)"; Stop-Bloom
}
Say "$which 7. Bloom is killed while a shut down timer runs (its watchdog starts it again)"
Clear-Logs; Timer shutdown 100 0; $p = Start-Bloom; Start-Sleep 40; "   timer in the file: $((Get-Content "$data\awake.json" -Raw).Contains('shutdown'))"
Stop-Process -Id $p.Id -Force; Start-Sleep 90; Show awake.log; Show crash.log 3
shutdown /a 2>&1 | Out-Null; "   the PC was being shut down: $($LASTEXITCODE -eq 0)"; Stop-Bloom
Say "$which done; crash.log over the whole run:"; Show crash.log
exit 0

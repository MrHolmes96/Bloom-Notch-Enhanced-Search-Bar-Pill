# Runs the real Bloom with made-up startup entries and checks that it holds the
# chosen ones and leaves the rest alone. Check branch only.
param([string]$exe)
$data = "$env:APPDATA\com.mrholmes.bloom"
$run = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"; $ok = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
Add-Type @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class W {
  public delegate bool E(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(E e, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr r);
  public static void EndSession(uint pid) { var w = new List<IntPtr>(); EnumWindows((h, x) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid) w.Add(h); return true; }, IntPtr.Zero); IntPtr r; foreach (var h in w) SendMessageTimeout(h, 0x11, IntPtr.Zero, IntPtr.Zero, 2, 3000, out r); foreach (var h in w) SendMessageTimeout(h, 0x16, (IntPtr)1, IntPtr.Zero, 2, 3000, out r); }
}
"@
New-Item $run -Force -ErrorAction SilentlyContinue | Out-Null; New-Item $ok -Force -ErrorAction SilentlyContinue | Out-Null
$script:bad = 0
function Switch-To($n, $on) { $v = if ($on) { [byte[]](2,0,0,0,0,0,0,0,0,0,0,0) } else { [byte[]](3,0,0,0) + [BitConverter]::GetBytes([DateTime]::UtcNow.ToFileTimeUtc()) }; New-ItemProperty $ok -Name $n -PropertyType Binary -Value $v -Force | Out-Null }
function State($n) { $e = (Get-ItemProperty $run).$n; $b = (Get-ItemProperty $ok).$n; if (!$e) { "gone" } elseif ($b -and $b[0] % 2) { "off" } else { "on" } }
function Expect($what, $n, $want, $within) { $t = Get-Date; do { $s = State $n; if ($s -eq $want) { break }; Start-Sleep -Milliseconds 100 } while (((Get-Date) - $t).TotalSeconds -lt $within); $r = if ($s -eq $want) { "ok  " } else { $script:bad++; "FAIL" }; Write-Host ("{0} {1}: {2} after {3:0.0} s" -f $r, $what, $s, ((Get-Date) - $t).TotalSeconds) }
function Stays($what, $n, $want, $for) { Start-Sleep $for; $s = State $n; $r = if ($s -eq $want) { "ok  " } else { $script:bad++; "FAIL" }; Write-Host "$r ${what}: still $s after $for s" }
function Stop-Bloom { 1..2 | ForEach-Object { Get-Process bloom -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 2 } }
New-Item -ItemType Directory -Force C:\apps | Out-Null
"Sound","Overlay","Free","Uninstalled" | ForEach-Object { Copy-Item C:\Windows\System32\where.exe "C:\apps\$_.exe"; Set-ItemProperty $run $_ "C:\apps\$_.exe" }
Switch-To Sound $true; Switch-To Overlay $false; Switch-To Free $true; Switch-To Uninstalled $true

$p = Start-Process $exe -PassThru; Start-Sleep 25; Stop-Bloom
$f = "$data\settings.json"; $j = if (Test-Path $f) { Get-Content $f -Raw | ConvertFrom-Json -AsHashtable } else { @{} }
$j["bloom-startup-keep"] = (@{ Sound = @{ on = $true; command = "C:\apps\Sound.exe" }; Overlay = @{ on = $false; command = "C:\apps\Overlay.exe" }; Uninstalled = @{ on = $true; command = "C:\apps\Uninstalled.exe" } } | ConvertTo-Json -Compress)
[IO.File]::WriteAllText($f, ($j | ConvertTo-Json -Compress -Depth 9))
$p = Start-Process $exe -PassThru; Start-Sleep 20

Switch-To Sound $false;   Expect "always on, something switched it off" Sound on 5
Switch-To Overlay $true;  Expect "always off, it switched itself on" Overlay off 5
Switch-To Free $false;    Stays "not chosen: left alone" Free off 4
Switch-To Free $true;     Stays "not chosen: left alone" Free on 4
Remove-ItemProperty $run Sound; Expect "always on, its entry removed" Sound on 60
"     entry: $((Get-ItemProperty $run).Sound)"
Remove-ItemProperty $run Uninstalled; Start-Sleep 5; Remove-Item C:\apps\Uninstalled.exe; Stays "uninstalled (entry, then program)" Uninstalled gone 50
1..12 | ForEach-Object { Switch-To Overlay $true; Start-Sleep -Milliseconds 700 }; "     an app that insists, 12 times in 8 s: now $(State Overlay)"; Expect "and once it stops" Overlay off 90
$c = $p.TotalProcessorTime; Start-Sleep 20; $p.Refresh(); "     processor time of all of Bloom's main process over 20 quiet s: {0:0.00} s" -f ($p.TotalProcessorTime - $c).TotalSeconds
Stop-Bloom
Remove-ItemProperty $run Sound; Switch-To Overlay $true; $p = Start-Process $exe -PassThru
Expect "entry lost while Bloom was closed" Sound on 25; Expect "switched on while Bloom was closed" Overlay off 25; Start-Sleep 15
Remove-ItemProperty $run Sound; Switch-To Overlay $true; [W]::EndSession($p.Id); $p.WaitForExit(10000) | Out-Null
Expect "entry lost as Windows ends the session" Sound on 1; Expect "switched on as Windows ends the session" Overlay off 1; "     Bloom ended with code $($p.ExitCode)"
Stop-Bloom
Write-Host "`n--- startup-apps.log"; Get-Content "$data\startup-apps.log" | ForEach-Object { "   $_" }
Write-Host "`n--- crash.log"; Get-Content "$data\crash.log" -ErrorAction SilentlyContinue | ForEach-Object { "   $_" }
Write-Host "`n$script:bad failed"; exit $script:bad

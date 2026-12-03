Add-Type -AssemblyName System.Windows.Forms
$sig = @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
[DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
'@
Add-Type -MemberDefinition $sig -Name NativeReload3 -Namespace Win32
$p = Get-Process -Name 'DeepSeek Harness' -ErrorAction Stop | Where-Object { $_.MainWindowTitle -like '*DeepSeek Harness*' } | Select-Object -First 1
if (-not $p) { throw 'main window not found' }
$h = $p.MainWindowHandle
if ([Win32.NativeReload3]::IsIconic($h)) { [Win32.NativeReload3]::ShowWindow($h, 9) | Out-Null }
[Win32.NativeReload3]::SwitchToThisWindow($h, $true)
Start-Sleep -Milliseconds 500
[Win32.NativeReload3]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 300
$fg = [Win32.NativeReload3]::GetForegroundWindow()
$title = New-Object System.Text.StringBuilder 256
[Win32.NativeReload3]::GetWindowText($fg, $title, 256) | Out-Null
"foreground=$($fg) title=[$($title.ToString())] hwnd=$h"
if ($fg -eq $h) {
  $shell = New-Object -ComObject WScript.Shell
  $shell.SendKeys('^r')
  'ctrl+r sent'
} else { 'NOT foreground; not sending' }

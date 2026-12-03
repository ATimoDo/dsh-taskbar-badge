Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Hov2 {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    public struct POINT { public int X; public int Y; }
}
'@
[void][Hov2]::SetProcessDPIAware()
$before = New-Object Hov2+POINT
[void][Hov2]::GetCursorPos([ref]$before)
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
function Shot([string]$name) {
    $bitmap = New-Object System.Drawing.Bitmap 200, 80
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen(790, $screen.Height - 80, 0, 0, (New-Object System.Drawing.Size(200, 80)))
    $graphics.Dispose()
    $bitmap.Save("C:\Users\29378\Documents\deepseek-harness\default-workspace\dsh-taskbar-badge\test\$name")
    $bitmap.Dispose()
}
Shot 'hv-before.png'
[void][Hov2]::SetCursorPos(841, 1052)
Start-Sleep -Milliseconds 400
for ($i = 1; $i -le 12; $i++) {
    Shot ("hv-hop-" + $i + ".png")
    Start-Sleep -Milliseconds 250
}
[void][Hov2]::SetCursorPos($before.X, $before.Y)
Start-Sleep -Milliseconds 400
Shot 'hv-after.png'
"done"

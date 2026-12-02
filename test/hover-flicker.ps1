param(
    [int]$HostProcessId = 25652,
    [int]$Count = 3,
    [int]$IconX = 845,
    [int]$IconY = 1052,
    [int]$OtherX = 1400,
    [int]$OtherY = 1045,
    [int]$Samples = 60,
    [int]$IntervalMs = 80
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DshFlick {
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, int extra);
    public static void Glide(int fromX, int fromY, int toX, int toY, int steps, int delayMs) {
        for (int i = 1; i <= steps; i++) {
            SetCursorPos(fromX + (toX - fromX) * i / steps, fromY + (toY - fromY) * i / steps);
            mouse_event(0x0001, 0, 0, 0, 0);
            System.Threading.Thread.Sleep(delayMs);
        }
    }
}
"@

$source = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\TaskbarBadge.cs'), [System.Text.Encoding]::UTF8)
Add-Type -TypeDefinition $source -ReferencedAssemblies @(
    [System.Drawing.Bitmap].Assembly.Location,
    [System.Windows.Forms.Form].Assembly.Location
)

$controller = [DshTaskbarBadge.Controller]::new($HostProcessId)
$bitmap = New-Object System.Drawing.Bitmap 24, 24
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
function Sample-Badge([int]$left, [int]$top) {
    $graphics.CopyFromScreen($left, $top, 0, 0, $bitmap.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)
    # Sample only the badge core. The outer ring is transparent, so a taskbar
    # hover highlight bleeding through the corners would otherwise read as
    # "badge missing" even though the badge itself is fully drawn.
    $dark = 0
    for ($y = 4; $y -lt 20; $y++) {
        for ($x = 4; $x -lt 20; $x++) {
            $p = $bitmap.GetPixel($x, $y)
            if ($p.R -le 90 -and $p.G -le 90 -and $p.B -le 90) { $dark++ }
        }
    }
    # A drawn badge is a near-black disc (~200 dark px of 256); the bare white
    # DSH icon tile leaves this region almost entirely bright.
    if ($dark -lt 100) { return 'missing' }
    return 'ok'
}

$result = [ordered]@{}
try {
    [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(600, 400)
    Start-Sleep -Milliseconds 600
    $s = $controller.Update($Count)
    $bx = $s.AnchorX
    $by = $s.AnchorY

    $idle = @()
    1..10 | ForEach-Object { $idle += Sample-Badge $bx $by; Start-Sleep -Milliseconds $IntervalMs }
    $result.idleMissing = ($idle | Where-Object { $_ -eq 'missing' }).Count

    [DshFlick]::Glide(600, 400, $OtherX, $OtherY, 20, 30)
    Start-Sleep -Milliseconds 400
    $other = @()
    1..$Samples | ForEach-Object { $other += Sample-Badge $bx $by; Start-Sleep -Milliseconds $IntervalMs }
    $result.hoverOtherMissing = ($other | Where-Object { $_ -eq 'missing' }).Count
    $result.hoverOtherSamples = $Samples

    # Now hover the DSH icon itself. The preview flyout legitimately covers the
    # badge, so only the settled period after the flyout opens is counted.
    [DshFlick]::Glide($OtherX, $OtherY, $IconX, $IconY, 20, 30)
    Start-Sleep -Milliseconds 2000
    [DshFlick]::Glide($IconX, $IconY, $IconX, $IconY, 1, 1)
    $settled = @()
    1..$Samples | ForEach-Object { $settled += Sample-Badge $bx $by; Start-Sleep -Milliseconds $IntervalMs }
    $result.hoverDshMissing = ($settled | Where-Object { $_ -eq 'missing' }).Count
    $result.hoverDshSamples = $Samples

    [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(600, 500)
    Start-Sleep -Milliseconds 900
    $back = @()
    1..10 | ForEach-Object { $back += Sample-Badge $bx $by; Start-Sleep -Milliseconds $IntervalMs }
    $result.afterMissing = ($back | Where-Object { $_ -eq 'missing' }).Count
}
finally {
    $controller.Update(0) | Out-Null
    $controller.Dispose()
    $graphics.Dispose()
    $bitmap.Dispose()
    [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(600, 500)
}
$result | ConvertTo-Json -Compress
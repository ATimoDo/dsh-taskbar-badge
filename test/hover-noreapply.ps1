param(
    [int]$HostProcessId = 25652,
    [int]$Count = 3,
    [int]$IconX = 845,
    [int]$IconY = 1052,
    [int]$OtherX = 1400,
    [int]$OtherY = 1045
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DshHover {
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

function Measure-Badge([int]$left, [int]$top) {
    $bmp = New-Object System.Drawing.Bitmap 24, 24
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($left, $top, 0, 0, $bmp.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)
    $g.Dispose()
    $dark = 0
    $white = 0
    for ($y = 0; $y -lt 24; $y++) {
        for ($x = 0; $x -lt 24; $x++) {
            $p = $bmp.GetPixel($x, $y)
            if ($p.R -le 60 -and $p.G -le 60 -and $p.B -le 60) { $dark++ }
            if ($p.R -ge 200 -and $p.G -ge 200 -and $p.B -ge 200) { $white++ }
        }
    }
    $bmp.Dispose()
    return @{ dark = $dark; white = $white }
}

$rows = @()
# Construct the controller and apply ONCE. After this there is no further
# Update() call, so nothing re-raises the overlay except the keeper thread --
# exactly what production does.
$controller = [DshTaskbarBadge.Controller]::new($HostProcessId)
try {
    [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(600, 400)
    Start-Sleep -Milliseconds 700
    $s = $controller.Update($Count)
    $bx = $s.AnchorX
    $by = $s.AnchorY
    $m = Measure-Badge $bx $by
    $rows += [pscustomobject]@{ phase = 'applied'; dark = $m.dark; white = $m.white; x = $bx; y = $by }

    # Hover the DSH icon itself; the Windows thumbnail preview appears.
    [DshHover]::Glide(600, 400, $IconX, $IconY, 24, 35)
    for ($i = 1; $i -le 5; $i++) {
        Start-Sleep -Milliseconds 500
        $m = Measure-Badge $bx $by
        $rows += [pscustomobject]@{ phase = "hover-dsh-$i"; dark = $m.dark; white = $m.white }
    }
    $bmp = New-Object System.Drawing.Bitmap 1920, 260
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen(0, 820, 0, 0, $bmp.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)
    $g.Dispose()
    $bmp.Save((Join-Path $PSScriptRoot 'hover-noreapply-dsh.png'), [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()

    # Hover a completely unrelated taskbar icon.
    [DshHover]::Glide($IconX, $IconY, $OtherX, $OtherY, 24, 35)
    for ($i = 1; $i -le 5; $i++) {
        Start-Sleep -Milliseconds 500
        $m = Measure-Badge $bx $by
        $rows += [pscustomobject]@{ phase = "hover-other-$i"; dark = $m.dark; white = $m.white }
    }
    $bmp = New-Object System.Drawing.Bitmap 1920, 260
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen(0, 820, 0, 0, $bmp.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)
    $g.Dispose()
    $bmp.Save((Join-Path $PSScriptRoot 'hover-noreapply-other.png'), [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()

    [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(600, 500)
}
finally {
    $controller.Update(0) | Out-Null
    $controller.Dispose()
    [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(600, 500)
}
$rows | ConvertTo-Json -Compress
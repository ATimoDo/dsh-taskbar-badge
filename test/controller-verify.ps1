param(
    [int]$HostProcessId = 0,
    [int]$Count = 3
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$references = @(
    [System.Drawing.Bitmap].Assembly.Location,
    [System.Windows.Forms.Form].Assembly.Location
)
Add-Type -Path (Join-Path $PSScriptRoot '..\TaskbarBadge.cs') -ReferencedAssemblies $references

if ($HostProcessId -le 0) { $HostProcessId = [int]$PID }

$controller = $null
try {
    $controller = New-Object DshTaskbarBadge.Controller $HostProcessId
    $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $taskbar = New-Object System.Drawing.Rectangle 0, ($screen.Height - 50), $screen.Width, 50
    $snapshot = $controller.Update($Count)
    Start-Sleep -Milliseconds 300

    $shot = New-Object System.Drawing.Bitmap $taskbar.Width, $taskbar.Height
    $graphics = [System.Drawing.Graphics]::FromImage($shot)
    $graphics.CopyFromScreen($taskbar.Left, $taskbar.Top, 0, 0, $shot.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)
    $graphics.Dispose()

    $shotPath = Join-Path $PSScriptRoot 'controller-taskbar.png'
    $shot.Save($shotPath, [System.Drawing.Imaging.ImageFormat]::Png)

    $cropLeft = [Math]::Max(0, $snapshot.AnchorX - $taskbar.Left - 24)
    $cropTop = [Math]::Max(0, $snapshot.AnchorY - $taskbar.Top - 20)
    $cropWidth = [Math]::Min(96, $shot.Width - $cropLeft)
    $cropHeight = [Math]::Min(76, $shot.Height - $cropTop)
    $crop = New-Object System.Drawing.Bitmap $cropWidth, $cropHeight
    $cropGraphics = [System.Drawing.Graphics]::FromImage($crop)
    $cropGraphics.DrawImage($shot, (New-Object System.Drawing.Rectangle 0, 0, $cropWidth, $cropHeight), (New-Object System.Drawing.Rectangle $cropLeft, $cropTop, $cropWidth, $cropHeight), [System.Drawing.GraphicsUnit]::Pixel)
    $cropGraphics.Dispose()
    $cropPath = Join-Path $PSScriptRoot 'controller-badge-crop.png'
    $crop.Save($cropPath, [System.Drawing.Imaging.ImageFormat]::Png)

    $badgePixels = 0
    $inset = [Math]::Max(2, [int][Math]::Round($snapshot.BadgeSize * 0.28))
    $badgeLeft = [Math]::Min($screen.Width, $snapshot.AnchorX + $inset)
    $badgeRight = [Math]::Min($screen.Width, $snapshot.AnchorX + $snapshot.BadgeSize - $inset)
    $badgeTop = [Math]::Max($taskbar.Top, $snapshot.AnchorY + $inset)
    $badgeBottom = [Math]::Min($screen.Height, $snapshot.AnchorY + $snapshot.BadgeSize - $inset)
    for ($y = $badgeTop; $y -lt $badgeBottom; $y++) {
        for ($x = $badgeLeft; $x -lt $badgeRight; $x++) {
            $pixel = $shot.GetPixel($x - $taskbar.Left, $y - $taskbar.Top)
            if ($pixel.R -ge 200 -and $pixel.G -ge 200 -and $pixel.B -ge 200) { $badgePixels++ }
        }
    }
    $shot.Dispose()

    [pscustomobject]@{
        ok = $snapshot.IconFound -and $snapshot.VerifiedWindows -eq 1 -and $badgePixels -gt 4
        iconFound = $snapshot.IconFound
        taskbarVisible = $snapshot.TaskbarVisible
        anchorX = $snapshot.AnchorX
        anchorY = $snapshot.AnchorY
        badgeSize = $snapshot.BadgeSize
        anchorScore = $snapshot.AnchorScore
        foreground = $snapshot.Foreground
        badgePixels = $badgePixels
        screenshot = $shotPath
        crop = $cropPath
    } | ConvertTo-Json -Compress
}
finally {
    if ($controller -ne $null) { $controller.Dispose() }
}
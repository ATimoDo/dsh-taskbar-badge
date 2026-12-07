param([Parameter(Mandatory=$true)][int]$HostProcessId)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$source = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot 'TaskbarBadge.cs'), [System.Text.Encoding]::UTF8)
Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing, System.Windows.Forms
$badge = [DshTaskbarBadge.Controller]::new($HostProcessId)
try {
    while ($null -ne ($line = [Console]::ReadLine())) {
        $request = $null
        try {
            $request = ConvertFrom-Json -InputObject $line
            $count = -1
            if ($null -ne $request.count) {
                if ($request.count -isnot [int] -and $request.count -isnot [long]) { throw 'Invalid count' }
                if ($request.count -lt 0 -or $request.count -gt 2147483647) { throw 'Invalid count' }
                $count = [int]$request.count
            }
            $style = $request.style
            $size = 16
            $position = 'bottom-right'
            $positionX = 100
            $positionY = 100
            $background = '#26252D'
            $foreground = '#FFFFFF'
            if ($null -ne $style) {
                if ($null -ne $style.size) {
                    if ($style.size -isnot [int] -and $style.size -isnot [long]) { throw 'Invalid style size' }
                    if ($style.size -lt 6 -or $style.size -gt 16) { throw 'Invalid style size' }
                    $size = [int]$style.size
                }
                if ($null -ne $style.position) {
                    if (@('bottom-right','bottom-left','top-right','top-left','custom') -notcontains [string]$style.position) { throw 'Invalid style position' }
                    $position = [string]$style.position
                }
                if ($null -ne $style.positionX) {
                    if ($style.positionX -isnot [int] -and $style.positionX -isnot [long]) { throw 'Invalid style positionX' }
                    if ($style.positionX -lt 0 -or $style.positionX -gt 100) { throw 'Invalid style positionX' }
                    $positionX = [int]$style.positionX
                }
                if ($null -ne $style.positionY) {
                    if ($style.positionY -isnot [int] -and $style.positionY -isnot [long]) { throw 'Invalid style positionY' }
                    if ($style.positionY -lt 0 -or $style.positionY -gt 100) { throw 'Invalid style positionY' }
                    $positionY = [int]$style.positionY
                }
                if ($style.background -match '^#[0-9a-fA-F]{6}$') { $background = [string]$style.background }
                if ($style.foreground -match '^#[0-9a-fA-F]{6}$') { $foreground = [string]$style.foreground }
            }
            if ($null -eq $style) {
                $snapshot = $badge.Update($count)
            } else {
                $snapshot = $badge.Update($count, $size, $position, $positionX, $positionY, $background, $foreground)
            }
            @{ id=$request.id; ok=$true; count=$snapshot.Count; windows=$snapshot.Windows; verifiedWindows=$snapshot.VerifiedWindows; foreground=$snapshot.Foreground; ownerPid=$snapshot.OwnerPid; iconFound=$snapshot.IconFound; taskbarVisible=$snapshot.TaskbarVisible; anchorX=$snapshot.AnchorX; anchorY=$snapshot.AnchorY; anchorScore=$snapshot.AnchorScore; badgeSize=$snapshot.BadgeSize; formVisible=$snapshot.FormVisible; cloaked=$snapshot.Cloaked; formLeft=$snapshot.FormLeft; formTop=$snapshot.FormTop; formWidth=$snapshot.FormWidth; formHeight=$snapshot.FormHeight; formHandle=$snapshot.FormHandle; locateCount=$snapshot.LocateCount; keeperTicks=$snapshot.KeeperTicks; keeperError=$snapshot.KeeperError; uiTimeouts=$snapshot.UiTimeouts; dragging=$snapshot.Dragging } | ConvertTo-Json -Compress | ForEach-Object { [Console]::WriteLine($_) }
        } catch {
            @{ id=$request.id; ok=$false; error=$_.Exception.Message } | ConvertTo-Json -Compress | ForEach-Object { [Console]::WriteLine($_) }
        }
    }
} finally {
    $badge.Dispose()
}

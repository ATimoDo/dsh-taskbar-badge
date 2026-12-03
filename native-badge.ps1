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
            $snapshot = $badge.Update($count)
            @{ id=$request.id; ok=$true; count=$snapshot.Count; windows=$snapshot.Windows; verifiedWindows=$snapshot.VerifiedWindows; foreground=$snapshot.Foreground; ownerPid=$snapshot.OwnerPid; iconFound=$snapshot.IconFound; taskbarVisible=$snapshot.TaskbarVisible; anchorX=$snapshot.AnchorX; anchorY=$snapshot.AnchorY; anchorScore=$snapshot.AnchorScore; badgeSize=$snapshot.BadgeSize; formVisible=$snapshot.FormVisible; cloaked=$snapshot.Cloaked; formLeft=$snapshot.FormLeft; formTop=$snapshot.FormTop; formWidth=$snapshot.FormWidth; formHeight=$snapshot.FormHeight; formHandle=$snapshot.FormHandle; locateCount=$snapshot.LocateCount; keeperTicks=$snapshot.KeeperTicks; keeperError=$snapshot.KeeperError; dragging=$snapshot.Dragging } | ConvertTo-Json -Compress | ForEach-Object { [Console]::WriteLine($_) }
        } catch {
            @{ id=$request.id; ok=$false; error=$_.Exception.Message } | ConvertTo-Json -Compress | ForEach-Object { [Console]::WriteLine($_) }
        }
    }
} finally {
    $badge.Dispose()
}

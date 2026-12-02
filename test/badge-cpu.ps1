param([int]$HostProcessId = 25652, [int]$Count = 3, [int]$Seconds = 10)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$source = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\TaskbarBadge.cs'), [System.Text.Encoding]::UTF8)
Add-Type -TypeDefinition $source -ReferencedAssemblies @(
    [System.Drawing.Bitmap].Assembly.Location,
    [System.Windows.Forms.Form].Assembly.Location
)
$self = [System.Diagnostics.Process]::GetCurrentProcess()
$controller = [DshTaskbarBadge.Controller]::new($HostProcessId)
try {
    $controller.Update($Count) | Out-Null
    Start-Sleep -Milliseconds 800
    $self.Refresh()
    $cpuBefore = $self.TotalProcessorTime.TotalSeconds
    $wall = [System.Diagnostics.Stopwatch]::StartNew()
    Start-Sleep -Seconds $Seconds
    $wall.Stop()
    $self.Refresh()
    $cpuAfter = $self.TotalProcessorTime.TotalSeconds
    $percent = ($cpuAfter - $cpuBefore) / $wall.Elapsed.TotalSeconds / [Environment]::ProcessorCount * 100
}
finally {
    $controller.Update(0) | Out-Null
    $controller.Dispose()
}
[ordered]@{
    seconds = [math]::Round($wall.Elapsed.TotalSeconds, 2)
    cpuSeconds = [math]::Round($cpuAfter - $cpuBefore, 3)
    cpuPercentOneCore = [math]::Round($percent * [Environment]::ProcessorCount, 2)
    cpuPercentOfMachine = [math]::Round($percent, 2)
} | ConvertTo-Json -Compress
# Restores the original DSH resources\app.asar after the "native taskbar badge"
# enabler from dsh-taskbar-badge wrote its IPC into the desktop shell.
#
# Needed when the plugin is already uninstalled (so the settings button is
# gone), when the installation was updated, or when the automatic rollback
# refused because the file changed. Quit DSH completely before running it.
#
#   powershell -ExecutionPolicy Bypass -File restore-native-overlay.ps1
#   powershell -ExecutionPolicy Bypass -File restore-native-overlay.ps1 -AppAsar "D:\Apps\DeepSeek Harness\resources\app.asar"

param(
    [string]$AppAsar = '',
    [string]$DshHome = ''
)

$ErrorActionPreference = 'Stop'

if ($DshHome -eq '') {
    $DshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
}
if ($AppAsar -eq '') {
    $state = Join-Path $DshHome 'taskbar-badge\shell-patch\state.json'
    if (Test-Path $state) {
        $AppAsar = (Get-Content -Raw $state | ConvertFrom-Json).appAsar
    } else {
        $AppAsar = Join-Path (Split-Path (Split-Path $PSCommandPath -Parent) -Parent) 'resources\app.asar'
    }
}

$header = Join-Path $DshHome 'taskbar-badge\shell-patch\header.bin'
$stateFile = Join-Path $DshHome 'taskbar-badge\shell-patch\state.json'

if (-not (Test-Path $AppAsar)) { throw "app.asar not found: $AppAsar" }
if (-not (Test-Path $header)) { throw "No backup header at $header - restore manually from a DSH installer." }
if (-not (Test-Path $stateFile)) { throw "No patch state at $stateFile - restore manually from a DSH installer." }

$bytes = (Get-Content -Raw $stateFile | ConvertFrom-Json)
$originalSize = [long]$bytes.originalSize
$patchedSize = [long]$bytes.patchedSize
$currentSize = (Get-Item $AppAsar).Length

if ($currentSize -ne $patchedSize) {
    Write-Warning "app.asar is $currentSize bytes, expected $patchedSize. Continuing anyway; quit DSH first if it is running."
}

$headerBytes = [System.IO.File]::ReadAllBytes($header)
$stream = [System.IO.File]::Open($AppAsar, 'Open', 'ReadWrite')
try {
    $stream.Position = 0
    $stream.Write($headerBytes, 0, $headerBytes.Length)
    $stream.Flush($true)
    $stream.SetLength($originalSize)
    $stream.Flush($true)
} finally {
    $stream.Dispose()
}

Remove-Item -Force $header
Remove-Item -Force $stateFile
Remove-Item -Force (Join-Path $DshHome 'taskbar-badge\shell-patch\journal.json') -ErrorAction SilentlyContinue

"Restored $AppAsar to $originalSize bytes. Start DSH again."

# Restores the original DSH resources\app.asar after the "native taskbar badge"
# enabler from dsh-taskbar-badge wrote its IPC into the desktop shell.
#
# Use it when DSH will not start after an interrupted patch, when the plugin is
# already uninstalled, or when the in-app restore is unavailable. Quit DSH
# completely before running it.
#
#   powershell -ExecutionPolicy Bypass -File restore-native-overlay.ps1
#   powershell -ExecutionPolicy Bypass -File restore-native-overlay.ps1 -AppAsar "D:\Apps\DeepSeek Harness\resources\app.asar"
#
# It reads state.json when the patch completed, or journal.json when it was
# interrupted, and refuses to touch a file that is not the build the backup was
# taken from (a DSH update changes the size).

param(
    [string]$AppAsar = '',
    [string]$DshHome = '',
    [switch]$Force
)

$ErrorActionPreference = 'Stop'

if ($DshHome -eq '') {
    $DshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
}
$patchDir = Join-Path $DshHome 'taskbar-badge\shell-patch'
$stateFile = Join-Path $patchDir 'state.json'
$journalFile = Join-Path $patchDir 'journal.json'
$headerFile = Join-Path $patchDir 'header.bin'

function Read-Json([string]$path) {
    if (-not (Test-Path $path)) { return $null }
    try { return Get-Content -Raw $path | ConvertFrom-Json } catch { return $null }
}

# Without state.json the journal from an interrupted apply is the only record,
# and that is exactly the case where DSH may not start at all.
$record = Read-Json $stateFile
$fromJournal = $false
if ($null -eq $record) {
    $record = Read-Json $journalFile
    $fromJournal = $true
}
if ($null -eq $record) {
    throw "No patch record found in $patchDir. Restore app.asar from a DSH installer."
}

if ($AppAsar -eq '') {
    if ($record.appAsar) { $AppAsar = [string]$record.appAsar }
    else { $AppAsar = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'resources\app.asar' }
}

if (-not (Test-Path $AppAsar)) { throw "app.asar not found: $AppAsar" }
if (-not (Test-Path $headerFile)) { throw "No backup header at $headerFile. Restore app.asar from a DSH installer." }

$currentSize = (Get-Item $AppAsar).Length
$patchedSize = [long]$record.patchedSize
$originalSize = [long]$record.originalSize

if ($patchedSize -le 0 -or $originalSize -le 0) {
    throw "Patch record is incomplete ($stateFile). Restore app.asar from a DSH installer."
}

# The data area is appended before the header is touched, so an interrupted
# patch always leaves either the original size (nothing was written) or the
# patched size (data appended, header possibly half-written).
if ($currentSize -eq $originalSize -and $currentSize -ne $patchedSize) {
    foreach ($path in @($headerFile, $stateFile, $journalFile, (Join-Path $patchDir 'backup.json'))) {
        Remove-Item -Force $path -ErrorAction SilentlyContinue
    }
    "app.asar was never modified ($originalSize bytes); cleaned up the interrupted patch record."
    exit 0
}

# The size is the build fingerprint: a DSH update replaces the archive with a
# different size, and writing an old directory header over it would corrupt the
# installation.
if ($currentSize -ne $patchedSize -and -not $Force) {
    throw ("app.asar is $currentSize bytes but the patch record expects $patchedSize. " +
        "This looks like a different DSH build; restoring the old header would corrupt it. " +
        "Use -Force only if you are certain.")
}

$headerBytes = [System.IO.File]::ReadAllBytes($headerFile)
if ($headerBytes.Length -ne [long]$record.dataBase) {
    throw "Backup header is $($headerBytes.Length) bytes, expected $($record.dataBase). Restore app.asar from a DSH installer."
}
if ($record.originalHeaderHash) {
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $headerFile).Hash.ToLowerInvariant()
    if ($hash -ne ([string]$record.originalHeaderHash).ToLowerInvariant()) {
        throw 'Backup header does not match its recorded hash. Restore app.asar from a DSH installer.'
    }
}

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

foreach ($path in @($headerFile, $stateFile, $journalFile, (Join-Path $patchDir 'backup.json'))) {
    Remove-Item -Force $path -ErrorAction SilentlyContinue
}

$source = if ($fromJournal) { 'journal' } else { 'state' }
"Restored $AppAsar to $originalSize bytes (from $source). Start DSH again."

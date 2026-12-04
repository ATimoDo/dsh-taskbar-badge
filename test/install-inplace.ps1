$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot 'local-test'
if (-not (Test-Path -LiteralPath $root)) { New-Item -ItemType Directory -Force -Path $root | Out-Null }
$res = 'D:\Apps\DeepSeek Harness\resources'
$target = Join-Path $res 'app.asar'
$source = Join-Path $root 'app.asar.patched'
$backup = Join-Path $root 'app.asar.orig-backup'
$log = Join-Path $root 'inplace-install.log'

function Log($t) { "$(Get-Date -Format o) $t" | Out-File -LiteralPath $log -Append -Encoding utf8 }

if (-not (Test-Path -LiteralPath $backup)) {
  Log 'copying backup...'
  Copy-Item -LiteralPath $target -Destination $backup
  Log ('backup done size=' + (Get-Item -LiteralPath $backup).Length)
}

$src = [System.IO.File]::ReadAllBytes($source)
$srcLen = $src.Length
$jsonLen = [BitConverter]::ToUInt32($src, 12)
$headerSize = [BitConverter]::ToUInt32($src, 4)
$dataBase = 8 + $headerSize
Log ("source len=$srcLen jsonLen=$jsonLen headerSize=$headerSize dataBase=$dataBase")

$targetLen = (Get-Item -LiteralPath $target).Length
$fs = [System.IO.File]::Open($target, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::ReadWrite)
try {
  # 1. header region
  $fs.Position = 0
  $fs.Write($src, 0, $dataBase)
  # 2. appended tail
  $tailLen = $srcLen - $targetLen
  if ($tailLen -gt 0) {
    $fs.Position = $targetLen
    $fs.Write($src, $targetLen, $tailLen)
  }
  $fs.SetLength($srcLen)
  $fs.Flush($true)
} finally { $fs.Close() }
Log ('written; new size=' + (Get-Item -LiteralPath $target).Length)

$sha = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
$want = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
if ($sha -ne $want) { Log "HASH MISMATCH installed=$sha want=$want"; throw 'hash mismatch' }
Log "in-place install OK sha=$sha"

$now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$obj = @{ version = 1; unread = @(@{ sessionId = 'session-probe-lag-0001'; turn = 1; at = $now }) }
$path = Join-Path $env:USERPROFILE '.dsh\taskbar-badge\unread.json'
New-Item -ItemType Directory -Force -Path (Split-Path $path) | Out-Null
($obj | ConvertTo-Json -Compress) | Set-Content -Path $path -Encoding UTF8
Get-Content $path

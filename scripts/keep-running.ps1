# Keeps Sidera running: started at Windows sign-in by the "Sidera" scheduled task (see scripts/autostart.ps1).
# Every minute it asks the server if it is alive; if not, it starts it again. A server you started by hand is left alone.
param([int]$Port = 4680)
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$log = Join-Path $root 'data\keep-running.log'
function Write-Note($text) { Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd h:mm:ss tt'), $text) }

Write-Note "watchdog started"
while ($true) {
  $alive = $false
  try {
    Invoke-WebRequest "http://127.0.0.1:$Port/api/auth/status" -UseBasicParsing -TimeoutSec 5 | Out-Null
    $alive = $true
  } catch {
    # A locked Sidera answers 401 for some calls, but /api/auth/status is always open; any HTTP answer means alive.
    if ($_.Exception.Response) { $alive = $true }
  }
  if (-not $alive) {
    Write-Note "server not answering; starting it"
    $p = Start-Process -FilePath node -ArgumentList 'server\main.ts' -WorkingDirectory $root -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $root 'data\server.log') -RedirectStandardError (Join-Path $root 'data\server.err.log') -PassThru
    Start-Sleep 20
    if ($p.HasExited) { Write-Note "server exited at once (code $($p.ExitCode)); see data\server.err.log" }
  }
  Start-Sleep 60
}

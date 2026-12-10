# Start Sidera when you sign in to Windows, and restart it if it stops.
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 install   (also starts it now)
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 status
#   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 remove    (Sidera itself keeps running until you stop it)
param([ValidateSet('install', 'remove', 'status')][string]$Action = 'status')
$name = 'Sidera'
$script = Join-Path $PSScriptRoot 'keep-running.ps1'

switch ($Action) {
  'install' {
    $act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""
    $trig = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
    $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
      -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $name -Action $act -Trigger $trig -Settings $set -Force `
      -Description 'Starts Sidera at sign-in and restarts it if it stops (scripts\keep-running.ps1).' | Out-Null
    Start-ScheduledTask -TaskName $name
    "Installed. Sidera now starts when you sign in, and comes back within a minute or two if it stops."
  }
  'remove' {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'powershell.exe' -and $_.CommandLine -match 'keep-running\.ps1' } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
    "Removed. Sidera will no longer start by itself."
  }
  'status' {
    $t = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
    if ($t) { "Auto-start: on ($($t.State))" } else { "Auto-start: off" }
  }
}

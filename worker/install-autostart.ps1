# Registra uma tarefa agendada que inicia o worker quando você faz login no Windows,
# em segundo plano (sem janela). Rode uma vez: powershell -ExecutionPolicy Bypass -File install-autostart.ps1
# Para remover: Unregister-ScheduledTask -TaskName KaraokeWorker -Confirm:$false
$script = Join-Path $PSScriptRoot "start-worker.ps1"
$action = New-ScheduledTaskAction -Execute "powershell.exe" `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`"" `
    -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName "KaraokeWorker" -Action $action -Trigger $trigger -Settings $settings `
    -Description "Worker de separação de stems do karaokê" -Force | Out-Null
Start-ScheduledTask -TaskName "KaraokeWorker"
Write-Host "Tarefa KaraokeWorker registrada e iniciada. Log em $PSScriptRoot\logs\worker.log"

# Inicia o worker do karaokê em loop: se ele cair (rede, erro), reinicia sozinho.
# Usado pela tarefa agendada criada por install-autostart.ps1.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force -Path logs | Out-Null
while ($true) {
    $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Add-Content -Path logs\worker.log -Value "`n=== $stamp iniciando worker ==="
    & .\.venv\Scripts\karaoke-worker.exe *>> logs\worker.log
    Start-Sleep -Seconds 10
}

# Inicia o worker do karaokê em loop: se ele cair (rede, erro), reinicia sozinho.
# Usado pela tarefa agendada criada por install-autostart.ps1.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force -Path logs | Out-Null
# Redireciona pelo cmd: no PowerShell 5.1 o "*>>" grava UTF-16 e embrulha cada linha do stderr em erro.
$env:PYTHONIOENCODING = "utf-8"
while ($true) {
    $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Add-Content -Path logs\worker.log -Encoding UTF8 -Value "`n=== $stamp iniciando worker ==="
    cmd /c ".\.venv\Scripts\karaoke-worker.exe >> logs\worker.log 2>&1"
    Start-Sleep -Seconds 10
}

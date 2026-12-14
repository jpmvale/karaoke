# Inicia o worker do karaoke em loop: se ele cair (rede, erro), reinicia sozinho.
# Quando o worker sai com codigo 3, ha versao nova na main: atualiza o repositorio
# (git pull) e, se as dependencias mudaram, reinstala antes de subir de novo.
# Usado pela tarefa agendada criada por install-autostart.ps1.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force -Path logs | Out-Null
# Redireciona pelo cmd: no PowerShell 5.1 o "*>>" grava UTF-16 e embrulha cada linha do stderr em erro.
$env:PYTHONIOENCODING = "utf-8"

function Log($msg) {
    $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Add-Content -Path logs\worker.log -Encoding UTF8 -Value "=== $stamp $msg ==="
}

function Update-Worker {
    $before = (Get-FileHash pyproject.toml).Hash
    Log "atualizando o codigo (git pull)"
    cmd /c "git -C .. pull --ff-only >> logs\worker.log 2>&1"
    if ($LASTEXITCODE -ne 0) { Log "git pull falhou (alteracoes locais?); seguindo com a versao atual"; return }
    if ((Get-FileHash pyproject.toml).Hash -ne $before) {
        Log "dependencias mudaram; reinstalando"
        cmd /c ".\.venv\Scripts\python.exe -m pip install -e . >> logs\worker.log 2>&1"
    }
}

while ($true) {
    Log "iniciando worker"
    cmd /c ".\.venv\Scripts\karaoke-worker.exe >> logs\worker.log 2>&1"
    if ($LASTEXITCODE -eq 3) {
        Update-Worker
        continue
    }
    Start-Sleep -Seconds 10
}

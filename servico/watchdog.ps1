# ==========================================================================
#  Watchdog do Gerenciador MAZI. Rodado a cada 1 minuto pelo Agendador de
#  Tarefas (ver registrar_watchdog.bat). Chama /api/health; depois de
#  $LIMITE falhas SEGUIDAS reinicia o servico. Cobre o caso que o NSSM nao
#  pega sozinho: processo vivo mas sem responder (travado).
#  Ver "Claude outputs\plano-estabilidade-servidor-24x7.md", fase 4.
# ==========================================================================
$Servico = "GerenciadorMazi"
$Limite  = 3          # falhas seguidas antes de reiniciar (~3 min)
$Pasta   = Split-Path -Parent $PSScriptRoot
$Logs    = Join-Path $Pasta "logs"
$Flag    = Join-Path $Logs "watchdog.falhas"
$Log     = Join-Path $Logs "watchdog.log"
New-Item -ItemType Directory -Force -Path $Logs | Out-Null

# Porta: a mesma do .env (SERVER_PORT); 127.0.0.1 e nao "localhost", porque o
# uvicorn escuta so em IPv4 (0.0.0.0) e "localhost" pode resolver para ::1.
$Porta = 8000
$envFile = Join-Path $Pasta ".env"
if (Test-Path $envFile) {
    $linha = Get-Content $envFile | Where-Object { $_ -match '^\s*SERVER_PORT\s*=' } | Select-Object -First 1
    if ($linha) { $Porta = [int](($linha -split '=', 2)[1].Trim()) }
}
$Url = "http://127.0.0.1:$Porta/api/health"

function Registrar($msg) {
    Add-Content -Path $Log -Value "$(Get-Date -Format 'yyyy-MM-ddTHH:mm:ss') $msg"
    # Mantem o log pequeno: fica so com as ultimas 2000 linhas.
    $l = Get-Content $Log
    if ($l.Count -gt 2000) { $l | Select-Object -Last 2000 | Set-Content $Log }
}

$falhas = 0
if (Test-Path $Flag) { $falhas = [int](Get-Content $Flag -ErrorAction SilentlyContinue) }

$svc = Get-Service -Name $Servico -ErrorAction SilentlyContinue
if (-not $svc) { Registrar "servico $Servico nao existe - nada a fazer"; exit 0 }
# Parado de proposito (manutencao: "nssm stop GerenciadorMazi") ou em transicao:
# nao interfere. Queda do processo quem trata e' o proprio NSSM (AppExit Restart).
if ($svc.Status -ne 'Running') { Set-Content $Flag 0; exit 0 }

try {
    $r = Invoke-RestMethod -Uri $Url -TimeoutSec 15
    if ($r.ok) {
        if ($falhas -gt 0) { Registrar "recuperado depois de $falhas falha(s)" }
        Set-Content $Flag 0
        exit 0
    }
    throw "resposta sem ok=true"
} catch {
    $falhas++
    Set-Content $Flag $falhas
    Registrar "falha $falhas/$Limite em $Url : $($_.Exception.Message)"
    if ($falhas -ge $Limite) {
        Registrar "reiniciando servico $Servico"
        try {
            Restart-Service -Name $Servico -Force -ErrorAction Stop
            Registrar "servico reiniciado"
        } catch {
            Registrar "falha ao reiniciar: $($_.Exception.Message)"
        }
        Set-Content $Flag 0
    }
}

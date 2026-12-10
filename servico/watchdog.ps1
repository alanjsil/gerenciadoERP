# ==========================================================================
#  Watchdog do Gerenciador MAZI. Rodado a cada 1 minuto pelo Agendador de
#  Tarefas (ver registrar_watchdog.bat). Chama /api/health; depois de
#  $Limite falhas SEGUIDAS reinicia o servico. Cobre o caso que o NSSM nao
#  pega sozinho: processo vivo mas sem responder (travado).
#  Ver "Claude outputs\feat-plano-estabilidade-servidor-24x7.md", fase 4.
#
#  Log: logs\watchdog.log. O que aparece nele:
#    - "ok (heartbeat)"        1x por hora: prova que o watchdog esta rodando
#    - "falha N/3 ..."         health nao respondeu (com tempo e motivo)
#    - "lento: Xs"             health respondeu, mas demorou mais de 5 s
#    - "reiniciando servico"   depois de 3 falhas seguidas
#    - "servico PARADO ..."    servico fora do ar (1o minuto e a cada 30 min)
#    - "servico voltou ..."    servico voltou a Running
#  O watchdog NAO sobe servico parado (pode ser manutencao: nssm stop).
# ==========================================================================
$ErrorActionPreference = 'Stop'

$Servico  = "GerenciadorMazi"
$Limite   = 3          # falhas seguidas antes de reiniciar (~3 min)
$LentoSeg = 5          # acima disso registra "lento"
$Lembrete = 30         # servico parado: repete o aviso a cada N minutos
$Pasta    = Split-Path -Parent $PSScriptRoot
$Logs     = Join-Path $Pasta "logs"
$Flag     = Join-Path $Logs "watchdog.falhas"
$FlagPar  = Join-Path $Logs "watchdog.parado"
$Log      = Join-Path $Logs "watchdog.log"
New-Item -ItemType Directory -Force -Path $Logs | Out-Null

function Registrar($msg) {
    Add-Content -Path $Log -Value "$(Get-Date -Format 'yyyy-MM-ddTHH:mm:ss') $msg"
    # Mantem o log pequeno: so confere quando passa de ~300 KB e deixa as ultimas 2000 linhas.
    if ((Get-Item $Log).Length -gt 300KB) {
        Get-Content $Log | Select-Object -Last 2000 | Set-Content $Log
    }
}

function LerNum($arq) {
    try {
        if (Test-Path $arq) { return [int](Get-Content $arq -ErrorAction Stop | Select-Object -First 1) }
    } catch { }
    return 0
}

try {
    # Porta: a mesma do .env (SERVER_PORT); 127.0.0.1 e nao "localhost", porque o
    # uvicorn escuta so em IPv4 (0.0.0.0) e "localhost" pode resolver para ::1.
    $Porta = 8000
    $envFile = Join-Path $Pasta ".env"
    if (Test-Path $envFile) {
        $linha = Get-Content $envFile | Where-Object { $_ -match '^\s*SERVER_PORT\s*=' } | Select-Object -First 1
        if ($linha) {
            $valor = (($linha -split '=', 2)[1] -replace '#.*$', '').Trim().Trim('"').Trim("'")
            $n = 0
            if ([int]::TryParse($valor, [ref]$n)) { $Porta = $n }
        }
    }
    $Url = "http://127.0.0.1:$Porta/api/health"

    $falhas = LerNum $Flag
    $parado = LerNum $FlagPar

    $svc = Get-Service -Name $Servico -ErrorAction SilentlyContinue
    if (-not $svc) {
        $parado++
        Set-Content $FlagPar $parado
        if ($parado -eq 1 -or ($parado % $Lembrete) -eq 0) {
            Registrar "servico $Servico NAO EXISTE (ha $parado min) - rode instalar_servico.bat como Administrador"
        }
        exit 0
    }

    # Parado de proposito (manutencao: "nssm stop GerenciadorMazi") ou em transicao:
    # nao interfere (queda do processo quem trata e' o proprio NSSM, AppExit Restart),
    # mas AVISA no log, para nao ficar parado sem ninguem perceber.
    if ($svc.Status -ne 'Running') {
        $parado++
        Set-Content $FlagPar $parado
        Set-Content $Flag 0
        if ($parado -eq 1 -or ($parado % $Lembrete) -eq 0) {
            Registrar "servico PARADO (status=$($svc.Status), inicio=$($svc.StartType)) ha $parado min - watchdog nao sobe servico parado; para subir: nssm start $Servico"
        }
        exit 0
    }
    if ($parado -gt 0) {
        Registrar "servico voltou a Running (ficou $parado min fora)"
        Set-Content $FlagPar 0
    }

    $cron = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        $r = Invoke-RestMethod -Uri $Url -TimeoutSec 15
        $seg = [math]::Round($cron.Elapsed.TotalSeconds, 1)
        if (-not $r.ok) { throw "resposta sem ok=true" }
        if ($falhas -gt 0) { Registrar "recuperado depois de $falhas falha(s)" }
        if ($seg -gt $LentoSeg) { Registrar "lento: health levou ${seg}s" }
        elseif ((Get-Date).Minute -eq 0) { Registrar "ok (heartbeat) - $Url ${seg}s" }
        Set-Content $Flag 0
        exit 0
    } catch {
        $seg = [math]::Round($cron.Elapsed.TotalSeconds, 1)
        $falhas++
        Set-Content $Flag $falhas
        Registrar "falha $falhas/$Limite em $Url apos ${seg}s : $($_.Exception.Message)"
        if ($falhas -ge $Limite) {
            Registrar "reiniciando servico $Servico"
            try {
                Restart-Service -Name $Servico -Force -ErrorAction Stop
                Registrar "servico reiniciado (status=$((Get-Service -Name $Servico).Status))"
            } catch {
                Registrar "falha ao reiniciar: $($_.Exception.Message)"
            }
            Set-Content $Flag 0
        }
    }
} catch {
    # Erro do proprio watchdog (permissao, arquivo travado...): nunca fica mudo.
    try { Registrar "ERRO no watchdog: $($_.Exception.Message)" } catch { }
    exit 1
}

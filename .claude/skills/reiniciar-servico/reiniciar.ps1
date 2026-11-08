# Reinicia o servico GerenciadorMazi e confere /api/health.
# Rodar a partir da raiz do projeto.
$ErrorActionPreference = 'Stop'
$nome = 'GerenciadorMazi'
$raiz = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
Set-Location $raiz

$svc = Get-Service $nome -ErrorAction SilentlyContinue
if (-not $svc) {
    Write-Output "ERRO: servico $nome nao esta instalado nesta maquina (ver servico\instalar_servico.bat)."
    exit 2
}
Write-Output "Estado antes: $($svc.Status)"

try {
    if (Get-Command nssm -ErrorAction SilentlyContinue) {
        nssm restart $nome | Out-Null
    } else {
        Restart-Service $nome -Force
    }
} catch {
    Write-Output "ERRO ao reiniciar: $($_.Exception.Message)"
    Write-Output "Provavel falta de privilegio: rode este script num PowerShell como administrador."
    exit 3
}

# Porta vem do .env (SERVER_PORT)
$porta = 8000
if (Test-Path .env) {
    $linha = Get-Content .env | Where-Object { $_ -match '^\s*SERVER_PORT\s*=' } | Select-Object -First 1
    if ($linha) { $porta = [int](($linha -split '=', 2)[1].Trim().Trim('"').Trim("'")) }
}
$url = "http://localhost:$porta/api/health"

$inicio = Get-Date
$ok = $false
while (((Get-Date) - $inicio).TotalSeconds -lt 60) {
    try {
        $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 3
        if ($r.StatusCode -eq 200) { $ok = $true; break }
    } catch { }
    Start-Sleep -Seconds 2
}
$seg = [math]::Round(((Get-Date) - $inicio).TotalSeconds, 1)
if ($ok) { Write-Output "OK: $url respondeu 200 em ${seg}s" }
else     { Write-Output "FALHA: $url nao respondeu em 60s" }

foreach ($arq in 'logs\servico-stderr.log', 'logs\servico-stdout.log', 'logs\watchdog.log') {
    if (Test-Path $arq) {
        Write-Output "--- ultimas linhas de $arq ---"
        Get-Content $arq -Tail 15
    }
}
if (-not $ok) { exit 1 }

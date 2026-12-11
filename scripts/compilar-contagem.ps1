<#
  Compila o app MAZI-Contagem (pasta apk-contagem\), com opcao de instalar no aparelho e de salvar o APK em Downloads.

  Uso:
    powershell -ExecutionPolicy Bypass -File compilar-contagem.ps1 [-Instalar] [-Salvar] [-Serial <serial>]

    -Instalar   instala (adb install -r, mantem os dados) em todos os aparelhos conectados, ou so no -Serial
    -Salvar     copia o APK para a pasta Downloads do usuario como MAZI-Contagem.apk (ou use -Destino <pasta>)
  Sem opcoes, so compila (assembleDebug + lintDebug; o lint pega API nova no minSdk 23).
#>
param(
    [switch]$Instalar,
    [switch]$Salvar,
    [string]$Serial = "",
    [string]$Destino = "",
    [string]$Jdk = "C:\Program Files\Eclipse Adoptium\jdk-21.0.13.10002-hotspot",
    [string]$Gradle = "D:\platform-tools\gradle\bin\gradle.bat",
    [string]$Adb = "D:\platform-tools\adb\adb.exe"
)

$ErrorActionPreference = "Continue"
$raiz = Split-Path $PSScriptRoot -Parent
$projeto = Join-Path $raiz "apk-contagem"
$apk = Join-Path $projeto "app\build\outputs\apk\debug\app-debug.apk"
function Falha($m) { Write-Host "ERRO: $m" -ForegroundColor Red; exit 1 }

if (Test-Path $Jdk) { $env:JAVA_HOME = $Jdk }   # o Gradle 8.13 nao roda no JDK 25: precisa do 21
if (-not $env:JAVA_HOME) { Falha "JDK 21 nao encontrado. Use -Jdk <pasta>." }
if (-not (Test-Path $Gradle)) { Falha "Gradle nao encontrado: $Gradle (use -Gradle)." }

Write-Host "Compilando MAZI-Contagem..." -ForegroundColor Cyan
& $Gradle -p $projeto assembleDebug lintDebug -q
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $apk)) { Falha "A compilacao falhou (veja a saida acima)." }
Write-Host ("APK gerado: {0} ({1:N1} MB)" -f $apk, ((Get-Item $apk).Length / 1MB)) -ForegroundColor Green

if ($Salvar) {
    if (-not $Destino) { $Destino = Join-Path $env:USERPROFILE "Downloads" }
    New-Item -ItemType Directory -Force $Destino | Out-Null
    $copia = Join-Path $Destino "MAZI-Contagem.apk"
    Copy-Item $apk $copia -Force
    Write-Host "Salvo em: $copia" -ForegroundColor Green
}

if ($Instalar) {
    if (-not (Test-Path $Adb)) { $c = Get-Command adb -ErrorAction SilentlyContinue; if ($c) { $Adb = $c.Source } else { Falha "adb nao encontrado (use -Adb)." } }
    $aps = @((& $Adb devices) | Select-Object -Skip 1 | ForEach-Object { $p = $_ -split "\s+"; if ($p.Count -ge 2 -and $p[1] -eq "device") { $p[0] } })
    if ($Serial) { $aps = $aps | Where-Object { $_ -eq $Serial } }
    if (-not $aps) { Falha "Nenhum aparelho conectado e autorizado." }
    foreach ($s in $aps) {
        $r = (& $Adb -s $s install -r $apk 2>&1 | Out-String).Trim()
        if ($r -match "Success") { Write-Host "Instalado em $s" -ForegroundColor Green }
        else { Write-Host "FALHOU em ${s}: $r" -ForegroundColor Red }
    }
}

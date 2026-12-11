<#
  Prepara os LG K4 (Android 6, armeabi-v7a) para o MAZI Baixa, um a um, por adb.

  Para cada aparelho conectado e autorizado:
    1. se for Android 6 arm-v7a com o WebView de fabrica (< 100), instala o WebView 105 do APKMirror (.apkm);
    2. instala o MAZI Baixa (e o MAZI Contagem com -Contagem), mantendo a configuracao ja salva;
    3. com -Quiosque, define o Baixa como Device Owner (aparelho sem contas e com um so usuario).

  Uso (pelo instalar-aparelho.bat ou direto):
    powershell -ExecutionPolicy Bypass -File instalar-aparelho.ps1 [-Contagem] [-Quiosque] [-ForcarWebView] [-Serial <serial>]

  O .apkm do WebView e procurado em scripts\webview\, em scripts\ (esta pasta) e na raiz do repositorio.
  O servidor continua sendo informado em Configurar, no proprio aparelho.
#>
param(
    [switch]$Contagem,
    [switch]$Quiosque,
    [switch]$ForcarWebView,
    [string]$Serial = "",
    [string]$Adb = "",
    [string]$ApkBaixa = "",
    [string]$ApkContagem = ""
)

$ErrorActionPreference = "Continue"   # o adb escreve em stderr mesmo com sucesso; no PS 5.1 "Stop" trataria isso como excecao
$raiz = Split-Path $PSScriptRoot -Parent
# SHA-256 do pacote conferido em 2026-12-10 (Android System WebView 105.0.5195.136, arm-v7a, Android 6.0+)
$HashWebView = "FEEFD3D5FBF346589E4B7D7A21EC6243C98631E73009C3CBFBF770E3EB5988C4"

function Falha($msg) { Write-Host "ERRO: $msg" -ForegroundColor Red; exit 1 }

# --- adb ---
if (-not $Adb) {
    $c = Get-Command adb -ErrorAction SilentlyContinue
    if ($c) { $Adb = $c.Source } elseif (Test-Path "D:\platform-tools\adb\adb.exe") { $Adb = "D:\platform-tools\adb\adb.exe" }
}
if (-not $Adb -or -not (Test-Path $Adb)) { Falha "adb nao encontrado. Use -Adb <caminho do adb.exe>." }

# --- APKs do app ---
if (-not $ApkBaixa) { $ApkBaixa = Join-Path $raiz "apk-baixa\app\build\outputs\apk\debug\app-debug.apk" }
if (-not $ApkContagem) { $ApkContagem = Join-Path $raiz "apk-contagem\app\build\outputs\apk\debug\app-debug.apk" }
if (-not (Test-Path $ApkBaixa)) { Falha "APK do Baixa nao encontrado: $ApkBaixa (rode o assembleDebug do apk-baixa)." }
if ($Contagem -and -not (Test-Path $ApkContagem)) { Falha "APK do Contagem nao encontrado: $ApkContagem (rode o assembleDebug do apk-contagem)." }

# --- WebView (extraido uma vez, so se algum aparelho precisar) ---
$webviewPasta = $null
function Preparar-WebView {
    if ($script:webviewPasta) { return $script:webviewPasta }
    $achado = $null
    foreach ($pasta in @((Join-Path $PSScriptRoot "webview"), $PSScriptRoot, $raiz)) {
        if (Test-Path $pasta) {
            $achado = Get-ChildItem $pasta -Filter "com.google.android.webview_*.apkm" -File -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($achado) { break }
        }
    }
    if (-not $achado) { Falha "Pacote do WebView (.apkm) nao encontrado em scripts\webview\, scripts\ ou na raiz do repositorio." }
    # .NET direto: o Get-FileHash/Expand-Archive nao existem em todo PowerShell 5.1 (modulos fora do PSModulePath)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $fs = [System.IO.File]::OpenRead($achado.FullName)
    try { $hash = ([BitConverter]::ToString($sha.ComputeHash($fs))).Replace("-", "") } finally { $fs.Dispose(); $sha.Dispose() }
    if ($hash -ne $HashWebView) { Falha "O .apkm do WebView nao e o pacote conferido (SHA-256 diferente: $hash). Nao instalo." }
    $dest = Join-Path $env:TEMP ("mazi-webview-" + $hash.Substring(0, 12))
    if (-not (Test-Path (Join-Path $dest "base.apk"))) {
        New-Item -ItemType Directory -Force $dest | Out-Null
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        Remove-Item $dest -Recurse -Force -ErrorAction SilentlyContinue
        [System.IO.Compression.ZipFile]::ExtractToDirectory($achado.FullName, $dest)
    }
    foreach ($f in "base.apk", "split_config.pt.apk", "split_config.en.apk") {
        if (-not (Test-Path (Join-Path $dest $f))) { Falha "Arquivo $f ausente no pacote do WebView." }
    }
    $script:webviewPasta = $dest
    return $dest
}

function A([string]$serial, [string[]]$args2) {
    # roda o adb no aparelho e devolve a saida (texto) sem derrubar o script
    $out = & $Adb -s $serial @args2 2>&1 | Out-String
    return $out.Trim()
}

# --- aparelhos ---
$linhas = (& $Adb devices) | Select-Object -Skip 1 | Where-Object { $_.Trim() -ne "" }
$aparelhos = @()
foreach ($l in $linhas) {
    $p = $l -split "\s+"
    if ($p.Count -ge 2) { $aparelhos += [pscustomobject]@{ Serial = $p[0]; Estado = $p[1] } }
}
if ($Serial) { $aparelhos = $aparelhos | Where-Object { $_.Serial -eq $Serial } }
if (-not $aparelhos) { Falha "Nenhum aparelho conectado. Ligue a depuracao USB e conecte o cabo." }

$resumo = @()
foreach ($ap in $aparelhos) {
    $s = $ap.Serial
    Write-Host ""
    Write-Host "=== $s ===" -ForegroundColor Cyan
    if ($ap.Estado -ne "device") {
        Write-Host "Estado '$($ap.Estado)': desbloqueie o aparelho e aceite 'Permitir depuracao USB'. Pulando." -ForegroundColor Yellow
        $resumo += "$s : PULADO ($($ap.Estado))"
        continue
    }
    $modelo = A $s @("shell", "getprop", "ro.product.model")
    $abi = A $s @("shell", "getprop", "ro.product.cpu.abi")
    $sdk = [int](A $s @("shell", "getprop", "ro.build.version.sdk"))
    Write-Host "Modelo: $modelo | ABI: $abi | Android API $sdk"

    $linha = "$s ($modelo)"
    # 1) WebView: so Android 6 arm-v7a com WebView de fabrica
    $wvTxt = "WebView nao necessario"
    if ($sdk -eq 23 -and $abi -eq "armeabi-v7a") {
        $vn = (A $s @("shell", "dumpsys", "package", "com.google.android.webview")) -split "`n" | Where-Object { $_ -match "versionName=" } | Select-Object -First 1
        $major = 0
        if ($vn -match "versionName=(\d+)") { $major = [int]$Matches[1] }
        Write-Host "WebView atual: $($vn.Trim())"
        if ($major -ge 100 -and -not $ForcarWebView) {
            $wvTxt = "WebView ja atualizado ($major)"
        } else {
            $pasta = Preparar-WebView
            Write-Host "Instalando o WebView 105..."
            $r = A $s @("install-multiple", "-r", "-d", (Join-Path $pasta "base.apk"), (Join-Path $pasta "split_config.pt.apk"), (Join-Path $pasta "split_config.en.apk"))
            if ($r -match "Success") { $wvTxt = "WebView 105 instalado" } else { $wvTxt = "WEBVIEW FALHOU: $r"; Write-Host $wvTxt -ForegroundColor Red }
        }
    } else {
        Write-Host "WebView: este aparelho nao e Android 6 arm-v7a; nada a fazer."
    }
    Write-Host $wvTxt

    # 2) apps
    $r = A $s @("install", "-r", $ApkBaixa)
    $baixaTxt = if ($r -match "Success") { "Baixa instalado" } else { "BAIXA FALHOU: $r" }
    Write-Host $baixaTxt
    $contTxt = ""
    if ($Contagem) {
        $r = A $s @("install", "-r", $ApkContagem)
        $contTxt = if ($r -match "Success") { " | Contagem instalado" } else { " | CONTAGEM FALHOU: $r" }
        Write-Host $contTxt.TrimStart(" |")
    }

    # 3) quiosque
    $kioskTxt = ""
    if ($Quiosque) {
        $r = A $s @("shell", "dpm", "set-device-owner", "br.com.getsu.baixa/.KioskAdminReceiver")
        if ($r -match "Success") { $kioskTxt = " | Device Owner definido" }
        else { $kioskTxt = " | DEVICE OWNER FALHOU: " + ($r -replace "\s+", " "); Write-Host $kioskTxt -ForegroundColor Red }
        if ($r -match "Success") { Write-Host "Device Owner definido. Abra o app uma vez para o quiosque ligar." }
    }
    $resumo += "$linha : $wvTxt | $baixaTxt$contTxt$kioskTxt"
}

Write-Host ""
Write-Host "===== RESUMO =====" -ForegroundColor Green
$resumo | ForEach-Object { Write-Host $_ }
Write-Host "Falta, em cada aparelho: abrir o app > menu > Configurar e informar o endereco do servidor."

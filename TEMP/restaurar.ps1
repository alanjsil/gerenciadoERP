<#
    restaurar.ps1
    Automatiza a restauracao do backup Oracle F3I Pro:
      1. Localiza o .dmp mais recente (ou usa o informado em -DumpFile)
      2. Roda setup_ambiente.sql (diretorio, limpeza, tablespaces, usuarios,
         privilegios entre schemas)
      3. Gera o import.par com o nome correto do dump
      4. Executa o impdp
      5. Roda pos_import.sql (recompila FOCCO3I/OTIMIZA, tira o INVALID
         residual que o import deixa)

    Uso basico (usa o .dmp mais recente encontrado em C:\oracle-backup):
        .\restaurar.ps1

    Apontando para outra pasta (ex.: se o .dmp ainda esta em C:\Backup):
        .\restaurar.ps1 -BackupDir "C:\Backup"

    Apontando um dump especifico:
        .\restaurar.ps1 -DumpFile "exp_full_f3ipro_20260914.dmp"

    OBS: o caminho passado em -BackupDir precisa ser o MESMO caminho fisico
    para o qual o Oracle DIRECTORY "BACKUP_DIR" aponta (ver setup_ambiente.sql).
    Se voce mudar -BackupDir, ajuste tambem o CREATE OR REPLACE DIRECTORY
    no setup_ambiente.sql para o mesmo caminho.
#>

param(
    [string]$BackupDir   = "C:\oracle-backup",
    [string]$DumpFile,
    [string]$OracleBin,
    [string]$SysPassword = "OracleDev2026!",
    [string]$ServiceName = "xepdb1.localdomain",
    [string]$DbHost      = "localhost",
    [int]$Port           = 1521
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

function Fail($msg) {
    Write-Host $msg -ForegroundColor Red
    exit 1
}

if ($OracleBin) {
    $env:PATH = "$OracleBin;$env:PATH"
}

Write-Host "=== Restauracao F3I Pro ===" -ForegroundColor Cyan

if (-not (Test-Path $BackupDir)) {
    Fail "Pasta nao encontrada: $BackupDir"
}

# 1. Localizar o dump mais recente, se nao informado
if (-not $DumpFile) {
    $latest = Get-ChildItem -Path $BackupDir -Filter "exp_full_f3ipro_*.dmp" -ErrorAction SilentlyContinue |
              Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $latest) {
        Fail "Nenhum arquivo exp_full_f3ipro_*.dmp encontrado em $BackupDir. Informe com -DumpFile."
    }
    $DumpFile = $latest.Name
}
Write-Host "Dump selecionado: $DumpFile"

$LogFile = "restore_" + [System.IO.Path]::GetFileNameWithoutExtension($DumpFile) + ".log"

# 2. Rodar o script de preparacao do ambiente (idempotente)
Write-Host "`n--- Preparando ambiente (diretorio / usuarios / tablespaces) ---" -ForegroundColor Cyan
$sqlScript = Join-Path $ScriptDir "setup_ambiente.sql"
if (-not (Test-Path $sqlScript)) {
    Fail "setup_ambiente.sql nao encontrado em $ScriptDir"
}

$connStr = "sys/$SysPassword@${DbHost}:${Port}/${ServiceName} as sysdba"
& sqlplus -S $connStr "@$sqlScript"
if ($LASTEXITCODE -ne 0) {
    Fail "Falha ao preparar o ambiente (sqlplus saiu com codigo $LASTEXITCODE). Restauracao abortada antes do impdp."
}

# 3. Gerar o import.par com o nome real do dump
Write-Host "`n--- Gerando import.par ---" -ForegroundColor Cyan
$parContent = @"
DIRECTORY=BACKUP_DIR
DUMPFILE=$DumpFile
LOGFILE=$LogFile
SCHEMAS=FOCCO3I,OTIMIZA
EXCLUDE=INDEX
# EXCLUDE=GRANT: evita ORA-01917 se o dump trouxer grants para
# usuarios/roles que nao existem neste ambiente. Os privilegios entre
# FOCCO3I e OTIMIZA sao concedidos em setup_ambiente.sql (passo 2, antes
# do impdp) para nao depender do que estava no dump original.
EXCLUDE=GRANT
EXCLUDE=TABLE:"='F3I_LOG_TPERFIL_ITENS'"
EXCLUDE=TABLE:"='TNFS_ELETRONICA'"
EXCLUDE=TABLE:"='TNFE'"
EXCLUDE=TABLE:"='TXML_CONS_NF_DEST'"
EXCLUDE=TABLE:"='THIST_ITENS_CUSTOS'"
EXCLUDE=TABLE:"='TATUALIZACAO_LOG'"
EXCLUDE=TABLE:"='TCLAS_TAB_IBPT'"
EXCLUDE=TABLE:"='TITE_CST_HIST_FILHO'"
EXCLUDE=TABLE:"='TNFE_LOTE'"
EXCLUDE=TABLE:"='W_BLOQUETOS_BAR'"
EXCLUDE=TABLE:"='TMOV_ESTQ'"
EXCLUDE=TABLE:"='TSLD_CTA_CTAB '"
"@
$parPath = Join-Path $BackupDir "import.par"
Set-Content -Path $parPath -Value $parContent -Encoding ASCII

# 4. Executar o impdp
Write-Host "`n--- Executando impdp (pode demorar varios minutos, dump grande) ---" -ForegroundColor Cyan
& impdp "system/$SysPassword@${DbHost}:${Port}/${ServiceName}" "PARFILE=$parPath"
if ($LASTEXITCODE -ne 0) {
    Fail "impdp terminou com codigo $LASTEXITCODE. Confira o log: $BackupDir\$LogFile"
}

# 5. Recompilar FOCCO3I / OTIMIZA (o import sempre deixa objetos INVALID
#    por causa da ordem de criacao entre as duas schemas; os privilegios
#    ja foram concedidos no passo 2, aqui e' so forcar a recompilacao)
Write-Host "`n--- Recompilando objetos (FOCCO3I / OTIMIZA) ---" -ForegroundColor Cyan
$recompScript = Join-Path $ScriptDir "pos_import.sql"
if (Test-Path $recompScript) {
    & sqlplus -S $connStr "@$recompScript"
} else {
    Write-Host "pos_import.sql nao encontrado em $ScriptDir - pulando recompilacao automatica." -ForegroundColor Yellow
    Write-Host "Rode manualmente depois, ou objetos podem ficar INVALID ate o primeiro uso." -ForegroundColor Yellow
}

Write-Host "`n=== Restauracao concluida ===" -ForegroundColor Green
Write-Host "Log do impdp: $BackupDir\$LogFile"

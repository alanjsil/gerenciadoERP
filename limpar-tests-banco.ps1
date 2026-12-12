# Apaga de "tests banco" tudo que nao faz parte da suite que bate no banco (eram copias identicas de tests/).
# Uso: powershell -File .\limpar-tests-banco.ps1        (mostra o que apagaria)
#      powershell -File .\limpar-tests-banco.ps1 -Apagar (apaga de verdade)
param([switch]$Apagar)
$pasta = Join-Path $PSScriptRoot "tests banco"
$manter = @("conftest.py","_helpers.py","test_banco_grants_e_permissoes.py","test_banco_endpoints.py","test_banco_rotas_complementares.py","test_banco_perfil_item.py")
Get-ChildItem -LiteralPath $pasta -Force | Where-Object { $manter -notcontains $_.Name } | ForEach-Object {
    if ($Apagar) { Remove-Item -LiteralPath $_.FullName -Recurse -Force; "apagado:  $($_.Name)" }
    else { "apagaria: $($_.Name)" }
}

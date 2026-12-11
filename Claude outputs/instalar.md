# Compilar e instalar os apps Android

Scripts em [`scripts/`](../scripts/) para compilar `apk-baixa` e `apk-contagem`, instalar por adb e guardar o APK em Downloads.

**Última revisão:** 2026-12-10

**Índice:** [Pré-requisitos](#pré-requisitos) · [Compilar](#compilar) · [Opções](#opções) · [Preparar aparelho novo](#preparar-aparelho-novo) · [Problemas comuns](#problemas-comuns)

## Pré-requisitos

- Aparelho com depuração USB ligada e autorizada (`adb devices` deve mostrar `device`).
- JDK **21**, Gradle e adb em `D:\platform-tools` (o Gradle 8.13 não roda no JDK 25). Outros caminhos: `-Jdk`, `-Gradle`, `-Adb`.

## Compilar

```powershell
# Contagem
powershell -ExecutionPolicy Bypass -File scripts/compilar-contagem.ps1 -Instalar -Salvar
# Baixa
powershell -ExecutionPolicy Bypass -File scripts/compilar-baixa.ps1 -Instalar -Salvar
```

Scripts: [compilar-contagem.ps1](../scripts/compilar-contagem.ps1) · [compilar-baixa.ps1](../scripts/compilar-baixa.ps1).
Rodam `assembleDebug` + `lintDebug` (o lint pega chamada de API nova demais para o `minSdk` 23).

## Opções

| Opção | O que faz |
| --- | --- |
| _(nenhuma)_ | só compila |
| `-Instalar` | `adb install -r` (mantém os dados) em todo aparelho conectado |
| `-Serial <serial>` | instala só nesse aparelho |
| `-Salvar` | copia o APK para `Downloads\MAZI-Contagem.apk` / `MAZI-Baixa.apk` |
| `-Destino <pasta>` | troca a pasta do `-Salvar` |

O APK compilado fica em `<app>\app\build\outputs\apk\debug\app-debug.apk`.

## Preparar aparelho novo

Para LG K4 (Android 6) use [instalar-aparelho.bat](../scripts/instalar-aparelho.bat) / [.ps1](../scripts/instalar-aparelho.ps1): instala o WebView 105, o Baixa (e o Contagem com `-Contagem`) e, com `-Quiosque`, define o Device Owner. Ele **não compila**: rode antes o `compilar-*.ps1`.

## Problemas comuns

- **"Nenhum aparelho conectado"**: desbloqueie o celular e aceite "Permitir depuração USB".
- **A compilação falha com erro estranho do Gradle**: confira se o JDK é o 21.
- **Servidor e login**: continuam sendo informados no próprio app (Configurar).

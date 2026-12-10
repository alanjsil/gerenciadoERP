# SDD — App de Consulta e Baixa (MAZI Baixa)

Especificação do app Android MAZI Baixa (`apk-baixa/`): a versão de celular do Gerenciador (`/m`) num WebView e a tela nativa
de baixa de componentes da OF no ERP, com login do Focco e leitura do QR das etiquetas. Documenta o comportamento implementado,
as rotas usadas e as limitações em aberto.

**Última revisão:** 2026-12-10 — `minSdk` 23 (LG K4, Android 6), `zxing core` 3.3.0 fixado, requisito de WebView e modo quiosque (Device Owner) documentados. 2026-12-09 — Activities, classes Kotlin, `build.gradle.kts`, Manifest, SharedPreferences, timeouts e rotas do backend conferidos contra o código; RF05 esclarecido (o último login é pré-preenchido no diálogo da Baixa, não em Configurar); referências viraram links.

## Índice

- [1. Contexto](#1-contexto)
- [2. Objetivos](#2-objetivos)
- [3. Escopo](#3-escopo)
- [4. Premissas e restrições](#4-premissas-e-restrições)
- [5. Atores](#5-atores)
- [6. Requisitos funcionais](#6-requisitos-funcionais)
  - [6.1 Configuração do app](#61-configuração-do-app)
  - [6.2 Consulta mobile](#62-consulta-mobile)
  - [6.3 Consulta de OF e componentes](#63-consulta-de-of-e-componentes)
  - [6.4 Baixa de componentes](#64-baixa-de-componentes)
  - [6.5 Baixa de vários componentes](#65-baixa-de-vários-componentes)
  - [6.6 Leitura de QR](#66-leitura-de-qr)
- [7. Regras de negócio](#7-regras-de-negócio)
- [8. Arquitetura](#8-arquitetura)
  - [8.1 Integração HTTP](#81-integração-http)
  - [8.2 Gravação no ERP](#82-gravação-no-erp)
- [9. Modelo de dados e armazenamento](#9-modelo-de-dados-e-armazenamento)
- [10. Fluxo de telas](#10-fluxo-de-telas)
- [11. Requisitos não funcionais](#11-requisitos-não-funcionais)
- [12. Tratamento de erros e recuperação](#12-tratamento-de-erros-e-recuperação)
- [13. Riscos e limitações conhecidos](#13-riscos-e-limitações-conhecidos)
- [14. Critérios de aceite](#14-critérios-de-aceite)
- [15. Pendências para definir](#15-pendências-para-definir)
- [16. Referências de implementação](#16-referências-de-implementação)

| Campo       | Valor                                                          |
| ----------- | -------------------------------------------------------------- |
| Versão      | 1.0 (documentação do comportamento implementado no APK)        |
| Data        | 09/12/2026                                                     |
| Responsável | Alan                                                           |
| Status      | App implementado; baixa de componentes validada em homologação |

Este SDD descreve o estado encontrado no código em `apk-baixa/`. **[IMPLEMENTADO]** indica
comportamento presente no código; **[ABERTO]** indica uma limitação ou decisão ainda sem solução
registrada. O MAZI Baixa é distinto do App de Contagem de Inventário (ver
[SDD - App de Contagem de Inventário](<SDD - App de Contagem de Inventário.md>)).

---

## 1. Contexto

O MAZI Baixa é um aplicativo Android usado na rede interna da empresa. Ele combina:

1. A versão mobile do Gerenciador MAZI, aberta em um `WebView` na rota `/m`, para consultar OF,
   Compras, Estoque e Estrutura.
2. Uma tela Android nativa para consultar componentes de uma ordem de fabricação e registrar a
   baixa de componentes no ERP Focco3i.

A baixa corresponde ao processo de Consumo de Componentes do Gerenciador e usa as rotinas oficiais
do ERP. O celular não conecta diretamente ao Oracle: toda comunicação passa pelo backend Gerenciador
MAZI.

## 2. Objetivos

1. Disponibilizar as consultas móveis já existentes no Gerenciador dentro do APK.
2. Consultar componentes pendentes de uma OF por número ou QR de etiqueta.
3. Registrar baixas parciais ou integrais, individualmente ou em sequência para vários componentes.
4. Identificar no ERP o usuário autenticado do Focco que realizou a operação.
5. Mostrar ao operador o estado de cada baixa e permitir uma repetição segura após falha de rede.

## 3. Escopo

### 3.1 Dentro do escopo

- APK Android MAZI Baixa, com tela inicial de consulta mobile via WebView.
- Configuração do endereço do Gerenciador, empresa e tema.
- Consulta dos componentes de uma OF: quantidade necessária, já requisitada, pendente, estoque,
  unidade, máscara e almoxarifado.
- Busca local dos componentes carregados, seleção de vários e leitura de QR de etiqueta da OF.
- Login do Focco antes da primeira gravação, sem persistir a senha no aparelho.
- Baixa no ERP por meio do endpoint de consumo do backend.
- Fila sequencial em memória para as baixas enviadas durante a execução da tela.

### 3.2 Fora do escopo / não implementado

- Acesso direto do Android ao Oracle; operação offline ou fila persistente após fechar o app/processo.
- Estorno da baixa pelo APK; estorno continua no ERP.
- Apontamento de produção; é outra funcionalidade do Gerenciador.
- Impressão de etiquetas; as etiquetas são geradas pelo Gerenciador.
- HTTPS funcional: o servidor é usado em HTTP na rede interna.

## 4. Premissas e restrições

| #   | Item                                                                            | Status       |
| --- | ------------------------------------------------------------------------------- | ------------ |
| P1  | O Gerenciador MAZI está acessível pelo aparelho na rede interna                 | IMPLEMENTADO |
| P2  | O app usa HTTP; a configuração converte `https://` para `http://`               | IMPLEMENTADO |
| P3  | Leituras e gravações passam pelas rotas HTTP do Gerenciador                     | IMPLEMENTADO |
| P4  | A baixa usa credenciais válidas do Focco ERP                                    | IMPLEMENTADO |
| P5  | O servidor mantém o token de login apenas em memória por até 2 horas            | IMPLEMENTADO |
| P6  | A fila de gravação é serializada e mantida apenas em memória na tela            | IMPLEMENTADO |
| P7  | A empresa padrão é a escolhida em Configurar; etiqueta QR determina sua empresa | IMPLEMENTADO |
| P8  | A lista de empresas vem da API; o APK tem nomes curtos para os IDs 1, 3 e 5     | IMPLEMENTADO |
| P9  | Android mínimo declarado: API 23 (Android 6.0); alvo/compile SDK: 35            | IMPLEMENTADO |
| P10 | A tela nativa de baixa é retrato; a captura do QR aceita orientação livre       | IMPLEMENTADO |
| P11 | O painel `/m` exige WebView moderno (testado na 105; o Chromium 55 de fábrica do K4 não roda o `mobile.js`) | IMPLEMENTADO |
| P12 | O modo quiosque só age se o app for Device Owner; nos demais aparelhos não muda nada | IMPLEMENTADO |

## 5. Atores

| Ator             | Descrição                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| Operador         | Consulta uma OF, seleciona componentes, informa quantidade ou lê a etiqueta e solicita a baixa |
| Usuário do Focco | Autentica a gravação; o login validado é associado ao movimento no ERP                         |
| Gerenciador MAZI | Entrega consultas, valida sessão/QR e solicita a gravação pelas rotinas do ERP                 |
| ERP Focco3i      | Fonte dos dados atuais da OF, demanda, saldo e movimentos de estoque                           |

## 6. Requisitos funcionais

### 6.1 Configuração do app

- **RF01** A tela Configurar aceita o endereço do Gerenciador, normaliza-o para HTTP, testa
  `GET /api/empresas` e só salva quando recebe resposta. **[IMPLEMENTADO]**
- **RF02** Erros de 404, conexão, timeout e TLS são apresentados ao usuário; 404 indica falta das
  rotas esperadas no servidor. **[IMPLEMENTADO]**
- **RF03** As empresas são carregadas por API e podem ser selecionadas. IDs 1, 3 e 5 usam os nomes
  Mazi Máquinas, Mazi Automotiva e Castersul; os demais usam o nome retornado pela API.
  **[IMPLEMENTADO]**
- **RF04** O tema Escuro/Claro é salvo no aparelho e aplicado às telas nativas e à página mobile
  embutida. O padrão é escuro. **[IMPLEMENTADO]**
- **RF05** O último login do Focco pode ser pré-preenchido (no diálogo de login da tela de Baixa, não em
  Configurar); a senha não é salva. **[IMPLEMENTADO]**

### 6.2 Consulta mobile

- **RF06** A tela inicial abre `/m` em um WebView com JavaScript e armazenamento DOM habilitados.
  **[IMPLEMENTADO]**
- **RF07** A página recebe pela ponte `MaziApp` a empresa, o tema, o título da aba e o comando para
  abrir a tela nativa de baixa. O menu nativo permite atualizar ou abrir Configurar.
  **[IMPLEMENTADO]**
- **RF08** A navegação fica no WebView quando host e porta correspondem ao servidor configurado;
  outros destinos são abertos no navegador do aparelho. **[IMPLEMENTADO]**
- **RF09** Erros de carregamento da página principal exibem estado sem conexão e botão para tentar
  novamente. Voltar navega no histórico do WebView antes de fechar a tela. **[IMPLEMENTADO]**

### 6.3 Consulta de OF e componentes

- **RF10** O operador informa o número da OF (apenas dígitos, até 12 caracteres) ou lê uma etiqueta
  QR. A consulta manual usa a empresa configurada. **[IMPLEMENTADO]**
- **RF11** A tela exibe cabeçalho da OF — número, tipo, situação, item produzido, descrição, máscara,
  quantidade e pendente — e as demandas DD associadas. **[IMPLEMENTADO]**
- **RF12** Cada cartão mostra código, descrição, máscara, quantidade pendente, quantidade total,
  estoque disponível, unidade e, quando informado, almoxarifado. **[IMPLEMENTADO]**
- **RF13** A busca dentro da OF filtra por código, descrição ou máscara, ignorando caixa e acentos.
  **[IMPLEMENTADO]**
- **RF14** OF encerrada, baixa desativada, componentes já consumidos e estoque insuficiente são
  identificados. Saldo insuficiente é um aviso; o ERP decide se aceita a baixa. **[IMPLEMENTADO]**

### 6.4 Baixa de componentes

- **RF15** Em um componente elegível, o operador informa quantidade positiva. O valor inicial é o
  pendente e não pode excedê-lo; baixa parcial é permitida. **[IMPLEMENTADO]**
- **RF16** Antes da gravação, o app exige login do Focco se não houver token válido em memória.
  Cancelar o login não inicia a operação. **[IMPLEMENTADO]**
- **RF17** Após confirmação, a baixa entra em uma fila em segundo plano; as operações são enviadas
  uma por vez, na ordem solicitada. **[IMPLEMENTADO]**
- **RF18** O cartão mostra os estados na fila, gravando, baixado ou erro. Ao terminar a fila, a OF é
  recarregada para mostrar a situação atual do ERP. **[IMPLEMENTADO]**
- **RF19** Uma falha pode ser repetida pelo cartão. A repetição mantém quantidade e token originais;
  o operador também pode descartar o erro. **[IMPLEMENTADO]**
- **RF20** Ao sair com gravações pendentes, o app solicita confirmação. Operações enfileiradas
  continuam enquanto o processo permanecer ativo; o resultado pode não voltar à tela fechada.
  **[IMPLEMENTADO]**

### 6.5 Baixa de vários componentes

- **RF21** O modo Vários permite marcar componentes pendentes que não estão em outra gravação.
  **[IMPLEMENTADO]**
- **RF22** A opção Todos seleciona componentes elegíveis visíveis, respeitando o filtro ativo.
  **[IMPLEMENTADO]**
- **RF23** Após confirmação e login, cada componente selecionado é enfileirado pela quantidade
  pendente total, com token próprio. Para baixa parcial, abrir o componente individualmente.
  **[IMPLEMENTADO]**

### 6.6 Leitura de QR

- **RF24** O leitor aceita QR Code. O servidor valida assinatura e consulta o estado atual da
  demanda; o QR não fornece quantidade de baixa. **[IMPLEMENTADO]**
- **RF25** A etiqueta determina empresa, demanda e número da OF. O app carrega a OF correspondente e
  abre a prévia; se ela já estiver na tela, atualiza os dados do componente. **[IMPLEMENTADO]**
- **RF26** Após confirmar uma baixa originada por QR, a câmera reabre para leitura em sequência.
  Cancelar a leitura ou confirmação encerra esse modo. **[IMPLEMENTADO]**
- **RF27** QR inválido, adulterado, de outro servidor ou cuja demanda mudou de OF é recusado pela
  API; o app mostra o erro. **[IMPLEMENTADO]**

## 7. Regras de negócio

| #    | Regra                                                                                                 | Status       |
| ---- | ----------------------------------------------------------------------------------------------------- | ------------ |
| RN01 | A consulta por número de OF usa a empresa escolhida em Configurar                                     | IMPLEMENTADO |
| RN02 | A consulta por etiqueta usa a empresa assinada no QR                                                  | IMPLEMENTADO |
| RN03 | Só demandas DD com pendente positivo e OF/demanda abertas podem ser baixadas                          | IMPLEMENTADO |
| RN04 | A quantidade informada deve ser numérica e maior que zero                                             | IMPLEMENTADO |
| RN05 | A tela impede quantidade acima do pendente consultado; o ERP valida a situação real                   | IMPLEMENTADO |
| RN06 | Em modo Vários, cada componente recebe a baixa de seu pendente integral consultado                    | IMPLEMENTADO |
| RN07 | Estoque insuficiente gera aviso; o ERP aceita ou recusa a movimentação                                | IMPLEMENTADO |
| RN08 | O usuário autenticado do Focco é usado como autor do movimento                                        | IMPLEMENTADO |
| RN09 | Token UUID por baixa permite reenvio idempotente por até 300 s no cache em memória do servidor        | IMPLEMENTADO |
| RN10 | O QR identifica empresa, demanda e OF e possui HMAC-SHA256 truncado; não carrega senha nem quantidade | IMPLEMENTADO |
| RN11 | O app não faz estorno; o estorno continua no processo do ERP                                          | IMPLEMENTADO |

## 8. Arquitetura

```text
┌─────────────────────────────┐        HTTP na rede interna        ┌──────────────────────────┐
│ APK MAZI Baixa              │ ─────────────────────────────────▶ │ Gerenciador MAZI         │
│ Painel: WebView /m          │                                    │ FastAPI                  │
│ Baixa: Kotlin nativo        │                                    │ API/login/QR/MAZI_CONSUMO│
│ Config: SharedPreferences   │                                    └─────────────┬────────────┘
│ Sessão/fila: memória        │                                                  │
└─────────────────────────────┘                                                  ▼
                                                                   ┌──────────────────────────┐
                                                                   │ Oracle / ERP Focco3i     │
                                                                   │ consultas e pacotes ERP  │
                                                                   └──────────────────────────┘
```

- **APK:** projeto Gradle `MaziBaixa`, namespace/application ID `br.com.getsu.baixa`, Kotlin
  nativo. Declara `minSdk 23`, `compileSdk 35`, `targetSdk 35` e JVM 17.
- **Telas:** `PainelActivity` contém o WebView; `ConfigActivity` configura servidor/empresa/tema;
  `BaixaActivity` implementa consulta, leitor QR e gravação.
- **Comunicação:** `Api` usa `HttpURLConnection`, timeout de conexão de 10 s e leitura de 70 s.
  Chamadas de rede são executadas fora da thread de UI.
- **Persistência local:** `SharedPreferences` privadas (`mazi_baixa`) guardam servidor, empresa,
  nome da empresa, tema e último login. Token, fila e estados de baixa não são persistidos.
- **Sessão Focco:** token em memória no processo Android, considerado expirado um minuto antes do
  TTL informado pelo servidor. O backend mantém sessões em memória por duas horas; reiniciar o
  servidor invalida os tokens.
- **Fila:** `ExecutorService` de uma thread envia uma baixa por vez. Jobs e tokens ficam em memória
  pela Activity.
- **Leitor:** biblioteca ZXing `zxing-android-embedded` 4.3.0 com `com.google.zxing:core` fixado em **3.3.0**
  (`isTransitive = false`; o core novo exige API 24+, e o app roda no Android 6); a permissão de câmera está declarada
  no Manifest.
- **WebView:** o `PainelActivity` depende do WebView do aparelho. No LG K4 (Android 6) o de fábrica é o Chromium 55 e
  não executa o `mobile.js` (`SyntaxError`); é preciso atualizá-lo por adb com o pacote arm-v7a, Android 6.0+, do
  APKMirror (conferir a assinatura Google antes; `adb install-multiple -r -d base.apk split_config.pt.apk split_config.en.apk`).
- **Modo quiosque:** `Kiosk` (Lock Task, câmera liberada sem diálogo, `activity-alias` `.KioskHome` como tela inicial),
  `KioskAdminReceiver` (alvo do `dpm set-device-owner`) e `App` (esconde a barra de navegação em toda tela, inclusive a do
  leitor, via `ActivityLifecycleCallbacks`). `PainelActivity` é `singleTask` e o Voltar na raiz não sai do app enquanto
  travado. Ativar: `adb shell dpm set-device-owner br.com.getsu.baixa/.KioskAdminReceiver` (aparelho sem contas e com um
  só usuário). Sair: menu ⋮ > Quiosque… ou `dpm remove-active-admin`.
- **Visual:** `Ui` e `Paleta` implementam componentes nativos e os temas escuro/claro alinhados à
  versão mobile web.

### 8.1 Integração HTTP

| Método | Rota                                | Uso no app                                                         |
| ------ | ----------------------------------- | ------------------------------------------------------------------ |
| GET    | `/api/empresas`                     | Testar servidor e preencher empresa                                |
| GET    | `/m`                                | Abrir painel mobile no WebView                                     |
| GET    | `/api/consumo-componentes/ordem`    | Consultar cabeçalho e componentes de uma OF                        |
| GET    | `/api/consumo-componentes/demanda`  | Validar etiqueta e obter dados atuais da demanda                   |
| POST   | `/api/login-focco`                  | Validar credenciais e obter token de sessão                        |
| POST   | `/api/consumo-componentes/consumir` | Registrar baixa no ERP com `X-Focco-Token` e token de idempotência |

A consulta da OF devolve `cabecalho`, `columns`, `rows`, `count` e `consumoAtivo`. Cada linha inclui
identificadores da demanda, item, descrição técnica, máscara, almoxarifado, quantidade, requisitado,
pendente, finalizada, estoque disponível e unidade. A rota de etiqueta devolve empresa, ordem e
situação atual da demanda. A gravação devolve identificadores do movimento/lançamento, quantidade
requisitada/pendente e estado final.

### 8.2 Gravação no ERP

- O backend confere o login com `FOCCO3I.BR_UTL_USUARIOS.AUTENTICA` e dados em
  `FOCCO3I.TUSUARIOS`. Credenciais inválidas resultam em 401; usuário inativo, bloqueado ou vencido
  resulta em 403; excesso de falhas por IP pode resultar em 429.
- A gravação exige `X-Focco-Token` e usa o login validado como usuário do movimento.
- A baixa usa o pool de escrita `MAZI_CONSUMO` e rotinas oficiais do Focco; não grava diretamente
  nas tabelas de estoque para substituir a lógica do ERP.
- O token de idempotência evita reenvio duplicado enquanto a resposta estiver no cache do servidor
  (300 s). Esse cache também é volátil.

## 9. Modelo de dados e armazenamento

O APK não possui banco SQLite e não replica dados do ERP. Os dados de consulta são carregados sob
demanda e mantidos na tela durante a sessão.

| Dado                             | Local                         | Persistência / duração                          |
| -------------------------------- | ----------------------------- | ----------------------------------------------- |
| Endereço do Gerenciador          | SharedPreferences             | Até alteração ou limpeza dos dados do app       |
| Empresa e nome                   | SharedPreferences             | Até alteração ou limpeza dos dados do app       |
| Tema                             | SharedPreferences             | Até alteração ou limpeza dos dados do app       |
| Último login do Focco            | SharedPreferences             | Só o login; nunca a senha                       |
| Token de sessão do Focco         | Memória do processo Android   | Até expirar, limpar sessão ou encerrar processo |
| Componentes e estado da OF       | Memória da Activity           | Enquanto a tela/processo estiver ativo          |
| Fila, resultado e token de baixa | Memória da Activity/servidor  | Volátil; não sobrevive a reinício               |
| Etiqueta QR                      | Gerada/assinada pelo servidor | Identificadores e assinatura, sem segredo       |

No ERP, a baixa atualiza requisições e movimentos conforme as rotinas oficiais de consumo. O app
não mantém histórico local de movimentos; os identificadores e a resposta são exibidos durante a
execução da tela.

## 10. Fluxo de telas

1. **Primeira abertura:** sem servidor configurado, abre Configurar.
2. **Configurar:** informar endereço, testar conexão, escolher empresa e tema.
3. **Painel:** abrir `/m`; consultar áreas mobile do Gerenciador e atualizar pelo menu do app.
4. **Baixa:** tocar no botão Baixa da página ou abrir a Activity nativa.
5. **Identificar OF:** digitar o número e Buscar, ou Ler QR da etiqueta.
6. **Consultar componente:** revisar código, descrição, máscara, pendente, estoque e unidade; filtrar
   a lista se necessário.
7. **Baixar:** abrir um componente, ajustar quantidade e confirmar; se necessário, autenticar no
   Focco.
8. **Baixar vários:** selecionar componentes, confirmar e autenticar; o app enfileira o pendente
   integral de cada um.
9. **Acompanhar:** observar status por cartão; em erro, tocar para repetir com o mesmo token ou
   descartar.
10. **Leitura contínua:** após baixa originada por etiqueta, a câmera volta a abrir para a próxima.

## 11. Requisitos não funcionais

| #     | Requisito                                                                    | Estado       |
| ----- | ---------------------------------------------------------------------------- | ------------ |
| RNF01 | Não bloquear a interface durante chamadas de rede                            | IMPLEMENTADO |
| RNF02 | Exibir falhas de conexão, autenticação e resposta do ERP                     | IMPLEMENTADO |
| RNF03 | Executar gravações sequencialmente para reduzir concorrência por componente  | IMPLEMENTADO |
| RNF04 | Aplicar tema escuro/claro consistente entre o APK e o painel mobile          | IMPLEMENTADO |
| RNF05 | O transporte HTTP ocorre em rede interna e não oferece TLS no servidor atual | RESTRIÇÃO    |
| RNF06 | Não persistir senha Focco no aparelho                                        | IMPLEMENTADO |
| RNF07 | Preservar solicitação e resultado após encerramento forçado do processo      | NÃO ATENDIDO |

## 12. Tratamento de erros e recuperação

- **Sem conexão / timeout:** a consulta apresenta mensagem de erro. Em timeout de gravação, o
  resultado pode ser incerto; o app informa que a operação pode ter sido gravada e oferece repetição
  com o mesmo token.
- **401 durante gravação:** a sessão local é limpa; o cartão informa que o login expirou e permite
  nova tentativa, que pedirá autenticação novamente.
- **Erro de estoque / regra do ERP:** mensagem do servidor aparece no cartão; o operador pode tentar
  novamente ou descartar a tentativa.
- **Falha na consulta por QR:** erro sonoro e mensagem; ao fechar o aviso, a câmera pode reabrir.
- **Saída da tela:** há confirmação quando existem operações em fila ou gravando. A fila não é
  durável e depende do processo permanecer vivo.

## 13. Riscos e limitações conhecidos

| Risco / limitação                                | Efeito e comportamento atual                                                     |
| ------------------------------------------------ | -------------------------------------------------------------------------------- |
| HTTP sem TLS                                     | Tráfego depende da proteção da rede interna; não usar em rede pública            |
| Fila somente em memória                          | Encerramento forçado pode perder o estado visível e tokens dos jobs              |
| Cache de idempotência volátil e limitado a 300 s | Reenvio tardio após perder estado local não tem a mesma garantia de deduplicação |
| Timeout não prova falha da gravação              | O operador deve repetir pelo cartão, que conserva o token enquanto a tela existe |
| Token em memória no servidor e no app            | Reinício do servidor ou processo exige novo login                                |
| Estoque consultado pode mudar antes da baixa     | O ERP valida a situação real ao efetivar a operação                              |
| Dependência do backend                           | Sem modo offline; consulta e baixa dependem do servidor e do Oracle              |
| WebView desatualizado no aparelho                | `/m` abre em branco (Chromium < 58); atualizar o WebView do sistema                |
| Menu "Quiosque…" visível a todos                 | Quem tem o aparelho consegue sair do quiosque pelo menu ⋮                        |
| Barra de navegação volta ao arrastar da borda    | Imersivo "sticky" no Android 6; reaparece por alguns segundos                    |

## 14. Critérios de aceite

1. Configurar só grava o endereço depois de resposta válida de `/api/empresas`.
2. `/m` abre no painel, recebe empresa/tema e permite abrir a tela nativa de baixa.
3. Consulta manual mostra OF e demandas correspondentes à empresa configurada.
4. Consulta por QR validado abre a empresa/OF/demanda da etiqueta e busca a situação atual, sem
   usar quantidade codificada no QR.
5. Sem login não é possível baixar; login válido permite confirmar quantidade positiva não superior
   ao pendente consultado.
6. A baixa é submetida ao backend com `X-Focco-Token`; o ERP registra o login validado como usuário.
7. Modo Vários enfileira pendente integral de cada componente selecionado, um por vez.
8. O status de cada gravação é apresentado; repetir erro mantém token e quantidade originais.
9. Tentativa recusada pelo ERP apresenta erro, sem indicação de sucesso.
10. Senha Focco não aparece em SharedPreferences; servidor, empresa, tema e último login sobrevivem
    ao fechamento normal do app.

## 15. Pendências para definir

1. **Fila durável:** definir se é necessário persistir jobs localmente e reconciliar o estado após
   encerramento forçado, perda de rede ou reinício do aparelho.
2. **Idempotência durável:** avaliar persistência no servidor para ampliar a garantia além do cache
   em memória de 300 s, sobretudo para timeout seguido de reinício.
3. **Transporte seguro:** definir se o servidor será disponibilizado com HTTPS ou se o uso ficará
   formalmente restrito à rede interna confiável.
4. **Empresas suportadas:** o seletor é dinâmico, mas nomes curtos estão mapeados para IDs 1, 3 e 5;
   definir como apresentar empresas adicionais.
5. **Política de autenticação:** definir se o login deve expirar antes de 2 h por inatividade ou se
   a política atual é suficiente.
6. **Distribuição e atualização do APK:** formalizar canal de distribuição, versão, assinatura e
   procedimento de atualização; não há atualização automática no código examinado.

## 16. Referências de implementação

- [`apk-baixa/app/src/main/java/br/com/getsu/baixa/PainelActivity.kt`](../apk-baixa/app/src/main/java/br/com/getsu/baixa/PainelActivity.kt)
- [`apk-baixa/app/src/main/java/br/com/getsu/baixa/ConfigActivity.kt`](../apk-baixa/app/src/main/java/br/com/getsu/baixa/ConfigActivity.kt)
- [`apk-baixa/app/src/main/java/br/com/getsu/baixa/BaixaActivity.kt`](../apk-baixa/app/src/main/java/br/com/getsu/baixa/BaixaActivity.kt)
- [`apk-baixa/app/src/main/java/br/com/getsu/baixa/Api.kt`](../apk-baixa/app/src/main/java/br/com/getsu/baixa/Api.kt) — `Config` (SharedPreferences), `SessaoFocco`, `Api`
- [`apk-baixa/app/src/main/java/br/com/getsu/baixa/Ui.kt`](../apk-baixa/app/src/main/java/br/com/getsu/baixa/Ui.kt) — `Paleta` e `Ui`
- [`apk-baixa/app/src/main/java/br/com/getsu/baixa/Kiosk.kt`](../apk-baixa/app/src/main/java/br/com/getsu/baixa/Kiosk.kt), [`KioskAdminReceiver.kt`](../apk-baixa/app/src/main/java/br/com/getsu/baixa/KioskAdminReceiver.kt) e [`App.kt`](../apk-baixa/app/src/main/java/br/com/getsu/baixa/App.kt) — modo quiosque
- [`apk-baixa/app/build.gradle.kts`](../apk-baixa/app/build.gradle.kts) e [`AndroidManifest.xml`](../apk-baixa/app/src/main/AndroidManifest.xml)
- [`backend/main.py`](../backend/main.py) — rotas de consumo de componentes (`/api/consumo-componentes/*`) e etiquetas da OF
- [`backend/login_focco.py`](../backend/login_focco.py) — sessão de autenticação do Focco
- [`web/mobile/`](../web/mobile/) — a página `/m` exibida no WebView (`index.html`, `js/mobile.js`, `css/mobile.css`)
- Documento do Consumo de Componentes: `funcao-consumo-componentes.md` (não está no repositório); o resumo está no
  [CLAUDE.md](../CLAUDE.md), parágrafos "Consumo de Componentes da OF" e "Etiquetas da OF com QR + App Android de baixa"

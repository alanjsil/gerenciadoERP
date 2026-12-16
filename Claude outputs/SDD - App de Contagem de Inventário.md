# SDD — App de Contagem de Inventário

Especificação do inventário com contagem cega: app Android de contagem (`apk-contagem/`), painel do responsável em `/inventario`
(pasta [`Inventario/`](../Inventario/)), tabelas/views `MAZI_CONSUMO.INV_*` e ajustes no Focco. Registra requisitos, regras de negócio,
modelo de dados e o que ainda está em aberto.

**Última revisão:** 2026-12-15 — **desvio do inventário 12/2026** (seção [7.1](#71-desvio-do-inventário-122026-2ª-copiada-da-1ª)): sem tempo para a 3ª contagem, o item sem 2ª no depósito usa a 1ª como 2ª (copiada, coluna `COPIADA_2`) e a divergência 1ª × 2ª fecha por aceite manual; RN03, RN07, RF18, RF23, 9.2, 12 e 13 ajustados. 2026-12-10 — `minSdk` 23 (Android 6, LG K4), `zxing core` 3.3.0 fixado e exportação de CSV com caminho para Android 6–9. 2026-12-09 — rotas, variáveis de ambiente, abas do painel, tabelas Oracle e SQLite do APK conferidas contra o código; corrigidos nomes de colunas do SQLite e a paleta do APK (`Cor`); histórico proposto (6.7) ajustado à decisão de 2026-12-09 (sem senha do responsável, autorização pela permissão do portal no IIS, rotas em `/inventario/api/*`); menções ao `migration.sql` (aplicado e removido) retiradas; links padronizados.

## Índice

- [SDD — App de Contagem de Inventário](#sdd--app-de-contagem-de-inventário)
  - [Índice](#índice)
  - [1. Contexto](#1-contexto)
  - [2. Objetivos](#2-objetivos)
  - [3. Escopo](#3-escopo)
    - [3.1 Dentro do escopo](#31-dentro-do-escopo)
    - [3.2 Fora do escopo (v1)](#32-fora-do-escopo-v1)
  - [4. Premissas e restrições](#4-premissas-e-restrições)
  - [5. Atores](#5-atores)
  - [6. Requisitos funcionais](#6-requisitos-funcionais)
    - [6.1 Identificação da sessão](#61-identificação-da-sessão)
    - [6.2 Lançamento](#62-lançamento)
    - [6.3 Funcionamento offline e sincronização](#63-funcionamento-offline-e-sincronização)
    - [6.4 Carga da base](#64-carga-da-base)
    - [6.5 Painel do responsável (`/inventario`)](#65-painel-do-responsável-inventario)
    - [6.6 Conferência (responsável)](#66-conferência-responsável)
    - [6.7 Histórico de inventários (v0.5, **\[PROPOSTO\]**, ainda não implementado)](#67-histórico-de-inventários-v05-proposto-ainda-não-implementado)
  - [7. Regras de negócio](#7-regras-de-negócio)
    - [7.1 Desvio do inventário 12/2026: 2ª copiada da 1ª](#71-desvio-do-inventário-122026-2ª-copiada-da-1ª)
  - [8. Arquitetura](#8-arquitetura)
  - [9. Modelo de dados](#9-modelo-de-dados)
    - [9.1 Oracle (12c)](#91-oracle-12c)
    - [9.2 Views de apoio](#92-views-de-apoio)
    - [9.3 SQLite (celular)](#93-sqlite-celular)
  - [10. Fluxo de telas](#10-fluxo-de-telas)
  - [11. Requisitos não funcionais](#11-requisitos-não-funcionais)
  - [12. Calendário operacional](#12-calendário-operacional)
  - [13. Riscos e mitigação](#13-riscos-e-mitigação)
  - [14. Critérios de aceite](#14-critérios-de-aceite)
  - [15. Pendências para definir](#15-pendências-para-definir)

| Campo       | Valor                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| Versão      | 0.6 (versão única em `Inventario/`, acesso pelo portal, ajustes no Focco; histórico de inventários proposto) |
| Data        | 09/12/2026                                                                                                   |
| Responsável | Alan                                                                                                         |
| Status      | Painel e APK implementados; em validação. Ajustes no Focco implementados, ainda sem uso em produção          |

> **Mudança da v0.6 (09/12/2026):** existe uma só implementação, a da pasta `Inventario/` (painel no portal, `oracle_server.py` carrega). O
> `backend/inventario_rotas.py` e o `web/inventario/` antigos foram removidos. Com isso, o painel deixou de usar a senha `INVENTARIO_SENHA` e as rotas
> `/api/inventario/*` com `X-Senha-Inventario`: o responsável entra pelo Portal Corporativo e as rotas dele ficam em `/inventario/api/*`. Só as três
> rotas do app de contagem continuam em `/api/inventario/*`.

Legenda de status das decisões: **[DEFINIDO]** confirmado pelo responsável · **[PROPOSTO]** sugerido, aguardando validação · **[ABERTO]** precisa de definição.

---

## 1. Contexto

A empresa fará inventário geral (duas empresas, todos os depósitos) nos dias **19, 21, 22 e 23**. O processo atual em planilha tem risco de conflito de versão, retrabalho de digitação e falta de rastreabilidade. A solução é um aplicativo Android distribuído em celulares da empresa, um por equipe, para registrar as contagens, com conferência e lançamento rápidos no ERP.

## 2. Objetivos

1. Registrar contagens de forma rastreável (quem, onde, quando, quanto).
2. Garantir contagem cega: o contador nunca vê o saldo do sistema.
3. Garantir contagens independentes (1ª, 2ª e 3ª) e comparação automática.
4. Reduzir o tempo entre fim da contagem e lançamento dos ajustes no ERP.
5. Funcionar mesmo com instabilidade de rede.

## 3. Escopo

### 3.1 Dentro do escopo

- App Android (APK) para contagem.
- Tabelas de staging no Oracle e views de comparação.
- Painel/relatórios de conferência para o responsável (pode ser consulta SQL + exportação CSV na v1).
- Exportação do resultado final para lançamento no ERP.

### 3.2 Fora do escopo (v1)

- Leitura de código de barras ou QR (o código é **digitado**). **[DEFINIDO]**
- ~~Lançamento automático dos ajustes no ERP~~ **entrou na v0.6** como aba "Ajustes no Focco" (RF28), só para transferência e acerto para mais; o lançamento manual a partir do .xlsx continua possível.
- Controle de lote, validade ou número de série. **[DEFINIDO]**

## 4. Premissas e restrições

| #   | Item                                                                                          | Status   |
| --- | --------------------------------------------------------------------------------------------- | -------- |
| P1  | Volume: ~3.000 SKUs somando as duas empresas                                                  | DEFINIDO |
| P2  | 11 pessoas no inventário                                                                      | DEFINIDO |
| P3  | Um celular por equipe                                                                         | DEFINIDO |
| P4  | ERP em Oracle 12g, com acesso ao banco e permissão para criar tabelas                         | DEFINIDO |
| P5  | Todos os celulares no mesmo Wi-Fi da empresa                                                  | DEFINIDO |
| P6  | Distribuição em APK, sem PWA (evita exigência de SSL)                                         | DEFINIDO |
| P7  | O ERP fica **parado** (sem movimentação) durante os dias de inventário                        | DEFINIDO |
| P8  | O mesmo SKU será encontrado em mais de um corredor e em depósitos diferentes                  | DEFINIDO |
| P9  | Já existem apps internos que se comunicam com o Oracle com sucesso; reutilizar esse mecanismo | DEFINIDO |

## 5. Atores

| Ator        | Descrição                                                                              |
| ----------- | -------------------------------------------------------------------------------------- |
| Contador    | Opera o app no corredor e lança as quantidades                                         |
| Responsável | Importa base, acompanha progresso, analisa divergências, aprova ajustes e lança no ERP |

## 6. Requisitos funcionais

### 6.1 Identificação da sessão

- **RF01** Ao abrir o app, o contador informa: **nome**, **empresa**, **depósito**, **corredor** e **nº da contagem** (1ª, 2ª ou 3ª). O depósito é **escolhido de uma lista** (`GET /api/inventario/depositos`, só ativos, cache de 5 min) e o servidor recusa depósito inexistente na empresa. O corredor pode ser lido por **QR** (folhas geradas em `/inventario/corredores`) ou digitado. **[DEFINIDO]**
- **RF02** Os dados da sessão ficam fixos até o contador trocá-los explicitamente.
- **RF03** O app impede que a mesma pessoa faça a 1ª e a 2ª contagem do mesmo corredor. **[DEFINIDO]** Aplicada também no servidor na sincronização (o app é offline); o lançamento recusado volta com o motivo.

### 6.2 Lançamento

- **RF04** O contador digita o código do item; **a partir da primeira letra o app sugere** códigos que começam com o texto (e, com 3 letras ou mais, itens cuja descrição o contém). O app valida contra a base local (SQLite) e exibe **apenas descrição e unidade**. **[DEFINIDO]**
- **RF04a** Item configurável (com máscaras ativas em `FOCCO3I.TMASC_ITEM`): o contador **é obrigado a escolher a máscara** antes de confirmar; item com uma só máscara vem pré-selecionado. O servidor também recusa lançamento sem máscara ou com máscara inexistente. **[DEFINIDO]**
- **RF05** O app **nunca** exibe nem armazena no celular o saldo do sistema.
- **RF06** O contador informa a quantidade e confirma. Cada confirmação gera **um novo registro** (modelo append-only, sem sobrescrita).
- **RF07** Se o código não existir na base, o app permite registrar como "item não cadastrado", exigindo uma descrição digitada pelo contador; o registro segue com flag para revisão do responsável (`VW_INV_NAO_CADASTRADO`). **[DEFINIDO]**
- **RF08** Ao digitar um código já lançado no mesmo corredor e contagem, o app exibe o total acumulado do próprio contador para aquele item ("você já contou X aqui").
- **RF09** Correção de lançamento: o registro é marcado como **cancelado** e um novo é criado. Nada é apagado. **[DEFINIDO]**
- **RF10** O app deve exibir lista dos últimos lançamentos da sessão, com opção de cancelar.

### 6.3 Funcionamento offline e sincronização

- **RF11** Todos os lançamentos são gravados primeiro em SQLite local.
- **RF12** O app sincroniza com o Oracle quando houver conexão, em segundo plano (a cada 60 s) e por botão manual, em lote (`POST /api/inventario/sync`; resultado por lançamento: ok, duplicado, cancelado, rejeitado ou erro; lote máximo `MAX_LOTE_SYNC`; quantidade de 0 a 999.999.999 com até 3 casas; item não cadastrado exige descrição; contador normalizado em maiúsculas).
- **RF13** Cada lançamento tem um `id_local` (UUID gerado no celular). O banco rejeita duplicatas por esse id, tornando o reenvio idempotente.
- **RF14** O app exibe a quantidade de registros pendentes de sincronização.
- **RF15** O app possui botão de **exportar CSV** local como contingência. **[DEFINIDO]** Android 10+ grava por `MediaStore.Downloads`; Android 6–9 grava direto na pasta Downloads e pede `WRITE_EXTERNAL_STORAGE` (declarada com `maxSdkVersion=28`) na primeira exportação. O leitor de QR usa `zxing-android-embedded` 4.3.0 com `zxing core` fixado em 3.3.0 (o core novo exige API 24+).

### 6.4 Carga da base

- **RF16** A lista de itens (empresa, código, descrição, unidade) é exportada do Oracle e carregada no SQLite do app antes do dia 19. Mecanismo: download pela API (`GET /api/inventario/itens`) na primeira abertura e pelo botão "Atualizar base". O responsável (nível `editar`) gera a base em `INV_ITEM` por `POST /inventario/api/base/gerar` (lê o ERP, itens ativos por empresa). **[DEFINIDO]**

### 6.5 Painel do responsável (`/inventario`)

- **RF22** Página `/inventario/` servida pelo Gerenciador a partir da pasta `Inventario/`, aberta **pelo Portal Corporativo** (sistema `pcp-inventario`, passe de uso único, cookie `inv_sessao` de 8 h; sem sessão a página redireciona ao portal e a API responde **403**, não 401). Níveis: **ver** (painel, exportação, folhas de QR) e **editar** (+ gerar base, congelar saldo, aceite manual, ajustes no Focco). Sem `INV_CHAVE_SESSAO`/`FECHAMENTO_CHAVE_SESSAO` no `.env` o painel fica bloqueado. Atualizada sozinha a cada 10 s (com opção de pausar). Tem **sete abas** (as seis abaixo mais **Ajustes no Focco**, visível só para `editar`, RF28): **Andamento e resultado** (uma coluna por empresa: andamento 1ª/2ª/3ª, situação da conferência — conferidos, aguardam decisão, decididos na 3ª, aceitos sem 3ª — e resultado contra o ERP; progresso por corredor e pessoa), **Por empresa e depósito** (comparativo por empresa, Diferenças contra o ERP, Divergências 1ª × 2ª e resumo por depósito), **Não cadastrados**, **Não contados** (itens com saldo no ERP e sem contagem) **Configurações** (exportação, gerar base, congelar saldo) e **Dashboard** (cartões de acuracidade por itens e por valor, ajuste líquido, sobras e faltas; situação dos itens; andamento, acuracidade por itens e por valor e ajuste em R$ por depósito, em barras; Top 10 itens com maior diferença em R$; alternância Geral/Contados; respeita o filtro de empresa; todos os depósitos aparecem nos gráficos, inclusive os ainda sem contagem; calculado no navegador com os dados do `/inventario/api/painel`). Há um filtro global de **empresa** ao lado das abas (guardado no navegador; não afeta a tabela "Por empresa", que compara as empresas) e filtros de **depósito** em ordem numérica nas Diferenças e nas Divergências. **[DEFINIDO]**
- Os resultados ficam atrás da sessão do portal para não chegarem a quem conta (RN01/RN02).

### 6.6 Conferência (responsável)

- **RF17** Comparar 1ª × 2ª contagem por **empresa + depósito + SKU**, somando todos os corredores. **[DEFINIDO]**
- **RF18** Listar divergências para a 3ª contagem, com detalhamento por corredor para direcionar a recontagem. _Desvio 12/2026 (7.1): a lista serve ao aceite manual e à conferência in loco das maiores divergências; o item sem 2ª não aparece (2ª copiada)._
- **RF19** Comparar o resultado final com o saldo do ERP por depósito + SKU + máscara. **Implementado:** o responsável **congela** saldo e custo com o ERP parado (`POST /inventario/api/saldo/congelar`, grava `INV_SALDO` e `INV_ITEM.CUSTO`; exige a base gerada; o celular nunca recebe saldo nem custo). O painel mostra Saldo ERP, Contado, Dif. qtd, Custo, Dif. R$ e a origem do resultado (1ª = 2ª, Só 1ª (2ª copiada) no desvio 12/2026, 3ª contagem, Aceito manual). **Acurácia** por itens e por valor, com alternância **Geral** (base = estoque todo; item não conferido conta como erro) ou **Contados** (só itens avaliados).
- **RF20** Exibir progresso por corredor e por pessoa.
- **RF21** Exportar o resultado para lançamento no ERP: **.xlsx por empresa** (`GET /inventario/api/exportar?empresa=` devolve a lista completa e o navegador monta o arquivo com `xlsx-simples.js`), com uma aba por depósito (ordem numérica) e uma aba **Resumo**, todos os itens sem limite, coluna **Status** (CERTO, ERRADO, AGUARDA DECISAO — era AGUARDA 3A até o desvio 12/2026 —, NAO CONTADO, NAO CADASTRADO, SEM SALDO ERP) com cores, formatos numéricos e de R$, sem linhas de grade e com borda fina. **Item não contado sai com quantidade final 0** (diferença = −saldo); item aguardando decisão (aceite ou 3ª) sai sem quantidade final; item sem saldo e sem contagem fica fora. Também há CSV (`;`, UTF-8 com BOM) das diferenças contra o ERP, respeitando os filtros.
- **RF23** **Aceite manual:** o responsável pode fechar uma divergência 1ª × 2ª informando a quantidade final e um motivo, sem fazer a 3ª contagem (`POST /inventario/api/aceite`; 404 se o item não tem contagem, 409 se 1ª = 2ª ou se o item só tem a 1ª, com a 2ª copiada). É reversível (`/inventario/api/aceite/desfazer`, o item volta a "Aguarda decisão"). _Desvio 12/2026 (7.1): é o caminho normal para fechar a divergência._ O item aceito entra nas Diferenças contra o ERP e a tela tem o botão **Só pendentes**. **[DEFINIDO]**

- **RF28** **Ajustes no Focco** (aba do painel, nível `editar`; [`Inventario/inventario_ajustes.py`](../Inventario/inventario_ajustes.py); detalhes, achados e riscos em [funcao-inventario-ajustes](funcao-inventario-ajustes.md)). Por item + máscara, compara a quantidade final com o saldo congelado de cada almoxarifado: (1) sobra num almoxarifado cobre a falta de outro por **transferência** (tipo 112, como a FEST0106); (2) falta restante puxa do almoxarifado **reserva** (900 na empresa 1, 100 na 3); (3) falta que ainda sobrar vira **acerto para mais** (tipo 133, FEST0107); (4) sobra restante é transferida para a reserva (empresa 5, sem reserva, só lista). **Nunca há acerto para menos** e almoxarifado de terceiros nunca entra. Item aguardando decisão (1ª ≠ 2ª sem aceite nem 3ª) fica bloqueado; no desvio 12/2026 o item só com a 1ª entra como conferido, com aviso na aba (7.1, D6); não contados só entram se o responsável marcar a opção. A gravação pede usuário e senha do banco (FOCCO3I) digitados na tela, faz um commit por item e registra histórico em `.jsonl`. **[DEFINIDO]** pelo PCP em 08/12/2026; **ainda não rodou em produção** (homologação F3ITES) e tem riscos abertos, ver o documento citado (histórico só gravado ao fim do lote, credencial no corpo da requisição).

### 6.7 Histórico de inventários (v0.5, **[PROPOSTO]**, ainda não implementado)

Motivação: hoje as tabelas `INV_CONTAGEM`, `INV_SALDO`, `INV_ACEITE` e as views `VW_INV_*` não guardam a que inventário cada linha pertence; assumem **um único inventário em andamento**. Para começar o próximo é preciso limpar tudo, e o resultado do anterior se perde. Cada inventário pode durar vários dias (o de 12/2026, por exemplo, vai de 19 a 23), então o histórico precisa de **referência** e de **período**.

- **RF24** Botão **Encerrar inventário** no painel (liberado pela permissão do portal no IIS, sistema `pcp-inventario`, nível `editar`; sem senha do responsável; com confirmação), que **fotografa** o resultado final na tabela `INV_HISTORICO` e guarda a cópia do `.xlsx` exportado. Gravação numa só transação; a limpeza das tabelas de trabalho é um passo **separado e opcional**.
- **RF25** Cada fechamento registra: `ID_INVENTARIO`, `REFERENCIA` (ex.: `2026-12`), `DT_INICIO` e `DT_FIM` (sugeridas pela primeira e pela última contagem, ajustáveis pelo responsável), `COD_EMPRESA`, `ENCERRADO_POR`, `DT_ENCERRAMENTO`. Uma referência por empresa não se repete.
- **RF26** Uma linha por empresa + depósito + item + máscara, com as mesmas colunas da exportação (a origem é `VW_INV_ERP`): saldo do ERP, 1ª, 2ª e 3ª contagem, quantidade final, diferença em quantidade, custo, valor do ERP, diferença em R$, situação e motivo do aceite. O custo e o saldo ficam **congelados na data do fechamento**: o histórico não muda se o ERP mudar depois.
- **RF27** Tela de histórico no painel: lista de inventários (referência, período, acurácia por itens e por valor, total de diferença em R$) e consulta por referência, empresa e depósito. Permite comparar inventários (valor de divergência, itens que divergem sempre).
- **RN11** Inventário encerrado é **somente leitura**; não se edita nem reabre. Correção, se houver, entra como novo registro justificado.

Esboço do modelo (a fonte única é o [`schema.sql`](<Outros Docs/schema.sql>)):

```sql
CREATE TABLE MAZI_CONSUMO.INV_FECHAMENTO (
  ID_INVENTARIO   NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  REFERENCIA      VARCHAR2(20)  NOT NULL,          -- ex.: 2026-12
  COD_EMPRESA     NUMBER(4)     NOT NULL,
  DT_INICIO       DATE          NOT NULL,
  DT_FIM          DATE          NOT NULL,
  ENCERRADO_POR   VARCHAR2(60),
  DT_ENCERRAMENTO TIMESTAMP     DEFAULT SYSTIMESTAMP NOT NULL,
  CONSTRAINT UQ_INV_FECH UNIQUE (REFERENCIA, COD_EMPRESA)
);
CREATE TABLE MAZI_CONSUMO.INV_HISTORICO (
  ID_INVENTARIO NUMBER NOT NULL REFERENCES MAZI_CONSUMO.INV_FECHAMENTO,
  COD_DEPOSITO VARCHAR2(10) NOT NULL, COD_ITEM VARCHAR2(30) NOT NULL, MASCARA VARCHAR2(100) DEFAULT '-' NOT NULL,
  SLD_ERP NUMBER(15,3), QTD_1 NUMBER(15,3), QTD_2 NUMBER(15,3), QTD_3 NUMBER(15,3),
  QTD_FINAL NUMBER(15,3), DIF_QTD NUMBER(15,3), CUSTO NUMBER(15,4), VLR_ERP NUMBER(18,2), DIF_VLR NUMBER(18,2),
  SITUACAO VARCHAR2(20), MOTIVO VARCHAR2(200),
  CONSTRAINT PK_INV_HIST PRIMARY KEY (ID_INVENTARIO, COD_DEPOSITO, COD_ITEM, MASCARA)
);
```

Rotas previstas, no prefixo do painel e com a sessão do portal (decidido em 2026-12-09: **sem senha do responsável**, a autorização vem da permissão do portal no IIS): `POST /inventario/api/encerrar` (`{referencia, dtInicio, dtFim}`, nível `editar`), `GET /inventario/api/historico` e `GET /inventario/api/historico/{id}` (nível `ver`). `/api/inventario/*` continua só para o app de contagem. A pasta da cópia do `.xlsx` fica fora de `data/`, numa variável de ambiente como a `INV_AJUSTES_ARQ` dos ajustes (nome a definir na implementação).

**Alternativa descartada por ora:** coluna `ID_INVENTARIO` em todas as tabelas, com as views filtrando o inventário ativo. Não precisa copiar dados, mas mexe em schema, views, rotas, painel e APK (o app teria que saber qual inventário está aberto); só vale se dois inventários rodarem ao mesmo tempo.

Cuidados: antes do primeiro fechamento limpar os dados de teste de `INV_CONTAGEM` e criar as tabelas novas do `schema.sql` em produção; o fechamento é gravação grande, então pede confirmação.

## 7. Regras de negócio

| #    | Regra                                                                                                                                                                                                                                                                       | Status                             |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| RN01 | Contagem cega: contador não vê saldo do sistema                                                                                                                                                                                                                             | DEFINIDO                           |
| RN02 | 2ª contagem é independente: o contador não vê a 1ª                                                                                                                                                                                                                          | DEFINIDO                           |
| RN03 | 3ª contagem ocorre somente nos itens divergentes entre 1ª e 2ª                                                                                                                                                                                                              | DEFINIDO (desvio 12/2026, ver 7.1) |
| RN04 | Unidade de contagem = empresa + depósito + corredor + SKU + máscara (`-` quando o item não é configurável)                                                                                                                                                                  | DEFINIDO                           |
| RN05 | Comparação principal em nível depósito + SKU + máscara; corredor é apenas detalhamento                                                                                                                                                                                      | DEFINIDO                           |
| RN06 | Na 2ª contagem, as equipes trocam de corredor em relação à 1ª                                                                                                                                                                                                               | DEFINIDO                           |
| RN07 | Tolerância zero: qualquer diferença ≠ 0 entre 1ª e 2ª vai para a 3ª contagem                                                                                                                                                                                                | DEFINIDO (desvio 12/2026, ver 7.1) |
| RN08 | O app serve para contagem e conferência. O ajuste no ERP existe (RF28, só transferência e acerto para mais, nível `editar` do portal, nunca para menos) mas **não foi validado em produção**; a alçada formal segue em aberto. A exportação xlsx serve ao lançamento manual | PARCIAL                            |
| RN10 | O aceite manual (RF23) vale por cima da 3ª contagem; se a 1ª passar a bater com a 2ª, o aceite deixa de ter efeito                                                                                                                                                          | DEFINIDO                           |
| RN09 | Contar sempre na unidade do cadastro; o app exibe a unidade e o contador converte antes de digitar. Sem fator de conversão                                                                                                                                                  | DEFINIDO                           |

### 7.1 Desvio do inventário 12/2026: 2ª copiada da 1ª

**Decisão de 15/12/2026 (Alan):** o modelo de três contagens (RN03, RN07) continua sendo a regra e a boa prática, mas **não há tempo hábil
para a 3ª contagem** no inventário de 19 a 23/12/2026 e mais da metade dos itens deve ter só a 1ª contagem. Para este inventário vale o
desvio abaixo, registrado aqui para não se perder a regra original.

| #   | Regra do desvio                                                                                                                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Item com 1ª e **sem nenhum lançamento válido de 2ª** no depósito (empresa + depósito + SKU + máscara, RN05) tem a 2ª **copiada da 1ª** pela view (`VW_INV_COMPARACAO.COPIADA_2 = 'S'`, DIF = 0) e fecha como **CONFERIDO**. Nada é gravado: a cópia é só da view.         |
| D2  | Basta um lançamento de 2ª do item no depósito (mesmo de quantidade zero, mesmo num só corredor) para valer a **2ª real**. 2ª parcial (recontou só um dos corredores) aparece como divergência. Lançamento cancelado não conta: se todos forem cancelados, volta a copiar. |
| D3  | 1ª ≠ 2ª fecha pelo **aceite manual** (RF23). As maiores divergências são conferidas in loco antes do aceite. A 3ª continua possível: se alguém lançar, vale, e o aceite continua por cima (RN10).                                                                         |
| D4  | Na tela e na exportação, o item só com a 1ª aparece com a origem **"Só 1ª (2ª copiada)"**; o pendente (SITUACAO interna `AGUARDA 3A`) aparece como **"Aguarda decisão"** (status `AGUARDA DECISAO` no .xlsx). Não há contador separado de itens só com a 1ª.              |
| D5  | O celular não muda: a contagem continua cega (RN01) e o contador da 2ª não vê a 1ª nem a cópia (RN02).                                                                                                                                                                    |
| D6  | **Ajustes no Focco (RF28):** o item só com a 1ª entra como conferido e já gera ajuste. A aba mostra um **aviso** (sem bloqueio) para conferir se a 2ª terminou antes de gravar. A necessidade de bloqueio será avaliada nos testes.                                       |

**Implementação:** views `VW_INV_COMPARACAO`, `VW_INV_DIVERGENCIA`, `VW_INV_FINAL` e `VW_INV_ERP` (coluna `COPIADA_2`) em
[`schema.sql`](<Outros Docs/schema.sql>) e no script avulso [`inventario_desvio_2a_copiada.sql`](<Outros Docs/inventario_desvio_2a_copiada.sql>)
(rodar **antes** de reiniciar o serviço com o código novo); `Inventario/inventario_rotas.py` (exportação, aceite, diferenças contra o ERP),
`Inventario/inventario_ajustes.py` (texto do bloqueio), `Inventario/paginas/` (rótulos e aviso) e testes offline em `tests/test_inventario_rotas.py`.

**Para voltar à regra original** (próximo inventário com tempo para a 3ª): recriar as quatro views sem a cópia (`QTD_2 = NVL(c2.QTD_TOTAL, 0)`,
`DIF = NVL(c1, 0) − NVL(c2, 0)`) mantendo a coluna `COPIADA_2` sempre `'N'`, para o código não precisar mudar.

## 8. Arquitetura

```
┌──────────────────────────┐         Wi-Fi interno          ┌────────────────────┐
│  APK Android (1/equipe)  │ ─────────────────────────────▶ │  Oracle 12g (ERP)  │
│  - SQLite local          │   sync (mecanismo já usado     │  - INV_CONTAGEM    │
│    (itens + lançamentos) │   pelos apps existentes)       │  - INV_ITEM        │
│  - Fila de sincronização │                                │  - Views de        │
└──────────────────────────┘                                │    comparação      │
                                                            └────────────────────┘
                                                                     │
                                                              Responsável (SQL/CSV)
```

- Os celulares **não** recebem saldo do ERP.
- Os celulares **não** executam regra de comparação; ela fica nas views do Oracle.
- Tecnologia do APK: **Kotlin nativo, projeto novo e separado do MAZI Baixa** (`apk-contagem/`, pacote `br.com.getsu.contagem`; telas montadas em código como no Baixa, com paleta própria `Cor` em `Ui.kt` usando os mesmos hex do `Paleta` do MAZI Baixa), minSdk 23 (Android 6+; era 29 até 2026-12-10, baixado para rodar no LG K4). **[DEFINIDO]**
- Camada de comunicação: o app fala HTTP com o Gerenciador MAZI (FastAPI). O código mora na pasta **[`Inventario/`](../Inventario/)** ([`inventario_rotas.py`](../Inventario/inventario_rotas.py), [`inventario_ajustes.py`](../Inventario/inventario_ajustes.py), `paginas/`), que o [`oracle_server.py`](../oracle_server.py) carrega (`INV_PASTA` no `.env` ou `<raiz>/Inventario`); o `main.py` não o registra e nada nele importa `main`/`oracle_server`. A gravação das tabelas `INV_*` usa o usuário `MAZI_CONSUMO` (`DB_CONSUMO_*` ou `INV_DB_*`; sem eles a gravação responde 503); a leitura usa um usuário só-leitura (`INV_LEITURA_*`, fallback `METAS_DB_*`). Sem acesso direto do celular ao Oracle. O app usa só `/api/inventario/*` com a chave opcional `INVENTARIO_CHAVE` (header `X-Inventario-Chave`); o painel usa a sessão do portal (RF22). A `INVENTARIO_SENHA` não existe mais. Instalação: [`Inventario/LEIA-ME.txt`](../Inventario/LEIA-ME.txt). **[DEFINIDO]**
- Tabelas e views no schema do `MAZI_CONSUMO` (exige `QUOTA` e `CREATE TABLE/VIEW`; ver [`Claude outputs/Outros Docs/schema.sql`](<Outros Docs/schema.sql>), seção "App de Contagem de Inventario"). **[DEFINIDO]**
- Rotas do app (`X-Inventario-Chave` opcional): `GET /api/inventario/depositos`, `GET /api/inventario/itens`, `POST /api/inventario/sync`. Rotas do responsável (sessão do portal; `ver` salvo indicação): `GET /inventario/api/eu`, `GET /inventario/api/painel`, `GET /inventario/api/exportar`, `GET /inventario/api/contagens-item`, e com `editar`: `POST /inventario/api/base/gerar`, `POST /inventario/api/saldo/congelar`, `POST /inventario/api/aceite`, `POST /inventario/api/aceite/desfazer`, `GET /inventario/api/ajustes`, `POST /inventario/api/ajustes/executar`. Páginas: `/inventario/`, `/inventario/corredores`, `/inventario/entrar` (chegada do portal).
- Conferência do responsável: painel `/inventario` (RF22), já implementado. **[DEFINIDO]**

## 9. Modelo de dados

### 9.1 Oracle (12c)

> **Fonte única: [`schema.sql`](<Outros Docs/schema.sql>), seção Inventário.** Os blocos SQL abaixo são a versão inicial; hoje a chave de contagem inclui a **máscara** (`INV_ITEM` tem `MASCARA` e `CUSTO`; `INV_CONTAGEM` tem `MASCARA`, `NAO_CADASTRADO`, `DESC_DIGITADA`, `DT_CANCELAMENTO`) e existem `INV_SALDO` (saldo do ERP congelado) e `INV_ACEITE` (aceite manual).

```sql
-- Base de itens exportada para o app (apenas referência)
CREATE TABLE INV_ITEM (
  COD_EMPRESA   NUMBER(4)      NOT NULL,
  COD_ITEM      VARCHAR2(30)   NOT NULL,
  DESCRICAO     VARCHAR2(200)  NOT NULL,
  UNIDADE       VARCHAR2(10),
  CONSTRAINT PK_INV_ITEM PRIMARY KEY (COD_EMPRESA, COD_ITEM)
);

-- Registros de contagem (append-only)
CREATE TABLE INV_CONTAGEM (
  ID            NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ID_LOCAL      VARCHAR2(36)   NOT NULL,          -- UUID gerado no celular
  COD_EMPRESA   NUMBER(4)      NOT NULL,
  COD_DEPOSITO  VARCHAR2(10)   NOT NULL,
  CORREDOR      VARCHAR2(20)   NOT NULL,
  COD_ITEM      VARCHAR2(30)   NOT NULL,
  QTD           NUMBER(15,3)   NOT NULL,
  NR_CONTAGEM   NUMBER(1)      NOT NULL CHECK (NR_CONTAGEM IN (1,2,3)),
  CONTADOR      VARCHAR2(60)   NOT NULL,
  DISPOSITIVO   VARCHAR2(40),
  CANCELADO     CHAR(1)        DEFAULT 'N' NOT NULL CHECK (CANCELADO IN ('S','N')),
  DT_REGISTRO   TIMESTAMP      NOT NULL,          -- relógio do celular
  DT_SYNC       TIMESTAMP      DEFAULT SYSTIMESTAMP NOT NULL,
  CONSTRAINT UQ_INV_CONTAGEM_LOCAL UNIQUE (ID_LOCAL)
);

CREATE INDEX IX_INV_CONT_BUSCA
  ON INV_CONTAGEM (COD_EMPRESA, COD_DEPOSITO, COD_ITEM, NR_CONTAGEM);
```

### 9.2 Views de apoio

```sql
-- Total por empresa + depósito + SKU + contagem
CREATE OR REPLACE VIEW VW_INV_TOTAL AS
SELECT COD_EMPRESA, COD_DEPOSITO, COD_ITEM, NR_CONTAGEM,
       SUM(QTD) AS QTD_TOTAL
  FROM INV_CONTAGEM
 WHERE CANCELADO = 'N'
 GROUP BY COD_EMPRESA, COD_DEPOSITO, COD_ITEM, NR_CONTAGEM;

-- Comparação 1ª x 2ª
CREATE OR REPLACE VIEW VW_INV_DIVERGENCIA AS
SELECT NVL(c1.COD_EMPRESA,  c2.COD_EMPRESA)  AS COD_EMPRESA,
       NVL(c1.COD_DEPOSITO, c2.COD_DEPOSITO) AS COD_DEPOSITO,
       NVL(c1.COD_ITEM,     c2.COD_ITEM)     AS COD_ITEM,
       NVL(c1.QTD_TOTAL, 0) AS QTD_1,
       NVL(c2.QTD_TOTAL, 0) AS QTD_2,
       NVL(c1.QTD_TOTAL, 0) - NVL(c2.QTD_TOTAL, 0) AS DIF
  FROM (SELECT * FROM VW_INV_TOTAL WHERE NR_CONTAGEM = 1) c1
  FULL OUTER JOIN
       (SELECT * FROM VW_INV_TOTAL WHERE NR_CONTAGEM = 2) c2
    ON  c1.COD_EMPRESA  = c2.COD_EMPRESA
   AND  c1.COD_DEPOSITO = c2.COD_DEPOSITO
   AND  c1.COD_ITEM     = c2.COD_ITEM;
```

Implementação em `schema.sql`: `VW_INV_TOTAL`, `VW_INV_COMPARACAO`, `VW_INV_DIVERGENCIA` (só DIF ≠ 0), `VW_INV_DIVERGENCIA_CORREDOR` (RF18), `VW_INV_FINAL`, `VW_INV_ERP` (resultado contra o saldo, RF19) e `VW_INV_NAO_CADASTRADO`. **`VW_INV_FINAL`:** DIF = 0 → CONFERIDO; aceite manual → ACEITO (quantidade do `INV_ACEITE`); senão a 3ª → DECIDIDO NA 3A; senão AGUARDA 3A (exibido como "Aguarda decisão"). **Desvio 12/2026 (7.1):** `VW_INV_COMPARACAO` copia a 1ª como 2ª quando o item não tem 2ª no depósito e expõe `COPIADA_2` (`S`/`N`), repassada por `VW_INV_FINAL` e `VW_INV_ERP`.

### 9.3 SQLite (celular)

| Tabela       | Campos principais                                                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `item`       | empresa, cod, mascara (`-` sem máscara), descricao, unidade; PK (empresa, cod, mascara)                                                                                                           |
| `lancamento` | id_local (PK), empresa, deposito, corredor, cod_item, mascara, qtd, nr (nº da contagem), contador, nao_cad, descricao, cancelado, dt_registro, sync (0 pendente / 1 enviado / 2 recusado), motivo |

Fonte: `Db.kt` em `apk-contagem/app/src/main/java/br/com/getsu/contagem/` (versão 2 do banco, que acrescentou `mascara`).

## 10. Fluxo de telas

1. **Sessão:** nome, empresa, depósito, corredor, nº da contagem.
2. **Lançamento:** campo de código, descrição/unidade exibidas após validação, campo de quantidade, botão confirmar.
3. **Histórico da sessão:** últimos lançamentos, cancelar, total do item já contado no corredor.
4. **Sincronização:** pendentes, botão sincronizar, exportar CSV.

## 11. Requisitos não funcionais

| #     | Requisito                                                                                     |
| ----- | --------------------------------------------------------------------------------------------- |
| RNF01 | Operar 100% offline para contagem e validação de código                                       |
| RNF02 | Nenhum lançamento perdido em queda de rede ou fechamento do app (gravação síncrona no SQLite) |
| RNF03 | Sincronização idempotente (UNIQUE em `ID_LOCAL`)                                              |
| RNF04 | Interface otimizada para uso rápido com uma mão (campos grandes, teclado numérico)            |
| RNF05 | Android 6 ou superior (minSdk 23) **[DEFINIDO]**                                              |

## 12. Calendário operacional

| Data            | Atividade                                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Antes do dia 19 | Criar tabelas e views, gerar base de itens, instalar APK, treinar equipes, teste piloto                                                 |
| Dia 19          | 1ª contagem de todos os depósitos                                                                                                       |
| Dia 21          | 2ª contagem, com equipes trocadas de corredor                                                                                           |
| Dia 22          | ~~3ª contagem apenas dos itens divergentes~~ Desvio 12/2026 (7.1): sem 3ª; conferência in loco das maiores divergências e aceite manual |
| Dia 23          | Análise de causa, aprovação dos ajustes e lançamento no ERP                                                                             |

## 13. Riscos e mitigação

| Risco                                                                                           | Mitigação                                                                                         |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Queda de Wi-Fi no galpão                                                                        | Modo offline + exportação CSV                                                                     |
| Digitação errada do código                                                                      | Validação contra base local; exibir descrição para o contador confirmar                           |
| Divergência falsa por item achado em outro corredor                                             | Comparação por depósito + SKU                                                                     |
| Duplicidade ao reenviar sincronização                                                           | `ID_LOCAL` único                                                                                  |
| Celular perdido ou travado                                                                      | Sincronização frequente; CSV de contingência                                                      |
| Itens com unidade diferente (caixa/unidade)                                                     | Definir regra antes do dia 19 (RN09)                                                              |
| Desvio 12/2026: item só com a 1ª fecha sem conferência independente                             | Origem "Só 1ª (2ª copiada)" visível no painel e no .xlsx; maiores divergências conferidas in loco |
| Ajuste no Focco gravado antes de a 2ª terminar (o item ainda aparece como conferido pela cópia) | Aviso na aba Ajustes e no diálogo de confirmação; bloqueio a avaliar nos testes                   |

## 14. Critérios de aceite

1. Um lançamento feito sem rede aparece no Oracle após reconectar, sem duplicar.
2. O contador não consegue visualizar saldo do sistema em nenhuma tela.
3. O mesmo SKU lançado em dois corredores do mesmo depósito soma corretamente na comparação.
4. A view de divergência lista todos os itens com `DIF <> 0`, inclusive itens contados em apenas uma das contagens.
5. Lançamento cancelado não entra nos totais, mas permanece na tabela.
6. Teste piloto com ao menos 2 aparelhos antes do dia 19.

## 15. Pendências para definir

Resolvidas na rodada de 07/12/2026: RN07, RN09, RF07, RF16, tecnologia/mecanismo de acesso, lote/validade (fora da v1), versão do Android, schema Oracle, local da conferência e as 4 propostas (RF03, RF09, RF15, RN06).

Ainda abertas:

1. RN08 (alçada): o lançamento automático existe (RF28) mas não foi validado em produção; falta definir a alçada e tratar os riscos S1 a S6 de [funcao-inventario-ajustes](funcao-inventario-ajustes.md) antes de usá-lo (principalmente gravar o histórico por item, para não repetir ajuste já lançado).
2. Quais empresas entram: o código aceita 1, 3 e 5, e o APK as traz fixas. A lista de depósitos já vem do ERP.
3. ~~Item configurável (com máscara)~~ resolvido na v0.3: a chave de contagem inclui a máscara.
4. A 3ª contagem precisa cobrir todos os corredores onde o item aparece, pois o total da 3ª é por depósito + SKU. (Vale também para a 2ª no desvio 12/2026: 2ª parcial vira divergência.)
5. Quem faz a revisão dos itens não cadastrados e como tratar no ERP.
6. Histórico de inventários (6.7): aprovar a proposta (fotografar ao encerrar × coluna `ID_INVENTARIO`) e definir se a limpeza das tabelas de trabalho é automática ou manual.
7. Desvio 12/2026 (7.1): decidir depois do inventário se volta à regra original ou se a cópia vira opção do painel; avaliar nos testes se os Ajustes no Focco precisam bloquear até a 2ª terminar.

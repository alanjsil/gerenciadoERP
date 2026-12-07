# SDD — App de Contagem de Inventário

| Campo       | Valor                                         |
| ----------- | --------------------------------------------- |
| Versão      | 0.3 (máscara, sugestões e painel /inventario) |
| Data        | 07/12/2026                                    |
| Responsável | Alan                                          |
| Status      | Em especificação                              |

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
- Lançamento automático dos ajustes no ERP (feito manualmente a partir da exportação).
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

- **RF01** Ao abrir o app, o contador informa: **nome**, **empresa**, **depósito**, **corredor** e **nº da contagem** (1ª, 2ª ou 3ª). **[DEFINIDO]**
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
- **RF12** O app sincroniza com o Oracle quando houver conexão, em segundo plano e por botão manual.
- **RF13** Cada lançamento tem um `id_local` (UUID gerado no celular). O banco rejeita duplicatas por esse id, tornando o reenvio idempotente.
- **RF14** O app exibe a quantidade de registros pendentes de sincronização.
- **RF15** O app possui botão de **exportar CSV** local como contingência. **[DEFINIDO]**

### 6.4 Carga da base

- **RF16** A lista de itens (empresa, código, descrição, unidade) é exportada do Oracle e carregada no SQLite do app antes do dia 19. Mecanismo: download pela API (`GET /api/inventario/itens`) na primeira abertura e pelo botão "Atualizar base". O responsável gera a base em `INV_ITEM` por `POST /api/inventario/base/gerar` (lê o ERP, itens ativos por empresa). **[DEFINIDO]**

### 6.5 Painel do responsável (`/inventario`)

- **RF22** Página `/inventario` no Gerenciador (como `/ordens` e `/tablet`), protegida pela senha do responsável (`INVENTARIO_SENHA`): carrega a base de itens do ERP por empresa (com máscaras) e mostra, atualizando sozinha a cada 10 s, o andamento por contagem, a situação da conferência (conferidos / aguardam 3ª / decididos na 3ª), as divergências com filtro, o progresso por corredor e pessoa e os itens não cadastrados. **[DEFINIDO]**
- Os resultados ficam atrás da senha para não chegarem a quem conta (RN01/RN02).

### 6.6 Conferência (responsável)

- **RF17** Comparar 1ª × 2ª contagem por **empresa + depósito + SKU**, somando todos os corredores. **[DEFINIDO]**
- **RF18** Listar divergências para a 3ª contagem, com detalhamento por corredor para direcionar a recontagem.
- **RF19** Comparar o resultado final com o saldo do ERP por depósito + SKU, **somente após** fechar as contagens.
- **RF20** Exibir progresso por corredor e por pessoa.
- **RF21** Exportar resultado final (CSV) para lançamento no ERP.

## 7. Regras de negócio

| #    | Regra                                                                                                                                        | Status   |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| RN01 | Contagem cega: contador não vê saldo do sistema                                                                                              | DEFINIDO |
| RN02 | 2ª contagem é independente: o contador não vê a 1ª                                                                                           | DEFINIDO |
| RN03 | 3ª contagem ocorre somente nos itens divergentes entre 1ª e 2ª                                                                               | DEFINIDO |
| RN04 | Unidade de contagem = empresa + depósito + corredor + SKU + máscara (`-` quando o item não é configurável)                                   | DEFINIDO |
| RN05 | Comparação principal em nível depósito + SKU + máscara; corredor é apenas detalhamento                                                       | DEFINIDO |
| RN06 | Na 2ª contagem, as equipes trocam de corredor em relação à 1ª                                                                                | DEFINIDO |
| RN07 | Tolerância zero: qualquer diferença ≠ 0 entre 1ª e 2ª vai para a 3ª contagem                                                                 | DEFINIDO |
| RN08 | O app serve para contagem e conferência; **ajuste no ERP não está validado** e fica fora da v1 (a alçada será definida se/quando ele entrar) | ADIADO   |
| RN09 | Contar sempre na unidade do cadastro; o app exibe a unidade e o contador converte antes de digitar. Sem fator de conversão                   | DEFINIDO |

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
- Tecnologia do APK: **Kotlin nativo, projeto novo e separado do MAZI Baixa** (reaproveitando `Paleta`/`Ui`), minSdk 29 (Android 10+). **[DEFINIDO]**
- Camada de comunicação: o app fala HTTP com o Gerenciador MAZI (FastAPI), rotas `/api/inventario/*` no módulo `inventario_rotas.py`; a gravação usa o pool do usuário `MAZI_CONSUMO`, sem acesso direto do celular ao Oracle. Chave opcional `INVENTARIO_CHAVE` (header `X-Inventario-Chave`) e senha do responsável `INVENTARIO_SENHA`. **[DEFINIDO]**
- Tabelas e views no schema do `MAZI_CONSUMO` (exige `QUOTA` e `CREATE TABLE/VIEW`; ver `inventario_schema.sql`). **[DEFINIDO]**
- Conferência do responsável: nova tela no Gerenciador MAZI (Relatórios), depois do app de contagem; até lá, SQL nas views + CSV. **[DEFINIDO]**

## 9. Modelo de dados

### 9.1 Oracle (12c)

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

Implementação em `inventario_schema.sql`: `VW_INV_TOTAL`, `VW_INV_COMPARACAO`, `VW_INV_DIVERGENCIA` (só DIF ≠ 0), `VW_INV_DIVERGENCIA_CORREDOR` (RF18), `VW_INV_FINAL` (1ª = 2ª vale; senão vale a 3ª; sem 3ª fica "AGUARDA 3A") e `VW_INV_NAO_CADASTRADO`. `INV_CONTAGEM` ganhou `NAO_CADASTRADO`, `DESC_DIGITADA` e `DT_CANCELAMENTO`. A comparação com o saldo do ERP (RF19) continua **[ABERTO]**, ligada à decisão de ajuste no ERP.

### 9.3 SQLite (celular)

| Tabela       | Campos principais                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `item`       | cod_empresa, cod_item, descricao, unidade                                                                                            |
| `lancamento` | id_local (PK), cod_empresa, cod_deposito, corredor, cod_item, qtd, nr_contagem, contador, cancelado, dt_registro, sincronizado (0/1) |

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
| RNF05 | Android 10 ou superior (minSdk 29) **[DEFINIDO]**                                             |

## 12. Calendário operacional

| Data            | Atividade                                                                               |
| --------------- | --------------------------------------------------------------------------------------- |
| Antes do dia 19 | Criar tabelas e views, gerar base de itens, instalar APK, treinar equipes, teste piloto |
| Dia 19          | 1ª contagem de todos os depósitos                                                       |
| Dia 21          | 2ª contagem, com equipes trocadas de corredor                                           |
| Dia 22          | 3ª contagem apenas dos itens divergentes                                                |
| Dia 23          | Análise de causa, aprovação dos ajustes e lançamento no ERP                             |

## 13. Riscos e mitigação

| Risco                                               | Mitigação                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------------- |
| Queda de Wi-Fi no galpão                            | Modo offline + exportação CSV                                           |
| Digitação errada do código                          | Validação contra base local; exibir descrição para o contador confirmar |
| Divergência falsa por item achado em outro corredor | Comparação por depósito + SKU                                           |
| Duplicidade ao reenviar sincronização               | `ID_LOCAL` único                                                        |
| Celular perdido ou travado                          | Sincronização frequente; CSV de contingência                            |
| Itens com unidade diferente (caixa/unidade)         | Definir regra antes do dia 19 (RN09)                                    |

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

1. RN08 (alçada) e RF19: se haverá ajuste no ERP e comparação com o saldo, a validar depois da conferência.
2. Quais empresas entram (o código aceita 1, 3 e 5) e a lista de depósitos por empresa.
3. ~~Item configurável (com máscara)~~ resolvido na v0.3: a chave de contagem inclui a máscara.
4. A 3ª contagem precisa cobrir todos os corredores onde o item aparece, pois o total da 3ª é por depósito + SKU.
5. Quem faz a revisão dos itens não cadastrados e como tratar no ERP.

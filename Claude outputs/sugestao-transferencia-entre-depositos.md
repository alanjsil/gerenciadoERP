# Sugestão — Transferência entre depósitos (equivalente à FEST0106)

Proposta de como seria uma tela de transferência de estoque entre depósitos no Gerenciador: tela, rotas, SQL e
PL/SQL, usando o pacote oficial do ERP (`DB_EST_MOV_ESTQ.DO_INSERT`, tipo 112/TRA). **Não será implementada por ora**:
fica registrada para o caso de voltar a ser pedida. A receita no ERP já foi provada na homologação (seção 7).

**Última revisão:** 2026-12-09 — documento renomeado de `funcao-transferencia-depositos.md` para `sugestao-…` por decisão do
usuário (sem tela dedicada no Gerenciador); acrescentados desenho de tela, rotas e SQL; resultados da homologação mantidos.

## Índice

- [Sugestão — Transferência entre depósitos (equivalente à FEST0106)](#sugestão--transferência-entre-depósitos-equivalente-à-fest0106)
  - [Índice](#índice)
  - [1. Situação e decisão](#1-situação-e-decisão)
  - [2. Receita no ERP](#2-receita-no-erp)
  - [3. Como seria a tela](#3-como-seria-a-tela)
  - [4. Rotas](#4-rotas)
  - [5. SQL](#5-sql)
    - [5.1 Saldo do item por depósito e máscara](#51-saldo-do-item-por-depósito-e-máscara)
    - [5.2 Depósitos da empresa](#52-depósitos-da-empresa)
    - [5.3 Bloco PL/SQL da gravação](#53-bloco-plsql-da-gravação)
  - [6. Validações e erros](#6-validações-e-erros)
  - [7. Testes na homologação](#7-testes-na-homologação)
    - [7.1 Item sem máscara](#71-item-sem-máscara)
    - [7.2 Item com máscara](#72-item-com-máscara)
    - [7.3 Quantidade maior que o saldo](#73-quantidade-maior-que-o-saldo)
  - [8. O que falta testar](#8-o-que-falta-testar)
  - [9. Relação com os Ajustes do Inventário](#9-relação-com-os-ajustes-do-inventário)

## 1. Situação e decisão

- **2026-12-08:** gravação provada na homologação (`F3ITES`), com e sem máscara, com o usuário `MAZI_CONSUMO`.
- **2026-12-09:** decidido que **não haverá tela dedicada de transferência no Gerenciador**. A transferência continua sendo feita
  na FEST0106 do ERP. A única gravação de transferência fora do ERP hoje é a aba "Ajustes no Focco" do Inventário (seção 9).
- Se a ideia voltar, este documento é o ponto de partida: seguir o mesmo padrão do Consumo de Componentes (login do Focco, pool
  `MAZI_CONSUMO`, token de idempotência), descrito no [CLAUDE.md](../CLAUDE.md#arquitetura).

## 2. Receita no ERP

Um bloco PL/SQL, numa única transação, com o usuário `MAZI_CONSUMO`:

1. `FOCCO3I.FF_SESSION.SET_FORM('COLETOR')`, para o `USUARIO` do estoque sair `COLETOR#I#<login>`.
2. `v_lcto := FOCCO3I.SEQ_LCTO_MOV_ESTQ.NEXTVAL`.
3. `FOCCO3I.DB_EST_MOV_ESTQ.DO_INSERT` duas vezes, com `ID` de `SEQ_ID_TMOV_ESTQ`, `TMVES_ID=112` (TRA), `EMPR_ID`, `ITESTQ_ID`,
   `TMASC_ITEM_ID` (item configurável, nas duas linhas), `DT=TRUNC(SYSDATE)`, `DT_SIST=SYSDATE`, `QTDE`, `LCTO` igual nas duas e `USUARIO`:
   - saída: `ENT_SAI='S'`, só `ALMOX_ID_ORIG`;
   - entrada: `ENT_SAI='E'`, só `ALMOX_ID_DEST`.
4. `COMMIT`; qualquer erro faz `ROLLBACK`.

As duas linhas se ligam só pelo `LCTO` (`MOV_ESTQ_ID`, `NRO_DOC` e `ORDEM_ID` ficam nulos). As triggers do ERP atualizam `TESTQ`
(criam a linha do mês no destino se não existir) e `TCUSTO_ESTQ`, e aplicam o bloqueio de estoque negativo (`ORA-20999`).
**Nenhum grant novo** é necessário para o `MAZI_CONSUMO` além dos que já estão em [schema.sql](<Outros Docs/schema.sql>).

## 3. Como seria a tela

**Onde:** Relatórios > PPCP > "Transferência entre depósitos", como relatório "dashboard" do hub (seção própria
`#relatorios-transferencia` no `web/gerenciador/index.html` e módulo `web/gerenciador/js/janelas/relatorios-transferencia.js`,
`window.RelatorioTransferencia` com `abrir()`/`voltar()`). O clique do hub abre o login do Focco antes da tela (`LoginFocco.garantir`),
como no Consumo e no Apontamento. Cores só por `var(--...)` dos tokens (skill `identidade-visual`).

**Fluxo:**

1. **Item:** campo de busca com autocomplete (`/api/estoque/itens-sugestao`). Ao escolher, a tela mostra código, descrição,
   unidade e se é configurável.
2. **Saldos:** tabela com uma linha por depósito × máscara que tem saldo (`GET /api/transferencia/saldos`): depósito, descrição,
   máscara, saldo, "disponível" (sim/não). Clicar numa linha escolhe **origem** e **máscara**.
3. **Destino:** select com os depósitos da empresa (`GET /api/transferencia/depositos`), sem o de origem. Depósito marcado como
   "NAO USAR" aparece com aviso.
4. **Quantidade e observação:** quantidade (> 0 e ≤ saldo da origem) e observação livre (vai para `OBS`).
5. **Prévia:** "Transferir 10 UN de 30.010.0162 (máscara 500MM) do 01 para o 900. Origem fica com 40, destino com 10." com botão
   **Confirmar** (`confirm` como nas outras gravações).
6. **Resultado:** a linha da transferência vai para uma lista "Feitas nesta sessão" (lançamento, item, origem → destino, qtde,
   hora). Erro do ERP aparece em vermelho com o texto limpo.

**Celular:** se um dia precisar, o lugar natural é o app Android MAZI Baixa (tela nativa com leitura do QR da etiqueta para o item),
chamando as mesmas rotas. Não faz parte desta proposta.

## 4. Rotas

Todas `def`, na região `Rotas: Transferência entre depósitos` do `backend/main.py`, com `empresa_id`.

| Rota                                                  | O que faz                                                                                                  | Autorização                                                   |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `GET /api/transferencia/saldos?cod_item=&empresa_id=` | Item (ids, configurável, unidade) + saldo por depósito e máscara (5.1)                                     | nenhuma (leitura)                                             |
| `GET /api/transferencia/depositos?empresa_id=`        | Depósitos da empresa (5.2)                                                                                 | nenhuma                                                       |
| `POST /api/transferencia/executar`                    | `{codItem, tmascItemId, almoxOrigId, almoxDestId, qtde, obs, token}` → `{lcto, saldoOrigem, saldoDestino}` | login do Focco (`X-Focco-Token`, `login_focco.exigir_sessao`) |

O `POST` usa o pool do `MAZI_CONSUMO` (`_consumo_pool_obter`), o mesmo token de idempotência em memória do Consumo (300 s) e grava
`USUARIO` = login do Focco. Sem `DB_CONSUMO_*` responde 503.

## 5. SQL

### 5.1 Saldo do item por depósito e máscara

Reaproveita a CTE `SLD_ESTQ` (via `montar_ctes`, bind `:empresa_id`):

```sql
SELECT ie.ID ITESTQ_ID, ax.ID ALMOX_ID, ax.COD_ALMOX, ax.DESCRICAO,
       s.S_TMASC_ITEM_ID TMASC_ITEM_ID, NVL(tm.MASCARA, '-') MASCARA,
       s.S_QTDE SALDO, s.S_DISP DISPONIVEL
  FROM SLD_ESTQ s
  JOIN FOCCO3I.TITENS_EMPR iempr ON iempr.ITEM_ID = s.S_ITEM_ID AND iempr.EMPR_ID = s.S_EMPR_ID
  JOIN FOCCO3I.TITENS_ESTOQUE ie ON ie.ITEMPR_ID = iempr.ID
  JOIN FOCCO3I.TALMOXARIFADOS ax ON ax.ID = s.S_ALMOX_ID
  LEFT JOIN FOCCO3I.TMASC_ITEM tm ON tm.ID = s.S_TMASC_ITEM_ID
 WHERE iempr.COD_ITEM = :cod_item
   AND s.S_QTDE > 0
 ORDER BY ax.COD_ALMOX, tm.MASCARA
```

### 5.2 Depósitos da empresa

```sql
SELECT ID, COD_ALMOX, DESCRICAO, TP_ALMOX, ESTOQUE_DISPONIVEL
  FROM FOCCO3I.TALMOXARIFADOS
 WHERE EMPR_ID = :empresa_id
 ORDER BY COD_ALMOX
```

### 5.3 Bloco PL/SQL da gravação

Igual ao `PLSQL_TRANSF` de [inventario_ajustes.py](../Inventario/inventario_ajustes.py), com o `SET_FORM` e as checagens do lado do banco:

```sql
DECLARE
  v FOCCO3I.TMOV_ESTQ%ROWTYPE;
  e FOCCO3I.TMOV_ESTQ%ROWTYPE;
  n NUMBER;
BEGIN
  BEGIN FOCCO3I.FF_SESSION.SET_FORM('COLETOR'); EXCEPTION WHEN OTHERS THEN NULL; END;
  IF :qtd <= 0 THEN RAISE_APPLICATION_ERROR(-20001, 'Quantidade inválida.'); END IF;
  IF :orig = :dest THEN RAISE_APPLICATION_ERROR(-20002, 'Origem e destino iguais.'); END IF;
  SELECT COUNT(*) INTO n FROM FOCCO3I.TALMOXARIFADOS
   WHERE ID IN (:orig, :dest) AND EMPR_ID = :emp;
  IF n <> 2 THEN RAISE_APPLICATION_ERROR(-20003, 'Depósito de outra empresa.'); END IF;

  v.LCTO          := FOCCO3I.SEQ_LCTO_MOV_ESTQ.NEXTVAL;
  v.EMPR_ID       := :emp;
  v.ITESTQ_ID     := :itestq;
  v.TMASC_ITEM_ID := :masc;
  v.DT            := TRUNC(SYSDATE);
  v.DT_SIST       := SYSDATE;
  v.TMVES_ID      := 112;
  v.QTDE          := :qtd;
  v.USUARIO       := :usuario;
  v.OBS           := :obs;
  e := v;
  v.ID := FOCCO3I.SEQ_ID_TMOV_ESTQ.NEXTVAL;  v.ENT_SAI := 'S';  v.ALMOX_ID_ORIG := :orig;
  FOCCO3I.DB_EST_MOV_ESTQ.DO_INSERT(v);
  e.ID := FOCCO3I.SEQ_ID_TMOV_ESTQ.NEXTVAL;  e.ENT_SAI := 'E';  e.ALMOX_ID_DEST := :dest;
  FOCCO3I.DB_EST_MOV_ESTQ.DO_INSERT(e);
  :lcto := v.LCTO;
END;
```

O `COMMIT` fica no Python, depois do bloco (como no Consumo); em exceção, `rollback` e a conexão volta ao pool.

## 6. Validações e erros

- **Tela:** item configurável exige máscara; quantidade > 0 e ≤ saldo da origem; origem ≠ destino; confirmação antes de gravar.
- **Banco:** as checagens do bloco (5.3) repetem as da tela, porque a rota não pode confiar no front.
- **`ORA-20999`** (estoque negativo, texto entre `¬`): limpar com `_consumo_limpa_msg_erp` e devolver **409**, como no Consumo.
- **`ORA-2000x`** do próprio bloco: 400 com a mensagem.
- **Duplo clique / repetição após erro de rede:** token de idempotência (mesmo mecanismo do Consumo).
- **Mês fechado:** ainda não testado (seção 8); esperar erro do ERP e devolvê-lo como 409.

## 7. Testes na homologação

Feitos em 2026-12-08 no `F3ITES`. Os scripts usados (`teste_transferencia_homol.sql` e `teste_transferencia_mascara_homol.sql`)
nunca foram versionados e não estão no repositório.

### 7.1 Item sem máscara

Item `30.010.0162` (`ITESTQ_ID` 31216, sem máscara, lote ou série), depósito 01 (`ALMOX_ID` 3119) para 900 (549, cadastrado como "NAO USAR").

| Teste                 | Usuário Oracle | Qtde | Lançamento |
| --------------------- | -------------- | ---- | ---------- |
| FEST0106 (referência) | ERP            | 50   | 4514655    |
| Script                | OTIMIZA        | 1    | 4514656    |
| Script                | MAZI_CONSUMO   | 1    | 4514657    |

`TMOV_ESTQ`, `TESTQ` (cria a linha do mês no destino se não existir) e `TCUSTO_ESTQ` (duas linhas, custo médio inalterado) se
comportaram igual à FEST0106. Diferença: `USUARIO` sai `COLETOR#I#...`.

### 7.2 Item com máscara

`DEHM32T` (`ITESTQ_ID` 138250), máscara 500MM (`TMASC_ITEM_ID` 5034), 1 un. do depósito 3 (3120) para o 900, lançamento 4514659,
`MAZI_CONSUMO`. Saldo e custo são por máscara: só a 500MM mudou (3→2 na origem, 0→1 no destino, custo médio inalterado); 400MM e
600MM intactas.

### 7.3 Quantidade maior que o saldo

O ERP bloqueia na saída com `ORA-20999` (item sem permissão de estoque negativo; texto entre `¬`, com o saldo que ficaria e o
almoxarifado). Conferido no banco: nada foi gravado (movimento, custo e saldos inalterados).

## 8. O que falta testar

- Item configurável sem máscara informada (a tela deve exigir a máscara).
- Item com lote, série ou endereço.
- Item que permite estoque negativo.
- Estorno da transferência (na FEST0106 ou por bloco próprio).
- Data em mês fechado.

## 9. Relação com os Ajustes do Inventário

A aba "Ajustes no Focco" do Inventário ([inventario_ajustes.py](../Inventario/inventario_ajustes.py), documentada em
[funcao-inventario-ajustes.md](funcao-inventario-ajustes.md)) já grava a transferência 112 com o mesmo `DO_INSERT`, mas com
usuário e senha do banco digitados na tela, não com o `MAZI_CONSUMO`. Se a tela desta sugestão for feita, vale extrair o bloco
(5.3) para um lugar único e usá-lo nos dois módulos, sem que `Inventario/` passe a importar `main`.

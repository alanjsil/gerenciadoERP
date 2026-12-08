# Transferência entre depósitos (equivalente à FEST0106)

**Situação em 2026-12-08:** gravação provada na homologação (`F3ITES`), com e sem máscara. Não há tela nem rota no Gerenciador.

## Receita

Um bloco PL/SQL, numa única transação, com o usuário `MAZI_CONSUMO`:

1. `FOCCO3I.FF_SESSION.SET_FORM('COLETOR')`.
2. `v_lcto := FOCCO3I.SEQ_LCTO_MOV_ESTQ.NEXTVAL`.
3. `FOCCO3I.DB_EST_MOV_ESTQ.DO_INSERT` duas vezes, com `ID` de `SEQ_ID_TMOV_ESTQ`, `TMVES_ID=112` (TRA), `EMPR_ID`, `ITESTQ_ID`, `TMASC_ITEM_ID` (item configurável, nas duas linhas), `DT=TRUNC(SYSDATE)`, `DT_SIST=SYSDATE`, `QTDE`, `LCTO` igual nas duas e `USUARIO`:
   - saída: `ENT_SAI='S'`, só `ALMOX_ID_ORIG`;
   - entrada: `ENT_SAI='E'`, só `ALMOX_ID_DEST`.
4. `COMMIT`; qualquer erro faz `ROLLBACK`.

As duas linhas se ligam só pelo `LCTO` (`MOV_ESTQ_ID`, `NRO_DOC` e `ORDEM_ID` ficam nulos).

Scripts usados, nesta mesma pasta (travados para rodar só no `F3ITES`): `teste_transferencia_homol.sql` e `teste_transferencia_mascara_homol.sql`.

## Resultado do teste

Item `30.010.0162` (`ITESTQ_ID` 31216, sem máscara, lote ou série), depósito 01 (`ALMOX_ID` 3119) para 900 (549, cadastrado como "NAO USAR").

| Teste                 | Usuário Oracle | Qtde | Lançamento |
| --------------------- | -------------- | ---- | ---------- |
| FEST0106 (referência) | ERP            | 50   | 4514655    |
| Script                | OTIMIZA        | 1    | 4514656    |
| Script                | MAZI_CONSUMO   | 1    | 4514657    |

`TMOV_ESTQ`, `TESTQ` (cria a linha do mês no destino se não existir) e `TCUSTO_ESTQ` (duas linhas, custo médio inalterado) se comportaram igual à FEST0106. Diferença: `USUARIO` sai `COLETOR#I#...`. **Nenhum grant novo foi necessário** para o `MAZI_CONSUMO`.

## Item com máscara (testado)

`DEHM32T` (`ITESTQ_ID` 138250), máscara 500MM (`TMASC_ITEM_ID` 5034), 1 un. do depósito 3 (3120) para o 900, lançamento 4514659, `MAZI_CONSUMO`. Saldo e custo são por máscara: só a 500MM mudou (3→2 na origem, 0→1 no destino, custo médio inalterado); 400MM e 600MM intactas.

## Quantidade maior que o saldo (testado)

O ERP bloqueia na saída com `ORA-20999` (item sem permissão de estoque negativo; texto entre `¬`, com o saldo que ficaria e o almoxarifado). Conferido no banco: nada foi gravado (movimento, custo e saldos inalterados). Numa rota, limpar o texto e devolver 409, como no Consumo de Componentes.

## Falta testar

- Item configurável sem máscara informada (a tela deve exigir a máscara).
- Item com lote, série ou endereço.
- Item que permite estoque negativo.
- Estorno da transferência.
- Data em mês fechado.

## Pendente de decisão

- Onde fica a transferência: tela em Relatórios > PPCP (como o Consumo de Componentes) ou no app de celular.

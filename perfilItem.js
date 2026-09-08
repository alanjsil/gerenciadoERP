import { withConnection } from "./db.js";

/**
 * Perfil do Item (con_perfil.MKQ / CLI_PERFIL_PR).
 *
 * CLI_PERFIL_PR grava em CLI_PERFIL_WK, uma GLOBAL TEMPORARY TABLE
 * (SYS$SESSION) - so existe dentro da mesma sessao Oracle que a populou.
 * Por isso cada funcao aqui usa UMA conexao (withConnection) do inicio ao
 * fim: chama a procedure e le o resultado antes de devolver a conexao ao
 * pool, exatamente como cockpit.js faz com OTM_MENSAGEM.
 *
 * Simplificacoes assumidas em relacao ao original:
 *  - Filtros de Planejador/Agrupamento/Tipo de Planejamento (V_PLANEJ,
 *    V_AGRUPA, V_TIPOPL) sao fixados em "todos" ('0','0','MRP') - o
 *    original monta esses combos a partir de FOCCO3I.TFUNCIONARIOS e
 *    TGRP_CLAS_ITE; replicar os 3 combos em cascata ficou fora do escopo
 *    desta primeira versao.
 *  - O detalhe do item (bloco DADOS do .mkq) chamava CLI_PERFIL_PR com um
 *    plano hardcoded (20) independente do plano filtrado na lista - isso
 *    parece um valor de teste que vazou pro codigo original. Aqui o
 *    detalhe reusa o MESMO plano da listagem, o que é mais correto.
 *  - CLI_RET_SLD_ESTQ_FC (usada no bloco DRILLESTQ) nao existe no banco -
 *    foi substituida por MAZ_RET_SLD_ESTQ_FC, que tem assinatura e logica
 *    identicas (achado ao investigar o bloqueio original).
 */

async function stageSessao(conn) {
  const r = await conn.execute(`SELECT SYS_CONTEXT('USERENV','SESSIONID') S FROM DUAL`);
  return r.rows[0].S;
}

export async function listarPlanos(empresaId) {
  return withConnection(async (conn) => {
    const r = await conn.execute(
      `SELECT ID, COD_PLANO, DESCRICAO FROM FOCCO3I.TPLANOS WHERE EMPR_ID = :empresaId ORDER BY COD_PLANO`,
      { empresaId },
    );
    return r.rows ?? [];
  });
}

export async function listarPerfilItens({
  empresaId,
  plano,
  tipoItem = "X",
  llc = 0,
  descricao = "",
  posicao = 0,
  estoq = 1,
  horizonte = null,
}) {
  return withConnection(async (conn) => {
    const sessao = await stageSessao(conn);
    await conn.execute(
      `begin CLI_PERFIL_PR(:sessao, :empresaId, :plano, :tipoItem, '0', '0', 'MRP', :llc, :descricao, :posicao, :estoq, null, :horizonte); end;`,
      {
        sessao,
        empresaId,
        plano,
        tipoItem,
        llc: String(llc),
        descricao,
        posicao,
        estoq,
        horizonte: horizonte ?? new Date(2999, 0, 1),
      },
    );
    const r = await conn.execute(
      `SELECT X.ID, X.LLC, X.COD_ITEM, X.TMASC_ITEM_ID, X.DESC_ITEM, X.ITEMPR_ID,
              (SELECT TCI.COD_GRP_ITE FROM FOCCO3I.TITENS_SUPRIMENTOS S
                 JOIN FOCCO3I.TGRP_CLAS_ITE TCI ON S.GRP_CLAS_ID = TCI.ID
                WHERE S.ITEMPR_ID = X.ITEMPR_ID) CLASSE
       FROM CLI_PERFIL_WK X WHERE X.ID > 0 ORDER BY X.LLC, X.DESC_ITEM`,
    );
    return r.rows ?? [];
  });
}

function classificarNatureza(tp) {
  if (tp == null) return "01.SALDO INICIAL";
  if (tp.startsWith("DD")) return "02.DEMANDAS DD";
  if (tp.startsWith("DC")) return "02.DEMANDAS DC";
  if (tp.startsWith("DP")) return "02.DEMANDAS DP";
  if (tp.startsWith("DIF")) return "02.DEMANDAS DIF";
  if (tp.startsWith("DIP")) return "02.DEMANDAS DIP";
  if (tp.startsWith("DE")) return "02.DE DEMANDAS DE";
  if (tp.startsWith("D")) return "02.DEMANDAS";
  if (tp.startsWith("O") && tp.endsWith("P")) return "04.ORDENS PLANEJADAS";
  return "03.ORDENS LIBERADAS/FIRMES";
}

export async function detalharPerfilItem({ empresaId, plano, tipoItem = "X", itemKey }) {
  return withConnection(async (conn) => {
    const sessao = await stageSessao(conn);
    await conn.execute(
      `begin CLI_PERFIL_PR(:sessao, :empresaId, :plano, :tipoItem, '0', '0', 'MRP', '-1', '', 1, 0, :itemKey); end;`,
      { sessao, empresaId, plano, tipoItem, itemKey },
    );

    const idRow = await conn.execute(`SELECT MAX(ID) X FROM CLI_PERFIL_WK`);
    const id = idRow.rows[0].X;
    if (id == null) return null;

    const cab = await conn.execute(
      `SELECT W.COD_ITEM, W.DESC_ITEM, W.UNID_MED, W.TP_PLAN, W.TEMPO_REP, W.TEMPO_SEG,
              W.AGRUPAMENTO, W.COB_SEG, W.CONSUMO_MEDIO, W.ESTQ_SEG, W.LOTE_MIN, W.LOTE_MULT,
              W.ITEMPR_ID, W.TMASC_ITEM_ID,
              CLI_RET_DESC_MASC_FC(W.TMASC_ITEM_ID) DESC_MASC,
              CLI_RET_DESC_MASC_FC(W.TMASC_ITEM_ID, 1) CONFIG_MASC
       FROM CLI_PERFIL_WK W WHERE W.ID = :id`,
      { id },
    );
    const item = cab.rows[0];
    if (!item) return null;

    const linhas = await conn.execute(
      `SELECT * FROM (
         SELECT 0 SEQ, NULL TIPO, 'SALDO INICIAL' REFERENCIA, NULL DT_INI, NULL DT_FIM,
                SYSDATE - 10000 DT_ORDEM, NULL QTDE, W.ESTOQUE_INICIAL VARIACAO, NULL MENSAGEM
         FROM CLI_PERFIL_WK W WHERE W.ID = :id
         UNION ALL
         SELECT -W.ID, W.TP_PLAN, W.COD_ITEM, W.DT_INI, W.DT_FIM, W.DT_FIM,
                W.ESTQ_SEG, CASE WHEN W.TP_PLAN LIKE 'D%' THEN -1 ELSE 1 END * W.ESTQ_SEG,
                REPLACE(W.DESC_ITEM, '.', NULL)
         FROM CLI_PERFIL_WK W
         WHERE W.ID < 0
           AND EXISTS (SELECT 1 FROM CLI_PERFIL_WK Y WHERE Y.ID = :id
                         AND Y.ITEMPR_ID = W.ITEMPR_ID AND Y.TMASC_ITEM_ID = W.TMASC_ITEM_ID)
       ) ORDER BY DT_ORDEM, SEQ, TIPO`,
      { id },
    );

    let saldo = 0;
    const timeline = (linhas.rows ?? []).map((r) => {
      saldo += Number(r.VARIACAO ?? 0);
      return { ...r, SALDO_PROJETADO: saldo };
    });

    const resumo = new Map();
    for (const r of timeline) {
      const nat = classificarNatureza(r.TIPO);
      const qtde = r.TIPO == null ? r.VARIACAO : r.QTDE;
      resumo.set(nat, (resumo.get(nat) ?? 0) + Number(qtde ?? 0));
    }

    const almoxarifados = await conn.execute(
      `SELECT AX.COD_ALMOX, AX.DESCRICAO,
              MAZ_RET_SLD_ESTQ_FC(:empresaId, IE.ITEM_ID,
                CASE WHEN :tmascId = 0 THEN NULL ELSE :tmascId END, AX.ID) SALDO
       FROM FOCCO3I.TALMOXARIFADOS AX, FOCCO3I.TITENS_EMPR IE
       WHERE AX.EMPR_ID = :empresaId AND AX.ESTOQUE_DISPONIVEL = 1 AND IE.ID = :itemprId
       ORDER BY AX.COD_ALMOX`,
      { empresaId, tmascId: item.TMASC_ITEM_ID ?? 0, itemprId: item.ITEMPR_ID },
    );

    return {
      item: {
        codigo: item.COD_ITEM,
        descricao: `${item.DESC_ITEM ?? ""} ${item.DESC_MASC ?? ""}`.trim(),
        config: item.CONFIG_MASC,
        unidadeMedida: item.UNID_MED,
      },
      parametros: [
        { label: "Tipo Planejamento", valor: item.TP_PLAN },
        { label: "Tempo Reposição", valor: `${item.TEMPO_REP ?? 0} dias` },
        { label: "Tempo Segurança", valor: `${item.TEMPO_SEG ?? 0} dias` },
        { label: "Agrup Demandas", valor: `${item.AGRUPAMENTO ?? 0} dias` },
        { label: "Cobertura Segurança", valor: `${item.COB_SEG ?? 0} dias` },
        { label: "Consumo Médio (mensal)", valor: `${item.CONSUMO_MEDIO ?? 0} ${item.UNID_MED ?? ""}` },
        { label: "Estoque Segurança", valor: `${item.ESTQ_SEG ?? 0} ${item.UNID_MED ?? ""}` },
        { label: "Lote Mínimo", valor: `${item.LOTE_MIN ?? 0} ${item.UNID_MED ?? ""}` },
        { label: "Lote Múltiplo", valor: `${item.LOTE_MULT ?? 0} ${item.UNID_MED ?? ""}` },
      ],
      timeline: timeline.map((r) => ({
        tipo: r.TIPO,
        referencia: r.REFERENCIA,
        dtIni: r.DT_INI,
        dtFim: r.DT_FIM,
        quantidade: r.QTDE,
        saldoProjetado: r.SALDO_PROJETADO,
        mensagem: r.MENSAGEM,
      })),
      resumo: [...resumo.entries()]
        .map(([natureza, quantidade]) => ({ natureza: natureza.slice(3), quantidade }))
        .sort((a, b) => a.natureza.localeCompare(b.natureza)),
      estoquePorAlmoxarifado: (almoxarifados.rows ?? []).filter((r) => Number(r.SALDO) !== 0),
    };
  });
}

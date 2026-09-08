import { query } from "./db.js";
import { withCliItensVw } from "./cliItensVw.js";

/**
 * Tela real do modulo PPCP, com dados de producao ja restaurados localmente.
 * Adaptacao em relacao ao .mkq original, forcada pela ausencia de objetos no
 * banco local:
 *
 *  - PPCP ("Analise de Ordens vs Refugos" / ordens_refugos.mkq): a view
 *    CLI_ITENS_VW existe mas esta INVALID (ORA-01031, privilegios
 *    insuficientes para criar view sobre grants recebidos via role) - fora
 *    do alcance de OTIMIZA consertar sem acesso de DBA. Substituido pelo
 *    mesmo join que a view faria, direto nas tabelas base FOCCO3I, que
 *    OTIMIZA consegue consultar normalmente.
 */

export async function ppcpOrdensComRefugo({ empresaId, dtIni, dtFim }) {
  return query(
    `SELECT ie.EMPR_ID, i.COD_ITEM, i.DESC_TECNICA ITEM_DESC_TECNICA,
            i.CONFIGURADO ITEM_CONFIGURADO, tm.COD_UNID_MED,
            o.NUM_ORDEM, o.DT_INICIAL, o.DT_FINAL,
            o.QTDE, o.QTDE_PENDENTE, o.QTDE_REFUGO
       FROM FOCCO3I.TITENS i
       JOIN FOCCO3I.TITENS_EMPR ie ON i.ID = ie.ITEM_ID
       JOIN FOCCO3I.TITENS_PLANEJAMENTO ipla ON ie.ID = ipla.ITEMPR_ID
       JOIN FOCCO3I.TITENS_ESTOQUE iest ON ie.ID = iest.ITEMPR_ID
       JOIN FOCCO3I.TUNID_MED tm ON iest.UNID_MED_ID = tm.ID
       JOIN FOCCO3I.TORDENS o ON o.ITPL_ID = ipla.ID
      WHERE i.SIT = 1
        AND o.DT_FINAL BETWEEN :dtIni AND :dtFim
        AND o.QTDE_REFUGO > 0
        AND ie.EMPR_ID = :empresaId
      ORDER BY o.DT_FINAL DESC`,
    { empresaId, dtIni, dtFim },
  );
}

/**
 * Relatorios adicionais (modulos CONTABIL, FISCAL, SUPRIMENTOS), portados
 * dos .mkq de arquivo unico (sem [PLI]/[PLF]/[EDT]/drill), identificados por
 * varredura de todo o backup/queries como o subconjunto seguro de portar sem
 * reimplementar o motor completo da DSL .mkq (que tem blocos multi-etapa,
 * chamadas a procedures PL/SQL e edicao inline - fora de escopo por ora).
 *
 * rel_notas_entrada.mkq e rel_nt_ent_serv.mkq (FISCAL) tem conteudo
 * identico no backup e dependem de CLI_INFE_VW, que por sua vez depende de
 * CLI_ITENS_VW - ambas INVALID pelo mesmo motivo de grant (ver nota acima).
 * fiscalNotasEntrada() reimplementa o join das duas views direto nas tabelas
 * base e cobre os dois itens de menu.
 */

export async function contabilRelatorioNf({ tipo, empresaId, dtIni, dtFim, cfop }) {
  if (tipo === "entrada") {
    return query(
      `SELECT a.NUM_NF, a.DT_EMIS, a.DT_ENT, it.COD_ITEM, it.DESC_TECNICA ITEM_DESC,
              e.NAT_OPER, d.COD_TP_NF,
              b.VLR_CONTABIL, b.BASE_CALC_ICMS,
              b.VLR_ICMS + NVL(b.VLR_ICMS_FRETE, 0) VLR_ICMS,
              b.BASE_CALC_PIS, b.VLR_PIS,
              b.VLR_IPI + NVL(b.VLR_IPI_FRETE, 0) VLR_IPI, b.VLR_COFINS,
              inv.COD_GRP_INVENT, inv.DESCRICAO GRP_INVENT_DESC
         FROM TNFS_ENTRADA a
         JOIN TITENS_NFE b ON a.ID = b.NFE_ID
         JOIN TITENS_SUPRIMENTOS ie ON b.ITES_ID = ie.ID
         JOIN TTIPOS_NF_ENT d ON d.ID = b.TTP_NF_ENT_ID
         JOIN TNATUREZAS_OPERACAO e ON e.ID = d.NAOP_ID
         JOIN TITENS_EMPR ite ON ie.ITEMPR_ID = ite.ID
         JOIN TITENS_CONTABIL ic ON ie.ITEMPR_ID = ic.ITEMPR_ID
         JOIN TITENS it ON it.ID = ite.ITEM_ID
         JOIN TGRP_INVENT inv ON ic.GRP_INVENT_ID = inv.ID
        WHERE a.DT_ENT BETWEEN :dtIni AND :dtFim
          AND a.CANCELADA = 0
          AND a.EMPR_ID = :empresaId
          AND d.COD_TP_NF <> '5039'
          AND (:cfop IS NULL OR e.NAT_OPER = :cfop)
        ORDER BY a.DT_ENT, a.NUM_NF`,
      { dtIni, dtFim, empresaId, cfop: cfop || null },
    );
  }

  return query(
    `SELECT ts.NUM_NF, ts.DT_EMIS, t4.COD_ITEM, t4.DESC_TECNICA ITEM_DESC,
            to2.NAT_OPER, tn2.COD_TP_NF,
            tn.VLR_CONTABIL, tn.BASE_ICMS, tn.VLR_ICMS,
            tn.BASE_PIS, tn.VLR_PIS, tn.VLR_COFINS
       FROM FOCCO3I.TNFS_SAIDA ts
       JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
       JOIN FOCCO3I.TITENS_COMERCIAL tc ON tn.ITCM_ID = tc.ID
       JOIN FOCCO3I.TTIPOS_NF tn2 ON tn.TPNF_ID = tn2.ID
       JOIN FOCCO3I.TNATUREZAS_OPERACAO to2 ON tn2.NAOP_ID = to2.ID
       JOIN FOCCO3I.TITENS_EMPR te ON tc.ITEMPR_ID = te.ID
       JOIN FOCCO3I.TITENS t4 ON te.ITEM_ID = t4.ID
      WHERE ts.DT_CANC IS NULL
        AND ts.DT_EMIS BETWEEN :dtIni AND :dtFim
        AND ts.EMPR_ID = :empresaId
        AND (:cfop IS NULL OR to2.NAT_OPER = :cfop)
      ORDER BY ts.DT_EMIS, ts.NUM_NF`,
    { dtIni, dtFim, empresaId, cfop: cfop || null },
  );
}

export async function financeiroNfEntradaSemEstoque({ empresaId, dtIni, dtFim }) {
  return query(
    `SELECT tn.COD_TP_NF, nop.NAT_OPER, nfe.NUM_NF, nfe.DT_ENT,
            fo.COD_FOR, fo.DESCRICAO FORNECEDOR, its.COD_ITEM, ite.DESC_TECNICA ITEM_DESC
       FROM TNFS_ENTRADA nfe, TITENS_NFE it, TITENS_SUPRIMENTOS its, TITENS ite,
            TITENS_EMPR iemp, TFORNECEDORES fo, TTIPOS_NF_ENT tn, TNATUREZAS_OPERACAO nop
      WHERE nfe.ID = it.NFE_ID
        AND fo.ID = nfe.TFOR_ID
        AND it.ITES_ID = its.ID
        AND its.ITEMPR_ID = iemp.ID
        AND iemp.ITEM_ID = ite.ID
        AND tn.ID = it.TTP_NF_ENT_ID
        AND nop.ID = tn.NAOP_ID
        AND tn.ESTOQUE = 'NB'
        AND nop.NAT_OPER IN (1101, 1102, 2101, 2102)
        AND nfe.EMPR_ID = :empresaId
        AND nfe.DT_ENT BETWEEN :dtIni AND :dtFim
      ORDER BY nfe.DT_ENT`,
    { empresaId, dtIni, dtFim },
  );
}

/** Substitui CLI_INFE_VW (join CLI_ITENS_VW), ambas INVALID localmente -
 * mesmo join, direto nas tabelas base. Cobre os dois itens identicos do
 * menu Fiscal (Nota Fiscal de Entrada / NF Entrada Servico). */
export async function fiscalNotasEntrada({ empresaId, dtIni, dtFim }) {
  return query(
    `SELECT te.EMPR_ID, te.DT_ENT, te.NUM_NF, f.COD_FOR, f.DESCRICAO FORNECEDOR,
            tn.NUM_ITE, it.COD_ITEM, it.DESC_TECNICA ITEM_DESC, tn.TMASC_ITEM_ID,
            tn.QTDE, te.DT_EMIS, to2.NAT_OPER, tn.VLR_TOTAL,
            tc2.CTA COD_CTA_CTAB, tc2.DESCRICAO DESC_CTA_CTAB,
            tcc.COD COD_CC, tcc.DESCRICAO DESC_CC
       FROM FOCCO3I.TNFS_ENTRADA te
       JOIN FOCCO3I.TITENS_NFE tn ON tn.NFE_ID = te.ID
       JOIN FOCCO3I.TFORNECEDORES f ON te.TFOR_ID = f.ID
       JOIN FOCCO3I.TITENS_SUPRIMENTOS its ON tn.ITES_ID = its.ID
       JOIN FOCCO3I.TITENS_EMPR ite2 ON its.ITEMPR_ID = ite2.ID
       JOIN FOCCO3I.TITENS it ON ite2.ITEM_ID = it.ID
       JOIN FOCCO3I.TTIPOS_NF_ENT tne ON tn.TTP_NF_ENT_ID = tne.ID
       LEFT JOIN FOCCO3I.TNATUREZAS_OPERACAO to2 ON tne.NAOP_ID = to2.ID
       LEFT JOIN FOCCO3I.TEMP_CC tc ON tn.EMP_CC_ID = tc.ID
       LEFT JOIN FOCCO3I.TCC tcc ON tc.CC_ID = tcc.ID
       LEFT JOIN FOCCO3I.TEMP_CTA_CTAB ecc ON tn.EMP_CTA_ID = ecc.ID
       LEFT JOIN FOCCO3I.TCTA_CTAB tc2 ON ecc.CTA_CTAB_ID = tc2.CTA
      WHERE te.DT_ENT BETWEEN :dtIni AND :dtFim
        AND te.EMPR_ID = :empresaId
      ORDER BY te.DT_ENT, te.NUM_NF, tn.NUM_ITE`,
    { dtIni, dtFim, empresaId },
  );
}

export async function suprimentosContratos({ empresaId, exibirEncerrados }) {
  return query(
    `SELECT c.EMPR_ID, f.COD_FOR || ' - ' || f.DESCRICAO FORNECEDOR, c.COD_CONTRATO,
            DECODE(c.STATUS_PEDIDO, 'AT', 'Atendido', 'Pendente') ST_PEDIDO,
            DECODE(c.STATUS_NOTA_FISCAL, 'RP', 'Recebido Parcial', 'P', 'Pendente', c.STATUS_NOTA_FISCAL) ST_NF,
            c.DT_ABERTURA, c.DT_VALIDADE, c.DT_ENCERRAMENTO,
            (SELECT SUM(ci.QTDE * ci.PRECO_UNITARIO) FROM TCONTRATOS_ITEM ci WHERE ci.TCTR_ID = c.ID) VLR_TOTAL,
            (SELECT SUM(ci.QTDE_SALDO_RECEB * ci.PRECO_UNITARIO) FROM TCONTRATOS_ITEM ci WHERE ci.TCTR_ID = c.ID) VLR_RECEBER
       FROM TCONTRATOS c
       JOIN TFORNECEDORES f ON c.FORN_ID = f.ID
      WHERE c.EMPR_ID = :empresaId
        AND (
          c.DT_ENCERRAMENTO IS NULL
          OR c.DT_ENCERRAMENTO > SYSDATE
          OR (:exibirEncerrados = 1 AND c.DT_ENCERRAMENTO <= SYSDATE)
        )
      ORDER BY c.EMPR_ID, c.COD_CONTRATO`,
    { empresaId, exibirEncerrados: exibirEncerrados ? 1 : 0 },
  );
}

/**
 * Demais telas do PPCP, viabilizadas pelo truque de CTE de cliItensVw.js.
 *
 * Ficaram de fora desta leva (documentado para o usuario, nao e bug):
 *  - "Parametros de Planejamento (alteracao em massa)", "Parametros de
 *    Roteiro (alteracao em massa)", "Ajuste de estoque (copia planilha)":
 *    sao fluxos de ESCRITA em massa (bulk-edit/staging de dados), nao telas
 *    de consulta - fora de escopo para uma replica de leitura.
 *
 * "Perfil do Item" e "Analise Planejamento" estavam bloqueadas por views/
 * procedures INVALID (grant do FOCCO3I via role, nao direto) - um restore do
 * banco corrigiu os grants e validou tudo; agora sao implementadas
 * normalmente (ver perfilItem.js e ppcpAnalisePlanejamentoPrincipal abaixo).
 *
 * "Ordens com demandas diferentes da estrutura" continua bloqueada, mas por
 * outro motivo: FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM (o objeto que estava
 * INVALID antes) ficou VALID com o restore, porem ela mesma chama, em
 * cadeia, FOCCO3I.FOCCO3I_UTIL (package body), que continua INVALID -
 * mesmo pacote quebrado que ja derruba 2 dos 9 ladrilhos do Cockpit. E
 * codigo do proprio FOCCO3I, fora do alcance do OTIMIZA para corrigir. A
 * funcao abaixo esta implementada e correta; falha em runtime com
 * ORA-04063/ORA-06508 ate o FOCCO3I_UTIL ser corrigido por quem for dono
 * daquele schema.
 */

/**
 * "Visao do Cadastro de Itens": o menu original (ppcp.myo, item A.1) aponta
 * para queries/cli/ppcp/itens_analise.mkq, que nao existe em lugar nenhum do
 * export (nem em backup/, nem em queries/) - referencia morta no .myo.
 * Substituida por dados_planejamento_v2.mkq ("Listagem de Itens"), a unica
 * tela do modulo com escopo equivalente (cadastro + config de mascara via
 * CLI_CONF_ITENS_VW / CLI_ITENS_VW); a parte de edicao em massa (INI [PLE]/
 * [PLF]/[OPC] EDIT.*) fica de fora, mesmo motivo das demais telas de escrita.
 */
export async function ppcpVisaoCadastroItens({ empresaId }) {
  return query(
    `SELECT ID, EMPR_ID, COD_ITEM, DESC_TECNICA, TMASC_ITEM_ID, COD_UNID_MED, TP_ITEM, CONF,
            LLC, CONS_MEDIO, TEMPO_REP, TEMPO_SEG, COB_SEG, ESTQ_SEG, LOTE_MIN, LOTE_MAX,
            LOTE_MULT, AGRUPAMENTO, PLANEJADOR
       FROM (
         SELECT -TMASC_ITEM_ID ID, EMPR_ID, COD_ITEM, DESC_TECNICA, TMASC_ITEM_ID,
                IC.COD_UNID_MED, IC.TP_ITEM, 1 CONF, IC.LLC,
                IC.CONS_MEDIO, IC.TEMPO_REP, IC.TEMPO_SEG, IC.COB_SEG, IC.ESTQ_SEG,
                IC.LOTE_MIN, IC.LOTE_MAX, IC.LOTE_MULT, 0 AGRUPAMENTO,
                COD_FUNC || ' ' || NOME_FUNC PLANEJADOR
           FROM CLI_CONF_ITENS_VW IC
          WHERE ITEM_SIT = 1 AND EMPR_ID = :empresaId
         UNION ALL
         SELECT ITEMPR_ID, EMPR_ID, COD_ITEM, ITEM_DESC_TECNICA, NULL,
                COD_UNID_MED, ITEG_TP_ITEM, ITEM_CONFIGURADO, LLC,
                ITPL_CONS_MEDIO, ITPL_TEMPO_REP, ITPL_TEMPO_SEG, ITPL_COB_SEG, ITPL_ESTQ_SEG,
                LOTE_MIN, LOTE_MAX, LOTE_MULT, AGRUPAMENTO,
                ITPL_COD_FUNC || ' ' || ITPL_NOME_FUNC
           FROM CLI_ITENS_VW
          WHERE ITEM_SIT = 1 AND EMPR_ID = :empresaId
       )
      ORDER BY COD_ITEM, TMASC_ITEM_ID`,
    { empresaId },
  );
}

/** ordens_demandas_diferentes_est.mkq - bloco unico, leitura direta. */
export async function ppcpOrdensDemandasDiferentesEstrutura({ empresaId, dtIni, dtFim }) {
  return query(
    `SELECT * FROM (
       SELECT EMPR_ID, NUM_ORDEM, COD_ITEM_ORD, ITEM_DESC_TECNICA_ORD, QTDE, QTDE_ENTREGUE,
              QTDE_REFUGO, COD_ITEM_DEM, ITEM_DESC_TECNICA_DEM, COD_UNID_MED,
              QTDE_REQUIS, QTDE_EST, QTDE_EST_TOT, QTDE_EST_TOT - QTDE_REQUIS DIFERENCA
         FROM (
           SELECT o.EMPR_ID, o.NUM_ORDEM,
                  civo.COD_ITEM COD_ITEM_ORD, civo.ITEM_DESC_TECNICA ITEM_DESC_TECNICA_ORD,
                  civd.COD_ITEM COD_ITEM_DEM, civd.ITEM_DESC_TECNICA ITEM_DESC_TECNICA_DEM,
                  o.QTDE, o.QTDE_ENTREGUE,
                  DECODE(d.TIPO_DEMANDA, 'DV', -1, 1) * d.QTDE_REQUIS QTDE_REQUIS,
                  est.QTDE * o.QTDE_ENTREGUE QTDE_EST_TOT,
                  est.QTDE QTDE_EST,
                  o.QTDE_REFUGO, civd.COD_UNID_MED
             FROM FOCCO3I.TORDENS o
             JOIN FOCCO3I.TDEMANDAS d ON o.ID = d.ORDEM_ID
             JOIN CLI_ITENS_VW civd ON civd.ITPL_ID = d.ITPL_ID
             JOIN CLI_ITENS_VW civo ON civo.ITPL_ID = o.ITPL_ID
             FULL OUTER JOIN TABLE(CAST(
                    FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM(civo.ITEMPR_ID, o.TMASC_ITEM_ID, SYSDATE, 1, NULL)
                    AS FOCCO3I.TP_DB_TAB_FILHOS
                  )) est ON est.ITEMPR_ID = civd.ITEMPR_ID AND NVL(est.TMASC_ITEM_ID, 0) = NVL(d.TMASC_ITEM_ID, 0)
            WHERE o.DT_FINAL BETWEEN :dtIni AND :dtFim
              AND o.QTDE_ENTREGUE > 0
              AND o.EMPR_ID = :empresaId
              AND o.FINAL = 1
         )
     )
    WHERE ROUND(QTDE_REQUIS, 2) != ROUND(QTDE_EST_TOT, 2)
    ORDER BY EMPR_ID, NUM_ORDEM, COD_ITEM_ORD`,
    { empresaId, dtIni, dtFim },
  );
}

/**
 * analise_planejamento.mkq - bloco Principal. Os almoxarifados de
 * "disponivel p/ venda" e "assistencia tecnica" sao fixos por empresa no
 * original (join hardcoded 1/3/5) - mantido identico.
 */
export async function ppcpAnalisePlanejamentoPrincipal({ empresaId }) {
  return query(
    `SELECT EMPR_ID, ITEMPR_ID, TMASC_ITEM_ID, COD_ITEM, ITEM_DESC_TECNICA, MASCARA,
            NVL(EST_VENDA, 0) + NVL(ORD, 0) - NVL(PDV_LIB, 0) ESTQ_PROJ_INI,
            CASE WHEN NVL(PV, 0) > NVL(PDV_LIB, 0)
                 THEN NVL(PV, 0) - NVL(ORD_ENT, 0) - (NVL(EST_VENDA, 0) + NVL(ORD, 0) - NVL(PDV_LIB, 0))
                 ELSE (NVL(EST_VENDA, 0) + NVL(ORD, 0) - NVL(PDV_LIB, 0)) * -1 END SUG_PROD,
            ITEG_TP_ITEM, COD_UNID_MED,
            PV, ORD_ENT, PDV_LIB, DEM,
            DECODE(EST_VENDA, 0, NULL, EST_VENDA) EST_VENDA,
            DECODE(EST_AT, 0, NULL, EST_AT) EST_AT,
            ORD, DECODE(PDC, 0, NULL, PDC) PDC,
            (GREATEST(NVL(PV, 0), NVL(PDV_LIB, 0)) + NVL(DEM, 0)) - (NVL(EST_VENDA, 0) + NVL(ORD, 0) + NVL(PDC, 0)) PRODUZIR,
            NFS_MES, NFS_MED3M, PDV_BLQ
       FROM (
         SELECT x.EMPR_ID, civ.COD_ITEM, civ.ITEM_DESC_TECNICA, x.TMASC_ITEM_ID,
                (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = x.TMASC_ITEM_ID) MASCARA,
                civ.ITEG_TP_ITEM, civ.COD_UNID_MED, x.ITEMPR_ID,
                SUM(CASE WHEN tipo = 'PV' THEN qtde END) PV,
                SUM(CASE WHEN tipo = 'PDV_LIB' THEN qtde END) PDV_LIB,
                SUM(CASE WHEN tipo = 'DEM' THEN qtde END) DEM,
                OTIMIZA.MAZ_RET_SLD_ESTQ_FC(x.EMPR_ID, civ.ITEM_ID, x.TMASC_ITEM_ID, ax_disp_venda.ax) EST_VENDA,
                OTIMIZA.MAZ_RET_SLD_ESTQ_FC(x.EMPR_ID, civ.ITEM_ID, x.TMASC_ITEM_ID, ax_at.ax) EST_AT,
                SUM(CASE WHEN tipo = 'ORD' THEN qtde END) ORD,
                SUM(CASE WHEN tipo = 'ORD_ENT' THEN qtde END) ORD_ENT,
                SUM(CASE WHEN tipo = 'PDC' THEN qtde END) PDC,
                SUM(CASE WHEN tipo = 'NFS_MED3M' THEN qtde END) NFS_MED3M,
                SUM(CASE WHEN tipo = 'PDV_BLQ' THEN qtde END) PDV_BLQ,
                SUM(CASE WHEN tipo = 'NFS_MES' THEN qtde END) NFS_MES
           FROM MAZ_PLANEJAMENTO_PRODUCAO_VW x
           JOIN CLI_ITENS_VW civ ON x.ITEMPR_ID = civ.ITEMPR_ID
           JOIN (SELECT '513,3119,3120,3628' ax, 1 empr_id FROM DUAL UNION ALL
                 SELECT '631' ax, 3 empr_id FROM DUAL UNION ALL
                 SELECT '769' ax, 5 empr_id FROM DUAL) ax_disp_venda ON x.EMPR_ID = ax_disp_venda.empr_id
           JOIN (SELECT '657,1689' ax, 1 empr_id FROM DUAL UNION ALL
                 SELECT '632,1690' ax, 3 empr_id FROM DUAL UNION ALL
                 SELECT '1809' ax, 5 empr_id FROM DUAL) ax_at ON x.EMPR_ID = ax_at.empr_id
          WHERE x.EMPR_ID = :empresaId
          GROUP BY x.EMPR_ID, civ.ITEM_ID, x.TMASC_ITEM_ID, civ.COD_ITEM, civ.ITEM_DESC_TECNICA,
                   civ.ITEG_TP_ITEM, civ.COD_UNID_MED, x.ITEMPR_ID, ax_disp_venda.ax, ax_at.ax
       )
      ORDER BY COD_ITEM`,
    { empresaId },
  );
}

const ANALISE_PLANEJAMENTO_TIPOS = new Set([
  "PV", "PDV_LIB", "PDV_BLQ", "DEM", "ORD", "ORD_ENT", "PDC", "NFS_MED3M", "NFS_MES",
]);

export async function ppcpAnalisePlanejamentoDrill({ itemprId, tmascItemId, tipo }) {
  if (!ANALISE_PLANEJAMENTO_TIPOS.has(tipo)) throw new Error("tipo_invalido");
  return query(
    `SELECT civ.EMPR_ID, civ.COD_ITEM, civ.ITEM_DESC_TECNICA, x.TMASC_ITEM_ID,
            x.DETALHE1, x.DETALHE2, x.QTDE
       FROM MAZ_PLANEJAMENTO_PRODUCAO_VW x
       JOIN CLI_ITENS_VW civ ON x.ITEMPR_ID = civ.ITEMPR_ID
      WHERE x.TIPO = :tipo
        AND x.ITEMPR_ID = :itemprId
        AND NVL(x.TMASC_ITEM_ID, 0) = NVL(:tmascItemId, 0)`,
    { itemprId, tmascItemId: tmascItemId || null, tipo },
  );
}

export async function ppcpDadosPlanejamento({ empresaId, somenteAtivos = true }) {
  return query(
    `SELECT ID, EMPR_ID, COD_ITEM, DESC_TECNICA, COD_UNID_MED, TIPO, CONF, SIT,
            COD_GRP_ITE, DESCRICAO, LLC, TEMPO_REP, COB_SEG, CONS_MEDIO,
            ESTQ_SEG, LOTE_MIN, LOTE_MAX, LOTE_MULT, AGRUPAMENTO
       FROM (
         SELECT P.ID, IE.EMPR_ID, I.COD_ITEM, IE.ID ITEMPR_ID, I.DESC_TECNICA, UM.COD_UNID_MED,
                DECODE(eng.TP_ITEM, 'C', 'Comprado', 'F', 'Fabricado', 'T', 'Terceirizado') TIPO,
                DECODE(i.CONFIGURADO, 1, 'Sim', 'Não') CONF,
                CASE WHEN i.sit + ie.sit < 2 THEN 'Inativo' ELSE 'Ativo' END SIT,
                G.COD_GRP_ITE, G.DESCRICAO, P.LLC, P.TEMPO_REP, P.COB_SEG, P.CONS_MEDIO,
                P.ESTQ_SEG, P.LOTE_MIN, P.LOTE_MAX, P.LOTE_MULT, P.AGRUPAMENTO
           FROM FOCCO3I.titens i, FOCCO3I.titens_empr ie, FOCCO3I.titens_planejamento p,
                FOCCO3I.titens_engenharia eng, FOCCO3I.tgrp_clas_ite g, FOCCO3I.tunid_med um,
                FOCCO3I.titens_estoque est
          WHERE i.id = ie.item_id
            AND p.itempr_id = ie.id
            AND eng.ITEMPR_ID = ie.id
            AND g.id = p.GRP_CLAS_ID
            AND est.ITEMPR_ID = ie.id
            AND um.id = est.UNID_MED_ID
            AND i.CONFIGURADO = 0
            AND ie.empr_id = :empresaId
            AND (i.sit = :sit OR :sit = 0)
       ) x
      ORDER BY COD_ITEM`,
    { empresaId, sit: somenteAtivos ? 1 : 0 },
  );
}

export async function ppcpOrdensAnaliseEntrega({ empresaId, tipoAnalise, dataIni, dataFim }) {
  if (tipoAnalise === "atrasadas") {
    return query(
      withCliItensVw(`
        SELECT o.ID, o.EMPR_ID, NUM_ORDEM, O.DT_INICIAL, O.DT_FINAL, O.QTDE, O.QTDE_PENDENTE,
               z.itpl_cod_func, z.llc, Z.itpl_tempo_rep, z.cod_item, z.item_desc_tecnica
          FROM focco3i.tordens o
          JOIN cli_itens_vw z ON (o.itpl_id = z.itpl_id)
         WHERE o.empr_id = :empresaId
           AND o.final = 0
           AND o.QTDE_PENDENTE > 0
           AND o.DT_FINAL <= TRUNC(SYSDATE)
         ORDER BY o.dt_final`),
      { empresaId },
    );
  }

  return query(
    withCliItensVw(`
      SELECT O.ID, o.EMPR_ID, NUM_ORDEM, O.DT_INICIAL, O.DT_FINAL, O.DT_LIBERACAO,
             O.QTDE, O.QTDE_PENDENTE, z.itpl_cod_func, Z.itpl_tempo_rep,
             z.cod_item, o.tmasc_item_id, z.item_desc_tecnica,
             me.QTDE * DECODE(ENT_SAI, 'S', -1, 1) ENTREGA_QTDE
        FROM tmov_estq me
        JOIN TORDENS o ON (me.ORDEM_ID = o.id)
        JOIN cli_itens_vw z ON (o.itpl_id = z.itpl_id)
       WHERE me.DT BETWEEN :dataIni AND :dataFim
         AND o.empr_id = :empresaId
         AND me.TMVES_ID IN (SELECT ID FROM TTP_MOV_ESTQ WHERE SIGLA IN ('EPP', 'PPE'))
       ORDER BY o.DT_FINAL`),
    { empresaId, dataIni, dataFim },
  );
}

/** "Analise de ordens de fabricacao" (ordens_analise_planejador.mkq, bloco
 * Principal apenas - os 6 blocos de drill/impressao do original nao estao
 * implementados). Filtros avancados do original (planejador, materia-prima,
 * texto livre de ordens) ficaram de fora desta primeira versao; mostra
 * todas as ordens em aberto da empresa com entrega ate a data informada. */
export async function ppcpOrdensAnalisePlanejador({ empresaId, dataFim }) {
  return query(
    withCliItensVw(`
      SELECT O.ID, O.EMPR_ID, NUM_ORDEM, O.DT_INICIAL, O.DT_FINAL, O.DT_LIBERACAO,
             DECODE(O.IMPRESSA, 1, 'S', 0, 'N') IMPRESSA, O.QTDE, O.QTDE_PENDENTE,
             z.itpl_cod_func, z.llc, Z.itpl_tempo_rep, z.cod_item, o.tmasc_item_id, z.item_desc_tecnica
        FROM focco3i.tordens o
        JOIN cli_itens_vw z ON (o.itpl_id = z.itpl_id)
       WHERE o.empr_id = :empresaId
         AND o.final = 0
         AND o.dt_final <= :dataFim
       ORDER BY o.dt_inicial`),
    { empresaId, dataFim },
  );
}

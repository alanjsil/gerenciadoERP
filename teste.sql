CLI_ITENS_VW (
  EMPR_ID,
  ITEM_ID,
  COD_ITEM,
  ITEM_DESC_TECNICA,
  ITEM_DT_CAD,
  ITEM_SIT,
  ITEM_PROTOTIPO,
  ITEM_CONFIGURADO,
  ITEMPR_ID,
  ITESTQ_ID,
  ITES_ID,
  ITPL_ID,
  ITPL_FUNC_ID,
  ITPL_COD_FUNC,
  ITPL_NOME_FUNC,
  ITCM_ID,
  ITEG_ID,
  ITCT_ID,
  ITCN_ID,
  ITEG_DESENHO,
  ITEG_TP_ITEM,
  ITEG_TP_ESTRUTURA,
  ITEG_REFERENCIA,
  IPLA_CLAS_COD_GRP,
  IPLA_CLAS_DESCRICAO,
  ALMOX_ID,
  COD_ALMOX,
  ALMOX_DESCRICAO,
  COD_UNID_MED,
  ICON_GRP_INVENT_ID,
  ICON_COD_GRP_INVENT,
  ICON_DESCRICAO_GRP_INVENT,
  LLC,
  IPLA_TANQUE_ID,
  UEP,
  ITPL_TP_PLANEJAM,
  ITPL_ESTQ_SEG,
  ITPL_CONS_MEDIO,
  ITPL_TEMPO_REP,
  ITPL_TEMPO_SEG,
  ITPL_COB_SEG,
  FANTASMA,
  LOTE_MULT,
  LOTE_MAX,
  LOTE_MIN,
  AGRUPA_DEM,
  ECOMMERCE,
  ITCM_SIT,
  ISUP_GRP_CLAS_ID,
  TIPO_PRODUTO,
  PERIODO_FIRME,
  TP_MRP,
  AGRUPAMENTO,
  VLR_CST_MO_TERC,
  VLR_CST_MAT_DIR,
  VLR_CST_MO_DIR,
  VLR_CST_GGF,
  ICOM_COD_GRP_ITE,
  ICOM_CLAS_DESCRICAO,
  IENG_COD_GRP_ITE,
  IENG_CLAS_DESCRICAO,
  ISUP_SIT,
  IENG_SIT,
  REQUIS_CONSUMOS,
  PESO_LIQ,
  PESO_BRT,
  ITEMPR_ID_SIT,
  CAMINHO_DESENHO,
  ATU_ESTQ,
  UNID_MED_ID,
  NBM,
  ALIQ_IPI,
  AC_QTDE_FRAC
) AS (
  SELECT
    ie.EMPR_ID,
    i.ID,
    i.COD_ITEM,
    i.DESC_TECNICA,
    i.DT_CAD,
    i.SIT,
    i.PROTOTIPO,
    i.CONFIGURADO,
    ie.ID,
    iest.ID,
    isup.ID,
    ipla.ID,
    (
      select
        func_id
      from
        FOCCO3I.titens_plan_func
      where
        id = (
          select
            min(id)
          from
            FOCCO3I.titens_plan_func f
          where
            f.itpl_id = ipla.id
            and f.ranking = 1
        )
    ),
    (
      select
        cod_func
      from
        FOCCO3I.tfuncionarios
      where
        id = (
          select
            func_id
          from
            FOCCO3I.titens_plan_func
          where
            id = (
              select
                min(id)
              from
                FOCCO3I.titens_plan_func f
              where
                f.itpl_id = ipla.id
                and f.ranking = 1
            )
        )
    ),
    (
      select
        ff.nome
      from
        FOCCO3I.tfuncionarios ff
      where
        id = (
          select
            func_id
          from
            FOCCO3I.titens_plan_func
          where
            id = (
              select
                min(id)
              from
                FOCCO3I.titens_plan_func f
              where
                f.itpl_id = ipla.id
                and f.ranking = 1
            )
        )
    ),
    icom.ID,
    ieng.ID,
    icus.ID,
    icon.ID,
    ieng.COD_DESENHO,
    ieng.TP_ITEM,
    ieng.TP_ESTRUTURA,
    ieng.REFERENCIA,
    tci.COD_GRP_ITE,
    tci.DESCRICAO,
    iest.ALMOX_ID,
    (
      SELECT
        ax.COD_ALMOX
      FROM
        FOCCO3I.TALMOXARIFADOS ax
      WHERE
        ax.id = iest.ALMOX_ID
    ),
    (
      SELECT
        ax.DESCRICAO
      FROM
        FOCCO3I.TALMOXARIFADOS ax
      WHERE
        ax.id = iest.ALMOX_ID
    ),
    tm.COD_UNID_MED,
    icon.GRP_INVENT_ID,
    ti2.COD_GRP_INVENT,
    ti2.DESCRICAO,
    ipla.LLC,
    ipla.TANQUE_ID,
    IPLA.UEP,
    ipla.TP_PLANEJAM,
    ipla.ESTQ_SEG,
    ipla.CONS_MEDIO,
    ipla.TEMPO_REP,
    ipla.TEMPO_SEG,
    ipla.COB_SEG,
    ipla.fantasma,
    ipla.lote_mult,
    ipla.lote_max,
    ipla.lote_min,
    ipla.agrupa_dem,
    icom.ecommerce,
    icom.sit,
    isup.grp_clas_id,
    ieng.tipo_produto,
    (
      select
        periodo_firme
      from
        FOCCO3I.ttanques
      where
        id = ipla.TANQUE_ID
    ),
    ipla.tp_mrp,
    ipla.agrupamento,
    icus.VLR_CST_MO_TERC,
    icus.VLR_CST_MAT_DIR,
    icus.VLR_CST_MO_DIR,
    icus.VLR_CST_GGF,
    (
      select
        COD_GRP_ITE
      from
        FOCCO3I.TGRP_CLAS_ITE g
      where
        g.id = icom.GRP_CLAS_ID
    ),
    (
      select
        DESCRICAO
      from
        FOCCO3I.TGRP_CLAS_ITE g
      where
        g.id = icom.GRP_CLAS_ID
    ),
    (
      select
        COD_GRP_ITE
      from
        FOCCO3I.TGRP_CLAS_ITE g
      where
        g.id = ieng.GRP_CLAS_ID
    ),
    (
      select
        DESCRICAO
      from
        FOCCO3I.TGRP_CLAS_ITE g
      where
        g.id = ieng.GRP_CLAS_ID
    ),
    isup.SIT,
    ieng.SIT,
    IPLA.REQUIS_CONSUMOS,
    ieng.PESO_LIQ,
    ieng.PESO_BRT,
    ie.SIT,
    (
      select
        max(d.caminho)
      from
        FOCCO3I.TDESENHOS_ITEG d
      where
        d.iteg_id = ieng.id
    ),
    IEST.ATU_ESTQ,
    iest.UNID_MED_ID,
    (
      select
        tf.NBM
      from
        FOCCO3I.TCLAS_FISC tf
      where
        id = icon.CLAS_FISC_ID
    ),
    (
      select
        tf.ALIQ_IPI
      from
        FOCCO3I.TCLAS_FISC tf
      where
        id = icon.CLAS_FISC_ID
    ),
    iest.AC_QTDE_FRAC
  FROM
    FOCCO3I.TITENS i
    JOIN FOCCO3I.TITENS_EMPR ie ON (i.ID = ie.ITEM_ID)
    JOIN FOCCO3I.TITENS_ESTOQUE iest ON (ie.ID = iest.ITEMPR_ID)
    JOIN FOCCO3I.TITENS_SUPRIMENTOS isup ON (ie.ID = isup.ITEMPR_ID)
    JOIN FOCCO3I.TITENS_ENGENHARIA ieng ON (ie.ID = ieng.ITEMPR_ID)
    JOIN FOCCO3I.TITENS_COMERCIAL icom ON (ie.ID = icom.ITEMPR_ID)
    JOIN FOCCO3I.TITENS_PLANEJAMENTO ipla ON (ie.ID = ipla.ITEMPR_ID)
    JOIN FOCCO3I.TUNID_MED tm ON (iest.UNID_MED_ID = tm.id)
    JOIN FOCCO3I.TITENS_CONTABIL icon ON (ie.ID = icon.ITEMPR_ID)
    JOIN FOCCO3I.TGRP_INVENT ti2 ON (icon.GRP_INVENT_ID = ti2.ID)
    JOIN FOCCO3I.TITENS_CUSTOS icus ON (ie.ID = icus.ITEMPR_ID)
    JOIN FOCCO3I.TGRP_CLAS_ITE tci ON (ipla.GRP_CLAS_ID = tci.ID)
  WHERE
    ie.EMPR_ID in (1, 3, 5)
)

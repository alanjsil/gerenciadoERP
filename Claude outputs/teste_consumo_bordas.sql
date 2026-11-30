-- Teste de BORDAS do consumo de componente (HOMOLOGACAO) - SEMPRE ensaio, nunca grava.
-- Cole tudo e execute como bloco unico (sem SET e sem "/").
-- O resultado volta como ORA-20999 com uma linha por caso (esperado).
-- Cada caso roda dentro de um SAVEPOINT e e desfeito; no fim ha ROLLBACK geral.
DECLARE
  c_empr_id       CONSTANT NUMBER        := 1;
  c_tmves_consumo CONSTANT NUMBER        := 110;
  c_origem        CONSTANT VARCHAR2(30)  := 'MAZI_CONSUMO';
  v_log VARCHAR2(4000);

  PROCEDURE p(p_msg IN VARCHAR2) IS
  BEGIN
    v_log := v_log || CHR(10) || p_msg;
  END p;

  -- mesma logica do script validado; devolve um resumo curto
  FUNCTION consumir(p_demanda_id IN NUMBER, p_qtde IN NUMBER) RETURN VARCHAR2 IS
    v_dem    FOCCO3I.TDEMANDAS%ROWTYPE;
    v_ordem  FOCCO3I.TORDENS%ROWTYPE;
    v_itestq NUMBER;
    v_mov    FOCCO3I.TMOV_ESTQ%ROWTYPE;
    v_lcto   NUMBER;
    v_res    VARCHAR2(300);
  BEGIN
    FOCCO3I.DB_MAN_DEMANDAS.DO_LOCK(p_demanda_id);
    FOCCO3I.DB_MAN_DEMANDAS.LOAD(p_demanda_id, v_dem);
    SELECT * INTO v_ordem FROM FOCCO3I.TORDENS WHERE ID = v_dem.ORDEM_ID;

    IF v_ordem.EMPR_ID <> c_empr_id THEN
      RAISE_APPLICATION_ERROR(-20001, 'Ordem de outra empresa');
    END IF;
    IF v_ordem.FINAL = 1 THEN
      RAISE_APPLICATION_ERROR(-20002, 'OF ' || v_ordem.NUM_ORDEM || ' ja encerrada');
    END IF;
    IF v_dem.TIPO_DEMANDA <> 'DD' OR NVL(v_dem.FINAL, 0) = 1 THEN
      RAISE_APPLICATION_ERROR(-20003, 'Demanda nao e DD aberta (FINAL=' || v_dem.FINAL || ')');
    END IF;
    IF p_qtde <= 0 OR p_qtde > NVL(v_dem.QTDE_PENDENTE, 0) THEN
      RAISE_APPLICATION_ERROR(-20004, 'Qtde ' || p_qtde || ' invalida; pendente = ' || v_dem.QTDE_PENDENTE);
    END IF;

    SELECT e.ID INTO v_itestq
      FROM FOCCO3I.TITENS_ESTOQUE e
      JOIN FOCCO3I.TITENS_PLANEJAMENTO pl ON pl.ITEMPR_ID = e.ITEMPR_ID
     WHERE pl.ID = v_dem.ITPL_ID;

    v_lcto := FOCCO3I.SEQ_LCTO_MOV_ESTQ.NEXTVAL;

    v_mov.ID             := FOCCO3I.SEQ_ID_TMOV_ESTQ.NEXTVAL;
    v_mov.DT_SIST        := TRUNC(SYSDATE);
    v_mov.EMPR_ID        := v_ordem.EMPR_ID;
    v_mov.ITESTQ_ID      := v_itestq;
    v_mov.TMASC_ITEM_ID  := v_dem.TMASC_ITEM_ID;
    v_mov.DT             := TRUNC(SYSDATE);
    v_mov.TMVES_ID       := c_tmves_consumo;
    v_mov.ENT_SAI        := 'S';
    v_mov.QTDE           := p_qtde;
    v_mov.ALMOX_ID_ORIG  := v_dem.ALMOX_ID;
    v_mov.DEMANDA_ID     := v_dem.ID;
    v_mov.ORDEM_ID       := v_ordem.ID;
    v_mov.NRO_DOC        := TO_CHAR(v_ordem.NUM_ORDEM);
    v_mov.LCTO           := v_lcto;
    v_mov.USUARIO        := c_origem || '#I#' || SYS_CONTEXT('USERENV', 'OS_USER');

    FOCCO3I.DB_EST_MOV_ESTQ.DO_INSERT(v_mov);

    v_dem.QTDE_REQUIS    := NVL(v_dem.QTDE_REQUIS, 0) + p_qtde;
    v_dem.DT_REQUISICAO  := TRUNC(SYSDATE);
    v_dem.LCTO           := v_lcto;
    v_dem.FINAL          := CASE WHEN v_dem.QTDE_REQUIS >= v_dem.QTDE THEN 1 ELSE 0 END;
    FOCCO3I.DB_MAN_DEMANDAS.DO_UPDATE(v_dem.ID, v_dem, FALSE);

    FOR r IN (SELECT QTDE_REQUIS, QTDE_PENDENTE, FINAL FROM FOCCO3I.TDEMANDAS WHERE ID = p_demanda_id) LOOP
      v_res := 'OF ' || v_ordem.NUM_ORDEM || ' masc=' || NVL(TO_CHAR(v_dem.TMASC_ITEM_ID), '-')
            || ' requis=' || r.QTDE_REQUIS || ' pend=' || r.QTDE_PENDENTE || ' final=' || r.FINAL;
    END LOOP;
    FOR r IN (SELECT SALDO_QTDE FROM FOCCO3I.TCUSTO_ESTQ WHERE MOV_ESTQ_ID = v_mov.ID) LOOP
      v_res := v_res || ' custo_saldo=' || r.SALDO_QTDE;
    END LOOP;
    RETURN v_res;
  END consumir;

  PROCEDURE caso(p_nome IN VARCHAR2, p_dem IN NUMBER, p_qtde IN NUMBER) IS
    v_r VARCHAR2(400);
  BEGIN
    SAVEPOINT sp_caso;
    v_r := consumir(p_dem, p_qtde);
    p(p_nome || ': OK -> ' || v_r);
    ROLLBACK TO sp_caso;
  EXCEPTION
    WHEN OTHERS THEN
      p(p_nome || ': ERRO -> ' || SUBSTR(REPLACE(SQLERRM, CHR(10), ' '), 1, 330));
      ROLLBACK TO sp_caso;
  END caso;

BEGIN
  caso('A item configurado c/ saldo 12 (dem 4519649, qtde 5)', 4519649, 5);
  caso('B item configurado saldo 0   (dem 4511794, qtde 10)', 4511794, 10);
  caso('C acima da pendente          (dem 4512660, qtde 6)',  4512660, 6);
  caso('D demanda ja finalizada      (dem 4507958, qtde 1)',  4507958, 1);
  caso('E restante da 27675115       (dem 4512660, qtde 5)',  4512660, 5);

  ROLLBACK;
  RAISE_APPLICATION_ERROR(-20999, 'BORDAS (nada gravado):' || SUBSTR(v_log, 1, 1800));
END;

-- Teste de equivalencia: consumo de componente da OF (HOMOLOGACAO)
-- Cole TUDO abaixo e execute como um unico bloco (sem SET e sem "/").
-- c_commit := FALSE  -> ensaio: faz ROLLBACK e devolve o log numa mensagem de erro ORA-20999 (esperado).
-- c_commit := TRUE   -> grava de verdade (so na homol).
DECLARE
  c_commit        CONSTANT BOOLEAN       := FALSE;
  c_empr_id       CONSTANT NUMBER        := 1;
  c_tmves_consumo CONSTANT NUMBER        := 110;
  c_origem        CONSTANT VARCHAR2(30)  := 'MAZI_CONSUMO';
  v_log  VARCHAR2(4000);
  v_erro VARCHAR2(2000);

  PROCEDURE p(p_msg IN VARCHAR2) IS
  BEGIN
    v_log := v_log || CHR(10) || p_msg;
  END p;

  PROCEDURE consumir(p_demanda_id IN NUMBER, p_qtde IN NUMBER) IS
    v_dem    FOCCO3I.TDEMANDAS%ROWTYPE;
    v_ordem  FOCCO3I.TORDENS%ROWTYPE;
    v_itestq NUMBER;
    v_mov    FOCCO3I.TMOV_ESTQ%ROWTYPE;
    v_lcto   NUMBER;
  BEGIN
    p('--- demanda ' || p_demanda_id || ', qtde ' || p_qtde);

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
      RAISE_APPLICATION_ERROR(-20003, 'Demanda nao e DD aberta');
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
    p('  TMOV_ESTQ id=' || v_mov.ID || ' lcto=' || v_lcto);

    v_dem.QTDE_REQUIS    := NVL(v_dem.QTDE_REQUIS, 0) + p_qtde;
    v_dem.DT_REQUISICAO  := TRUNC(SYSDATE);
    v_dem.LCTO           := v_lcto;
    v_dem.FINAL          := CASE WHEN v_dem.QTDE_REQUIS >= v_dem.QTDE THEN 1 ELSE 0 END;
    FOCCO3I.DB_MAN_DEMANDAS.DO_UPDATE(v_dem.ID, v_dem, FALSE);

    FOR r IN (SELECT QTDE, QTDE_REQUIS, QTDE_PENDENTE, FINAL, LCTO
                FROM FOCCO3I.TDEMANDAS WHERE ID = p_demanda_id) LOOP
      p('  TDEMANDAS requis=' || r.QTDE_REQUIS || ' pend=' || r.QTDE_PENDENTE
        || ' final=' || r.FINAL || ' lcto=' || r.LCTO);
    END LOOP;
    FOR r IN (SELECT ID, SALDO_QTDE, SALDO_VLR FROM FOCCO3I.TCUSTO_ESTQ
               WHERE MOV_ESTQ_ID = v_mov.ID) LOOP
      p('  TCUSTO_ESTQ id=' || r.ID || ' saldo_qtde=' || r.SALDO_QTDE);
    END LOOP;
  END consumir;

BEGIN
  BEGIN
    consumir(4507958, 29);   -- OF 27666246 (total)
    consumir(4512660, 5);    -- OF 27675115 (parcial)
  EXCEPTION
    WHEN OTHERS THEN
      v_erro := SQLERRM || ' | ' || DBMS_UTILITY.FORMAT_ERROR_BACKTRACE;
  END;

  IF v_erro IS NULL AND c_commit THEN
    COMMIT;
    p('=== COMMIT feito ===');
  ELSE
    ROLLBACK;
  END IF;

  IF v_erro IS NOT NULL THEN
    RAISE_APPLICATION_ERROR(-20998, 'FALHOU (rollback feito): ' || SUBSTR(v_erro, 1, 600)
                                    || SUBSTR(v_log, 1, 1100));
  ELSIF NOT c_commit THEN
    RAISE_APPLICATION_ERROR(-20999, 'ENSAIO OK, nada gravado (rollback):' || SUBSTR(v_log, 1, 1700));
  END IF;
END;

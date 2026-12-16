# -*- coding: utf-8 -*-
"""Inventario (PCP) - ajustes no Focco depois da contagem: transferencia entre almoxarifados (como a FEST0106) e
acerto para mais (como a FEST0107). Usado por inventario_rotas.py (mesma pasta).

REGRAS (definidas pelo PCP em 08/12/2026)
  Por item + mascara, comparando a quantidade final da contagem com o saldo congelado do ERP em cada almoxarifado:
  1. Sobra num almoxarifado e falta em outro: transfere direto de um para o outro.
  2. Falta que sobrou: puxa do almoxarifado RESERVA (900 na empresa 1, 100 na empresa 3) ate o saldo que houver la.
  3. Falta que ainda sobrou: ACERTO PARA MAIS (entrada) no almoxarifado contado.
  4. Sobra que sobrou: transfere para o almoxarifado RESERVA. Empresa sem reserva (5): fica so listada.
  NUNCA ha acerto para menos (a baixa do excesso e' feita a mao no Focco).
  Item + mascara SEM NENHUM movimento no Focco nao recebe acerto (09/12/2026: o saldo inicial e' em outra tela): o
  acerto fica so listado como "sem movimento no Focco" para lancar a mao.
  Movimentos gravados com Nr. Documento "INVENTARIO" e Motivo "INVENTARIO <MES> <ANO>" do congelamento.
  Almoxarifados de TERCEIROS (TP_ALMOX = 'E', ou com TERCEIRO na descricao) nunca entram: nem origem, nem destino.
  Item com algum almoxarifado aguardando decisao (1a x 2a divergentes, sem aceite nem 3a) fica bloqueado ate decidir.
  Desvio 12/2026: item so com a 1a contagem (2a copiada, COPIADA_2 = 'S') ja chega como CONFERIDO e entra no plano.
  Nao contado (saldo no ERP e ninguem achou) so entra se o responsavel marcar "incluir nao contados" (final 0).

GRAVACAO
  Com o usuario e a senha do banco digitados na tela (FOCCO3I). A senha so vale para aquele pedido: nao e' gravada nem
  guardada em memoria. Mesmo caminho testado na homologacao (F3ITES): FF_SESSION.SET_FORM('INVENTARIO') +
  DB_EST_MOV_ESTQ.DO_INSERT (o ERP aplica as proprias regras: saldo, custo, bloqueio de negativo, log). Cada item e' uma
  transacao: ou grava todos os movimentos dele ou nenhum. Movimentos com a data do dia (DT = hoje): as quantidades sao
  DIFERENCAS (contagem - saldo congelado), entao o que se movimentou depois do congelamento nao atrapalha.
  Protecao contra lancar duas vezes (09/12/2026), em duas camadas:
    1. Historico em arquivo (INV_AJUSTES_ARQ, padrao C:\\sites\\portal-dados\\inventario\\ajustes.jsonl), gravado com
       fsync LOGO DEPOIS do commit de cada item (antes era so no fim da execucao: se caisse no meio, o que ja tinha ido
       para o Focco ficava sem registro e era lancado de novo).
    2. Conferencia no proprio Focco (nao depende do arquivo): item + mascara com movimento NRO_DOC = 'INVENTARIO'
       depois do congelamento e' "ja esta no Focco" e nao e' gravado de novo.
  Item repetido no mesmo pedido so vale uma vez; se a conexao cair ou o historico nao gravar, para os itens seguintes.

  .env opcional: INV_AJUSTE_DSN (host:porta/servico) + INV_AJUSTE_BANCO (nome do banco esperado) para apontar a gravacao
  para outro banco (teste na homologacao). Sem eles grava no mesmo banco do Gerenciador.
"""
import json
import os
import re
import threading
from datetime import datetime
from pathlib import Path

SEM_MASCARA = "-"
RESERVA = {1: "900", 3: "100"}          # empresa -> almoxarifado reserva (cadastrados como "NAO USAR")
MAX_ITENS_EXECUCAO = 300
SITUACOES_FINAIS = ("CONFERIDO", "DECIDIDO NA 3A", "ACEITO")

def r3(v) -> float:
    return round(float(v or 0), 3)

def almox_terceiro(tp_almox, descricao) -> bool:
    return (tp_almox or "").strip().upper() == "E" or "TERCEIR" in (descricao or "").upper()

def planejar_item(linhas: list, reserva: str | None, saldo_reserva: float, incluir_nc: bool = False) -> dict:
    """Movimentos de UM item + mascara. Funcao pura (testavel).
    linhas: [{"dep", "sld", "final", "situacao", "terceiro"}] (um por almoxarifado no resultado do inventario).
    Devolve {"movimentos": [{"tipo": "TRA", "de", "para", "qtd", "motivo"} | {"tipo": "ACE", "dep", "qtd"}],
             "semDestino": [{"dep", "qtd"}], "bloqueio": str | None, "terceiros": [dep, ...]}"""
    faltas, sobras, terceiros = [], [], []
    for l in linhas:
        dep = str(l["dep"])
        if l.get("terceiro"):
            terceiros.append(dep)
            continue
        if reserva is not None and dep == reserva:
            continue  # a reserva nao e' contada (cadastro "NAO USAR"); so serve de origem/destino
        sit = l.get("situacao")
        if sit == "AGUARDA 3A":
            return {"movimentos": [], "semDestino": [], "terceiros": terceiros,
                    "bloqueio": f"almoxarifado {dep} aguarda decisão (aceite manual ou 3ª contagem)"}
        if sit == "NAO CONTADO":
            if not incluir_nc:
                continue
            final = 0.0
        elif sit in SITUACOES_FINAIS and l.get("final") is not None:
            final = r3(l["final"])
        else:
            continue
        dif = r3(final - r3(l.get("sld")))
        if dif > 0:
            faltas.append([dep, dif])
        elif dif < 0:
            sobras.append([dep, -dif])

    movs, sem_destino = [], []
    faltas.sort(key=lambda x: (-x[1], x[0]))
    sobras.sort(key=lambda x: (-x[1], x[0]))
    # 1. sobra de um almoxarifado cobre a falta de outro
    for f in faltas:
        for s in sobras:
            if f[1] <= 0:
                break
            q = r3(min(f[1], s[1]))
            if q > 0:
                movs.append({"tipo": "TRA", "de": s[0], "para": f[0], "qtd": q, "motivo": "sobra cobre falta"})
                f[1], s[1] = r3(f[1] - q), r3(s[1] - q)
    # 2. falta que sobrou: puxa da reserva
    disponivel = r3(max(0.0, saldo_reserva or 0)) if reserva is not None else 0.0
    for f in faltas:
        q = r3(min(f[1], disponivel))
        if q > 0:
            movs.append({"tipo": "TRA", "de": reserva, "para": f[0], "qtd": q, "motivo": "puxa da reserva"})
            f[1], disponivel = r3(f[1] - q), r3(disponivel - q)
    # 3. falta que ainda sobrou: acerto para mais
    for f in faltas:
        if f[1] > 0:
            movs.append({"tipo": "ACE", "dep": f[0], "qtd": f[1]})
    # 4. sobra que sobrou: vai para a reserva (nunca acerto para menos)
    for s in sobras:
        if s[1] > 0:
            if reserva is not None:
                movs.append({"tipo": "TRA", "de": s[0], "para": reserva, "qtd": s[1], "motivo": "sobra vai para a reserva"})
            else:
                sem_destino.append({"dep": s[0], "qtd": s[1]})
    # ordem de execucao: transferencias antes do acerto
    movs.sort(key=lambda m: 0 if m["tipo"] == "TRA" else 1)
    return {"movimentos": movs, "semDestino": sem_destino, "bloqueio": None, "terceiros": terceiros}

def montar_plano(empresa: int, linhas_inv: list, almox: dict, saldo_reserva: dict, ja_ajustados: set,
                 incluir_nc: bool = False) -> list:
    """Plano de uma empresa. Funcao pura (testavel).
    linhas_inv: [(dep, cod, masc, sld, final, situacao, descricao)] de VW_INV_ERP;
    almox: {cod_almox: (tp_almox, descricao)}; saldo_reserva: {(cod, masc): saldo}; ja_ajustados: {(cod, masc)}."""
    reserva = RESERVA.get(empresa)
    if reserva is not None and reserva not in almox:
        reserva = None
    itens: dict = {}
    for dep, cod, masc, sld, final, sit, desc in linhas_inv:
        dep = str(dep).strip()
        chave = (cod, masc or SEM_MASCARA)
        tp, desc_dep = almox.get(dep, ("", ""))
        it = itens.setdefault(chave, {"desc": desc, "linhas": []})
        it["desc"] = it["desc"] or desc
        it["linhas"].append({"dep": dep, "sld": r3(sld), "final": None if final is None else r3(final),
                             "situacao": sit, "terceiro": almox_terceiro(tp, desc_dep)})
    plano = []
    for (cod, masc), it in sorted(itens.items()):
        sr = r3(saldo_reserva.get((cod, masc), 0))
        p = planejar_item(it["linhas"], reserva, sr, incluir_nc)
        if not p["movimentos"] and not p["semDestino"] and not p["bloqueio"]:
            continue
        if p["bloqueio"]:
            # so mostra o bloqueado se houver diferenca de verdade em algum almoxarifado ja decidido
            tem_dif = any(l["final"] is not None and r3(l["final"]) != r3(l["sld"]) and not l["terceiro"]
                          for l in it["linhas"])
            if not tem_dif:
                continue
        plano.append({
            "empresa": empresa, "codItem": cod, "mascara": masc, "descricao": it["desc"] or "",
            "linhas": [l for l in it["linhas"] if not l["terceiro"]],
            "reserva": reserva, "saldoReserva": sr,
            "movimentos": p["movimentos"], "semDestino": p["semDestino"], "terceiros": p["terceiros"],
            "bloqueio": p["bloqueio"], "jaAjustado": (cod, masc) in ja_ajustados,
        })
    return plano

def aplicar_sem_movimento(plano: list, sem_mov: set) -> list:
    """Item + mascara SEM NENHUM movimento no Focco nao pode receber acerto pela FEST0107 (o saldo inicial e' lancado em
    outra tela): tira os acertos (ACE) do plano e deixa em "semMovimento" ([{"dep", "qtd"}]) para lancar a mao.
    Funcao pura (testavel). sem_mov: {(cod, masc)}."""
    for p in plano:
        p.setdefault("semMovimento", [])
        if (p["codItem"], p["mascara"]) in sem_mov:
            p["semMovimento"] = [{"dep": m["dep"], "qtd": m["qtd"]} for m in p["movimentos"] if m["tipo"] == "ACE"]
            p["movimentos"] = [m for m in p["movimentos"] if m["tipo"] != "ACE"]
    return plano

AVISO_SEM_MOV = "Item sem movimento no Focco: o acerto não é feito aqui, lançar manualmente no Focco."

MESES = ("JANEIRO", "FEVEREIRO", "MARCO", "ABRIL", "MAIO", "JUNHO", "JULHO", "AGOSTO", "SETEMBRO", "OUTUBRO",
         "NOVEMBRO", "DEZEMBRO")

def motivo_inventario(congelado) -> str:
    """Motivo gravado nos movimentos (OBS = "Motivo de Acerto" da FEST0107): "INVENTARIO DEZEMBRO 2026",
    com o mes/ano do congelamento do saldo (se faltar, o mes atual)."""
    m = re.match(r"(\d{4})-(\d{2})", str(congelado or ""))
    hoje = datetime.now()
    ano, mes = (int(m.group(1)), int(m.group(2))) if m and 1 <= int(m.group(2)) <= 12 else (hoje.year, hoje.month)
    return f"INVENTARIO {MESES[mes - 1]} {ano}"

_RE_ERRO_ERP = re.compile(r"¬([^¬]+)¬")

def limpar_erro_oracle(texto: str) -> str:
    """Mensagem do ERP legivel: o Focco poe o texto util entre ¬ (ex.: ORA-20999 de saldo negativo)."""
    t = str(texto or "")
    m = _RE_ERRO_ERP.search(t)
    if m:
        return re.sub(r"\s+", " ", m.group(1)).strip()
    primeira = t.strip().splitlines()[0] if t.strip() else "erro desconhecido"
    return re.sub(r"^ORA-\d+:\s*", "", primeira)[:300]

# ---- historico (arquivo .jsonl) ------------------------------------------------------------------------------------
_trava_arq = threading.Lock()

def arquivo_historico() -> Path:
    return Path(os.environ.get("INV_AJUSTES_ARQ") or r"C:\sites\portal-dados\inventario\ajustes.jsonl")

def gravar_historico(registros: list) -> None:
    """Acrescenta e forca a gravacao no disco (fsync): chamado logo depois do commit de CADA item no Focco."""
    arq = arquivo_historico()
    with _trava_arq:
        arq.parent.mkdir(parents=True, exist_ok=True)
        with arq.open("a", encoding="utf-8") as f:
            for r in registros:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
            f.flush()
            os.fsync(f.fileno())

def ler_historico(empresa: int | None = None) -> list:
    arq = arquivo_historico()
    if not arq.exists():
        return []
    saida = []
    with _trava_arq:
        for linha in arq.read_text(encoding="utf-8").splitlines():
            try:
                r = json.loads(linha)
            except ValueError:
                continue
            if empresa is None or r.get("empresa") == empresa:
                saida.append(r)
    return saida

def ajustados_desde(historico: list, banco: str, desde: str | None) -> set:
    """{(cod, masc)} com ajuste OK no mesmo banco depois do congelamento (desde = 'AAAA-MM-DD HH:MM:SS')."""
    return {(r["codItem"], r["mascara"]) for r in historico
            if r.get("situacao") == "OK" and (r.get("banco") or "").upper() == (banco or "").upper()
            and (desde is None or (r.get("quando") or "") >= desde)}

# ---- SQL ----------------------------------------------------------------------------------------------------------
SQL_LINHAS_INV = """
SELECT e.COD_DEPOSITO, e.COD_ITEM, e.MASCARA, e.SLD_ERP, e.QTD_FINAL, e.SITUACAO,
       (SELECT MAX(i.DESCRICAO) FROM MAZI_CONSUMO.INV_ITEM i WHERE i.COD_EMPRESA = e.COD_EMPRESA AND i.COD_ITEM = e.COD_ITEM)
  FROM MAZI_CONSUMO.VW_INV_ERP e
 WHERE e.COD_EMPRESA = :emp
   AND (e.QTD_FINAL IS NOT NULL OR e.SITUACAO = 'AGUARDA 3A' OR (e.SITUACAO = 'NAO CONTADO' AND e.SLD_ERP <> 0))"""

SQL_ALMOX = "SELECT COD_ALMOX, TP_ALMOX, DESCRICAO, ID FROM FOCCO3I.TALMOXARIFADOS WHERE EMPR_ID = :emp"

# saldo atual da reserva por item + mascara (ultimo ANO_MES de TESTQ, so positivo)
SQL_SALDO_RESERVA = """
WITH est AS (
  SELECT t.ITESTQ_ID, t.TMASC_ITEM_ID, t.SLD_ATUAL, t.ANO_MES,
         MAX(t.ANO_MES) OVER (PARTITION BY t.ITESTQ_ID, NVL(t.TMASC_ITEM_ID, 0)) MX
    FROM FOCCO3I.TESTQ t
   WHERE t.EMPR_ID = :emp
     AND t.ALMOX_ID = (SELECT a.ID FROM FOCCO3I.TALMOXARIFADOS a WHERE a.EMPR_ID = :emp AND a.COD_ALMOX = :res))
SELECT ie.COD_ITEM, NVL(tm.MASCARA, '-'), SUM(est.SLD_ATUAL)
  FROM est
  JOIN FOCCO3I.TITENS_ESTOQUE ie ON ie.ID = est.ITESTQ_ID
  LEFT JOIN FOCCO3I.TMASC_ITEM tm ON tm.ID = est.TMASC_ITEM_ID
 WHERE est.ANO_MES = est.MX AND est.SLD_ATUAL > 0
 GROUP BY ie.COD_ITEM, NVL(tm.MASCARA, '-')"""

SQL_ITEM_IDS = """
SELECT te.ID, ie.ID
  FROM FOCCO3I.TITENS_EMPR ie
  JOIN FOCCO3I.TITENS_ESTOQUE te ON te.ITEMPR_ID = ie.ID
 WHERE ie.EMPR_ID = :emp AND ie.COD_ITEM = :cod"""

SQL_MASC_ID = "SELECT ID FROM FOCCO3I.TMASC_ITEM WHERE ITEMPR_ID = :itempr AND MASCARA = :masc"

# item + mascara ja teve algum movimento de estoque na empresa? (indice TMOV_ESTQ_MOV_IT_I)
SQL_TEM_MOVIMENTO = """
SELECT COUNT(*) FROM DUAL WHERE EXISTS (
  SELECT 1 FROM FOCCO3I.TMOV_ESTQ m
   WHERE m.EMPR_ID = :emp AND m.ITESTQ_ID = :itestq AND NVL(m.TMASC_ITEM_ID, 0) = NVL(:masc, 0))"""

def ids_item(cur, empresa: int, cod: str, masc: str):
    """(itestq_id, tmasc_item_id | None) do item no Focco; ValueError se nao achar."""
    cur.execute(SQL_ITEM_IDS, {"emp": empresa, "cod": cod})
    ids = cur.fetchall()
    if len(ids) != 1:
        raise ValueError("item não encontrado no Focco" if not ids else "item com mais de um cadastro de estoque")
    itestq, itempr = int(ids[0][0]), int(ids[0][1])
    masc_id = None
    if masc != SEM_MASCARA:
        cur.execute(SQL_MASC_ID, {"itempr": itempr, "masc": masc})
        m = cur.fetchone()
        if not m:
            raise ValueError(f"máscara {masc} não encontrada no Focco")
        masc_id = int(m[0])
    return itestq, masc_id

# Protecao contra gravar DUAS VEZES, olhando o proprio Focco (nao depende do arquivo de historico): o portal grava todo
# movimento com NRO_DOC = 'INVENTARIO'; se o item + mascara ja tem movimento assim depois do congelamento, ja foi
# ajustado (pelo portal ou a mao com o mesmo documento). Usa o indice TMOV_ESTQ_MOV_IT_I (EMPR_ID, ITESTQ_ID, MASC, DT).
SQL_JA_NO_FOCCO = """
SELECT MAX(m.LCTO) FROM FOCCO3I.TMOV_ESTQ m
 WHERE m.EMPR_ID = :emp AND m.ITESTQ_ID = :itestq AND NVL(m.TMASC_ITEM_ID, 0) = NVL(:masc, 0)
   AND m.DT >= TRUNC(TO_DATE(:cong, 'YYYY-MM-DD HH24:MI:SS'))
   AND m.DT_SIST >= TO_DATE(:cong, 'YYYY-MM-DD HH24:MI:SS')
   AND m.NRO_DOC = 'INVENTARIO'"""

def conferir_no_focco(cur, empresa: int, plano: list, congelado: str | None) -> tuple[set, dict]:
    """Para os itens do plano com movimento a fazer, consulta o Focco e devolve (sem_mov, ja_no_focco):
    sem_mov = {(cod, masc)} com acerto (ACE) e nenhum movimento no Focco (acerto vira manual);
    ja_no_focco = {(cod, masc): lcto} que ja tem movimento de INVENTARIO depois do congelamento (nao grava de novo).
    Item nao achado no cadastro fica de fora (a gravacao mostra o erro dele)."""
    sem_mov, ja = set(), {}
    for p in plano:
        if not p["movimentos"] or p.get("jaAjustado") or p.get("bloqueio"):
            continue
        chave = (p["codItem"], p["mascara"])
        try:
            itestq, masc_id = ids_item(cur, empresa, chave[0], chave[1])
        except ValueError:
            continue
        if congelado:
            cur.execute(SQL_JA_NO_FOCCO, {"emp": empresa, "itestq": itestq, "masc": masc_id, "cong": str(congelado)[:19]})
            lcto = cur.fetchone()[0]
            if lcto is not None:
                ja[chave] = int(lcto)
                continue
        if any(m["tipo"] == "ACE" for m in p["movimentos"]):
            cur.execute(SQL_TEM_MOVIMENTO, {"emp": empresa, "itestq": itestq, "masc": masc_id})
            if not cur.fetchone()[0]:
                sem_mov.add(chave)
    return sem_mov, ja

def aplicar_conferencia_focco(plano: list, sem_mov: set, ja_no_focco: dict) -> list:
    """Funcao pura (testavel): item ja lancado no Focco vira "jaAjustado" (com o lancamento); sem movimento, acerto manual."""
    aplicar_sem_movimento(plano, sem_mov)
    for p in plano:
        lcto = ja_no_focco.get((p["codItem"], p["mascara"]))
        p.setdefault("lctoFocco", None)
        if lcto is not None:
            p["jaAjustado"], p["lctoFocco"] = True, lcto
    return plano

# Movimento lancado DEPOIS do congelamento: o saldo congelado ja nao bate com o que foi contado (ex.: nota lancada durante
# a contagem e material contado junto = ajuste em dobro). Item com movimento ate o ultimo lancamento de contagem fica
# bloqueado; movimento depois da contagem so e' listado. Sem filtro por DT: nota com data retroativa tambem vale.
SQL_CONTAGENS = """
SELECT COD_ITEM, MASCARA, TO_CHAR(MIN(DT_REGISTRO), 'YYYY-MM-DD HH24:MI:SS'), TO_CHAR(MAX(DT_REGISTRO), 'YYYY-MM-DD HH24:MI:SS')
  FROM MAZI_CONSUMO.INV_CONTAGEM
 WHERE COD_EMPRESA = :emp AND CANCELADO = 'N'
 GROUP BY COD_ITEM, MASCARA"""

SQL_MOV_APOS = """
SELECT TO_CHAR(m.DT_SIST, 'YYYY-MM-DD HH24:MI:SS'), m.ENT_SAI, m.QTDE, m.NRO_DOC, m.USUARIO,
       CASE WHEN m.ENT_SAI = 'S' THEN m.ALMOX_ID_ORIG ELSE m.ALMOX_ID_DEST END
  FROM FOCCO3I.TMOV_ESTQ m
 WHERE m.EMPR_ID = :emp AND m.ITESTQ_ID = :itestq AND NVL(m.TMASC_ITEM_ID, 0) = NVL(:masc, 0)
   AND m.DT_SIST > TO_DATE(:cong, 'YYYY-MM-DD HH24:MI:SS')
   AND NVL(m.NRO_DOC, ' ') <> 'INVENTARIO'
 ORDER BY m.DT_SIST"""

def classificar_movimento(quando: str, primeira: str | None, ultima: str | None) -> str:
    """ANTES (da 1a contagem) | DURANTE | DEPOIS (da ultima) | SEM CONTAGEM. Datas 'AAAA-MM-DD HH:MM:SS'. Funcao pura."""
    if not primeira or not ultima:
        return "SEM CONTAGEM"
    if quando < primeira:
        return "ANTES"
    return "DEPOIS" if quando > ultima else "DURANTE"

def conferir_movimentos(cur, empresa: int, plano: list, congelado: str | None, contagens: dict, almox: dict,
                        ids_almox: dict) -> list:
    """Preenche "movAposCongelamento" em cada item a ajustar e bloqueia os que tiveram movimento ate o fim da contagem.
    Reserva e terceiros ficam fora (nao sao contados). contagens: {(cod, masc): (primeira, ultima)}."""
    ignorar = {ids_almox[c] for c, (tp, desc) in almox.items()
               if c in ids_almox and (c == RESERVA.get(empresa) or almox_terceiro(tp, desc))}
    nome = {i: c for c, i in ids_almox.items()}
    for p in plano:
        p.setdefault("movAposCongelamento", [])
        if not congelado or not p["movimentos"] or p.get("jaAjustado") or p.get("bloqueio"):
            continue
        chave = (p["codItem"], p["mascara"])
        try:
            itestq, masc_id = ids_item(cur, empresa, chave[0], chave[1])
        except ValueError:
            continue
        cur.execute(SQL_MOV_APOS, {"emp": empresa, "itestq": itestq, "masc": masc_id, "cong": str(congelado)[:19]})
        primeira, ultima = contagens.get(chave, (None, None))
        for quando, es, qtd, doc, usuario, almox_id in cur.fetchall():
            if almox_id is not None and int(almox_id) in ignorar:
                continue
            p["movAposCongelamento"].append({
                "quando": quando, "es": es, "qtd": r3(qtd), "doc": doc or "", "usuario": usuario or "",
                "dep": nome.get(None if almox_id is None else int(almox_id), ""),
                "momento": classificar_movimento(quando, primeira, ultima)})
        if any(m["momento"] != "DEPOIS" for m in p["movAposCongelamento"]):
            p["bloqueio"] = "movimento depois do congelamento (conferir e ajustar à mão)"
    return plano

PLSQL_TRANSF = """
DECLARE
  v FOCCO3I.TMOV_ESTQ%ROWTYPE;
  e FOCCO3I.TMOV_ESTQ%ROWTYPE;
BEGIN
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
  v.NRO_DOC       := 'INVENTARIO';
  e := v;
  v.ID := FOCCO3I.SEQ_ID_TMOV_ESTQ.NEXTVAL;
  v.ENT_SAI := 'S';
  v.ALMOX_ID_ORIG := :orig;
  FOCCO3I.DB_EST_MOV_ESTQ.DO_INSERT(v);
  e.ID := FOCCO3I.SEQ_ID_TMOV_ESTQ.NEXTVAL;
  e.ENT_SAI := 'E';
  e.ALMOX_ID_DEST := :dest;
  FOCCO3I.DB_EST_MOV_ESTQ.DO_INSERT(e);
  :lcto := v.LCTO;
END;"""

PLSQL_ACERTO = """
DECLARE
  v FOCCO3I.TMOV_ESTQ%ROWTYPE;
  s NUMBER;
BEGIN
  SELECT NVL(MAX(t.SLD_ATUAL) KEEP (DENSE_RANK LAST ORDER BY t.ANO_MES), 0) INTO s
    FROM FOCCO3I.TESTQ t
   WHERE t.ITESTQ_ID = :itestq AND t.ALMOX_ID = :dest AND NVL(t.TMASC_ITEM_ID, 0) = NVL(:masc, 0);
  v.ID            := FOCCO3I.SEQ_ID_TMOV_ESTQ.NEXTVAL;
  v.LCTO          := FOCCO3I.SEQ_LCTO_MOV_ESTQ.NEXTVAL;
  v.EMPR_ID       := :emp;
  v.ITESTQ_ID     := :itestq;
  v.TMASC_ITEM_ID := :masc;
  v.DT            := TRUNC(SYSDATE);
  v.DT_SIST       := SYSDATE;
  v.TMVES_ID      := 133;
  v.ENT_SAI       := 'E';
  v.QTDE          := :qtd;
  v.QTDE_ACERTO   := s + :qtd;
  v.ALMOX_ID_DEST := :dest;
  v.VALOR         := 0;
  v.USUARIO       := :usuario;
  v.OBS           := :obs;
  v.NRO_DOC       := 'INVENTARIO';
  FOCCO3I.DB_EST_MOV_ESTQ.DO_INSERT(v);
  :lcto := v.LCTO;
END;"""

def registrar_rotas_ajustes(app, *, exigir_sessao, obter_conexao_leitura, dsn_padrao, log, cab, empresas_validas):
    """Rotas: GET /inventario/api/ajustes?empresa=&naoContados=0|1 (editar) e POST /inventario/api/ajustes/executar."""
    import oracledb
    from fastapi import HTTPException, Request
    from fastapi.responses import JSONResponse
    from pydantic import BaseModel, Field

    E = os.environ
    trava_execucao = threading.Lock()

    class ItemPedido(BaseModel):
        codItem: str = Field(min_length=1, max_length=30)
        mascara: str = Field(default=SEM_MASCARA, max_length=100)

    class PedidoExecucao(BaseModel):
        empresa: int
        itens: list[ItemPedido] = Field(min_length=1, max_length=MAX_ITENS_EXECUCAO)
        naoContados: bool = False
        usuario: str = Field(min_length=1, max_length=60)
        senha: str = Field(min_length=1, max_length=200)

    def dsn_execucao():
        alvo = (E.get("INV_AJUSTE_DSN") or "").strip()
        return alvo or dsn_padrao()

    def banco_esperado():
        return (E.get("INV_AJUSTE_BANCO") or "").strip().upper() or None

    def ler_fonte(cur, empresa, incluir_nc):
        """Linhas do inventario + almoxarifados + saldo da reserva + data do congelamento (cursor de leitura)."""
        fonte_teste = (E.get("INV_AJUSTE_FONTE_TESTE") or "").strip()
        if fonte_teste and E.get("INV_AJUSTE_DSN"):
            dados = json.loads(Path(fonte_teste).read_text(encoding="utf-8"))
            linhas = [tuple(l) for l in dados.get(str(empresa), [])]
            congelado = dados.get("congelado")
            contagens = {}
        else:
            cur.execute(SQL_LINHAS_INV, {"emp": empresa})
            linhas = cur.fetchall()
            cur.execute("SELECT TO_CHAR(MAX(DT_CONGELADO), 'YYYY-MM-DD HH24:MI:SS') FROM MAZI_CONSUMO.INV_SALDO WHERE COD_EMPRESA = :1",
                        [empresa])
            congelado = cur.fetchone()[0]
            cur.execute(SQL_CONTAGENS, {"emp": empresa})
            contagens = {(c, m or SEM_MASCARA): (pri, ult) for c, m, pri, ult in cur.fetchall()}
        cur.execute(SQL_ALMOX, {"emp": empresa})
        almox, ids_almox = {}, {}
        for cod, tp, desc, aid in cur.fetchall():
            almox[str(cod).strip()] = (tp, desc)
            ids_almox[str(cod).strip()] = int(aid)
        saldo_res = {}
        res = RESERVA.get(empresa)
        if res is not None and res in almox:
            cur.execute(SQL_SALDO_RESERVA, {"emp": empresa, "res": res})
            saldo_res = {(c, m): float(s) for c, m, s in cur.fetchall()}
        return linhas, almox, ids_almox, saldo_res, congelado, contagens

    def nome_banco(cur):
        cur.execute("SELECT SYS_CONTEXT('USERENV', 'DB_NAME') FROM DUAL")
        return (cur.fetchone()[0] or "").upper()

    @app.get("/inventario/api/ajustes")
    def ajustes_plano(empresa: int, req: Request, naoContados: int = 0):
        exigir_sessao(req, "editar")
        if empresa not in empresas_validas:
            raise HTTPException(status_code=400, detail="Empresa inválida.")
        conn = obter_conexao_leitura(120000)
        try:
            conn.call_timeout = 120000
            cur = conn.cursor()
            linhas, almox, ids_almox, saldo_res, congelado, contagens = ler_fonte(cur, empresa, bool(naoContados))
            banco_leitura = nome_banco(cur)
            banco = banco_esperado() or banco_leitura
            hist = ler_historico(empresa)
            plano = montar_plano(empresa, linhas, almox, saldo_res, ajustados_desde(hist, banco, congelado), bool(naoContados))
            aplicar_conferencia_focco(plano, *conferir_no_focco(cur, empresa, plano, congelado))
            conferir_movimentos(cur, empresa, plano, congelado, contagens, almox, ids_almox)
        finally:
            conn.close()
        return JSONResponse({
            "empresa": empresa, "banco": banco, "congeladoEm": congelado, "reserva": RESERVA.get(empresa),
            "itens": plano,
            "historico": sorted(hist, key=lambda r: r.get("quando", ""), reverse=True)[:300],
        }, headers=cab)

    @app.post("/inventario/api/ajustes/executar")
    def ajustes_executar(corpo: PedidoExecucao, req: Request):
        quem = exigir_sessao(req, "editar")
        if corpo.empresa not in empresas_validas:
            raise HTTPException(status_code=400, detail="Empresa inválida.")
        ip = req.client.host if req.client else "?"
        if not trava_execucao.acquire(blocking=False):
            raise HTTPException(status_code=409, detail="Já há uma execução de ajustes em andamento. Aguarde terminar.")
        try:
            try:
                ex = oracledb.connect(user=corpo.usuario.strip(), password=corpo.senha, dsn=dsn_execucao())
            except oracledb.Error as e:
                msg = str(e)
                log(f"ajustes: falha de conexao do banco para {quem['usuario']} ({corpo.usuario.strip().upper()}): "
                    f"{msg.splitlines()[0][:120]}", ip=ip, erro=True)
                if "ORA-01017" in msg or "ORA-28000" in msg:
                    raise HTTPException(status_code=400, detail="Usuário ou senha do banco inválidos (ou usuário bloqueado).")
                raise HTTPException(status_code=503, detail="Não foi possível conectar no banco: " + limpar_erro_oracle(msg))
            try:
                ex.call_timeout = 120000
                cur = ex.cursor()
                banco = nome_banco(cur)
                esperado = banco_esperado()
                if esperado and banco != esperado:
                    raise HTTPException(status_code=409, detail=f"A gravação foi apontada para o banco {esperado}, "
                                                                f"mas a conexão abriu no {banco}. Nada foi gravado.")
                # mesma fonte do plano mostrado, recalculada aqui (nunca confia na tela)
                leitura = obter_conexao_leitura(120000)
                try:
                    leitura.call_timeout = 120000
                    linhas, almox, _ids_leit, _sr, congelado, contagens = ler_fonte(leitura.cursor(), corpo.empresa, corpo.naoContados)
                finally:
                    leitura.close()
                # saldo da reserva e IDs dos almoxarifados vem do banco onde vai gravar
                cur.execute(SQL_ALMOX, {"emp": corpo.empresa})
                ids_almox = {str(c).strip(): int(i) for c, _tp, _d, i in cur.fetchall()}
                saldo_res = {}
                if RESERVA.get(corpo.empresa) in ids_almox:
                    cur.execute(SQL_SALDO_RESERVA, {"emp": corpo.empresa, "res": RESERVA[corpo.empresa]})
                    saldo_res = {(c, m): float(s) for c, m, s in cur.fetchall()}
                hist = ler_historico(corpo.empresa)
                plano = montar_plano(corpo.empresa, linhas, almox, saldo_res, ajustados_desde(hist, banco, congelado),
                                     corpo.naoContados)
                # confere no banco onde vai gravar: ja lancado com NRO_DOC INVENTARIO depois do congelamento? sem movimento?
                aplicar_conferencia_focco(plano, *conferir_no_focco(cur, corpo.empresa, plano, congelado))
                conferir_movimentos(cur, corpo.empresa, plano, congelado, contagens, almox, ids_almox)
                por_chave = {(p["codItem"], p["mascara"]): p for p in plano}
                cur.callproc("FOCCO3I.FF_SESSION.SET_FORM", ["INVENTARIO"])
                usuario_mov = f"{quem['usuario']} (portal)"[:60]
                obs = motivo_inventario(congelado)          # "Motivo de Acerto" da FEST0107 (coluna OBS)
                resultados, vistos, parar = [], set(), None

                def registrar(res):
                    """Historico do item gravado NA HORA (logo depois do commit dele), nao no fim da execucao: se a
                    execucao cair no meio, o que ja foi para o Focco fica registrado e nao e' lancado de novo."""
                    resultados.append(res)
                    gravar_historico([{"quando": datetime.now().strftime("%Y-%m-%d %H:%M:%S"), "empresa": corpo.empresa,
                                       "codItem": res["codItem"], "mascara": res["mascara"], "situacao": res["situacao"],
                                       "mensagem": res["mensagem"], "movimentos": res["movimentos"],
                                       "usuarioPortal": quem["usuario"], "usuarioBanco": corpo.usuario.strip().upper(),
                                       "banco": banco, "congelado": congelado}])

                for pedido in corpo.itens:
                    chave = (pedido.codItem.strip(), (pedido.mascara or SEM_MASCARA).strip() or SEM_MASCARA)
                    if chave in vistos:          # o mesmo item duas vezes no pedido: so a primeira vale
                        continue
                    vistos.add(chave)
                    res = {"codItem": chave[0], "mascara": chave[1], "movimentos": []}
                    if parar:
                        resultados.append({**res, "situacao": "IGNORADO", "mensagem": "Não processado: " + parar})
                        continue
                    p = por_chave.get(chave)
                    if p is None:
                        res.update(situacao="IGNORADO", mensagem="Sem ajuste a fazer (já ajustado ou sem diferença).")
                    elif p["jaAjustado"] and p.get("lctoFocco"):
                        res.update(situacao="IGNORADO", mensagem=f"Já tem movimento de inventário no Focco depois do "
                                                                 f"congelamento (lanç. {p['lctoFocco']}): não grava de novo.")
                    elif p["jaAjustado"]:
                        res.update(situacao="IGNORADO", mensagem="Já ajustado depois do último congelamento.")
                    elif p["bloqueio"]:
                        res.update(situacao="IGNORADO", mensagem="Bloqueado: " + p["bloqueio"] + ".")
                    elif not p["movimentos"] and p["semMovimento"]:
                        res.update(situacao="IGNORADO", mensagem=AVISO_SEM_MOV)
                    elif not p["movimentos"]:
                        res.update(situacao="IGNORADO", mensagem="Só sobra sem almoxarifado reserva (empresa sem 900/100).")
                    else:
                        try:
                            itestq, masc_id = ids_item(cur, corpo.empresa, chave[0], chave[1])
                            for mv in p["movimentos"]:
                                lcto = cur.var(int)
                                if mv["tipo"] == "TRA":
                                    if mv["de"] not in ids_almox or mv["para"] not in ids_almox:
                                        raise ValueError(f"almoxarifado {mv['de']} ou {mv['para']} não existe no Focco")
                                    cur.execute(PLSQL_TRANSF, {"emp": corpo.empresa, "itestq": itestq, "masc": masc_id,
                                                               "qtd": mv["qtd"], "usuario": usuario_mov, "obs": obs,
                                                               "orig": ids_almox[mv["de"]], "dest": ids_almox[mv["para"]],
                                                               "lcto": lcto})
                                else:
                                    if mv["dep"] not in ids_almox:
                                        raise ValueError(f"almoxarifado {mv['dep']} não existe no Focco")
                                    cur.execute(PLSQL_ACERTO, {"emp": corpo.empresa, "itestq": itestq, "masc": masc_id,
                                                               "qtd": mv["qtd"], "usuario": usuario_mov, "obs": obs,
                                                               "dest": ids_almox[mv["dep"]], "lcto": lcto})
                                res["movimentos"].append({**mv, "lcto": lcto.getvalue()})
                            ex.commit()
                            res.update(situacao="OK", mensagem=f"{len(res['movimentos'])} movimento(s) gravado(s)."
                                       + (" " + AVISO_SEM_MOV if p["semMovimento"] else ""))
                        except Exception as e:  # um item ruim nao derruba os outros
                            msg = limpar_erro_oracle(e) if isinstance(e, oracledb.Error) else str(e)
                            res.update(situacao="ERRO", mensagem=msg, movimentos=[])
                            try:
                                ex.rollback()
                            except Exception:   # conexao caiu: nao da para seguir com os outros itens
                                parar = "a conexão com o banco caiu. Calcule de novo antes de repetir."
                    try:
                        registrar(res)
                    except OSError as e:
                        # o item pode ja estar no Focco: para tudo (a conferencia pelo NRO_DOC ainda protege a repeticao)
                        log(f"ajustes: FALHA ao gravar o historico ({arquivo_historico()}): {e}", ip=ip, erro=True)
                        res["mensagem"] += " ATENÇÃO: não foi possível gravar o histórico no servidor."
                        parar = "falha ao gravar o histórico no servidor; avise o TI."
                resumo = {s: sum(1 for r in resultados if r["situacao"] == s) for s in ("OK", "ERRO", "IGNORADO")}
                log(f"ajustes no Focco ({banco}) por {quem['usuario']} com o usuario {corpo.usuario.strip().upper()}: "
                    f"empresa {corpo.empresa} {resumo}", ip=ip)
                return JSONResponse({"banco": banco, "resumo": resumo, "resultados": resultados}, headers=cab)
            finally:
                try:
                    ex.close()
                except Exception:
                    pass
        finally:
            trava_execucao.release()

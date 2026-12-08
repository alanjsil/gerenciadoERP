"""App de Contagem de Inventario (SDD v0.2): rotas /api/inventario/*.

Modulo independente do Gerenciador: NAO importa oracle_server nem main (regra do projeto para arquivos de rotas).
O main.py so faz:

    import inventario_rotas
    inventario_rotas.registrar(app, rota_api=rota_api, log_evento=log_evento, db_cursor=db_cursor,
                               obter_conexao_escrita=lambda: _consumo_pool_obter().acquire())

Duas conexoes, de proposito:
  - leitura (`db_cursor`, usuario de consulta, FOCCO3I): depositos e a base de itens do ERP;
  - escrita (`obter_conexao_escrita`, pool do MAZI_CONSUMO): tabelas INV_ITEM / INV_CONTAGEM (inventario_schema.sql).

Regras: o app NUNCA recebe saldo nem custo do ERP (contagem cega); so o painel do responsavel (com senha) os ve. O envio e' idempotente por ID_LOCAL (UNIQUE no banco).
Contador nao tem login do Focco: informa so o nome; a rede e' a interna. Opcionalmente, INVENTARIO_CHAVE no .env
exige o header X-Inventario-Chave (a mesma chave vai no app). Operacoes do responsavel (gerar a base) exigem
INVENTARIO_SENHA no header X-Senha-Inventario.

Mascara: item configuravel tem uma linha em INV_ITEM por mascara ativa (FOCCO3I.TMASC_ITEM); item comum usa MASCARA = '-'.
Quando o item tem mascaras, a contagem so vale com uma delas (o app obriga e o servidor confere).

Rotas:
  GET  /inventario                              pagina do responsavel (inventario/index.html): base + resultados ao vivo
  GET  /inventario/corredores                   folhas de corredor com QR (inventario/corredores.html), para imprimir
  GET  /api/inventario/depositos?empresa_id=    -> [{codigo, descricao}] depositos REAIS e ativos do ERP (COD_ALMOX)
  GET  /api/inventario/itens?empresa_id=        -> {empresaId, count, itens:[{codItem, mascara, descricao, unidade}]}
  POST /api/inventario/base/gerar               (senha) {empresas:[1,3]} recarrega INV_ITEM a partir do ERP
  POST /api/inventario/saldo/congelar           (senha) {empresas:[1,3]} grava o retrato do saldo e do custo do ERP
  POST /api/inventario/sync                     {lancamentos:[...]} -> {resultados:[{idLocal, status, motivo?}]}
                                                (recusa deposito que nao existe no ERP: 01 e 001 nao valem se o real e' 1)
  GET  /api/inventario/painel                   (senha) base, progresso, pessoas, divergencias, nao cadastrados,
                                                acuracidade e diferenca em R$ contra o saldo congelado
"""
import hmac
import os
import re
import threading
import time
from datetime import datetime
from pathlib import Path

from fastapi import Header, HTTPException
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field

PASTA = Path(__file__).resolve().parent.parent / "web" / "inventario"
SEM_MASCARA = "-"
EMPRESAS_PERMITIDAS = (1, 3, 5)  # mesmas do /api/empresas do Gerenciador
MAX_LOTE_SYNC = 500
_RE_UUID = re.compile(r"^[0-9A-Fa-f\-]{8,36}$")


class Lancamento(BaseModel):
    idLocal: str
    codEmpresa: int
    codDeposito: str
    corredor: str
    codItem: str
    mascara: str = SEM_MASCARA
    qtd: float
    nrContagem: int
    contador: str
    dispositivo: str | None = None
    naoCadastrado: bool = False
    descDigitada: str | None = None
    cancelado: bool = False
    dtRegistro: str  # ISO 8601, relogio do celular


class LoteSync(BaseModel):
    lancamentos: list[Lancamento] = Field(default_factory=list)

class PedidoBase(BaseModel):
    empresas: list[int] | None = None

class ChaveItem(BaseModel):
    empresa: int
    deposito: str = Field(min_length=1, max_length=10)
    codItem: str = Field(min_length=1, max_length=30)
    mascara: str = Field(default=SEM_MASCARA, max_length=100)

class Aceite(ChaveItem):
    qtd: float = Field(ge=0, le=999999999)
    motivo: str | None = Field(default=None, max_length=200)

def _chave_ok(recebida, esperada: str) -> bool:
    return hmac.compare_digest(str(recebida or ""), esperada)

def exigir_chave_app(x_inventario_chave) -> None:
    esperada = (os.environ.get("INVENTARIO_CHAVE") or "").strip()
    if esperada and not _chave_ok(x_inventario_chave, esperada):
        raise HTTPException(status_code=401, detail="Chave do app de inventário inválida.")

def exigir_senha_responsavel(x_senha_inventario) -> None:
    esperada = (os.environ.get("INVENTARIO_SENHA") or "").strip()
    if not esperada:
        raise HTTPException(status_code=503, detail="INVENTARIO_SENHA não configurada no .env.")
    if not _chave_ok(x_senha_inventario, esperada):
        raise HTTPException(status_code=401, detail="Senha do responsável incorreta.")

def normalizar_mascara(m) -> str:
    t = (m or "").strip()
    return t if t else SEM_MASCARA

def normalizar_contador(nome: str) -> str:
    return re.sub(r"\s+", " ", (nome or "").strip()).upper()[:60]

def validar_lancamento(l: Lancamento) -> str | None:
    """Devolve o motivo da recusa ou None se o lancamento e' valido."""
    if not _RE_UUID.match(l.idLocal or ""):
        return "idLocal inválido."
    if l.codEmpresa not in EMPRESAS_PERMITIDAS:
        return "Empresa inválida."
    if l.nrContagem not in (1, 2, 3):
        return "Número da contagem inválido (1, 2 ou 3)."
    for nome, valor, tam in (("depósito", l.codDeposito, 10), ("corredor", l.corredor, 20),
                             ("item", l.codItem, 30), ("contador", l.contador, 60)):
        v = (valor or "").strip()
        if not v:
            return f"Informe o {nome}."
        if len(v) > tam:
            return f"{nome.capitalize()} com mais de {tam} caracteres."
    if len(normalizar_mascara(l.mascara)) > 100:
        return "Máscara com mais de 100 caracteres."
    if not (0 <= l.qtd <= 999_999_999):
        return "Quantidade fora do limite (0 a 999.999.999)."
    if round(l.qtd, 3) != l.qtd:
        return "Quantidade com mais de 3 casas decimais."
    if l.naoCadastrado and not (l.descDigitada or "").strip():
        return "Item não cadastrado exige uma descrição."
    return None

def converter_data(texto: str) -> datetime:
    """ISO 8601 do celular -> datetime sem fuso (o Oracle guarda TIMESTAMP sem fuso)."""
    t = (texto or "").strip().replace("Z", "")
    d = datetime.fromisoformat(t)
    return d.replace(tzinfo=None)

def _outra_contagem(nr: int) -> int | None:
    return {1: 2, 2: 1}.get(nr)  # RF03 so compara 1a com 2a

def _conferir_mascara(cur, l: Lancamento, mascara: str) -> str | None:
    """Item configuravel (com mascaras na base) so aceita contagem com uma mascara existente. Item que o servidor
    nao conhece (base regerada depois do download no celular) e' aceito: nao se perde contagem por isso."""
    cur.execute("SELECT MASCARA FROM INV_ITEM WHERE COD_EMPRESA = :1 AND COD_ITEM = :2",
                [l.codEmpresa, l.codItem.strip()])
    existentes = {r[0] for r in cur.fetchall()}
    if not existentes:
        return None
    com_mascara = existentes - {SEM_MASCARA}
    if com_mascara and mascara == SEM_MASCARA:
        return "Este item é configurável: informe a máscara."
    if com_mascara and mascara not in com_mascara:
        return "Máscara inexistente para este item."
    if not com_mascara and mascara != SEM_MASCARA:
        return "Este item não tem máscara."
    return None

def processar_lancamento(cur, l: Lancamento, depositos_validos: dict | None = None) -> tuple[str, str | None]:
    """Grava um lancamento. Devolve (status, motivo). status: ok | duplicado | cancelado | rejeitado.
    Nao faz commit (o chamador comita o lote)."""
    motivo = validar_lancamento(l)
    if motivo:
        return "rejeitado", motivo
    try:
        dt = converter_data(l.dtRegistro)
    except ValueError:
        return "rejeitado", "dtRegistro inválido."

    contador = normalizar_contador(l.contador)
    cur.execute("SELECT CANCELADO FROM INV_CONTAGEM WHERE ID_LOCAL = :1", [l.idLocal])
    existente = cur.fetchone()
    if existente is not None:
        # Reenvio: so muda de ativo para cancelado (cancelar = marcar; nunca apagar)
        if l.cancelado and existente[0] == "N":
            cur.execute(
                "UPDATE INV_CONTAGEM SET CANCELADO = 'S', DT_CANCELAMENTO = SYSTIMESTAMP WHERE ID_LOCAL = :1",
                [l.idLocal],
            )
            return "cancelado", None
        return "duplicado", None

    if depositos_validos is not None and not l.cancelado:
        lista = depositos_validos.get(l.codEmpresa, {})
        if l.codDeposito.strip() not in lista:
            return "rejeitado", (f"Depósito '{l.codDeposito.strip()}' não existe na empresa {l.codEmpresa}. "
                                 "Escolha um da lista (Sincronizar > Atualizar base).")

    mascara = normalizar_mascara(l.mascara)
    if not l.naoCadastrado and not l.cancelado:
        erro_mascara = _conferir_mascara(cur, l, mascara)
        if erro_mascara:
            return "rejeitado", erro_mascara

    outra = _outra_contagem(l.nrContagem)
    if outra is not None and not l.cancelado:
        # RF03: a mesma pessoa nao faz a 1a e a 2a contagem do mesmo corredor
        cur.execute(
            """SELECT 1 FROM INV_CONTAGEM
                WHERE COD_EMPRESA = :1 AND COD_DEPOSITO = :2 AND CORREDOR = :3
                  AND CONTADOR = :4 AND NR_CONTAGEM = :5 AND CANCELADO = 'N' AND ROWNUM = 1""",
            [l.codEmpresa, l.codDeposito.strip(), l.corredor.strip(), contador, outra],
        )
        if cur.fetchone() is not None:
            return "rejeitado", f"{contador} já fez a {outra}ª contagem deste corredor; a 1ª e a 2ª precisam de pessoas diferentes."

    cur.execute(
        """INSERT INTO INV_CONTAGEM
             (ID_LOCAL, COD_EMPRESA, COD_DEPOSITO, CORREDOR, COD_ITEM, QTD, NR_CONTAGEM, CONTADOR, DISPOSITIVO,
              NAO_CADASTRADO, DESC_DIGITADA, CANCELADO, DT_CANCELAMENTO, DT_REGISTRO, MASCARA)
           VALUES (:1, :2, :3, :4, :5, :6, :7, :8, :9, :10, :11, :12, :13, :14, :15)""",
        [l.idLocal, l.codEmpresa, l.codDeposito.strip(), l.corredor.strip(), l.codItem.strip(), l.qtd,
         l.nrContagem, contador, (l.dispositivo or "")[:40] or None,
         "S" if l.naoCadastrado else "N", (l.descDigitada or "").strip()[:200] or None,
         "S" if l.cancelado else "N", datetime.now() if l.cancelado else None, dt, mascara],
    )
    return "ok", None

SQL_BASE_ERP = """
SELECT ie.EMPR_ID, ie.COD_ITEM, i.DESC_TECNICA,
       (SELECT MAX(tm.COD_UNID_MED)
          FROM FOCCO3I.TITENS_ESTOQUE te
          JOIN FOCCO3I.TUNID_MED tm ON tm.ID = te.UNID_MED_ID
         WHERE te.ITEMPR_ID = ie.ID) UNIDADE,
       NVL(m.MASCARA, '-') MASCARA
  FROM FOCCO3I.TITENS_EMPR ie
  JOIN FOCCO3I.TITENS i ON i.ID = ie.ITEM_ID
  LEFT JOIN FOCCO3I.TMASC_ITEM m
    ON m.ITEMPR_ID = ie.ID AND i.CONFIGURADO = 1 AND m.SIT = 1 AND m.TEMPORARIA = 0
 WHERE ie.EMPR_ID = :empresa_id AND ie.SIT = 1 AND i.SIT = 1
"""

# ---------------------------------------------------------------------------------------------------------------------
# Depositos reais do ERP (FOCCO3I.TALMOXARIFADOS.COD_ALMOX). O contador nao digita deposito: escolhe de uma lista, e o
# servidor recusa qualquer um que nao exista (assim "01" e "001" nao viram depositos "diferentes" do "1").
# O ERP nao tem flag de ativo: a convencao do cadastro e' a descricao comecar com "[INATIVO" (ou ser "NAO USAR").
# ---------------------------------------------------------------------------------------------------------------------
_DEPOSITOS_TTL_S = 300
_cache_depositos: dict = {"ts": 0.0, "dados": None}
_cache_lock = threading.Lock()

def deposito_ativo(descricao) -> bool:
    d = (descricao or "").strip().upper().replace(" ", "")
    return not (d.startswith("[INATIVO") or d.startswith("INATIVO") or d.startswith("NAOUSAR"))

def _chave_ordem_deposito(codigo: str):
    return (0, int(codigo), codigo) if codigo.isdigit() else (1, 0, codigo)

def ler_depositos(db_cursor, forcar: bool = False) -> dict:
    """{empresa_id: {cod_almox: descricao}} so com depositos ativos das empresas do inventario (cache de 5 min)."""
    with _cache_lock:
        if not forcar and _cache_depositos["dados"] is not None and time.time() - _cache_depositos["ts"] < _DEPOSITOS_TTL_S:
            return _cache_depositos["dados"]
    try:
        with db_cursor() as (_conn, cursor):
            cursor.execute(
                "SELECT EMPR_ID, COD_ALMOX, DESCRICAO FROM FOCCO3I.TALMOXARIFADOS WHERE EMPR_ID IN (1, 3, 5)")
            dados: dict = {e: {} for e in EMPRESAS_PERMITIDAS}
            for emp, cod, desc in cursor.fetchall():
                if int(emp) in dados and deposito_ativo(desc):
                    dados[int(emp)][str(cod).strip()] = (desc or "").strip()
    except Exception:
        with _cache_lock:
            if _cache_depositos["dados"] is not None:  # ERP fora do ar: usa a ultima lista boa
                return _cache_depositos["dados"]
        raise HTTPException(status_code=503, detail="Não foi possível ler os depósitos do ERP agora.")
    with _cache_lock:
        _cache_depositos.update(ts=time.time(), dados=dados)
    return dados

# Saldo atual por deposito + item + mascara: ultimo ANO_MES de TESTQ por almox+item+mascara, sem saldo zerado
# (mesma regra de /api/estoque/saldo e das CTEs SLD_ESTQ). Depositos inativos ficam de fora.
SQL_SALDO_ERP = """
WITH est AS (
  SELECT t.ITESTQ_ID, t.TMASC_ITEM_ID, t.SLD_ATUAL, t.ALMOX_ID, t.ANO_MES,
         MAX(t.ANO_MES) OVER (PARTITION BY t.ALMOX_ID, t.ITESTQ_ID, NVL(t.TMASC_ITEM_ID, 0)) MX_AM
    FROM FOCCO3I.TESTQ t
   WHERE t.EMPR_ID = :empresa_id
)
SELECT ie.COD_ITEM, NVL(tm.MASCARA, '-') MASCARA, ax.COD_ALMOX, est.SLD_ATUAL, ax.DESCRICAO
  FROM est
  JOIN FOCCO3I.TITENS_ESTOQUE ie ON ie.ID = est.ITESTQ_ID
  JOIN FOCCO3I.TALMOXARIFADOS ax ON ax.ID = est.ALMOX_ID
  LEFT JOIN FOCCO3I.TMASC_ITEM tm ON tm.ID = est.TMASC_ITEM_ID
 WHERE est.ANO_MES = est.MX_AM AND est.SLD_ATUAL <> 0 AND ax.EMPR_ID = :empresa_id
"""

# Custo unitario por item + mascara: PRI 1 = ultimo movimento de TCUSTO_ESTQ, 2 = ultimo fechamento de TCUSTO_MEDIO,
# 3 = TESTQ.CUSTO_MED (mesma ordem de /api/estoque/saldo). Custo zero conta como "sem custo".
SQL_CUSTO_ERP = """
WITH cest AS (
  SELECT ce.ITESTQ_ID, NVL(ce.TMASC_ITEM_ID, 0) MASC,
         MAX(ce.CUSTO_MED) KEEP (DENSE_RANK LAST ORDER BY ce.DT, ce.ID) CUSTO
    FROM FOCCO3I.TCUSTO_ESTQ ce WHERE ce.EMPR_ID = :empresa_id GROUP BY ce.ITESTQ_ID, NVL(ce.TMASC_ITEM_ID, 0)),
tcm AS (
  SELECT y.ITESTQ_ID, NVL(y.TMASC_ITEM_ID, 0) MASC, y.CUSTO_MED CUSTO, y.ANO_MES,
         MAX(y.ANO_MES) OVER (PARTITION BY y.ITESTQ_ID, NVL(y.TMASC_ITEM_ID, 0)) MX
    FROM FOCCO3I.TCUSTO_MEDIO y WHERE y.EMPR_ID = :empresa_id),
tq AS (
  SELECT t.ITESTQ_ID, NVL(t.TMASC_ITEM_ID, 0) MASC, MAX(t.CUSTO_MED) CUSTO
    FROM FOCCO3I.TESTQ t WHERE t.EMPR_ID = :empresa_id GROUP BY t.ITESTQ_ID, NVL(t.TMASC_ITEM_ID, 0)),
todos AS (
  SELECT 1 PRI, ITESTQ_ID, MASC, CUSTO FROM cest
  UNION ALL SELECT 2, ITESTQ_ID, MASC, CUSTO FROM tcm WHERE ANO_MES = MX
  UNION ALL SELECT 3, ITESTQ_ID, MASC, CUSTO FROM tq)
SELECT ie.COD_ITEM, NVL(tm.MASCARA, '-') MASCARA, td.PRI, td.CUSTO
  FROM todos td
  JOIN FOCCO3I.TITENS_ESTOQUE ie ON ie.ID = td.ITESTQ_ID
  LEFT JOIN FOCCO3I.TMASC_ITEM tm ON tm.ID = NULLIF(td.MASC, 0)
 WHERE td.CUSTO > 0
"""

def montar_saldo_e_custo(linhas_saldo, linhas_custo):
    """Linhas do ERP -> ({(item, mascara, deposito): saldo}, {(item, mascara): custo}). Funcao pura (testavel).
    Saldo: soma as duplicidades da chave. Custo: a fonte de menor PRI vence; na mesma fonte, o maior valor."""
    saldo: dict = {}
    for cod, masc, dep, sld, desc in linhas_saldo:
        if not deposito_ativo(desc):
            continue
        chave = (str(cod)[:30], (masc or SEM_MASCARA)[:100], str(dep).strip()[:10])
        saldo[chave] = saldo.get(chave, 0.0) + float(sld)
    saldo = {k: round(v, 3) for k, v in saldo.items() if round(v, 3) != 0}
    custo: dict = {}
    for cod, masc, pri, valor in linhas_custo:
        chave = (str(cod)[:30], (masc or SEM_MASCARA)[:100])
        v = float(valor)
        if chave not in custo or (pri, -v) < (custo[chave][0], -custo[chave][1]):
            custo[chave] = (int(pri), v)
    return saldo, {k: round(v[1], 4) for k, v in custo.items()}

def calcular_kpis(linhas: list) -> dict:
    """Soma linhas de resumo (uma por deposito) e calcula as duas acuracidades. Funcao pura (testavel).
    Acuracidade por itens = itens avaliados cuja contagem final bate com o ERP / itens avaliados.
    Acuracidade por valor = 1 - (sobra + falta em modulo) / valor ERP dos itens avaliados.
    "Avaliado" = tem contagem final (1a=2a ou 3a lancada) e saldo ou contagem diferente de zero."""
    campos = ("itensErp", "valorErp", "avaliados", "iguais", "sobraVlr", "faltaVlr", "valorErpAvaliado",
              "aguarda3", "aguarda3Vlr", "naoContados", "naoContadosVlr")
    t = {c: 0.0 for c in campos}
    for l in linhas:
        for c in campos:
            t[c] += float(l.get(c) or 0)
    t["difLiquidaVlr"] = round(t["sobraVlr"] + t["faltaVlr"], 2)
    t["difAbsolutaVlr"] = round(t["sobraVlr"] - t["faltaVlr"], 2)
    acuracidade_itens = round(100 * t["iguais"] / t["avaliados"], 2) if t["avaliados"] else None
    acuracidade_valor = (round(max(0.0, 100 * (1 - t["difAbsolutaVlr"] / t["valorErpAvaliado"])), 2)
                         if t["valorErpAvaliado"] else None)
    for c in ("itensErp", "avaliados", "iguais", "aguarda3", "naoContados"):
        t[c] = int(t[c])
    for c in ("valorErp", "sobraVlr", "faltaVlr", "valorErpAvaliado", "aguarda3Vlr", "naoContadosVlr"):
        t[c] = round(t[c], 2)
    return {**t, "acuracidadeItens": acuracidade_itens, "acuracidadeValor": acuracidade_valor}

CABECALHO_EXPORTACAO = ["Empresa", "Depósito", "Código", "Máscara", "Descrição", "Unidade", "Status", "Origem do resultado",
                        "Saldo ERP", "1ª contagem", "2ª contagem", "3ª contagem", "Quantidade final", "Diferença (final − ERP)",
                        "Custo", "Valor ERP", "Diferença R$", "Motivo do aceite"]

def classificar_exportacao(situacao, dif_qtd, nao_cadastrado: bool, tem_saldo_congelado: bool):
    """(status, origem) de uma linha da exportacao. Funcao pura (testavel).
    Status: CERTO | ERRADO | AGUARDA 3A | NAO CONTADO | NAO CADASTRADO | SEM SALDO ERP (empresa sem saldo congelado)."""
    origem = {"CONFERIDO": "1ª = 2ª", "DECIDIDO NA 3A": "3ª contagem", "ACEITO": "Aceito manual"}.get(situacao, "")
    if nao_cadastrado:
        return "NAO CADASTRADO", origem
    if situacao == "NAO CONTADO":
        return "NAO CONTADO", ""
    if situacao == "AGUARDA 3A":
        return "AGUARDA 3A", ""
    if not tem_saldo_congelado:
        return "SEM SALDO ERP", origem
    return ("CERTO" if not dif_qtd else "ERRADO"), origem

def _n(v):
    return None if v is None else round(float(v), 4)

def montar_linhas_exportacao(linhas: list, empresas_com_saldo: set) -> list:
    """Linhas do SQL de exportacao -> linhas prontas para a planilha (mesma ordem de CABECALHO_EXPORTACAO). Pura (testavel).
    Item NAO CONTADO (tem saldo no ERP e ninguem achou) vira quantidade final 0: a diferenca e' o saldo inteiro a baixar.
    Item que ainda aguarda a 3a contagem fica sem quantidade final (pendente)."""
    saida = []
    for (emp, dep, cod, masc, desc, unid, nao_cad, sld, q1, q2, q3, final, dif, custo, vlr_erp, dif_vlr, sit, motivo) in linhas:
        status, origem = classificar_exportacao(sit, dif, nao_cad == "S", emp in empresas_com_saldo)
        if status == "NAO CONTADO":
            origem = "Não encontrado (final 0)"
            f_final, f_dif, f_dif_vlr = 0.0, -float(sld or 0), -float(vlr_erp or 0)
        elif status in ("CERTO", "ERRADO", "SEM SALDO ERP") or (status == "NAO CADASTRADO" and final is not None):
            f_final, f_dif, f_dif_vlr = _n(final), _n(dif), _n(dif_vlr)
        else:
            f_final = f_dif = f_dif_vlr = None
        saida.append([emp, dep, cod, "" if masc == SEM_MASCARA else masc, desc or "", unid or "", status, origem,
                      _n(sld), _n(q1), _n(q2), _n(q3), f_final, f_dif, _n(custo), _n(vlr_erp), f_dif_vlr, motivo or ""])
    return saida

SQL_EXPORTACAO = """
SELECT e.COD_EMPRESA, e.COD_DEPOSITO, e.COD_ITEM, e.MASCARA,
       NVL((SELECT MAX(i.DESCRICAO) FROM INV_ITEM i WHERE i.COD_EMPRESA = e.COD_EMPRESA AND i.COD_ITEM = e.COD_ITEM),
           (SELECT MAX(c.DESC_DIGITADA) FROM INV_CONTAGEM c
             WHERE c.COD_EMPRESA = e.COD_EMPRESA AND c.COD_ITEM = e.COD_ITEM AND c.NAO_CADASTRADO = 'S')) DESCRICAO,
       (SELECT MAX(i.UNIDADE) FROM INV_ITEM i WHERE i.COD_EMPRESA = e.COD_EMPRESA AND i.COD_ITEM = e.COD_ITEM) UNIDADE,
       CASE WHEN EXISTS (SELECT 1 FROM INV_CONTAGEM c
                          WHERE c.COD_EMPRESA = e.COD_EMPRESA AND c.COD_DEPOSITO = e.COD_DEPOSITO AND c.COD_ITEM = e.COD_ITEM
                            AND c.MASCARA = e.MASCARA AND c.NAO_CADASTRADO = 'S' AND c.CANCELADO = 'N')
            THEN 'S' ELSE 'N' END NAO_CAD,
       e.SLD_ERP, e.QTD_1, e.QTD_2, e.QTD_3, e.QTD_FINAL, e.DIF_QTD, e.CUSTO, e.VLR_ERP, e.DIF_VLR, e.SITUACAO,
       (SELECT MAX(a.MOTIVO) FROM INV_ACEITE a
         WHERE a.COD_EMPRESA = e.COD_EMPRESA AND a.COD_DEPOSITO = e.COD_DEPOSITO
           AND a.COD_ITEM = e.COD_ITEM AND a.MASCARA = e.MASCARA) MOTIVO
  FROM VW_INV_ERP e
 WHERE e.COD_EMPRESA = :empresa AND NOT (e.SITUACAO = 'NAO CONTADO' AND e.SLD_ERP = 0)
 ORDER BY e.COD_EMPRESA, TO_NUMBER(REGEXP_SUBSTR(e.COD_DEPOSITO, '^\\d+')), e.COD_DEPOSITO, e.COD_ITEM, e.MASCARA"""

def registrar(app, *, rota_api, log_evento, db_cursor, obter_conexao_escrita) -> None:

    @app.get("/api/inventario/depositos")
    @rota_api
    def inventario_depositos(empresa_id: int, x_inventario_chave: str | None = Header(default=None)):
        exigir_chave_app(x_inventario_chave)
        if empresa_id not in EMPRESAS_PERMITIDAS:
            raise HTTPException(status_code=400, detail="Empresa inválida.")
        lista = ler_depositos(db_cursor).get(empresa_id, {})
        return [{"codigo": c, "descricao": d}
                for c, d in sorted(lista.items(), key=lambda kv: _chave_ordem_deposito(kv[0]))]

    @app.get("/api/inventario/itens")
    @rota_api
    def inventario_itens(empresa_id: int, x_inventario_chave: str | None = Header(default=None)):
        exigir_chave_app(x_inventario_chave)
        if empresa_id not in EMPRESAS_PERMITIDAS:
            raise HTTPException(status_code=400, detail="Empresa inválida.")
        conn = obter_conexao_escrita()
        try:
            conn.call_timeout = 60000
            cur = conn.cursor()
            cur.execute(
                "SELECT COD_ITEM, MASCARA, DESCRICAO, UNIDADE FROM INV_ITEM WHERE COD_EMPRESA = :1 ORDER BY COD_ITEM, MASCARA",
                [empresa_id],
            )
            itens = [{"codItem": r[0], "mascara": r[1], "descricao": r[2], "unidade": r[3] or ""} for r in cur.fetchall()]
        finally:
            conn.close()
        return {"empresaId": empresa_id, "count": len(itens), "itens": itens}

    @app.post("/api/inventario/base/gerar")
    @rota_api
    def inventario_base_gerar(corpo: PedidoBase, x_senha_inventario: str | None = Header(default=None)):
        exigir_senha_responsavel(x_senha_inventario)
        empresas = corpo.empresas or list(EMPRESAS_PERMITIDAS)
        if any(e not in EMPRESAS_PERMITIDAS for e in empresas):
            raise HTTPException(status_code=400, detail="Empresa inválida.")
        resumo = {}
        for emp in empresas:
            with db_cursor() as (rconn, rcur):
                rcur.execute(SQL_BASE_ERP, {"empresa_id": emp})
                vistos, linhas = set(), []
                for r in rcur.fetchall():
                    chave = (r[1][:30], (r[4] or SEM_MASCARA)[:100])
                    if chave in vistos:
                        continue
                    vistos.add(chave)
                    linhas.append((r[0], chave[0], chave[1], (r[2] or "")[:200], (r[3] or "")[:10] or None))
            conn = obter_conexao_escrita()
            try:
                conn.call_timeout = 120000
                cur = conn.cursor()
                # O custo congelado (saldo/congelar) mora em INV_ITEM.CUSTO: recarregar a base nao pode apaga-lo,
                # senao o saldo continua congelado e o "Valor do estoque" do painel fica todo zerado.
                cur.execute("SELECT COD_ITEM, MASCARA, CUSTO FROM INV_ITEM WHERE COD_EMPRESA = :1 AND CUSTO IS NOT NULL", [emp])
                custo_antigo = {(r[0], r[1]): r[2] for r in cur.fetchall()}
                cur.execute("DELETE FROM INV_ITEM WHERE COD_EMPRESA = :1", [emp])
                cur.executemany(
                    "INSERT INTO INV_ITEM (COD_EMPRESA, COD_ITEM, MASCARA, DESCRICAO, UNIDADE, CUSTO) VALUES (:1, :2, :3, :4, :5, :6)",
                    [(e, c, m, d or c, u, custo_antigo.get((c, m))) for (e, c, m, d, u) in linhas],
                )
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()
            resumo[str(emp)] = {"linhas": len(linhas), "codigos": len({l[1] for l in linhas}),
                                "comMascara": sum(1 for l in linhas if l[2] != SEM_MASCARA)}
        log_evento(f"Inventario: base de itens recarregada {resumo}", ip="servidor")
        return {"ok": True, "itensPorEmpresa": resumo}

    @app.post("/api/inventario/saldo/congelar")
    @rota_api
    def inventario_saldo_congelar(corpo: PedidoBase, x_senha_inventario: str | None = Header(default=None)):
        """Retrato do saldo e do custo do ERP, para acuracidade e diferenca em R$ no painel. Rodar com o ERP PARADO.
        O app nunca recebe estes dados. Pode ser repetido: substitui o retrato da empresa (nao mexe em contagens)."""
        exigir_senha_responsavel(x_senha_inventario)
        empresas = corpo.empresas or list(EMPRESAS_PERMITIDAS)
        if any(e not in EMPRESAS_PERMITIDAS for e in empresas):
            raise HTTPException(status_code=400, detail="Empresa inválida.")
        resumo = {}
        for emp in empresas:
            with db_cursor() as (_rconn, rcur):
                rcur.execute(SQL_SALDO_ERP, {"empresa_id": emp})
                linhas_saldo = rcur.fetchall()
                rcur.execute(SQL_CUSTO_ERP, {"empresa_id": emp})
                linhas_custo = rcur.fetchall()
            saldo, custo = montar_saldo_e_custo(linhas_saldo, linhas_custo)
            conn = obter_conexao_escrita()
            try:
                conn.call_timeout = 180000
                cur = conn.cursor()
                cur.execute("SELECT COUNT(*) FROM INV_ITEM WHERE COD_EMPRESA = :1", [emp])
                if cur.fetchone()[0] == 0:
                    raise HTTPException(status_code=409, detail=f"Empresa {emp}: gere a base de itens antes de congelar o saldo.")
                cur.execute("DELETE FROM INV_SALDO WHERE COD_EMPRESA = :1", [emp])
                cur.executemany(
                    "INSERT INTO INV_SALDO (COD_EMPRESA, COD_DEPOSITO, COD_ITEM, MASCARA, SLD_ERP) VALUES (:1, :2, :3, :4, :5)",
                    [(emp, dep, cod, masc, sld) for (cod, masc, dep), sld in saldo.items()])
                cur.execute("UPDATE INV_ITEM SET CUSTO = NULL WHERE COD_EMPRESA = :1", [emp])
                cur.executemany(
                    "UPDATE INV_ITEM SET CUSTO = :1 WHERE COD_EMPRESA = :2 AND COD_ITEM = :3 AND MASCARA = :4",
                    [(c, emp, cod, masc) for (cod, masc), c in custo.items()])
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()
            itens_saldo = {(c, m) for (c, m, _d) in saldo}
            resumo[str(emp)] = {"linhas": len(saldo), "depositos": len({d for (_c, _m, d) in saldo}),
                                "itens": len(itens_saldo),
                                "semCusto": sum(1 for k in itens_saldo if k not in custo)}
        log_evento(f"Inventario: saldo do ERP congelado {resumo}", ip="servidor")
        return {"ok": True, "saldoPorEmpresa": resumo}

    @app.get("/api/inventario/exportar")
    @rota_api
    def inventario_exportar(empresa: int, x_senha_inventario: str | None = Header(default=None)):
        """Lista COMPLETA de uma empresa para lancar no ERP, sem o limite de linhas do painel: certos, errados, aguardando
        3a, aceitos, nao contados (com saldo, final 0) e nao cadastrados. O navegador monta o .xlsx (uma aba por deposito)."""
        exigir_senha_responsavel(x_senha_inventario)
        if empresa not in EMPRESAS_PERMITIDAS:
            raise HTTPException(status_code=400, detail="Empresa inválida.")
        conn = obter_conexao_escrita()
        try:
            conn.call_timeout = 120000
            cur = conn.cursor()
            cur.execute(SQL_EXPORTACAO, {"empresa": empresa})
            linhas = cur.fetchall()
            cur.execute("SELECT COUNT(*) FROM INV_SALDO WHERE COD_EMPRESA = :1", [empresa])
            com_saldo = {empresa} if cur.fetchone()[0] else set()
        finally:
            conn.close()
        return {"empresa": empresa, "geradoEm": datetime.now().strftime("%Y-%m-%d %H:%M"),
                "cabecalho": CABECALHO_EXPORTACAO, "linhas": montar_linhas_exportacao(linhas, com_saldo)}

    @app.post("/api/inventario/aceite")
    @rota_api
    def inventario_aceite(corpo: Aceite, x_senha_inventario: str | None = Header(default=None)):
        """Aceite manual: o responsavel decide a quantidade final de um item que diverge entre 1a e 2a, sem fazer a 3a
        contagem. Vale por cima da 3a (se houver) e some sozinho se a 1a passar a bater com a 2a. Reversivel."""
        exigir_senha_responsavel(x_senha_inventario)
        if corpo.empresa not in EMPRESAS_PERMITIDAS:
            raise HTTPException(status_code=400, detail="Empresa inválida.")
        chave = [corpo.empresa, corpo.deposito, corpo.codItem, corpo.mascara]
        conn = obter_conexao_escrita()
        try:
            conn.call_timeout = 60000
            cur = conn.cursor()
            cur.execute("SELECT DIF FROM VW_INV_COMPARACAO WHERE COD_EMPRESA = :1 AND COD_DEPOSITO = :2 "
                        "AND COD_ITEM = :3 AND MASCARA = :4", chave)
            linha = cur.fetchone()
            if linha is None:
                raise HTTPException(status_code=404, detail="Item sem contagem neste depósito.")
            if linha[0] == 0:
                raise HTTPException(status_code=409, detail="A 1ª e a 2ª contagem já conferem; não precisa aceitar.")
            # Binds NOMEADOS: com posicionais, o oracledb conta cada repeticao de :n como um valor a mais (DPY-4009).
            cur.execute(
                """MERGE INTO INV_ACEITE a
                   USING (SELECT :emp e, :dep d, :cod i, :masc m FROM DUAL) x
                      ON (a.COD_EMPRESA = x.e AND a.COD_DEPOSITO = x.d AND a.COD_ITEM = x.i AND a.MASCARA = x.m)
                    WHEN MATCHED THEN UPDATE SET a.QTD = :qtd, a.MOTIVO = :motivo, a.DT_ACEITE = SYSTIMESTAMP
                    WHEN NOT MATCHED THEN INSERT (COD_EMPRESA, COD_DEPOSITO, COD_ITEM, MASCARA, QTD, MOTIVO)
                                          VALUES (x.e, x.d, x.i, x.m, :qtd, :motivo)""",
                {"emp": corpo.empresa, "dep": corpo.deposito, "cod": corpo.codItem, "masc": corpo.mascara,
                 "qtd": corpo.qtd, "motivo": (corpo.motivo or "").strip() or None})
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        log_evento(f"Inventario: aceite manual {chave} qtd={corpo.qtd}", ip="servidor")
        return {"ok": True}

    @app.post("/api/inventario/aceite/desfazer")
    @rota_api
    def inventario_aceite_desfazer(corpo: ChaveItem, x_senha_inventario: str | None = Header(default=None)):
        exigir_senha_responsavel(x_senha_inventario)
        conn = obter_conexao_escrita()
        try:
            conn.call_timeout = 60000
            cur = conn.cursor()
            cur.execute("DELETE FROM INV_ACEITE WHERE COD_EMPRESA = :1 AND COD_DEPOSITO = :2 AND COD_ITEM = :3 AND MASCARA = :4",
                        [corpo.empresa, corpo.deposito, corpo.codItem, corpo.mascara])
            apagados = cur.rowcount
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        log_evento(f"Inventario: aceite desfeito {corpo.empresa}/{corpo.deposito}/{corpo.codItem}", ip="servidor")
        return {"ok": True, "desfeitos": apagados}

    @app.post("/api/inventario/sync")
    @rota_api
    def inventario_sync(corpo: LoteSync, x_inventario_chave: str | None = Header(default=None)):
        exigir_chave_app(x_inventario_chave)
        if len(corpo.lancamentos) > MAX_LOTE_SYNC:
            raise HTTPException(status_code=413, detail=f"Envie no máximo {MAX_LOTE_SYNC} lançamentos por vez.")
        resultados = []
        validos = ler_depositos(db_cursor)
        conn = obter_conexao_escrita()
        try:
            conn.call_timeout = 120000
            cur = conn.cursor()
            for l in corpo.lancamentos:
                try:
                    status, motivo = processar_lancamento(cur, l, validos)
                except Exception as e:  # um lancamento ruim nao derruba o lote
                    status, motivo = "erro", str(e)[:200]
                r = {"idLocal": l.idLocal, "status": status}
                if motivo:
                    r["motivo"] = motivo
                resultados.append(r)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        return {"resultados": resultados}

    # ------------------------------------------------------------------------------------------------------------
    # Pagina do responsavel (/inventario) e painel em tempo real
    # ------------------------------------------------------------------------------------------------------------
    @app.get("/inventario", response_class=HTMLResponse)
    def pagina_inventario():
        return HTMLResponse((PASTA / "index.html").read_text(encoding="utf-8"), headers={"Cache-Control": "no-cache"})

    @app.get("/inventario/corredores", response_class=HTMLResponse)
    def pagina_corredores():
        # folhas com QR dos corredores (gera no navegador, sem consultar o banco)
        return HTMLResponse((PASTA / "corredores.html").read_text(encoding="utf-8"), headers={"Cache-Control": "no-cache"})

    @app.get("/api/inventario/painel")
    @rota_api
    def inventario_painel(x_senha_inventario: str | None = Header(default=None)):
        # Exige a senha do responsavel: o resultado das contagens nao pode chegar a quem conta (RN01/RN02).
        exigir_senha_responsavel(x_senha_inventario)
        conn = obter_conexao_escrita()
        try:
            conn.call_timeout = 60000
            cur = conn.cursor()

            def consulta(sql, colunas, binds=None):
                cur.execute(sql, binds or [])
                return [dict(zip(colunas, [_json(v) for v in linha])) for linha in cur.fetchall()]

            base = consulta(
                """SELECT COD_EMPRESA, COUNT(DISTINCT COD_ITEM), COUNT(*),
                          SUM(CASE WHEN MASCARA <> '-' THEN 1 ELSE 0 END)
                     FROM INV_ITEM GROUP BY COD_EMPRESA ORDER BY COD_EMPRESA""",
                ["empresa", "codigos", "linhas", "comMascara"])
            contagens = consulta(
                """SELECT NR_CONTAGEM, COUNT(*),
                          COUNT(DISTINCT COD_EMPRESA || '|' || COD_DEPOSITO || '|' || COD_ITEM || '|' || MASCARA),
                          COUNT(DISTINCT CONTADOR), MAX(DT_SYNC)
                     FROM INV_CONTAGEM WHERE CANCELADO = 'N' GROUP BY NR_CONTAGEM ORDER BY NR_CONTAGEM""",
                ["contagem", "lancamentos", "itens", "pessoas", "ultimoEnvio"])
            contagens_emp = consulta(
                """SELECT COD_EMPRESA, NR_CONTAGEM, COUNT(*),
                          COUNT(DISTINCT COD_DEPOSITO || '|' || COD_ITEM || '|' || MASCARA),
                          COUNT(DISTINCT CONTADOR), MAX(DT_SYNC)
                     FROM INV_CONTAGEM WHERE CANCELADO = 'N' GROUP BY COD_EMPRESA, NR_CONTAGEM
                    ORDER BY COD_EMPRESA, NR_CONTAGEM""",
                ["empresa", "contagem", "lancamentos", "itens", "pessoas", "ultimoEnvio"])
            cur.execute("SELECT COUNT(*) FROM INV_CONTAGEM WHERE CANCELADO = 'S'")
            cancelados = cur.fetchone()[0]
            cancelados_emp = consulta(
                "SELECT COD_EMPRESA, COUNT(*) FROM INV_CONTAGEM WHERE CANCELADO = 'S' GROUP BY COD_EMPRESA",
                ["empresa", "cancelados"])
            corredores = consulta(
                """SELECT * FROM (
                     SELECT COD_EMPRESA, COD_DEPOSITO, CORREDOR, NR_CONTAGEM, CONTADOR, COUNT(*),
                            COUNT(DISTINCT COD_ITEM || '|' || MASCARA), SUM(QTD), MAX(DT_SYNC)
                       FROM INV_CONTAGEM WHERE CANCELADO = 'N'
                      GROUP BY COD_EMPRESA, COD_DEPOSITO, CORREDOR, NR_CONTAGEM, CONTADOR
                      ORDER BY MAX(DT_SYNC) DESC) WHERE ROWNUM <= 300""",
                ["empresa", "deposito", "corredor", "contagem", "contador", "lancamentos", "itens", "qtd", "ultimoEnvio"])
            situacao = consulta(
                "SELECT SITUACAO, COUNT(*) FROM VW_INV_FINAL GROUP BY SITUACAO ORDER BY SITUACAO", ["situacao", "itens"])
            situacao_emp = consulta(
                "SELECT COD_EMPRESA, SITUACAO, COUNT(*) FROM VW_INV_FINAL GROUP BY COD_EMPRESA, SITUACAO ORDER BY COD_EMPRESA, SITUACAO",
                ["empresa", "situacao", "itens"])
            divergencias = consulta(
                """SELECT * FROM (
                     SELECT f.COD_EMPRESA, f.COD_DEPOSITO, f.COD_ITEM, f.MASCARA, f.QTD_1, f.QTD_2, f.QTD_3, f.SITUACAO,
                            f.QTD_FINAL, f.MOTIVO_ACEITE,
                            (SELECT MAX(i.DESCRICAO) FROM INV_ITEM i
                              WHERE i.COD_EMPRESA = f.COD_EMPRESA AND i.COD_ITEM = f.COD_ITEM) DESCRICAO
                       FROM VW_INV_FINAL f WHERE f.SITUACAO <> 'CONFERIDO'
                      ORDER BY ABS(f.DIF) DESC) WHERE ROWNUM <= 300""",
                ["empresa", "deposito", "codItem", "mascara", "qtd1", "qtd2", "qtd3", "situacao", "qtdFinal", "motivo", "descricao"])
            nao_cadastrados = consulta(
                """SELECT * FROM (
                     SELECT COD_EMPRESA, COD_DEPOSITO, COD_ITEM, DESC_DIGITADA, NR_CONTAGEM, QTD, LANCAMENTOS
                       FROM VW_INV_NAO_CADASTRADO ORDER BY COD_EMPRESA, COD_ITEM) WHERE ROWNUM <= 200""",
                ["empresa", "deposito", "codItem", "descricao", "contagem", "qtd", "lancamentos"])

            # ---- contagem final x retrato do saldo do ERP (so empresas com saldo congelado) -------------------------
            saldo = consulta(
                """SELECT s.COD_EMPRESA, COUNT(*), MAX(s.DT_CONGELADO),
                          (SELECT COUNT(*) FROM INV_ITEM i WHERE i.COD_EMPRESA = s.COD_EMPRESA AND NVL(i.CUSTO, 0) > 0)
                     FROM INV_SALDO s GROUP BY s.COD_EMPRESA ORDER BY s.COD_EMPRESA""",
                ["empresa", "linhas", "congeladoEm", "itensComCusto"])
            com_saldo = [s["empresa"] for s in saldo]
            resumo_dep, div_erp, nao_contados = [], [], []
            if com_saldo:
                filtro = "COD_EMPRESA IN (" + ",".join(str(int(e)) for e in com_saldo) + ")"
                resumo_dep = consulta(
                    f"""SELECT COD_EMPRESA, COD_DEPOSITO,
                               COUNT(CASE WHEN SLD_ERP <> 0 THEN 1 END),
                               NVL(SUM(CASE WHEN SLD_ERP <> 0 THEN VLR_ERP END), 0),
                               COUNT(CASE WHEN QTD_FINAL IS NOT NULL AND (SLD_ERP <> 0 OR QTD_FINAL <> 0) THEN 1 END),
                               COUNT(CASE WHEN QTD_FINAL IS NOT NULL AND (SLD_ERP <> 0 OR QTD_FINAL <> 0) AND DIF_QTD = 0 THEN 1 END),
                               NVL(SUM(CASE WHEN DIF_QTD > 0 THEN DIF_VLR END), 0),
                               NVL(SUM(CASE WHEN DIF_QTD < 0 THEN DIF_VLR END), 0),
                               NVL(SUM(CASE WHEN QTD_FINAL IS NOT NULL THEN VLR_ERP END), 0),
                               COUNT(CASE WHEN SITUACAO = 'AGUARDA 3A' THEN 1 END),
                               NVL(SUM(CASE WHEN SITUACAO = 'AGUARDA 3A' THEN VLR_ERP END), 0),
                               COUNT(CASE WHEN SITUACAO = 'NAO CONTADO' AND SLD_ERP <> 0 THEN 1 END),
                               NVL(SUM(CASE WHEN SITUACAO = 'NAO CONTADO' THEN VLR_ERP END), 0)
                          FROM VW_INV_ERP WHERE {filtro}
                         GROUP BY COD_EMPRESA, COD_DEPOSITO ORDER BY COD_EMPRESA, COD_DEPOSITO""",
                    ["empresa", "deposito", "itensErp", "valorErp", "avaliados", "iguais", "sobraVlr", "faltaVlr",
                     "valorErpAvaliado", "aguarda3", "aguarda3Vlr", "naoContados", "naoContadosVlr"])
                div_erp = consulta(
                    # Todo aceite manual entra (mesmo batendo com o ERP, para ficar visivel e revisavel) e nao e cortado pelo
                    # limite de 500: o corte pega as maiores diferencas depois deles. A ordem final e por valor.
                    f"""SELECT * FROM (
                         SELECT * FROM (
                           SELECT e.COD_EMPRESA, e.COD_DEPOSITO, e.COD_ITEM, e.MASCARA, e.SLD_ERP, e.QTD_FINAL, e.DIF_QTD,
                                  e.CUSTO, e.DIF_VLR, e.SITUACAO,
                                  (SELECT MAX(i.DESCRICAO) FROM INV_ITEM i
                                    WHERE i.COD_EMPRESA = e.COD_EMPRESA AND i.COD_ITEM = e.COD_ITEM) DESCRICAO
                             FROM VW_INV_ERP e
                            WHERE e.{filtro} AND e.QTD_FINAL IS NOT NULL AND (e.DIF_QTD <> 0 OR e.SITUACAO = 'ACEITO')
                            ORDER BY CASE WHEN e.SITUACAO = 'ACEITO' THEN 0 ELSE 1 END,
                                     ABS(e.DIF_VLR) DESC, ABS(e.DIF_QTD) DESC) WHERE ROWNUM <= 500)
                         ORDER BY ABS(DIF_VLR) DESC, ABS(DIF_QTD) DESC""",
                    ["empresa", "deposito", "codItem", "mascara", "sldErp", "qtdFinal", "difQtd", "custo", "difVlr",
                     "situacao", "descricao"])
                nao_contados = consulta(
                    f"""SELECT * FROM (
                         SELECT e.COD_EMPRESA, e.COD_DEPOSITO, e.COD_ITEM, e.MASCARA, e.SLD_ERP, e.CUSTO, e.VLR_ERP,
                                (SELECT MAX(i.DESCRICAO) FROM INV_ITEM i
                                  WHERE i.COD_EMPRESA = e.COD_EMPRESA AND i.COD_ITEM = e.COD_ITEM) DESCRICAO
                           FROM VW_INV_ERP e
                          WHERE e.{filtro} AND e.SITUACAO = 'NAO CONTADO' AND e.SLD_ERP <> 0
                          ORDER BY e.VLR_ERP DESC) WHERE ROWNUM <= 300""",
                    ["empresa", "deposito", "codItem", "mascara", "sldErp", "custo", "valorErp", "descricao"])
        finally:
            conn.close()

        # Nomes reais (empresas e depositos) vindos do ERP; se o ERP nao responder o painel segue com os codigos.
        empresas_nomes, depositos_nomes = [], []
        try:
            with db_cursor() as (_c, rcur):
                rcur.execute("SELECT COD_EMP, COALESCE(NOME_FAN, RAZAO_SOCIAL) FROM FOCCO3I.TEMPRESAS "
                             "WHERE COD_EMP IN (1, 3, 5) ORDER BY COD_EMP")
                empresas_nomes = [{"id": int(r[0]), "nome": r[1]} for r in rcur.fetchall()]
            for emp, lista in ler_depositos(db_cursor).items():
                depositos_nomes += [{"empresa": emp, "codigo": c, "descricao": d} for c, d in lista.items()]
        except Exception:
            pass

        for r in resumo_dep:
            r.update(calcular_kpis([r]))
        kpis = {
            "total": calcular_kpis(resumo_dep) if resumo_dep else None,
            "porEmpresa": [{"empresa": e, **calcular_kpis([r for r in resumo_dep if r["empresa"] == e])}
                           for e in com_saldo],
        }
        return {"geradoEm": datetime.now().strftime("%H:%M:%S"), "base": base, "contagens": contagens,
                "cancelados": cancelados, "corredores": corredores, "situacao": situacao,
                "contagensPorEmpresa": contagens_emp, "canceladosPorEmpresa": cancelados_emp,
                "situacaoPorEmpresa": situacao_emp,
                "divergencias": divergencias, "naoCadastrados": nao_cadastrados,
                "empresas": empresas_nomes, "depositos": depositos_nomes,
                "saldo": saldo, "kpis": kpis, "porDeposito": resumo_dep,
                "divergenciasErp": div_erp, "naoContados": nao_contados}

def _json(v):
    """Valores do Oracle -> JSON (datas como texto, Decimal como numero)."""
    if hasattr(v, "strftime"):
        return v.strftime("%d/%m %H:%M:%S")
    return float(v) if v.__class__.__name__ == "Decimal" else v

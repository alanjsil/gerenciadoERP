"""App de Contagem de Inventario (SDD v0.2): rotas /api/inventario/*.

Modulo independente do Gerenciador: NAO importa oracle_server nem main (regra do projeto para arquivos de rotas).
O main.py so faz:

    import inventario_rotas
    inventario_rotas.registrar(app, rota_api=rota_api, log_evento=log_evento, db_cursor=db_cursor,
                               obter_conexao_escrita=lambda: _consumo_pool_obter().acquire())

Duas conexoes, de proposito:
  - leitura (`db_cursor`, usuario de consulta, FOCCO3I): depositos e a base de itens do ERP;
  - escrita (`obter_conexao_escrita`, pool do MAZI_CONSUMO): tabelas INV_ITEM / INV_CONTAGEM (inventario_schema.sql).

Regras: o app NUNCA recebe saldo do ERP (contagem cega). O envio e' idempotente por ID_LOCAL (UNIQUE no banco).
Contador nao tem login do Focco: informa so o nome; a rede e' a interna. Opcionalmente, INVENTARIO_CHAVE no .env
exige o header X-Inventario-Chave (a mesma chave vai no app). Operacoes do responsavel (gerar a base) exigem
INVENTARIO_SENHA no header X-Senha-Inventario.

Mascara: item configuravel tem uma linha em INV_ITEM por mascara ativa (FOCCO3I.TMASC_ITEM); item comum usa MASCARA = '-'.
Quando o item tem mascaras, a contagem so vale com uma delas (o app obriga e o servidor confere).

Rotas:
  GET  /inventario                              pagina do responsavel (inventario/index.html): base + resultados ao vivo
  GET  /api/inventario/depositos?empresa_id=    -> [{codigo, descricao}]
  GET  /api/inventario/itens?empresa_id=        -> {empresaId, count, itens:[{codItem, mascara, descricao, unidade}]}
  POST /api/inventario/base/gerar               (senha) {empresas:[1,3]} recarrega INV_ITEM a partir do ERP
  POST /api/inventario/sync                     {lancamentos:[...]} -> {resultados:[{idLocal, status, motivo?}]}
  GET  /api/inventario/painel                   (senha) base, progresso, pessoas, divergencias, nao cadastrados
"""
import hmac
import os
import re
from datetime import datetime
from pathlib import Path

from fastapi import Header, HTTPException
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field

PASTA = Path(__file__).resolve().parent / "inventario"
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


def processar_lancamento(cur, l: Lancamento) -> tuple[str, str | None]:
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


def registrar(app, *, rota_api, log_evento, db_cursor, obter_conexao_escrita) -> None:

    @app.get("/api/inventario/depositos")
    @rota_api
    def inventario_depositos(empresa_id: int, x_inventario_chave: str | None = Header(default=None)):
        exigir_chave_app(x_inventario_chave)
        if empresa_id not in EMPRESAS_PERMITIDAS:
            raise HTTPException(status_code=400, detail="Empresa inválida.")
        with db_cursor() as (conn, cursor):
            cursor.execute(
                "SELECT COD_ALMOX, DESCRICAO FROM FOCCO3I.TALMOXARIFADOS WHERE EMPR_ID = :e ORDER BY COD_ALMOX",
                {"e": empresa_id},
            )
            return [{"codigo": str(r[0]), "descricao": r[1] or ""} for r in cursor.fetchall()]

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
                cur.execute("DELETE FROM INV_ITEM WHERE COD_EMPRESA = :1", [emp])
                cur.executemany(
                    "INSERT INTO INV_ITEM (COD_EMPRESA, COD_ITEM, MASCARA, DESCRICAO, UNIDADE) VALUES (:1, :2, :3, :4, :5)",
                    [(e, c, m, d or c, u) for (e, c, m, d, u) in linhas],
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

    @app.post("/api/inventario/sync")
    @rota_api
    def inventario_sync(corpo: LoteSync, x_inventario_chave: str | None = Header(default=None)):
        exigir_chave_app(x_inventario_chave)
        if len(corpo.lancamentos) > MAX_LOTE_SYNC:
            raise HTTPException(status_code=413, detail=f"Envie no máximo {MAX_LOTE_SYNC} lançamentos por vez.")
        resultados = []
        conn = obter_conexao_escrita()
        try:
            conn.call_timeout = 120000
            cur = conn.cursor()
            for l in corpo.lancamentos:
                try:
                    status, motivo = processar_lancamento(cur, l)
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
            cur.execute("SELECT COUNT(*) FROM INV_CONTAGEM WHERE CANCELADO = 'S'")
            cancelados = cur.fetchone()[0]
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
            divergencias = consulta(
                """SELECT * FROM (
                     SELECT f.COD_EMPRESA, f.COD_DEPOSITO, f.COD_ITEM, f.MASCARA, f.QTD_1, f.QTD_2, f.QTD_3, f.SITUACAO,
                            (SELECT MAX(i.DESCRICAO) FROM INV_ITEM i
                              WHERE i.COD_EMPRESA = f.COD_EMPRESA AND i.COD_ITEM = f.COD_ITEM) DESCRICAO
                       FROM VW_INV_FINAL f WHERE f.SITUACAO <> 'CONFERIDO'
                      ORDER BY ABS(f.DIF) DESC) WHERE ROWNUM <= 300""",
                ["empresa", "deposito", "codItem", "mascara", "qtd1", "qtd2", "qtd3", "situacao", "descricao"])
            nao_cadastrados = consulta(
                """SELECT * FROM (
                     SELECT COD_EMPRESA, COD_DEPOSITO, COD_ITEM, DESC_DIGITADA, NR_CONTAGEM, QTD, LANCAMENTOS
                       FROM VW_INV_NAO_CADASTRADO ORDER BY COD_EMPRESA, COD_ITEM) WHERE ROWNUM <= 200""",
                ["empresa", "deposito", "codItem", "descricao", "contagem", "qtd", "lancamentos"])
        finally:
            conn.close()
        return {"geradoEm": datetime.now().strftime("%H:%M:%S"), "base": base, "contagens": contagens,
                "cancelados": cancelados, "corredores": corredores, "situacao": situacao,
                "divergencias": divergencias, "naoCadastrados": nao_cadastrados}


def _json(v):
    """Valores do Oracle -> JSON (datas como texto, Decimal como numero)."""
    if hasattr(v, "strftime"):
        return v.strftime("%d/%m %H:%M:%S")
    return float(v) if v.__class__.__name__ == "Decimal" else v

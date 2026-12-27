# -*- coding: utf-8 -*-
"""Inventario (PCP) - contagem de inventario: painel do responsavel em /inventario/ e API do app de contagem.

Veio do Gerenciador de Suprimentos ("Atualizacao 30", SDD v0.2) e foi separado para o PCP no modelo dos outros
paineis do portal: pasta propria (C:\\sites\\portal\\Pcp\\Inventario), carregada pelo oracle_server.py, sem importar
main nem oracle_server. As regras de contagem, comparacao com o ERP e exportacao sao as do pacote original.

ACESSO
  Painel (/inventario/...): pelo Portal Corporativo, sistema "pcp-inventario" (sem telas por empresa).
    "ver"    = painel, exportacoes e folhas de QR;
    "editar" = gerar/recarregar a base, congelar o saldo do ERP e aceite manual.
  A pessoa entra pelo card: /_core/passe.asp?sistema=pcp-inventario&ir=/inventario/entrar. Sessao de 8 h (INV_SESSAO_MINUTOS).
  Substitui a senha do responsavel do pacote original (INVENTARIO_SENHA nao e mais usada).
  App de contagem (celular): /api/inventario/depositos, /itens e /sync, sem login do portal (contador informa so o nome;
  rede interna). Opcional: INVENTARIO_CHAVE no .env exige o header X-Inventario-Chave (a mesma chave vai no app).
  O app NUNCA recebe saldo nem custo do ERP (contagem cega). O envio e' idempotente por ID_LOCAL (UNIQUE no banco).

CONEXOES
  leitura  : FOCCO_CONSULTA (METAS_DB_USER / METAS_DB_PASS, SELECT ANY TABLE): FOCCO3I e MAZI_CONSUMO.INV_* / VW_INV_*.
             Outro usuario: INV_LEITURA_USER / INV_LEITURA_PASS. Sem nenhum, usa o db_cursor do Gerenciador;
  escrita  : usuario MAZI_CONSUMO (dono das tabelas INV_*), DB_CONSUMO_USER / DB_CONSUMO_PASSWORD no .env
             (os mesmos nomes do Consumo de Componentes). Sem eles o painel abre, mas gerar base, congelar saldo,
             aceite e o envio do app respondem "gravacao desativada".

Mascara: item configuravel tem uma linha em INV_ITEM por mascara ativa (FOCCO3I.TMASC_ITEM); item comum usa MASCARA = '-'.
Quando o item tem mascaras, a contagem so vale com uma delas (o app obriga e o servidor confere).

Rotas:
  GET  /inventario/                     painel do responsavel (paginas/index.html): base + resultados ao vivo
  GET  /inventario/corredores           folhas de corredor com QR (paginas/corredores.html), para imprimir
  GET  /inventario/entrar?passe=        chegada pelo portal (abre a sessao)
  GET  /inventario/api/painel           (ver) base, progresso, pessoas, divergencias, nao cadastrados, acuracidade, R$
  GET  /inventario/api/nao-contados?empresa=&deposito=  (ver) itens com saldo e sem contagem (todos os do filtro)
  GET  /inventario/api/exportar?empresa (ver) lista completa de uma empresa (o navegador monta o .xlsx)
  POST /inventario/api/base/gerar       (editar) {empresas:[1,3]} recarrega INV_ITEM a partir do ERP
  POST /inventario/api/saldo/congelar   (editar) {empresas:[1,3]} grava o retrato do saldo e do custo do ERP
  POST /inventario/api/aceite           (editar) aceite manual; /inventario/api/aceite/desfazer desfaz
  POST /inventario/api/lancamento/editar (editar) corrige quantidade e/ou deposito de um lancamento: o original e'
                                        cancelado e entram linhas novas; motivo obrigatorio (edicoes.jsonl)
  POST /inventario/api/zerar            (excluir) {empresa, confirmacao:"ZERAR"} apaga contagens, aceites, saldo e base
                                        da empresa; contagem de antes disso reenviada pelo celular e' recusada
  GET  /inventario/api/ajustes?empresa= (editar) plano de ajustes no Focco (inventario_ajustes.py)
  POST /inventario/api/ajustes/executar (editar) grava transferencias e acertos para mais, com usuario/senha do banco
  GET  /api/inventario/depositos?empresa_id=   (app) depositos REAIS e ativos do ERP (COD_ALMOX)
  GET  /api/inventario/itens?empresa_id=       (app) {empresaId, count, itens:[{codItem, mascara, descricao, unidade}]}
  POST /api/inventario/sync                    (app) {lancamentos:[...]} -> {resultados:[{idLocal, status, motivo?}]}
                                               (recusa deposito que nao existe no ERP: 01 e 001 nao valem se o real e' 1)
"""
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from fastapi import Header, HTTPException
from pydantic import BaseModel, Field

PASTA = Path(__file__).resolve().parent / "paginas"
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

class EdicaoLancamento(BaseModel):
    idLocal: str = Field(min_length=8, max_length=36)
    deposito: str = Field(min_length=1, max_length=10)
    qtd: float = Field(ge=0, le=999999999)          # quantidade no deposito escolhido
    resto: float | None = Field(default=None, ge=0, le=999999999)  # so ao mover: o que fica no deposito atual
    motivo: str = Field(max_length=200)

class PedidoZerar(BaseModel):
    empresa: int
    confirmacao: str = Field(max_length=20)

# Zerar o inventario de uma empresa (nivel "excluir"): apaga base, saldo congelado, contagens e aceites dela no
# MAZI_CONSUMO. Guarda QUANDO zerou num arquivo: contagem com data de antes disso que um celular reenviar e' recusada
# (senao o teste apagado voltava na proxima sincronizacao).
def arquivo_zerados() -> Path:
    return Path(os.environ.get("INV_ZERADOS_ARQ") or r"C:\sites\portal-dados\inventario\zerados.json")

def ler_zerados() -> dict:
    """{empresa (int): datetime} da ultima vez que cada empresa foi zerada."""
    try:
        bruto = json.loads(arquivo_zerados().read_text(encoding="utf-8"))
        return {int(k): datetime.strptime(v, "%Y-%m-%d %H:%M:%S") for k, v in bruto.items()}
    except (OSError, ValueError, TypeError, AttributeError):
        return {}

def gravar_zerado(empresa: int, quando: datetime) -> None:
    z = {str(k): v.strftime("%Y-%m-%d %H:%M:%S") for k, v in ler_zerados().items()}
    z[str(empresa)] = quando.strftime("%Y-%m-%d %H:%M:%S")
    arq = arquivo_zerados()
    arq.parent.mkdir(parents=True, exist_ok=True)
    tmp = arq.with_suffix(".tmp")
    tmp.write_text(json.dumps(z, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, arq)

# Edicoes de lancamento feitas no painel: quem, quando, por que, de onde para onde. Fica num arquivo (como o historico
# dos ajustes no Focco) porque a INV_CONTAGEM nao tem coluna para isso; o lancamento original continua no banco, cancelado.
_trava_edicoes = threading.Lock()

def arquivo_edicoes() -> Path:
    return Path(os.environ.get("INV_EDICOES_ARQ") or r"C:\sites\portal-dados\inventario\edicoes.jsonl")

def gravar_edicao(registro: dict) -> None:
    arq = arquivo_edicoes()
    with _trava_edicoes:
        arq.parent.mkdir(parents=True, exist_ok=True)
        with arq.open("a", encoding="utf-8") as f:
            f.write(json.dumps(registro, ensure_ascii=False) + "\n")
            f.flush()
            os.fsync(f.fileno())

def ler_edicoes() -> list:
    try:
        texto = arquivo_edicoes().read_text(encoding="utf-8")
    except OSError:
        return []
    saida = []
    for linha in texto.splitlines():
        try:
            saida.append(json.loads(linha))
        except ValueError:
            continue
    return saida

def planejar_edicao(dep_atual: str, qtd_atual: float, dep_novo: str, qtd: float, resto: float | None) -> list:
    """[(deposito, quantidade)] das linhas novas que substituem o lancamento. ValueError com o motivo da recusa.
    Mesmo deposito: corrige a quantidade. Outro deposito: `qtd` vai para la e `resto` fica no atual (0 = vai tudo)."""
    for v in (qtd, resto):
        if v is not None and round(v, 3) != v:
            raise ValueError("Quantidade com mais de 3 casas decimais.")
    if dep_novo == dep_atual:
        if resto:
            raise ValueError("Escolha outro depósito para dividir a quantidade.")
        if qtd == qtd_atual:
            raise ValueError("Nada mudou: altere a quantidade ou o depósito.")
        return [(dep_atual, qtd)]
    if qtd <= 0:
        raise ValueError("Informe a quantidade que vai para o outro depósito.")
    if resto is None:
        raise ValueError("Informe quanto fica no depósito atual (0 se for tudo).")
    return [(dep_novo, qtd)] + ([(dep_atual, resto)] if resto > 0 else [])

def _chave_ok(recebida, esperada: str) -> bool:
    return hmac.compare_digest(str(recebida or ""), esperada)

def exigir_chave_app(x_inventario_chave) -> None:
    esperada = (os.environ.get("INVENTARIO_CHAVE") or "").strip()
    if esperada and not _chave_ok(x_inventario_chave, esperada):
        raise HTTPException(status_code=401, detail="Chave do app de inventário inválida.")

SISTEMA = "pcp-inventario"          # codigo do sistema no catalogo do Portal Corporativo
NIVEIS = ("ver", "editar", "excluir")
ORDEM_NIVEL = {"ver": 1, "editar": 2, "excluir": 3}

def ler_passe(pasta, codigo, sistema):
    """Le e APAGA o passe gravado pelo portal (/_core/passe.asp). Uso unico. {"usuario","nome","nivel"} ou None."""
    if not re.fullmatch(r"[a-z0-9]{24,80}", codigo or ""):
        return None
    arq = Path(pasta) / f"{codigo}.txt"
    try:
        dados = arq.read_bytes()
    except OSError:
        return None
    try:
        arq.unlink()
    except OSError:
        return None
    for enc in ("utf-16", "utf-8-sig", "cp1252"):
        try:
            txt = dados.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        return None
    partes = txt.strip().split("|")
    if len(partes) != 5:
        return None
    usuario, nome, sis, nivel, expira = [p.strip() for p in partes]
    if sis != sistema or nivel not in NIVEIS or not usuario:
        return None
    try:
        if datetime.strptime(expira, "%Y%m%d%H%M%S") < datetime.now():
            return None
    except ValueError:
        return None
    return {"usuario": usuario, "nome": nome or usuario, "nivel": nivel}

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
    cur.execute("SELECT MASCARA FROM MAZI_CONSUMO.INV_ITEM WHERE COD_EMPRESA = :1 AND COD_ITEM = :2",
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

def processar_lancamento(cur, l: Lancamento, depositos_validos: dict | None = None,
                         zerados: dict | None = None) -> tuple[str, str | None]:
    """Grava um lancamento. Devolve (status, motivo). status: ok | duplicado | cancelado | rejeitado.
    zerados: {empresa: datetime} (ler_zerados) - contagem feita antes de a empresa ser zerada e' recusada.
    Nao faz commit (o chamador comita o lote)."""
    motivo = validar_lancamento(l)
    if motivo:
        return "rejeitado", motivo
    try:
        dt = converter_data(l.dtRegistro)
    except ValueError:
        return "rejeitado", "dtRegistro inválido."
    zerado = (zerados or {}).get(l.codEmpresa)
    if zerado is not None and dt < zerado:
        return "rejeitado", (f"Contagem de {dt:%d/%m/%Y %H:%M}, antes de o inventário da empresa {l.codEmpresa} ser zerado "
                             f"({zerado:%d/%m/%Y %H:%M}): descartada. Limpe as contagens antigas do celular.")

    contador = normalizar_contador(l.contador)
    cur.execute("SELECT CANCELADO FROM MAZI_CONSUMO.INV_CONTAGEM WHERE ID_LOCAL = :1", [l.idLocal])
    existente = cur.fetchone()
    if existente is not None:
        # Reenvio: so muda de ativo para cancelado (cancelar = marcar; nunca apagar)
        if l.cancelado and existente[0] == "N":
            cur.execute(
                "UPDATE MAZI_CONSUMO.INV_CONTAGEM SET CANCELADO = 'S', DT_CANCELAMENTO = SYSTIMESTAMP WHERE ID_LOCAL = :1",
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
            """SELECT 1 FROM MAZI_CONSUMO.INV_CONTAGEM
                WHERE COD_EMPRESA = :1 AND COD_DEPOSITO = :2 AND CORREDOR = :3
                  AND CONTADOR = :4 AND NR_CONTAGEM = :5 AND CANCELADO = 'N' AND ROWNUM = 1""",
            [l.codEmpresa, l.codDeposito.strip(), l.corredor.strip(), contador, outra],
        )
        if cur.fetchone() is not None:
            return "rejeitado", f"{contador} já fez a {outra}ª contagem deste corredor; a 1ª e a 2ª precisam de pessoas diferentes."

    cur.execute(
        """INSERT INTO MAZI_CONSUMO.INV_CONTAGEM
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

ORIGEM_SO_1A = "Só 1ª (2ª copiada)"

def classificar_exportacao(situacao, dif_qtd, nao_cadastrado: bool, tem_saldo_congelado: bool, copiada_2: bool = False):
    """(status, origem) de uma linha da exportacao. Funcao pura (testavel).
    Status: CERTO | ERRADO | AGUARDA DECISAO | NAO CONTADO | NAO CADASTRADO | SEM SALDO ERP (empresa sem saldo congelado).
    Desvio 12/2026: CONFERIDO com a 2a copiada da 1a (COPIADA_2 = 'S') sai com a origem "So 1a (2a copiada)"; o item que
    diverge e ainda nao foi decidido (SITUACAO interna "AGUARDA 3A") sai como AGUARDA DECISAO (aceite manual ou 3a)."""
    origem = {"CONFERIDO": ORIGEM_SO_1A if copiada_2 else "1ª = 2ª", "DECIDIDO NA 3A": "3ª contagem",
              "ACEITO": "Aceito manual"}.get(situacao, "")
    if nao_cadastrado:
        return "NAO CADASTRADO", origem
    if situacao == "NAO CONTADO":
        return "NAO CONTADO", ""
    if situacao == "AGUARDA 3A":
        return "AGUARDA DECISAO", ""
    if not tem_saldo_congelado:
        return "SEM SALDO ERP", origem
    return ("CERTO" if not dif_qtd else "ERRADO"), origem

def _n(v):
    return None if v is None else round(float(v), 4)

def montar_linhas_exportacao(linhas: list, empresas_com_saldo: set) -> list:
    """Linhas do SQL de exportacao -> linhas prontas para a planilha (mesma ordem de CABECALHO_EXPORTACAO). Pura (testavel).
    Item NAO CONTADO (tem saldo no ERP e ninguem achou) vira quantidade final 0: a diferenca e' o saldo inteiro a baixar.
    Item que ainda aguarda decisao (aceite ou 3a) fica sem quantidade final (pendente).
    A 19a coluna (opcional) e' COPIADA_2 ('S' = so a 1a contagem; desvio 12/2026)."""
    saida = []
    for linha in linhas:
        (emp, dep, cod, masc, desc, unid, nao_cad, sld, q1, q2, q3, final, dif, custo, vlr_erp, dif_vlr, sit,
         motivo) = linha[:18]
        copiada = len(linha) > 18 and linha[18] == "S"
        status, origem = classificar_exportacao(sit, dif, nao_cad == "S", emp in empresas_com_saldo, copiada)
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
       NVL((SELECT MAX(i.DESCRICAO) FROM MAZI_CONSUMO.INV_ITEM i WHERE i.COD_EMPRESA = e.COD_EMPRESA AND i.COD_ITEM = e.COD_ITEM),
           (SELECT MAX(c.DESC_DIGITADA) FROM MAZI_CONSUMO.INV_CONTAGEM c
             WHERE c.COD_EMPRESA = e.COD_EMPRESA AND c.COD_ITEM = e.COD_ITEM AND c.NAO_CADASTRADO = 'S')) DESCRICAO,
       (SELECT MAX(i.UNIDADE) FROM MAZI_CONSUMO.INV_ITEM i WHERE i.COD_EMPRESA = e.COD_EMPRESA AND i.COD_ITEM = e.COD_ITEM) UNIDADE,
       CASE WHEN EXISTS (SELECT 1 FROM MAZI_CONSUMO.INV_CONTAGEM c
                          WHERE c.COD_EMPRESA = e.COD_EMPRESA AND c.COD_DEPOSITO = e.COD_DEPOSITO AND c.COD_ITEM = e.COD_ITEM
                            AND c.MASCARA = e.MASCARA AND c.NAO_CADASTRADO = 'S' AND c.CANCELADO = 'N')
            THEN 'S' ELSE 'N' END NAO_CAD,
       e.SLD_ERP, e.QTD_1, e.QTD_2, e.QTD_3, e.QTD_FINAL, e.DIF_QTD, e.CUSTO, e.VLR_ERP, e.DIF_VLR, e.SITUACAO,
       (SELECT MAX(a.MOTIVO) FROM MAZI_CONSUMO.INV_ACEITE a
         WHERE a.COD_EMPRESA = e.COD_EMPRESA AND a.COD_DEPOSITO = e.COD_DEPOSITO
           AND a.COD_ITEM = e.COD_ITEM AND a.MASCARA = e.MASCARA
           AND e.SITUACAO = 'ACEITO') MOTIVO,
       e.COPIADA_2
  FROM MAZI_CONSUMO.VW_INV_ERP e
 WHERE e.COD_EMPRESA = :empresa AND NOT (e.SITUACAO = 'NAO CONTADO' AND e.SLD_ERP = 0)
 ORDER BY e.COD_EMPRESA, TO_NUMBER(REGEXP_SUBSTR(e.COD_DEPOSITO, '^\\d+')), e.COD_DEPOSITO, e.COD_ITEM, e.MASCARA"""

class _ConexaoLeitura:
    """Conexao do db_cursor do Gerenciador (usuario de consulta) com a mesma cara de uma conexao do pool:
    .cursor(), .close(), .call_timeout. Usada para ler as tabelas INV_* sem precisar do usuario de escrita."""

    def __init__(self, db_cursor, timeout_ms):
        self._cm = db_cursor(timeout_ms)
        self._conn, self._cur = self._cm.__enter__()

    def cursor(self):
        return self._cur

    @property
    def call_timeout(self):
        return self._conn.call_timeout

    @call_timeout.setter
    def call_timeout(self, v):
        self._conn.call_timeout = v

    def close(self):
        self._cm.__exit__(None, None, None)

def criar_router_inventario(db_cursor, log_evento=None, rota_api=None):
    """Router do Inventario: painel /inventario/ (acesso pelo portal) e API do app /api/inventario/*."""
    import oracledb
    from fastapi import APIRouter, Request
    from fastapi.responses import HTMLResponse, RedirectResponse, JSONResponse, FileResponse

    E = os.environ
    if rota_api is None:
        rota_api = lambda f: f  # noqa: E731

    def _log(msg, ip="servidor", erro=False):
        if log_evento:
            try:
                log_evento(f"[inventario] {msg}", ip=ip, erro=erro)
                return
            except Exception:
                pass
        print(f"[inventario] {msg}", file=sys.stderr)

    # ---- sessao pelo portal (mesmo esquema do Apontamentos / Estoque Diario) --------------------------------------
    PASSES = E.get("PORTAL_PASSES") or r"C:\sites\portal-dados\passes"
    URL_PORTAL = (E.get("PORTAL_URL") or "http://portalcorporativo.mazi.com.br:8090").rstrip("/")
    ENTRADA = f"{URL_PORTAL}/_core/passe.asp?sistema={SISTEMA}&ir=/inventario/entrar"
    SESSAO_SEG = int(E.get("INV_SESSAO_MINUTOS") or 480) * 60
    SEGURO = E.get("METAS_COOKIE_SEGURO", "0") == "1"
    COOKIE = "inv_sessao"
    ch = E.get("INV_CHAVE_SESSAO") or ""
    if len(ch) >= 32:
        CHAVE = ch.encode()
    elif len(E.get("FECHAMENTO_CHAVE_SESSAO") or "") >= 32:
        CHAVE = hmac.new(E["FECHAMENTO_CHAVE_SESSAO"].encode(), SISTEMA.encode(), hashlib.sha256).hexdigest().encode()
    else:
        CHAVE = b""
    acesso_ok = len(CHAVE) >= 32
    if not acesso_ok:
        _log("INV_CHAVE_SESSAO (ou FECHAMENTO_CHAVE_SESSAO) ausente no .env - painel /inventario bloqueado", erro=True)
    CAB = {"Cache-Control": "no-store"}

    def _b64(s):
        return base64.urlsafe_b64encode(s.encode("utf-8")).decode().rstrip("=")

    def _deb64(s):
        return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4)).decode("utf-8")

    def gerar_token(sess):
        corpo = f"{secrets.token_urlsafe(12)}.{_b64(sess['nivel'] + '|' + str(sess['ts']))}.{_b64(sess['usuario'] + '|' + sess['nome'])}"
        return corpo + "." + hmac.new(CHAVE, corpo.encode(), hashlib.sha256).hexdigest()

    def ler_sessao(req):
        """{"usuario","nome","nivel"} se o cookie e' valido e nao venceu; senao None."""
        if not acesso_ok:
            return None
        try:
            rnd, niv, quem, sig = (req.cookies.get(COOKIE) or "").split(".")
            corpo = f"{rnd}.{niv}.{quem}"
            if not hmac.compare_digest(sig, hmac.new(CHAVE, corpo.encode(), hashlib.sha256).hexdigest()):
                return None
            nivel, ts = _deb64(niv).split("|", 1)
            if nivel not in NIVEIS or time.time() - int(ts) >= SESSAO_SEG:
                return None
            usuario, nome = _deb64(quem).split("|", 1)
            return {"usuario": usuario, "nome": nome, "nivel": nivel}
        except Exception:
            return None

    def exigir_sessao(req, nivel="ver"):
        """Sessao com pelo menos `nivel`. 403 (nao 401: atras do IIS o 401 abriria a janela de senha)."""
        s = ler_sessao(req)
        if not s:
            raise HTTPException(status_code=403, detail={"erro": "sessao", "entrar": ENTRADA,
                                                         "mensagem": "Sessão vencida. Abrindo pelo portal..."})
        if ORDEM_NIVEL[s["nivel"]] < ORDEM_NIVEL[nivel]:
            raise HTTPException(status_code=403, detail=f"Seu acesso ao Inventário não permite esta operação. "
                                                        f"Peça nível \"{nivel}\" ao TI.")
        return s

    # ---- conexoes ---------------------------------------------------------------------------------------------
    ESCR_USER = E.get("INV_DB_USER") or E.get("DB_CONSUMO_USER")
    ESCR_PASS = E.get("INV_DB_PASS") or E.get("DB_CONSUMO_PASSWORD")

    def _dsn():
        porta = int(E.get("DB_PORT") or 1521)
        return (oracledb.makedsn(E["DB_HOST"], porta, sid=E["DB_SID"]) if E.get("DB_SID")
                else oracledb.makedsn(E["DB_HOST"], porta, service_name=E.get("DB_SERVICE_NAME")))

    # Leitura (Focco e tabelas INV_*): FOCCO_CONSULTA, o usuario so-leitura do Painel de Metas (METAS_DB_USER),
    # que tem SELECT ANY TABLE. O usuario padrao do Gerenciador (MAZI_CONSULTA) nao le a INV_ACEITE.
    LEIT_USER = E.get("INV_LEITURA_USER") or E.get("METAS_DB_USER")
    LEIT_PASS = E.get("INV_LEITURA_PASS") or E.get("METAS_DB_PASS")
    if LEIT_USER and LEIT_PASS:
        db_cursor_gerenciador = db_cursor

        @contextmanager
        def db_cursor(call_timeout_ms=None):  # noqa: F811 - substitui o do Gerenciador em todo o modulo
            try:
                c = oracledb.connect(user=LEIT_USER, password=LEIT_PASS, dsn=_dsn())
            except Exception as ex:
                _log(f"falha ao conectar como {LEIT_USER} ({type(ex).__name__}: {ex}); usando o usuario do Gerenciador", erro=True)
                with db_cursor_gerenciador(call_timeout_ms) as par:
                    yield par
                return
            c.call_timeout = call_timeout_ms or 60000
            try:
                yield c, c.cursor()
            finally:
                try:
                    c.close()
                except Exception:
                    pass
    else:
        _log("METAS_DB_USER/METAS_DB_PASS ausentes - leitura pelo usuario do Gerenciador (pode nao ler INV_ACEITE)", erro=True)

    def obter_conexao_leitura(timeout_ms=60000):
        return _ConexaoLeitura(db_cursor, timeout_ms)
    pool = {"p": None}
    trava_pool = threading.Lock()
    if not (ESCR_USER and ESCR_PASS):
        _log("DB_CONSUMO_USER/DB_CONSUMO_PASSWORD ausentes no .env - painel abre, mas a gravacao (base, saldo, "
             "aceite e envio do app) fica desativada", erro=True)

    def obter_conexao_escrita():
        if not (ESCR_USER and ESCR_PASS):
            raise HTTPException(status_code=503, detail="Gravação do inventário desativada: faltam DB_CONSUMO_USER e "
                                                        "DB_CONSUMO_PASSWORD (usuário MAZI_CONSUMO) no .env do Gerenciador.")
        with trava_pool:
            if pool["p"] is None:
                pool["p"] = oracledb.create_pool(user=ESCR_USER, password=ESCR_PASS, dsn=_dsn(), min=1, max=3, increment=1,
                                                 getmode=oracledb.POOL_GETMODE_TIMEDWAIT, wait_timeout=30000,
                                                 ping_interval=30, timeout=300, max_lifetime_session=3600)
                _log(f"pool de gravacao criado (usuario {ESCR_USER})")
        return pool["p"].acquire()

    def log_evento_inv(msg, ip="servidor", erro=False):  # nome usado pelas rotas abaixo (vindas do pacote original)
        _log(msg.replace("Inventario: ", ""), ip=ip, erro=erro)

    app = APIRouter(include_in_schema=False)

    # ---- paginas e arquivos do painel ------------------------------------------------------------------------
    def pagina(nome):
        return HTMLResponse((PASTA / nome).read_text(encoding="utf-8"), headers=CAB)

    @app.get("/inventario")
    def inventario_raiz():
        return RedirectResponse("/inventario/", status_code=303)

    @app.get("/inventario/")
    def pagina_inventario(req: Request):
        # sem sessao vai ao portal, que confere o acesso e devolve em /inventario/entrar
        return pagina("index.html") if ler_sessao(req) else RedirectResponse(ENTRADA, status_code=303)

    @app.get("/inventario/corredores")
    def pagina_corredores(req: Request):
        # folhas com QR dos corredores (gera no navegador, sem consultar o banco)
        return pagina("corredores.html") if ler_sessao(req) else RedirectResponse(ENTRADA, status_code=303)

    @app.get("/inventario/favicon.png")
    def favicon():
        return FileResponse(PASTA / "favicon.png", media_type="image/png")

    @app.get("/inventario/entrar")
    def entrar(req: Request, passe: str = ""):
        """Chegada vinda do portal: abre a sessao."""
        p = ler_passe(PASSES, passe, SISTEMA) if acesso_ok else None
        if not p:
            _log(f"passe recusado ({req.client.host if req.client else '?'})", erro=True)
            return HTMLResponse(
                "<!DOCTYPE html><meta charset='utf-8'><title>Inventário</title>"
                "<body style=\"font-family:'Segoe UI',sans-serif;background:#0d1b2a;color:#fff;padding:40px\">"
                "<p>Link de acesso expirado ou inv&aacute;lido.</p>"
                f"<p><a style='color:#7fb3ff' href='{ENTRADA}'>Abrir novamente pelo Portal Corporativo</a></p>",
                status_code=403, headers=CAB)
        _log(f"entrada de {p['usuario']} ({p['nivel']}) pelo portal")
        resp = RedirectResponse("/inventario/", status_code=303)
        resp.set_cookie(COOKIE, gerar_token({**p, "ts": int(time.time())}), max_age=SESSAO_SEG, path="/inventario",
                        httponly=True, samesite="lax", secure=SEGURO)
        return resp

    @app.get("/inventario/api/eu")
    def quem_sou(req: Request):
        s = exigir_sessao(req)
        return JSONResponse({"usuario": s["usuario"], "nome": s["nome"], "nivel": s["nivel"],
                             "editar": ORDEM_NIVEL[s["nivel"]] >= ORDEM_NIVEL["editar"],
                             "excluir": ORDEM_NIVEL[s["nivel"]] >= ORDEM_NIVEL["excluir"],
                             "gravacao": bool(ESCR_USER and ESCR_PASS)}, headers=CAB)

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
        conn = obter_conexao_leitura()
        try:
            conn.call_timeout = 60000
            cur = conn.cursor()
            cur.execute(
                "SELECT COD_ITEM, MASCARA, DESCRICAO, UNIDADE FROM MAZI_CONSUMO.INV_ITEM WHERE COD_EMPRESA = :1 ORDER BY COD_ITEM, MASCARA",
                [empresa_id],
            )
            itens = [{"codItem": r[0], "mascara": r[1], "descricao": r[2], "unidade": r[3] or ""} for r in cur.fetchall()]
        finally:
            conn.close()
        return {"empresaId": empresa_id, "count": len(itens), "itens": itens}

    @app.post("/inventario/api/base/gerar")
    @rota_api
    def inventario_base_gerar(corpo: PedidoBase, req: Request):
        quem = exigir_sessao(req, "editar")["usuario"]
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
                cur.execute("SELECT COD_ITEM, MASCARA, CUSTO FROM MAZI_CONSUMO.INV_ITEM WHERE COD_EMPRESA = :1 AND CUSTO IS NOT NULL", [emp])
                custo_antigo = {(r[0], r[1]): r[2] for r in cur.fetchall()}
                cur.execute("DELETE FROM MAZI_CONSUMO.INV_ITEM WHERE COD_EMPRESA = :1", [emp])
                cur.executemany(
                    "INSERT INTO MAZI_CONSUMO.INV_ITEM (COD_EMPRESA, COD_ITEM, MASCARA, DESCRICAO, UNIDADE, CUSTO) VALUES (:1, :2, :3, :4, :5, :6)",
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
        log_evento_inv(f"Inventario: base de itens recarregada por {quem} {resumo}", ip="servidor")
        return {"ok": True, "itensPorEmpresa": resumo}

    @app.post("/inventario/api/saldo/congelar")
    @rota_api
    def inventario_saldo_congelar(corpo: PedidoBase, req: Request):
        """Retrato do saldo e do custo do ERP, para acuracidade e diferenca em R$ no painel. Rodar com o ERP PARADO.
        O app nunca recebe estes dados. Pode ser repetido: substitui o retrato da empresa (nao mexe em contagens)."""
        quem = exigir_sessao(req, "editar")["usuario"]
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
                cur.execute("SELECT COUNT(*) FROM MAZI_CONSUMO.INV_ITEM WHERE COD_EMPRESA = :1", [emp])
                if cur.fetchone()[0] == 0:
                    raise HTTPException(status_code=409, detail=f"Empresa {emp}: gere a base de itens antes de congelar o saldo.")
                cur.execute("DELETE FROM MAZI_CONSUMO.INV_SALDO WHERE COD_EMPRESA = :1", [emp])
                cur.executemany(
                    "INSERT INTO MAZI_CONSUMO.INV_SALDO (COD_EMPRESA, COD_DEPOSITO, COD_ITEM, MASCARA, SLD_ERP) VALUES (:1, :2, :3, :4, :5)",
                    [(emp, dep, cod, masc, sld) for (cod, masc, dep), sld in saldo.items()])
                cur.execute("UPDATE MAZI_CONSUMO.INV_ITEM SET CUSTO = NULL WHERE COD_EMPRESA = :1", [emp])
                cur.executemany(
                    "UPDATE MAZI_CONSUMO.INV_ITEM SET CUSTO = :1 WHERE COD_EMPRESA = :2 AND COD_ITEM = :3 AND MASCARA = :4",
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
        log_evento_inv(f"Inventario: saldo do ERP congelado por {quem} {resumo}", ip="servidor")
        return {"ok": True, "saldoPorEmpresa": resumo}

    @app.post("/inventario/api/zerar")
    @rota_api
    def inventario_zerar(corpo: PedidoZerar, req: Request):
        """Zera o inventario de UMA empresa (nivel "excluir"; confirmacao = "ZERAR"): apaga contagens, aceites, saldo
        congelado e base dela, numa transacao so. Nao mexe no Focco nem no historico dos ajustes ja feitos no Focco."""
        quem = exigir_sessao(req, "excluir")["usuario"]
        if corpo.empresa not in EMPRESAS_PERMITIDAS:
            raise HTTPException(status_code=400, detail="Empresa inválida.")
        if (corpo.confirmacao or "").strip().upper() != "ZERAR":
            raise HTTPException(status_code=400, detail='Para confirmar, digite ZERAR.')
        quando = datetime.now().replace(microsecond=0)
        apagados = {}
        conn = obter_conexao_escrita()
        try:
            conn.call_timeout = 120000
            cur = conn.cursor()
            for tabela in ("INV_CONTAGEM", "INV_ACEITE", "INV_SALDO", "INV_ITEM"):
                cur.execute(f"DELETE FROM MAZI_CONSUMO.{tabela} WHERE COD_EMPRESA = :1", [corpo.empresa])
                apagados[tabela] = cur.rowcount
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        aviso = None
        try:   # depois do commit: marcador sem o apagar de fato recusaria contagens validas
            gravar_zerado(corpo.empresa, quando)
        except OSError as e:
            aviso = ("Zerado, mas não foi possível gravar a data no servidor: contagem antiga reenviada por um celular "
                     "pode voltar. Limpe as contagens dos celulares.")
            log_evento_inv(f"Inventario: falha ao gravar {arquivo_zerados()}: {e}", ip="servidor", erro=True)
        log_evento_inv(f"Inventario: empresa {corpo.empresa} ZERADA por {quem} {apagados}", ip="servidor")
        return {"ok": True, "empresa": corpo.empresa, "zeradoEm": quando.strftime("%Y-%m-%d %H:%M:%S"),
                "apagados": apagados, "aviso": aviso}

    @app.get("/inventario/api/exportar")
    @rota_api
    def inventario_exportar(empresa: int, req: Request):
        """Lista COMPLETA de uma empresa para lancar no ERP, sem o limite de linhas do painel: certos, errados, aguardando
        3a, aceitos, nao contados (com saldo, final 0) e nao cadastrados. O navegador monta o .xlsx (uma aba por deposito)."""
        exigir_sessao(req, "ver")
        if empresa not in EMPRESAS_PERMITIDAS:
            raise HTTPException(status_code=400, detail="Empresa inválida.")
        conn = obter_conexao_leitura(120000)
        try:
            conn.call_timeout = 120000
            cur = conn.cursor()
            cur.execute(SQL_EXPORTACAO, {"empresa": empresa})
            linhas = cur.fetchall()
            cur.execute("SELECT COUNT(*) FROM MAZI_CONSUMO.INV_SALDO WHERE COD_EMPRESA = :1", [empresa])
            com_saldo = {empresa} if cur.fetchone()[0] else set()
        finally:
            conn.close()
        return {"empresa": empresa, "geradoEm": datetime.now().strftime("%Y-%m-%d %H:%M"),
                "cabecalho": CABECALHO_EXPORTACAO, "linhas": montar_linhas_exportacao(linhas, com_saldo)}

    @app.post("/inventario/api/aceite")
    @rota_api
    def inventario_aceite(corpo: Aceite, req: Request):
        """Aceite manual: o responsavel decide a quantidade final de um item que diverge entre 1a e 2a, sem fazer a 3a
        contagem. Vale por cima da 3a (se houver) e some sozinho se a 1a passar a bater com a 2a. Reversivel."""
        quem = exigir_sessao(req, "editar")["usuario"]
        if corpo.empresa not in EMPRESAS_PERMITIDAS:
            raise HTTPException(status_code=400, detail="Empresa inválida.")
        chave = [corpo.empresa, corpo.deposito, corpo.codItem, corpo.mascara]
        conn = obter_conexao_escrita()
        try:
            conn.call_timeout = 60000
            cur = conn.cursor()
            cur.execute("SELECT DIF, COPIADA_2 FROM MAZI_CONSUMO.VW_INV_COMPARACAO WHERE COD_EMPRESA = :1 AND COD_DEPOSITO = :2 "
                        "AND COD_ITEM = :3 AND MASCARA = :4", chave)
            linha = cur.fetchone()
            if linha is None:
                raise HTTPException(status_code=404, detail="Item sem contagem neste depósito.")
            if linha[1] == "S":  # desvio 12/2026: sem 2a lancada, a 2a e' copiada da 1a e nao ha o que aceitar
                raise HTTPException(status_code=409, detail="O item só tem a 1ª contagem (2ª copiada); não há divergência para aceitar.")
            if linha[0] == 0:
                raise HTTPException(status_code=409, detail="A 1ª e a 2ª contagem já conferem; não precisa aceitar.")
            # Binds NOMEADOS: com posicionais, o oracledb conta cada repeticao de :n como um valor a mais (DPY-4009).
            cur.execute(
                """MERGE INTO MAZI_CONSUMO.INV_ACEITE a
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
        log_evento_inv(f"Inventario: aceite manual por {quem} {chave} qtd={corpo.qtd}", ip="servidor")
        return {"ok": True}

    def recusar_se_ajustado(empresa: int, cod: str, masc: str):
        """Item com ajuste no Focco depois do congelamento nao e' editado: o movimento ja saiu da contagem atual."""
        from inventario_ajustes import ajustados_desde, conferir_no_focco, ler_historico
        conn = obter_conexao_leitura()
        try:
            conn.call_timeout = 60000
            cur = conn.cursor()
            cur.execute("SELECT TO_CHAR(MAX(DT_CONGELADO), 'YYYY-MM-DD HH24:MI:SS') FROM MAZI_CONSUMO.INV_SALDO "
                        "WHERE COD_EMPRESA = :1", [empresa])
            congelado = cur.fetchone()[0]
            if not congelado:
                return  # sem saldo congelado nao existe ajuste
            banco = (E.get("INV_AJUSTE_BANCO") or "").strip()
            if not banco:
                cur.execute("SELECT SYS_CONTEXT('USERENV', 'DB_NAME') FROM DUAL")
                banco = cur.fetchone()[0] or ""
            ajustado = (cod, masc) in ajustados_desde(ler_historico(empresa), banco, congelado)
            if not ajustado:  # tambem pelo proprio Focco (NRO_DOC = 'INVENTARIO'), sem depender do arquivo
                item = {"codItem": cod, "mascara": masc, "movimentos": [{"tipo": "TRA"}]}
                ajustado = bool(conferir_no_focco(cur, empresa, [item], congelado)[1])
        finally:
            conn.close()
        if ajustado:
            raise HTTPException(status_code=409, detail="Este item já foi ajustado no Focco; o lançamento não pode "
                                                        "mais ser editado.")

    @app.post("/inventario/api/lancamento/editar")
    @rota_api
    def inventario_lancamento_editar(corpo: EdicaoLancamento, req: Request):
        """Corrige um lancamento (quantidade e/ou deposito, inclusive movendo so uma parte). Nao sobrescreve: cancela o
        original e insere linhas novas com o mesmo corredor, contagem, contador, aparelho e data da contagem (a data e'
        usada pelos ajustes para detectar movimento depois do congelamento). Desfaz o aceite manual dos depositos
        afetados. Um reenvio do celular nao revive o original (vira "duplicado")."""
        quem = exigir_sessao(req, "editar")["usuario"]
        motivo = corpo.motivo.strip()
        if not motivo:
            raise HTTPException(status_code=400, detail="Informe o motivo da edição.")
        destino = corpo.deposito.strip()
        conn = obter_conexao_escrita()
        try:
            conn.call_timeout = 60000
            cur = conn.cursor()
            cur.execute(
                """SELECT COD_EMPRESA, COD_DEPOSITO, CORREDOR, COD_ITEM, MASCARA, QTD, NR_CONTAGEM, CONTADOR,
                          DISPOSITIVO, NAO_CADASTRADO, DESC_DIGITADA, CANCELADO, DT_REGISTRO
                     FROM MAZI_CONSUMO.INV_CONTAGEM WHERE ID_LOCAL = :1 FOR UPDATE""", [corpo.idLocal])
            linha = cur.fetchone()
            if linha is None:
                raise HTTPException(status_code=404, detail="Lançamento não encontrado.")
            (emp, dep, corredor, cod, masc, qtd_atual, nr, contador, dispositivo, nao_cad, descricao, cancelado,
             dt_registro) = linha
            emp, qtd_atual = int(emp), float(qtd_atual)
            if cancelado == "S":
                raise HTTPException(status_code=409, detail="Este lançamento já foi cancelado ou editado. "
                                                            "Feche e abra o item de novo.")
            try:
                novas = planejar_edicao(dep, qtd_atual, destino, corpo.qtd, corpo.resto)
            except ValueError as e:
                raise HTTPException(status_code=400, detail=str(e))
            if destino != dep and destino not in ler_depositos(db_cursor).get(emp, {}):
                raise HTTPException(status_code=400, detail=f"Depósito '{destino}' não existe na empresa {emp}.")
            recusar_se_ajustado(emp, cod, masc)

            cur.execute("UPDATE MAZI_CONSUMO.INV_CONTAGEM SET CANCELADO = 'S', DT_CANCELAMENTO = SYSTIMESTAMP "
                        "WHERE ID_LOCAL = :1", [corpo.idLocal])
            linhas_novas = []
            for dep_nova, qtd_nova in novas:
                id_novo = str(uuid.uuid4())
                cur.execute(
                    """INSERT INTO MAZI_CONSUMO.INV_CONTAGEM
                         (ID_LOCAL, COD_EMPRESA, COD_DEPOSITO, CORREDOR, COD_ITEM, QTD, NR_CONTAGEM, CONTADOR,
                          DISPOSITIVO, NAO_CADASTRADO, DESC_DIGITADA, CANCELADO, DT_CANCELAMENTO, DT_REGISTRO, MASCARA)
                       VALUES (:1, :2, :3, :4, :5, :6, :7, :8, :9, :10, :11, :12, :13, :14, :15)""",
                    [id_novo, emp, dep_nova, corredor, cod, qtd_nova, nr, contador, dispositivo, nao_cad, descricao,
                     "N", None, dt_registro, masc])
                linhas_novas.append({"idLocal": id_novo, "deposito": dep_nova, "qtd": qtd_nova})
            aceites = []
            for d in dict.fromkeys([dep] + [n[0] for n in novas]):
                cur.execute("DELETE FROM MAZI_CONSUMO.INV_ACEITE WHERE COD_EMPRESA = :1 AND COD_DEPOSITO = :2 "
                            "AND COD_ITEM = :3 AND MASCARA = :4", [emp, d, cod, masc])
                if cur.rowcount:
                    aceites.append(d)
            try:  # antes do commit: edicao sem registro de quem e por que nao pode existir
                gravar_edicao({"quando": datetime.now().strftime("%Y-%m-%d %H:%M:%S"), "usuario": quem, "motivo": motivo,
                               "empresa": emp, "codItem": cod, "mascara": masc, "contagem": int(nr),
                               "original": {"idLocal": corpo.idLocal, "deposito": dep, "qtd": qtd_atual},
                               "novas": linhas_novas, "aceitesDesfeitos": aceites})
            except OSError as e:
                log_evento_inv(f"Inventario: falha ao gravar {arquivo_edicoes()}: {e}", ip="servidor", erro=True)
                raise HTTPException(status_code=500, detail="Não foi possível gravar o histórico da edição no servidor. "
                                                            "Nada foi alterado.")
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        log_evento_inv(f"Inventario: lancamento editado por {quem} {emp}/{cod}/{masc} {dep}={qtd_atual} -> {novas} "
                       f"motivo={motivo!r}", ip="servidor")
        return {"ok": True, "aceitesDesfeitos": aceites}

    @app.post("/inventario/api/aceite/desfazer")
    @rota_api
    def inventario_aceite_desfazer(corpo: ChaveItem, req: Request):
        quem = exigir_sessao(req, "editar")["usuario"]
        conn = obter_conexao_escrita()
        try:
            conn.call_timeout = 60000
            cur = conn.cursor()
            cur.execute("DELETE FROM MAZI_CONSUMO.INV_ACEITE WHERE COD_EMPRESA = :1 AND COD_DEPOSITO = :2 AND COD_ITEM = :3 AND MASCARA = :4",
                        [corpo.empresa, corpo.deposito, corpo.codItem, corpo.mascara])
            apagados = cur.rowcount
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        log_evento_inv(f"Inventario: aceite desfeito por {quem} {corpo.empresa}/{corpo.deposito}/{corpo.codItem}", ip="servidor")
        return {"ok": True, "desfeitos": apagados}

    @app.post("/api/inventario/sync")
    @rota_api
    def inventario_sync(corpo: LoteSync, x_inventario_chave: str | None = Header(default=None)):
        exigir_chave_app(x_inventario_chave)
        if len(corpo.lancamentos) > MAX_LOTE_SYNC:
            raise HTTPException(status_code=413, detail=f"Envie no máximo {MAX_LOTE_SYNC} lançamentos por vez.")
        resultados = []
        validos = ler_depositos(db_cursor)
        zerados = ler_zerados()
        conn = obter_conexao_escrita()
        try:
            conn.call_timeout = 120000
            cur = conn.cursor()
            for l in corpo.lancamentos:
                try:
                    status, motivo = processar_lancamento(cur, l, validos, zerados)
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
    # Painel em tempo real
    # ------------------------------------------------------------------------------------------------------------
    @app.get("/inventario/api/painel")
    @rota_api
    def inventario_painel(req: Request):
        # Exige a sessao do portal: o resultado das contagens nao pode chegar a quem conta (RN01/RN02).
        exigir_sessao(req, "ver")
        conn = obter_conexao_leitura()
        try:
            conn.call_timeout = 60000
            cur = conn.cursor()

            def consulta(sql, colunas, binds=None):
                cur.execute(sql, binds or [])
                return [dict(zip(colunas, [_json(v) for v in linha])) for linha in cur.fetchall()]

            base = consulta(
                """SELECT COD_EMPRESA, COUNT(DISTINCT COD_ITEM), COUNT(*),
                          SUM(CASE WHEN MASCARA <> '-' THEN 1 ELSE 0 END)
                     FROM MAZI_CONSUMO.INV_ITEM GROUP BY COD_EMPRESA ORDER BY COD_EMPRESA""",
                ["empresa", "codigos", "linhas", "comMascara"])
            contagens = consulta(
                """SELECT NR_CONTAGEM, COUNT(*),
                          COUNT(DISTINCT COD_EMPRESA || '|' || COD_DEPOSITO || '|' || COD_ITEM || '|' || MASCARA),
                          COUNT(DISTINCT CONTADOR), MAX(DT_SYNC)
                     FROM MAZI_CONSUMO.INV_CONTAGEM WHERE CANCELADO = 'N' GROUP BY NR_CONTAGEM ORDER BY NR_CONTAGEM""",
                ["contagem", "lancamentos", "itens", "pessoas", "ultimoEnvio"])
            contagens_emp = consulta(
                """SELECT COD_EMPRESA, NR_CONTAGEM, COUNT(*),
                          COUNT(DISTINCT COD_DEPOSITO || '|' || COD_ITEM || '|' || MASCARA),
                          COUNT(DISTINCT CONTADOR), MAX(DT_SYNC)
                     FROM MAZI_CONSUMO.INV_CONTAGEM WHERE CANCELADO = 'N' GROUP BY COD_EMPRESA, NR_CONTAGEM
                    ORDER BY COD_EMPRESA, NR_CONTAGEM""",
                ["empresa", "contagem", "lancamentos", "itens", "pessoas", "ultimoEnvio"])
            cur.execute("SELECT COUNT(*) FROM MAZI_CONSUMO.INV_CONTAGEM WHERE CANCELADO = 'S'")
            cancelados = cur.fetchone()[0]
            cancelados_emp = consulta(
                "SELECT COD_EMPRESA, COUNT(*) FROM MAZI_CONSUMO.INV_CONTAGEM WHERE CANCELADO = 'S' GROUP BY COD_EMPRESA",
                ["empresa", "cancelados"])
            corredores = consulta(
                """SELECT * FROM (
                     SELECT COD_EMPRESA, COD_DEPOSITO, CORREDOR, NR_CONTAGEM, CONTADOR, COUNT(*),
                            COUNT(DISTINCT COD_ITEM || '|' || MASCARA), SUM(QTD), MAX(DT_SYNC)
                       FROM MAZI_CONSUMO.INV_CONTAGEM WHERE CANCELADO = 'N'
                      GROUP BY COD_EMPRESA, COD_DEPOSITO, CORREDOR, NR_CONTAGEM, CONTADOR
                      ORDER BY MAX(DT_SYNC) DESC) WHERE ROWNUM <= 300""",
                ["empresa", "deposito", "corredor", "contagem", "contador", "lancamentos", "itens", "qtd", "ultimoEnvio"])
            situacao = consulta(
                "SELECT SITUACAO, COUNT(*) FROM MAZI_CONSUMO.VW_INV_FINAL GROUP BY SITUACAO ORDER BY SITUACAO", ["situacao", "itens"])
            situacao_emp = consulta(
                "SELECT COD_EMPRESA, SITUACAO, COUNT(*) FROM MAZI_CONSUMO.VW_INV_FINAL GROUP BY COD_EMPRESA, SITUACAO ORDER BY COD_EMPRESA, SITUACAO",
                ["empresa", "situacao", "itens"])
            divergencias = consulta(
                """SELECT * FROM (
                     SELECT f.COD_EMPRESA, f.COD_DEPOSITO, f.COD_ITEM, f.MASCARA, f.QTD_1, f.QTD_2, f.QTD_3, f.SITUACAO,
                            f.QTD_FINAL, f.MOTIVO_ACEITE,
                            (SELECT MAX(i.DESCRICAO) FROM MAZI_CONSUMO.INV_ITEM i
                              WHERE i.COD_EMPRESA = f.COD_EMPRESA AND i.COD_ITEM = f.COD_ITEM) DESCRICAO
                       FROM MAZI_CONSUMO.VW_INV_FINAL f WHERE f.SITUACAO <> 'CONFERIDO'
                      ORDER BY ABS(f.DIF) DESC) WHERE ROWNUM <= 300""",
                ["empresa", "deposito", "codItem", "mascara", "qtd1", "qtd2", "qtd3", "situacao", "qtdFinal", "motivo", "descricao"])
            # onde cada item foi contado (todos os corredores das contagens validas)
            cur.execute(
                """SELECT DISTINCT COD_EMPRESA, COD_DEPOSITO, COD_ITEM, MASCARA, CORREDOR
                     FROM MAZI_CONSUMO.INV_CONTAGEM WHERE CANCELADO = 'N' ORDER BY CORREDOR""")
            corredores_item: dict = {}
            for emp, dep, cod, masc, corredor in cur.fetchall():
                corredores_item.setdefault((emp, dep, cod, masc), []).append(corredor)
            nao_cadastrados = consulta(
                """SELECT * FROM (
                     SELECT COD_EMPRESA, COD_DEPOSITO, COD_ITEM, DESC_DIGITADA, NR_CONTAGEM, QTD, LANCAMENTOS
                       FROM MAZI_CONSUMO.VW_INV_NAO_CADASTRADO ORDER BY COD_EMPRESA, COD_ITEM) WHERE ROWNUM <= 200""",
                ["empresa", "deposito", "codItem", "descricao", "contagem", "qtd", "lancamentos"])

            # ---- contagem final x retrato do saldo do ERP (so empresas com saldo congelado) -------------------------
            saldo = consulta(
                """SELECT s.COD_EMPRESA, COUNT(*), MAX(s.DT_CONGELADO),
                          (SELECT COUNT(*) FROM MAZI_CONSUMO.INV_ITEM i WHERE i.COD_EMPRESA = s.COD_EMPRESA AND NVL(i.CUSTO, 0) > 0)
                     FROM MAZI_CONSUMO.INV_SALDO s GROUP BY s.COD_EMPRESA ORDER BY s.COD_EMPRESA""",
                ["empresa", "linhas", "congeladoEm", "itensComCusto"])
            com_saldo = [s["empresa"] for s in saldo]
            resumo_dep, div_erp = [], []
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
                          FROM MAZI_CONSUMO.VW_INV_ERP WHERE {filtro}
                         GROUP BY COD_EMPRESA, COD_DEPOSITO ORDER BY COD_EMPRESA, COD_DEPOSITO""",
                    ["empresa", "deposito", "itensErp", "valorErp", "avaliados", "iguais", "sobraVlr", "faltaVlr",
                     "valorErpAvaliado", "aguarda3", "aguarda3Vlr", "naoContados", "naoContadosVlr"])
                div_erp = consulta(
                    # Todo aceite manual entra (mesmo batendo com o ERP, para ficar visivel e revisavel) e nao e cortado pelo
                    # limite de 500: o corte pega as maiores diferencas depois deles. A ordem final e por valor.
                    f"""SELECT * FROM (
                         SELECT * FROM (
                           SELECT e.COD_EMPRESA, e.COD_DEPOSITO, e.COD_ITEM, e.MASCARA, e.SLD_ERP, e.QTD_FINAL, e.DIF_QTD,
                                  e.CUSTO, e.DIF_VLR, e.SITUACAO, e.COPIADA_2,
                                  (SELECT MAX(i.DESCRICAO) FROM MAZI_CONSUMO.INV_ITEM i
                                    WHERE i.COD_EMPRESA = e.COD_EMPRESA AND i.COD_ITEM = e.COD_ITEM) DESCRICAO
                             FROM MAZI_CONSUMO.VW_INV_ERP e
                            WHERE e.{filtro} AND e.QTD_FINAL IS NOT NULL AND (e.DIF_QTD <> 0 OR e.SITUACAO = 'ACEITO')
                            ORDER BY CASE WHEN e.SITUACAO = 'ACEITO' THEN 0 ELSE 1 END,
                                     ABS(e.DIF_VLR) DESC, ABS(e.DIF_QTD) DESC) WHERE ROWNUM <= 500)
                         ORDER BY ABS(DIF_VLR) DESC, ABS(DIF_QTD) DESC""",
                    ["empresa", "deposito", "codItem", "mascara", "sldErp", "qtdFinal", "difQtd", "custo", "difVlr",
                     "situacao", "copiada2", "descricao"])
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

        for d in divergencias + div_erp:
            chave = (d["empresa"], d["deposito"], d["codItem"], d["mascara"])
            d["corredores"] = ", ".join(corredores_item.get(chave, []))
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
                "divergenciasErp": div_erp}

    @app.get("/inventario/api/contagens-item")
    @rota_api
    def inventario_contagens_item(req: Request, empresa: int, deposito: str, codItem: str, mascara: str = SEM_MASCARA):
        """Lancamentos de um item num deposito (quem contou, em que corredor, quando e quanto), para o detalhe do painel.
        Mesma sessao do painel: o resultado das contagens nao pode chegar a quem conta."""
        sessao = exigir_sessao(req, "ver")
        if empresa not in EMPRESAS_PERMITIDAS:
            raise HTTPException(status_code=400, detail="Empresa inválida.")
        conn = obter_conexao_leitura()
        try:
            conn.call_timeout = 60000
            cur = conn.cursor()
            cur.execute(
                """SELECT NR_CONTAGEM, CORREDOR, QTD, CONTADOR, DISPOSITIVO, DT_REGISTRO, DT_SYNC, CANCELADO, ID_LOCAL
                     FROM MAZI_CONSUMO.INV_CONTAGEM
                    WHERE COD_EMPRESA = :emp AND COD_DEPOSITO = :dep AND COD_ITEM = :cod AND MASCARA = :masc
                    ORDER BY NR_CONTAGEM, CORREDOR, DT_REGISTRO""",
                {"emp": empresa, "dep": deposito, "cod": codItem, "masc": mascara})
            colunas = ["contagem", "corredor", "qtd", "contador", "dispositivo", "registrado", "enviado", "cancelado",
                       "idLocal"]
            linhas = [dict(zip(colunas, [_json(v) for v in r])) for r in cur.fetchall()]
        finally:
            conn.close()
        substituidos, criados = {}, {}
        for ed in ler_edicoes():
            info = {k: ed.get(k) for k in ("quando", "usuario", "motivo")}
            substituidos[(ed.get("original") or {}).get("idLocal")] = info
            for n in ed.get("novas") or []:
                criados[n.get("idLocal")] = info
        pode_editar = ORDEM_NIVEL[sessao["nivel"]] >= ORDEM_NIVEL["editar"]
        for l in linhas:
            l["cancelado"] = l["cancelado"] == "S"
            id_local = l["idLocal"] if pode_editar else l.pop("idLocal")
            l["edicao"] = criados.get(id_local)
            # so conta como "substituido" se o original esta mesmo cancelado (commit que falhou deixa registro orfao)
            l["substituido"] = substituidos.get(id_local) if l["cancelado"] else None
        return {"lancamentos": linhas}

    @app.get("/inventario/api/nao-contados")
    @rota_api
    def inventario_nao_contados(req: Request, empresa: int | None = None, deposito: str | None = None):
        """Itens com saldo congelado e sem contagem. Filtra no banco e devolve TODOS os do filtro (a tela pagina):
        um corte "maiores por valor" antes do filtro escondia depositos inteiros."""
        exigir_sessao(req, "ver")
        if empresa is not None and empresa not in EMPRESAS_PERMITIDAS:
            raise HTTPException(status_code=422, detail="Empresa inválida.")
        if deposito and empresa is None:
            raise HTTPException(status_code=422, detail="Informe a empresa do depósito.")
        filtro, binds = "e.SITUACAO = 'NAO CONTADO' AND e.SLD_ERP <> 0", {}
        if empresa is not None:
            filtro, binds["emp"] = filtro + " AND e.COD_EMPRESA = :emp", empresa
        if deposito:
            filtro, binds["dep"] = filtro + " AND e.COD_DEPOSITO = :dep", deposito
        conn = obter_conexao_leitura()
        try:
            conn.call_timeout = 60000
            cur = conn.cursor()
            cur.execute(
                f"""SELECT e.COD_EMPRESA, e.COD_DEPOSITO, e.COD_ITEM, e.MASCARA, e.SLD_ERP, e.CUSTO, e.VLR_ERP,
                           (SELECT MAX(i.DESCRICAO) FROM MAZI_CONSUMO.INV_ITEM i
                             WHERE i.COD_EMPRESA = e.COD_EMPRESA AND i.COD_ITEM = e.COD_ITEM) DESCRICAO
                      FROM MAZI_CONSUMO.VW_INV_ERP e
                     WHERE {filtro}
                     ORDER BY e.VLR_ERP DESC, e.COD_EMPRESA, e.COD_DEPOSITO, e.COD_ITEM, e.MASCARA""",
                binds)
            colunas = ["empresa", "deposito", "codItem", "mascara", "sldErp", "custo", "valorErp", "descricao"]
            itens = [dict(zip(colunas, [_json(v) for v in linha])) for linha in cur.fetchall()]
        finally:
            conn.close()
        return {"itens": itens}

    # Ajustes no Focco depois da contagem (transferencia + acerto para mais), ver inventario_ajustes.py
    try:
        from inventario_ajustes import registrar_rotas_ajustes
        registrar_rotas_ajustes(app, exigir_sessao=exigir_sessao, obter_conexao_leitura=obter_conexao_leitura,
                                dsn_padrao=_dsn, log=_log, cab=CAB, empresas_validas=EMPRESAS_PERMITIDAS)
    except Exception as e:  # sem o arquivo de ajustes o resto do painel continua funcionando
        _log(f"ajustes no Focco desativados: {type(e).__name__}: {e}", erro=True)

    # Arquivos do painel (CSS/JS). Registrado por ultimo: "/inventario/{pasta}/{arq}" tambem casaria com /inventario/api/...
    TIPOS = {".js": "application/javascript", ".css": "text/css", ".png": "image/png",
             ".woff2": "font/woff2", ".ttf": "font/ttf"}

    @app.get("/inventario/fa/{pasta}/{arq}")
    def fonte_icones(pasta: str, arq: str):
        # Font Awesome (icones do Dashboard), copia local: o portal nao repassa o /vendor do Gerenciador
        if pasta not in ("css", "webfonts"):
            raise HTTPException(404)
        f = PASTA / "fa" / pasta / Path(arq).name
        if not f.is_file() or f.suffix not in TIPOS:
            raise HTTPException(404)
        return FileResponse(f, media_type=TIPOS[f.suffix], headers={"Cache-Control": "max-age=86400"})

    @app.get("/inventario/{pasta}/{arq}")
    def arquivo_estatico(pasta: str, arq: str):
        # so CSS/JS/imagem do painel (sem dados); qualquer outro caminho = 404
        if pasta not in ("css", "js"):
            raise HTTPException(404)
        f = PASTA / pasta / Path(arq).name
        if not f.is_file() or f.suffix not in TIPOS:
            raise HTTPException(404)
        return FileResponse(f, media_type=TIPOS[f.suffix], headers={"Cache-Control": "no-cache"})

    return app

def _json(v):
    """Valores do Oracle -> JSON (datas como texto, Decimal como numero)."""
    if hasattr(v, "strftime"):
        return v.strftime("%d/%m %H:%M:%S")
    return float(v) if v.__class__.__name__ == "Decimal" else v

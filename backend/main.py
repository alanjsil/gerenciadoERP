# Gerenciador MAZI: rotas, consultas e regras de negocio (PPCP, estoque, fiscal, carga maquina...).
# Edite este arquivo. A infraestrutura (pool Oracle, db_cursor, logs, app, middlewares, rota_api,
# /api/health) fica em oracle_server.py e e' importada abaixo.
# Pontos de entrada validos: "python oracle_server.py" ou "python main.py".
# Ver Claude outputs/feat-plano-modularizar-oracle-server.md.
#
# DTZ: datetime "ingenuo" (sem fuso) e' proposital aqui -- o servidor roda na hora local da fabrica
# e as colunas DATE do Oracle nao tem fuso; misturar datetime com tz quebraria as comparacoes.
# ruff: noqa: DTZ001, DTZ005, DTZ007, DTZ011
#region IMPORTS
import contextlib
import os
import re
import hmac
import json
import math
import time
import hashlib
import secrets
import oracledb
import threading
from typing import Any
from pathlib import Path
from collections import deque
from pydantic import BaseModel
from fastapi.staticfiles import StaticFiles
from datetime import date, datetime, timedelta
from fastapi import Header, HTTPException, Query, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.responses import FileResponse, HTMLResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException

import sys
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))  # oracle_server.py fica na raiz
from oracle_server import (  # infraestrutura (conexao, logs, app, helpers de rota)
    _build_dsn,
    _fmt_data_br,
    _linhas_com_datas_str,
    _ts_ms,
    ao_iniciar,
    app,
    db_cursor,
    log_evento,
    log_excecao,
    rota_api,
)
#endregion

#region Variáveis do Gerenciador
SITUACAO_ORDEM_MAP = {"L": "Liberada", "F": "Firme", "P": "Planejada"} # Rotulo de exibição da situacao de uma ordem de fabricação (TORDENS.SITUACAO)
COD_ITEM_EXCLUIDO_FATURAMENTO = "30.010.0737"

# Analise de Estoque (rotas /api/estoque-analise): a consulta item a item varre o razao de custos
# inteiro (TCUSTO_ESTQ), entao tem timeout proprio (10 min) e o resultado fica em cache em memoria.
ESTOQUE_ANALISE_CALL_TIMEOUT_MS = int(os.environ.get("ESTOQUE_ANALISE_CALL_TIMEOUT_MS", "600000"))
ESTOQUE_ANALISE_CACHE_TTL_S = int(os.environ.get("ESTOQUE_ANALISE_CACHE_TTL_S", "1800"))
#endregion

#region Config operacional (config.json)
# Persistencia de configuração operacional (Só Carga Maquina: turnos,
# feriados, tempospadrão, recursosCentros)
RAIZ_PROJETO = Path(__file__).resolve().parent.parent  # backend/ fica um nivel abaixo da raiz (data/, logs/, .env, web/)
CONFIG_PATH = RAIZ_PROJETO / "data" / "carga-maquina" / "config.json"
_config_lock = threading.Lock()

def _load_config():
    if not CONFIG_PATH.exists():
        return {}
    try:
        return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {}

def _save_config(config):
    # Escrita atomica (arquivo temporario + replace) para não corromper o
    # config.json se o processo morrer no meio de uma gravacao.
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = CONFIG_PATH.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_path.replace(CONFIG_PATH)

_config_cache = _load_config()
#endregion

#region Arquivos estáticos
_WEB = RAIZ_PROJETO / "web"
# (O PWA - manifest + service worker - foi removido em 2026-11-30: a versao de celular vive no app Android apk-baixa/.)
@app.get("/favicon.png")
def favicon():
    return FileResponse(str(_WEB / "shared" / "favicon.png"))

# Cache dos arquivos estaticos no navegador:
_CACHE_IMUTAVEL = "public, max-age=31536000, immutable"

# Front-end em web/<app>/ (gerenciador, mobile, ordens, etiquetas) + web/shared/ (vendor, icons, 404, favicon).
# As URLs continuam /css/..., /js/..., /vendor/..., /icons/...: cada /css e /js e' procurado nas pastas dos apps
# (nomes de arquivo ficam unicos entre os apps; migrar_estrutura.py conferiu). tablet/ tem as proprias rotas (tablet_rotas.py).
_APPS_WEB = ("gerenciador", "mobile", "ordens", "etiquetas", "testecarga", "shared")

def _raizes_web(sub: str) -> list[str]:
    return [str(_WEB / app / sub) for app in _APPS_WEB if (_WEB / app / sub).is_dir()]

def _achar_asset(rel: str):
    # rel = "js/x.js" ou "css/x.css" -> caminho real no disco (ou None)
    sub, _, resto = rel.partition("/")
    for raiz in _raizes_web(sub):
        p = os.path.join(raiz, resto)
        if os.path.isfile(p):
            return p
    return None

class _StaticComCache(StaticFiles):
    def __init__(self, *args, imutavel: bool = False, raizes: list[str] | None = None, **kwargs):
        self._imutavel = imutavel
        if raizes:
            # varias pastas atras do mesmo prefixo (a primeira que tiver o arquivo responde)
            super().__init__(directory=raizes[0], **kwargs)
            self.all_directories = list(raizes)
        else:
            super().__init__(*args, **kwargs)

    def file_response(self, *args, **kwargs):
        resp = super().file_response(*args, **kwargs)
        scope = kwargs.get("scope") if "scope" in kwargs else (args[2] if len(args) > 2 else {})
        qs = (scope or {}).get("query_string", b"") or b""
        if self._imutavel or b"v=" in qs:
            resp.headers["Cache-Control"] = _CACHE_IMUTAVEL
        else:
            resp.headers["Cache-Control"] = "no-cache"
        return resp

_RE_ASSET_HTML = re.compile(r'((?:src|href)=")(/?(?:js|css)/[^"?#]+)(")')

def _html_versionado(caminho) -> str:
    # Le o HTML e acrescenta "?v=<mtime>" em cada js/... e css/... local.
    # Custa ~1 ms por chamada (um regex + um stat por arquivo), por isso nao
    # tem cache em memoria: assim uma edicao vale no proximo F5, sem reiniciar.
    html = Path(caminho).read_text(encoding="utf-8")

    def _trocar(m):
        real = _achar_asset(m.group(2).lstrip("/"))
        if not real:
            return m.group(0)
        return f"{m.group(1)}{m.group(2)}?v={int(os.path.getmtime(real))}{m.group(3)}"

    return _RE_ASSET_HTML.sub(_trocar, html)

def _pagina(caminho) -> HTMLResponse:
    # HTML sempre revalidado (no-cache): e' ele que aponta para as versoes
    # novas dos .js/.css.
    return HTMLResponse(_html_versionado(caminho), headers={"Cache-Control": "no-cache"})

app.mount("/icons", _StaticComCache(directory=str(_WEB / "shared" / "icons")), name="icons")
app.mount("/css", _StaticComCache(raizes=_raizes_web("css")), name="css")
app.mount("/js", _StaticComCache(raizes=_raizes_web("js")), name="js")
app.mount("/vendor", _StaticComCache(directory=str(_WEB / "shared" / "vendor"), imutavel=True), name="vendor")
#endregion

#region Rotas: raiz, mobile e pg404
def _eh_celular(request: Request) -> bool:
    # Identifica se é celular
    ua = request.headers.get("user-agent", "")
    return ("Android" in ua and "Mobile" in ua) or "iPhone" in ua

@app.get("/", response_class=HTMLResponse)
def root(request: Request, desktop: int = 0):
    # Front-end (HTML/CSS/JS) servido de forma estatica a partir de web/.
    # Celular cai na versao mobile (web/mobile/index.html.
    # Desktop/tablet nunca passam pelo ramo mobile.
    if desktop:
        resp = _pagina(_WEB / "gerenciador" / "index.html")
        resp.set_cookie("mazi_forcar_desktop", "1", max_age=60 * 60 * 24 * 365)
        return resp
    if _eh_celular(request) and request.cookies.get("mazi_forcar_desktop") != "1":
        return _pagina(_WEB / "mobile" / "index.html")
    return _pagina(_WEB / "gerenciador" / "index.html")

@app.get("/m", response_class=HTMLResponse)
def root_mobile():
    # Versao mobile (Ordens + Compras + Estoque + Estrutura), acessivel direto por URL de
    # qualquer aparelho. Apaga a preferencia "forcar desktop" do cookie.
    resp = _pagina(_WEB / "mobile" / "index.html")
    resp.delete_cookie("mazi_forcar_desktop")
    return resp

# Service worker "kill switch" (2026-12-01): o PWA foi removido em 2026-11-30, mas aparelhos
# que o instalaram continuam buscando /sw.js. Este script se desregistra, limpa os caches e
# recarrega as abas abertas. Pode ser removido depois de alguns dias sem GET /sw.js no log.
_SW_KILL = """self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) {
  e.waitUntil((async function () {
    try { var ks = await caches.keys(); await Promise.all(ks.map(function (k) { return caches.delete(k); })); } catch (x) {}
    try { await self.registration.unregister(); } catch (x) {}
    try {
      var cs = await self.clients.matchAll({ type: 'window' });
      cs.forEach(function (c) { try { c.navigate(c.url); } catch (x) {} });
    } catch (x) {}
  })());
});
"""

@app.get("/sw.js", include_in_schema=False)
def sw_kill():
    return Response(_SW_KILL, media_type="application/javascript",
                    headers={"Cache-Control": "no-cache, no-store, must-revalidate"})

@app.get("/ordens", response_class=HTMLResponse)
def pagina_ordens_abertas():
    return _pagina(_WEB / "ordens" / "index.html")

@app.get("/testecarga", response_class=HTMLResponse)
def pagina_testecarga():
    # Copia EXPERIMENTAL da Carga Maquina (web/testecarga/): fixar operacao arrastando no Gantt.
    # Usa as mesmas rotas /api/carga-maquina/* so para LER (snapshot, cenarios, ordens, config);
    # a copia nao grava nada no servidor. A Carga Maquina de producao (janela do Gerenciador) nao muda.
    return _pagina(_WEB / "testecarga" / "index.html")

import tablet_rotas  # tela de tablet (/tablet): front em web/tablet/
tablet_rotas.registrar(app)

import login_focco  # login do Focco (ERP) das telas que gravam no ERP (Consumo e Apontamento): login_focco.py, front em js/login-focco.js
login_focco.registrar(app, rota_api=rota_api, log_evento=log_evento, obter_conexao=lambda: _consumo_pool_obter().acquire())

@app.get("/.well-known/appspecific/com.chrome.devtools.json", include_in_schema=False)
def chrome_devtools():
    # O Chrome DevTools pede este arquivo (Workspaces automatico) em localhost;
    # 204 evita o 404 recorrente no log.
    return Response(status_code=204)

@app.exception_handler(StarletteHTTPException)
async def pagina_404_personalizada(request: Request, exc: StarletteHTTPException):
    # Handler de excecao (não rota) para 404: qualquer HTTPException 404 fora de
    # /api/* (path não reconhecido, ou /index.html direto) recebe a pagina
    # personalizada de web/shared/404.html.
    if exc.status_code == 404 and not request.url.path.startswith("/api/"):
        return FileResponse(str(_WEB / "shared" / "404.html"), status_code=404)
    return await http_exception_handler(request, exc)
#endregion

#region CTEs de views (montar_ctes)
CLI_ITENS_VW_CTE = """CLI_ITENS_VW (EMPR_ID, ITEM_ID, COD_ITEM, ITEM_DESC_TECNICA, ITEM_SIT, ITEM_CONFIGURADO, ITEMPR_ID, ITESTQ_ID, ITES_ID, ITPL_ID, ITPL_COD_FUNC, ITPL_NOME_FUNC, ITCM_ID, ITEG_TP_ITEM, ALMOX_ID, COD_ALMOX, COD_UNID_MED, LLC, ITPL_ESTQ_SEG, ITPL_CONS_MEDIO, ITPL_TEMPO_REP, ITPL_COB_SEG, FANTASMA, LOTE_MULT, LOTE_MAX, LOTE_MIN, AGRUPAMENTO, ITEMPR_ID_SIT, UNID_MED_ID) AS (
  SELECT
    ie.EMPR_ID,
    i.ID,
    i.COD_ITEM,
    i.DESC_TECNICA,
    i.SIT,
    i.CONFIGURADO,
    ie.ID,
    iest.ID,
    isup.ID,
    ipla.ID,
    (select cod_func from FOCCO3I.tfuncionarios where id = (select func_id from FOCCO3I.titens_plan_func where id = (select min(id) from FOCCO3I.titens_plan_func f where f.itpl_id = ipla.id and f.ranking = 1))),
    (select ff.nome from FOCCO3I.tfuncionarios ff where id = (select func_id from FOCCO3I.titens_plan_func where id = (select min(id) from FOCCO3I.titens_plan_func f where f.itpl_id = ipla.id and f.ranking = 1))),
    icom.ID,
    ieng.TP_ITEM,
    iest.ALMOX_ID,
    (SELECT ax.COD_ALMOX FROM FOCCO3I.TALMOXARIFADOS ax WHERE ax.id = iest.ALMOX_ID),
    tm.COD_UNID_MED,
    ipla.LLC,
    ipla.ESTQ_SEG,
    ipla.CONS_MEDIO,
    ipla.TEMPO_REP,
    ipla.COB_SEG,
    ipla.fantasma,
    ipla.lote_mult,
    ipla.lote_max,
    ipla.lote_min,
    ipla.agrupamento,
    ie.SIT,
    iest.UNID_MED_ID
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
    ie.EMPR_ID in (1,3,5)
)"""

CLI_IPDV_VW_CTE = """CLI_IPDV_VW (EMPR_ID, ITEMPR_ID, TMASC_ITEM_ID, QTDE_SLDO, DT_ENTREGA_IPDV, NUM_PEDIDO, NUM_ITEM, PDV_SIT_PDV, COD_CLI, DESC_CLI) AS (
  SELECT pv.EMPR_ID, civ.ITEMPR_ID, ipv.TMASC_ITEM_ID, ipv.QTDE_SLDO, ipv.DT_ENTREGA,
         pv.NUM_PEDIDO, ipv.NUM_ITEM, pv.SIT_PDV, c.COD_CLI, c.DESCRICAO
    FROM FOCCO3I.TPEDIDOS_VENDA pv
    JOIN FOCCO3I.TITENS_PDV ipv ON pv.ID = ipv.PDV_ID
    JOIN FOCCO3I.TCLIENTES c ON pv.CLI_ID = c.ID
    JOIN CLI_ITENS_VW civ ON ipv.ITCM_ID = civ.ITCM_ID
    JOIN FOCCO3I.TDIVISOES_VENDAS dv ON dv.ID = pv.DIVD_ID
    JOIN FOCCO3I.TTIPOS_NF tnf ON tnf.ID = ipv.TPNF_ID
    JOIN FOCCO3I.TNATUREZAS_OPERACAO nop ON tnf.NAOP_ID = nop.ID
    JOIN FOCCO3I.TESTABELECIMENTOS e ON pv.EST_ID_FAT = e.ID
    JOIN FOCCO3I.TCIDADES cid ON e.CID_ID = cid.ID
    JOIN FOCCO3I.TUFS ufs ON cid.UF_ID = ufs.ID
   WHERE pv.TIPO = 'PDV'
)"""

CLI_IPDC_VW_CTE = """CLI_IPDC_VW (EMPR_ID, ITEMPR_ID, MASC_ITEM_ID, QTDE_SALDO, DT_PROMETIDA, COD_PEDC, LINHA, COD_FOR, DESC_FOR) AS (
  SELECT pc.EMPR_ID, civ.ITEMPR_ID, ipc.MASC_ITEM_ID, ipc.QTDE_SALDO, ipc.DT_PROMETIDA,
         pc.COD_PEDC, ipc.LINHA, f.COD_FOR, f.DESCRICAO
    FROM FOCCO3I.TPED_COMPRA pc
    JOIN FOCCO3I.TPEDC_ITEM ipc ON ipc.TPEDC_ID = pc.ID
    JOIN FOCCO3I.TFORNECEDORES f ON pc.TFOR_ID = f.ID
    JOIN CLI_ITENS_VW civ ON ipc.ITEM_ID = civ.ITES_ID
)"""

CLI_INFS_VW_CTE = """CLI_INFS_VW (EMPR_ID, ITEMPR_ID, TMASC_ITEM_ID, QTDE_CORRIGIDA, DT_EMIS, NUM_NF, NUM_ITEM, COD_CLI, DESC_CLI, RECEITA, SIT_NF) AS (
  SELECT nfs.EMPR_ID, civ.ITEMPR_ID, infs.TMASC_ITEM_ID, infs.QTDE_CORRIGIDA, nfs.DT_EMIS,
         nfs.NUM_NF, infs.NUM_ITEM, c.COD_CLI, c.DESCRICAO, tp.RECEITA, nfs.SIT_NF
    FROM FOCCO3I.TNFS_SAIDA nfs
    JOIN FOCCO3I.TCLIENTES c ON nfs.CLI_ID = c.ID
    JOIN FOCCO3I.TITENS_NFS infs ON infs.NFS_ID = nfs.ID
    JOIN FOCCO3I.TTIPOS_NF tp ON infs.TPNF_ID = tp.ID
    JOIN CLI_ITENS_VW civ ON infs.ITCM_ID = civ.ITCM_ID
)"""

CLI_CONF_ITENS_VW_CTE = """CLI_CONF_ITENS_VW (TMASC_ITEM_ID, MASCARA, CONS_MEDIO, TEMPO_REP, LOTE_MIN, LOTE_MULT, COB_SEG, ESTQ_SEG) AS (
  SELECT m.ID, m.MASCARA,
         COALESCE(ipla.CONS_MEDIO, ipla2.CONS_MEDIO),
         COALESCE(ipla.TEMPO_REP, ipla2.TEMPO_REP),
         COALESCE(ipla.LOTE_MIN, ipla2.LOTE_MIN),
         COALESCE(ipla.LOTE_MULT, ipla2.LOTE_MULT),
         COALESCE(ipla.COB_SEG, ipla2.COB_SEG),
         COALESCE(ipla.ESTQ_SEG, ipla2.ESTQ_SEG)
    FROM FOCCO3I.TMASC_ITEM m
    JOIN FOCCO3I.TITENS_EMPR ie ON ie.ID = m.ITEMPR_ID
    JOIN FOCCO3I.TITENS i ON i.ID = ie.ITEM_ID
    JOIN FOCCO3I.TITENS_PLAN_CONF ipla ON ipla.TMASC_ITEM_ID = m.ID
    LEFT JOIN FOCCO3I.TITENS_PLANEJAMENTO ipla2 ON ipla2.ID = ipla.ITPL_ID
   WHERE ie.EMPR_ID IN (1, 3, 5)
)"""

MAZ_PLANEJAMENTO_PRODUCAO_VW_CTE = """MAZ_PLANEJAMENTO_PRODUCAO_VW (TIPO, EMPR_ID, ITEMPR_ID, TMASC_ITEM_ID, QTDE, DT_ENTREGA_IPDV, DETALHE1, DETALHE2) AS (
  select 'PDV_LIB' TIPO
       , ipdv.EMPR_ID
       , ipdv.ITEMPR_ID
       , ipdv.TMASC_ITEM_ID
       , ipdv.QTDE_SLDO QTDE
       , ipdv.DT_ENTREGA_IPDV
       , 'Num PDV: '||ipdv.NUM_PEDIDO ||'.'||ipdv.NUM_ITEM || ' | Dt Entrega: ' || to_char(ipdv.DT_ENTREGA_IPDV,'DD/MM/YYYY')  DETALHE1
       , ipdv.COD_CLI || ' - ' ||ipdv.DESC_CLI DETALHE2
  from CLI_IPDV_VW ipdv
  where ipdv.QTDE_SLDO > 0
  and not (ipdv.PDV_SIT_PDV = 'BLQ')
  union all
  select 'PDV_BLQ' TIPO
       , ipdv.EMPR_ID
       , ipdv.ITEMPR_ID
       , ipdv.TMASC_ITEM_ID
       , ipdv.QTDE_SLDO
       , ipdv.DT_ENTREGA_IPDV
       , 'Num PDV: '||ipdv.NUM_PEDIDO ||'.'||ipdv.NUM_ITEM ||' | Dt Entrega: ' || to_char(ipdv.DT_ENTREGA_IPDV,'DD/MM/YYYY')  DETALHE1
       , ipdv.COD_CLI || ' - ' ||ipdv.DESC_CLI DETALHE2
  from CLI_IPDV_VW ipdv
  where ipdv.QTDE_SLDO > 0
  and (ipdv.PDV_SIT_PDV = 'BLQ')
  union all
  select
    'ORD' TIPO
    , o.EMPR_ID
    , civ.ITEMPR_ID
    , o.TMASC_ITEM_ID
    , o.QTDE_PENDENTE
    , o.DT_FINAL
    , 'Ordem: '||o.NUM_ORDEM DETALHE1
    , null DETALHE2
  from FOCCO3I.TORDENS o join CLI_ITENS_VW civ on (o.ITPL_ID = civ.ITPL_ID)
  where final = 0
  union all
  select
    'DEM' TIPO
    , o.EMPR_ID
    , civ.ITEMPR_ID
    , d.TMASC_ITEM_ID
    , d.QTDE_PENDENTE
    , o.DT_FINAL
    , 'Ordem: '||o.NUM_ORDEM || ' | Dt Fim:' || to_char(o.DT_FINAL ,'DD/MM/YYYY')     DETALHE1
    , 'Item Ordem: '||(select civ2.COD_ITEM ||' - '||civ2.ITEM_DESC_TECNICA from CLI_ITENS_VW civ2 where civ2.ITPL_ID = o.ITPL_ID) || ' Masc: ' ||o.TMASC_ITEM_ID DETALHE2
  from
    FOCCO3I.TDEMANDAS d
  join FOCCO3I.TORDENS o on (o.id = d.ordem_id)
  join CLI_ITENS_VW civ on (d.ITPL_ID = civ.ITPL_ID)
  where o.final = 0 and d.QTDE_PENDENTE > 0
  union all
  select
    'PDC'
    , ipdc.EMPR_ID
    , ipdc.ITEMPR_ID
    , ipdc.MASC_ITEM_ID
    , ipdc.QTDE_SALDO
    , ipdc.DT_PROMETIDA
    , 'Pedido: '||ipdc.COD_PEDC|| '.' ||ipdc.LINHA || ' | Dt Promessa:' || to_char(ipdc.DT_PROMETIDA,'DD/MM/YYYY') DETALHE1
    , ipdc.COD_FOR || ' - ' || ipdc.DESC_FOR DETALHE2
  from CLI_IPDC_VW ipdc
  where ipdc.QTDE_SALDO > 0
  union all
  select
    'NFS_MED3M'
    , inf.EMPR_ID
    , inf.ITEMPR_ID
    , inf.TMASC_ITEM_ID
    , inf.QTDE_CORRIGIDA / 3
    , inf.DT_EMIS
    , 'Num Nf: '||inf.NUM_NF||'.'||inf.NUM_ITEM || ' | Qtde:' ||inf.QTDE_CORRIGIDA  || ' | Dt Emis:' || to_char(inf.DT_EMIS,'DD/MM/YYYY')
    , inf.COD_CLI ||' - '||inf.DESC_CLI
  from
    CLI_INFS_VW inf
  where RECEITA = 1
    and DT_EMIS >= ADD_MONTHS(trunc(SYSDATE), -3)
    and SIT_NF != 'C'
  union all
  select
    'NFS_MES'
    , inf.EMPR_ID
    , inf.ITEMPR_ID
    , inf.TMASC_ITEM_ID
    , inf.QTDE_CORRIGIDA
    , inf.DT_EMIS
    , 'Num Nf: '||inf.NUM_NF||'.'||inf.NUM_ITEM || ' | Dt Emis:' || to_char(inf.DT_EMIS,'DD/MM/YYYY')
    , inf.COD_CLI ||' - '||inf.DESC_CLI
  from
    CLI_INFS_VW inf
  where RECEITA = 1
    and DT_EMIS >= trunc(SYSDATE,'mm')
    and SIT_NF != 'C'
  union all
  select
    'PV'
    , i.EMPR_ID
    , i.ITEMPR_ID
    , pv.TMASC_ITEM_ID
    , pv.QTDE_TOTAL
    , pv.ANO_MES
    , null
    , null
  from
    FOCCO3I.TPREV_VENDAS pv
    join CLI_ITENS_VW i on (pv.ITEMPR_ID = i.ITEMPR_ID)
  where trunc(pv.ANO_MES,'mm') = trunc(sysdate, 'mm')
)"""

SLD_ESTQ_CTE = """SLD_ESTQ AS (
    SELECT /*+ INLINE */ estq.EMPR_ID S_EMPR_ID, iempr.ITEM_ID S_ITEM_ID, estq.TMASC_ITEM_ID S_TMASC_ITEM_ID,
           estq.ALMOX_ID S_ALMOX_ID, ax.ESTOQUE_DISPONIVEL S_DISP, estq.SLD_ATUAL S_QTDE
      FROM (SELECT e.*, MAX(e.ANO_MES) OVER (PARTITION BY e.ALMOX_ID, e.ITESTQ_ID, NVL(e.TMASC_ITEM_ID, 0)) S_MAX_ANO_MES
              FROM FOCCO3I.TESTQ e
             WHERE e.EMPR_ID = :empresa_id) estq
      JOIN FOCCO3I.TITENS_ESTOQUE ie ON ie.ID = estq.ITESTQ_ID
      JOIN FOCCO3I.TITENS_EMPR iempr ON iempr.ID = ie.ITEMPR_ID
      JOIN FOCCO3I.TALMOXARIFADOS ax ON ax.ID = estq.ALMOX_ID
     WHERE estq.ANO_MES = estq.S_MAX_ANO_MES
       AND estq.SLD_ATUAL <> 0
)"""

SLD_ESTQ_TOT_CTE = """SLD_ESTQ_TOT AS (
    SELECT /*+ INLINE */ S_EMPR_ID T_EMPR_ID, S_ITEM_ID T_ITEM_ID, SUM(S_QTDE) T_QTDE
      FROM SLD_ESTQ WHERE S_DISP = 1
     GROUP BY S_EMPR_ID, S_ITEM_ID
)"""

SLD_ESTQ_MASC_CTE = """SLD_ESTQ_MASC AS (
    SELECT /*+ INLINE */ S_EMPR_ID M_EMPR_ID, S_ITEM_ID M_ITEM_ID, S_TMASC_ITEM_ID M_TMASC_ITEM_ID, SUM(S_QTDE) M_QTDE
      FROM SLD_ESTQ WHERE S_DISP = 1
     GROUP BY S_EMPR_ID, S_ITEM_ID, S_TMASC_ITEM_ID
)"""

PRF_ITENS_CTE = """PRF_ITENS AS (
    SELECT W.* FROM (
        SELECT X.ID, I.COD_ITEM,
               TRIM(I.DESC_TECNICA || ' ' ||
                    (SELECT LISTAGG(CASE WHEN CI.TVAR_ID IS NOT NULL
                                         THEN (SELECT V.DESCRICAO FROM FOCCO3I.TVARIAVEIS V
                                                WHERE V.ID = CI.TVAR_ID AND V.INC_DESC = 1)
                                         WHEN CI.TEXTO IS NOT NULL THEN CI.TEXTO
                                         WHEN CI.VALOR IS NOT NULL THEN '' || CI.VALOR
                                         WHEN CI.OPCAO IS NOT NULL THEN '' || CI.OPCAO
                                    END, ' ') WITHIN GROUP (ORDER BY CI.SEQ)
                       FROM FOCCO3I.TCONFIG_ITENS CI
                      WHERE CI.TMASC_ITEM_ID = X.TMASC_ITEM_ID)) DESC_ITEM,
               P.LLC, P.TP_PLANEJAM TP_PLAN, X.ESTOQUE_INICIAL, X.CONSUMO_MEDIO, X.COB_REP, X.COB_SEG,
               X.LOTE_MAX, X.LOTE_MIN, X.LOTE_MULT, X.ESTQ_SEG, X.TEMPO_REP, X.TEMPO_SEG,
               P.ITEMPR_ID, NVL(X.TMASC_ITEM_ID, 0) TMASC_ITEM_ID, UM.COD_UNID_MED UNID_MED, X.AGRUPAMENTO,
               CAST(NULL AS DATE) DT_INI, CAST(NULL AS DATE) DT_FIM
          FROM FOCCO3I.TMRP_PAR_ITENS X, FOCCO3I.TITENS_PLANEJAMENTO P, FOCCO3I.TITENS_ENGENHARIA ENG,
               FOCCO3I.TITENS_EMPR IE, FOCCO3I.TITENS I, FOCCO3I.TGRP_CLAS_ITE G,
               FOCCO3I.TITENS_ESTOQUE EST, FOCCO3I.TUNID_MED UM
         WHERE X.PLANO_ID = :plano AND P.ID = X.ITPL_ID AND ENG.ITEMPR_ID = P.ITEMPR_ID
           AND IE.ID = ENG.ITEMPR_ID AND I.ID = IE.ITEM_ID AND IE.EMPR_ID = :empresa_id
           AND EST.ITEMPR_ID = IE.ID AND UM.ID = EST.UNID_MED_ID AND G.ID = P.GRP_CLAS_ID
           AND (:tipo_item = 'X' OR ENG.TP_ITEM = :tipo_item)
           AND (:f_itempr_id IS NULL OR (P.ITEMPR_ID = :f_itempr_id AND NVL(X.TMASC_ITEM_ID, 0) = :f_tmasc_id))
    ) W
     WHERE W.TP_PLAN = 'MRP'
       AND W.COD_ITEM || ' ' || W.DESC_ITEM LIKE '%' || :descricao || '%'
       AND (:llc < 0 OR W.LLC = :llc)
)"""

PRF_EVT_KEYS_CTE = """PRF_EVT_KEYS AS (
    SELECT P.ITEMPR_ID, NVL(T.TMASC_ITEM_ID, 0) TMASC_ITEM_ID,
           MAX(CASE WHEN T.DT_FIM IS NOT NULL THEN 1 ELSE 0 END) TEM_FIM
      FROM FOCCO3I.TPERFIL_ITENS T, FOCCO3I.TITENS_PLANEJAMENTO P
     WHERE T.PLANO_ID = :plano AND P.ID = T.ITPL_ID
       AND (:f_itempr_id IS NULL OR P.ITEMPR_ID = :f_itempr_id)
     GROUP BY P.ITEMPR_ID, NVL(T.TMASC_ITEM_ID, 0)
)"""

PRF_IT_CTE = """PRF_IT AS (
    SELECT A.* FROM PRF_ITENS A
      LEFT JOIN PRF_EVT_KEYS K ON K.ITEMPR_ID = A.ITEMPR_ID AND K.TMASC_ITEM_ID = A.TMASC_ITEM_ID
     WHERE CASE WHEN :estoq = 0
                THEN CASE WHEN A.ESTOQUE_INICIAL = 0 AND K.ITEMPR_ID IS NULL THEN 0 ELSE 1 END
                ELSE NVL(K.TEM_FIM, 0)
           END = 1
)"""

PRF_EVT_CTE = """PRF_EVT AS (
    SELECT -T.ID ID, T.REFERENCIA COD_ITEM, T.MENSAGEM DESC_ITEM, CAST(NULL AS NUMBER) LLC,
           T.TIPO_ORD_DEM TP_PLAN, CAST(NULL AS NUMBER) ESTOQUE_INICIAL, CAST(NULL AS NUMBER) CONSUMO_MEDIO,
           CAST(NULL AS NUMBER) COB_REP, CAST(NULL AS NUMBER) COB_SEG, CAST(NULL AS NUMBER) LOTE_MAX,
           CAST(NULL AS NUMBER) LOTE_MIN, CAST(NULL AS NUMBER) LOTE_MULT, T.QTDE ESTQ_SEG,
           CAST(NULL AS NUMBER) TEMPO_REP, CAST(NULL AS NUMBER) TEMPO_SEG, P.ITEMPR_ID,
           NVL(T.TMASC_ITEM_ID, 0) TMASC_ITEM_ID, CAST(NULL AS VARCHAR2(10)) UNID_MED,
           CAST(NULL AS NUMBER) AGRUPAMENTO, T.DT_INICIO DT_INI, T.DT_FIM DT_FIM
      FROM FOCCO3I.TPERFIL_ITENS T, FOCCO3I.TITENS_PLANEJAMENTO P,
           (SELECT DISTINCT ITEMPR_ID, TMASC_ITEM_ID FROM PRF_ITENS) W
     WHERE T.PLANO_ID = :plano AND P.ID = T.ITPL_ID
       AND W.ITEMPR_ID = P.ITEMPR_ID AND W.TMASC_ITEM_ID = NVL(T.TMASC_ITEM_ID, 0)
)"""

PRF_WK_CTE = """PRF_WK AS (
    SELECT * FROM PRF_IT
    UNION ALL
    SELECT * FROM PRF_EVT
)"""

_CTES_VIEWS = {
    "CLI_ITENS_VW": (CLI_ITENS_VW_CTE, ()),
    "CLI_CONF_ITENS_VW": (CLI_CONF_ITENS_VW_CTE, ()),
    "CLI_IPDV_VW": (CLI_IPDV_VW_CTE, ("CLI_ITENS_VW",)),
    "CLI_IPDC_VW": (CLI_IPDC_VW_CTE, ("CLI_ITENS_VW",)),
    "CLI_INFS_VW": (CLI_INFS_VW_CTE, ("CLI_ITENS_VW",)),
    "MAZ_PLANEJAMENTO_PRODUCAO_VW": (
        MAZ_PLANEJAMENTO_PRODUCAO_VW_CTE,
        ("CLI_ITENS_VW", "CLI_IPDV_VW", "CLI_IPDC_VW", "CLI_INFS_VW"),
    ),
    "SLD_ESTQ": (SLD_ESTQ_CTE, ()),
    "SLD_ESTQ_TOT": (SLD_ESTQ_TOT_CTE, ("SLD_ESTQ",)),
    "SLD_ESTQ_MASC": (SLD_ESTQ_MASC_CTE, ("SLD_ESTQ",)),
    "PRF_ITENS": (PRF_ITENS_CTE, ()),
    "PRF_EVT_KEYS": (PRF_EVT_KEYS_CTE, ()),
    "PRF_IT": (PRF_IT_CTE, ("PRF_ITENS", "PRF_EVT_KEYS")),
    "PRF_EVT": (PRF_EVT_CTE, ("PRF_ITENS",)),
    "PRF_WK": (PRF_WK_CTE, ("PRF_ITENS", "PRF_EVT_KEYS", "PRF_IT", "PRF_EVT")),
}
_CTES_VIEWS_RE = {nome: re.compile(rf"\b{nome}\b", re.IGNORECASE) for nome in _CTES_VIEWS}

def montar_ctes(sql):
    # Prefixa um unico WITH com as CTEs que a query menciona e suas dependencias.
    necessarias = set()
    pendentes = [nome for nome, regex in _CTES_VIEWS_RE.items() if regex.search(sql)]
    while pendentes:
        nome = pendentes.pop()
        if nome not in necessarias:
            necessarias.add(nome)
            pendentes.extend(_CTES_VIEWS[nome][1])
    if not necessarias:
        return sql
    ctes = [cte for nome, (cte, _deps) in _CTES_VIEWS.items() if nome in necessarias]
    return f"WITH {', '.join(ctes)}\n{sql}"
#endregion

#region Helpers de explosão de estrutura (BOM)
# Explosao de estrutura (BOM) com netting nivel a nivel, usada por
# /api/ppcp/posicao-estrutura e /api/ppcp/posicao-itens (algoritmo descrito em
# ppcp_posicao_estrutura). Cada no da arvore e (item_id, tmasc_item_id).

def _montar_estrutura_via_ep(cursor, itempr_id_raiz, tmasc_item_id_raiz):
    cursor.execute(
        "BEGIN CLI_AUX_EP_PR(:v_itempr_id, :v_masc_id, SYSDATE, 'ITENS_ESTR', 1); END;",
        {"v_itempr_id": itempr_id_raiz, "v_masc_id": tmasc_item_id_raiz},
    )
    cursor.execute("""
        SELECT w.ID, w.ID_PAI, it.ID ITEM_ID, it.COD_ITEM,
               NULLIF(w.TMASC_ITEM_ID, 0) TMASC_ITEM_ID, w.QUANTIDADE, w.IND_FANTASMA
          FROM CLI_AUX_EP_WK w
          JOIN FOCCO3I.TITENS_EMPR ie ON ie.ID = w.ITEMPR_ID
          JOIN FOCCO3I.TITENS it ON it.ID = ie.ITEM_ID
         ORDER BY w.ID
    """)
    linhas_wk = cursor.fetchall()

    id_wk_para_no = {}
    for id_wk, _id_pai_wk, item_id, _cod, tmasc_item_id, _qtde, _fant in linhas_wk:
        id_wk_para_no[id_wk] = (item_id, tmasc_item_id)

    adjacencia = {}
    no_para_cod = {}
    for id_wk, id_pai_wk, item_id, cod, tmasc_item_id, qtde, ind_fantasma in linhas_wk:
        no = (item_id, tmasc_item_id)
        no_para_cod[no] = cod
        if ind_fantasma:
            # Vinculo fantasma: sem aresta, o ramo nao entra no calculo.
            continue
        if id_pai_wk is not None:
            pai_no = id_wk_para_no.get(id_pai_wk)
            if pai_no is not None:
                adjacencia.setdefault(pai_no, []).append((no, cod, float(qtde or 0)))
    return adjacencia, no_para_cod

def _buscar_posicoes_e_mascaras_por_par(cursor, empresa_id, pares_cod_mascara):
    # Posicao (Estoque/OF/OC) e rotulo de mascara por (cod, tmasc_item_id):
    # ({par: (estoque, of, oc)}, {par: rotulo}).
    posicoes = {}
    mascaras = {}
    for cod, tmasc_item_id in {p for p in pares_cod_mascara}:
        estoque, of_qtd, oc_qtd, mascara_label = _buscar_posicao_mascara(cursor, empresa_id, cod, tmasc_item_id)
        posicoes[(cod, tmasc_item_id)] = (estoque, of_qtd, oc_qtd)
        mascaras[(cod, tmasc_item_id)] = mascara_label
    return posicoes, mascaras

def _ordem_topologica_estrutura(adjacencia, raizes_item_ids):
    # Kahn a partir das raizes; profundidade = maior distancia de qualquer raiz,
    # para todo pai ser processado antes dos filhos.
    grau_entrada = {r: 0 for r in raizes_item_ids}
    for pai_id, lista in adjacencia.items():
        grau_entrada.setdefault(pai_id, 0)
        for filho_id, _cod, _qtde in lista:
            grau_entrada[filho_id] = grau_entrada.get(filho_id, 0) + 1
    profundidade = {r: 0 for r in raizes_item_ids}
    restante = dict(grau_entrada)
    fila = deque(raizes_item_ids)
    ordem_topologica = []
    while fila:
        atual = fila.popleft()
        ordem_topologica.append(atual)
        for filho_id, _cod, _qtde in adjacencia.get(atual, []):
            candidato = profundidade[atual] + 1
            if candidato > profundidade.get(filho_id, -1):
                profundidade[filho_id] = candidato
            restante[filho_id] -= 1
            if restante[filho_id] == 0:
                fila.append(filho_id)
    return ordem_topologica, profundidade

def _nettar_estrutura(adjacencia, ordem_topologica, necessidade_inicial_por_no, pos_por_no, todos_os_nos):
    # Necessidade bruta de um no = soma do que todos os pais ainda precisam apos
    # nettar o proprio estoque. A chave do no e opaca para esta funcao.
    necessidade_por_no = dict(necessidade_inicial_por_no)
    saldo_por_no = {}
    for no in ordem_topologica:
        necessidade = necessidade_por_no.get(no, 0.0)
        estoque, of_qtd, oc_qtd = pos_por_no.get(no, (0.0, 0.0, 0.0))
        disponivel = estoque + of_qtd + oc_qtd
        saldo_por_no[no] = disponivel - necessidade
        necessidade_producao = max(0.0, necessidade - estoque - oc_qtd)
        if necessidade_producao > 0:
            for filho_no, _filho_cod, qtde_unit in adjacencia.get(no, []):
                necessidade_por_no[filho_no] = necessidade_por_no.get(filho_no, 0.0) + necessidade_producao * qtde_unit
    # Nos de ciclo real (fora da ordem topologica): mostra a necessidade ja
    # repassada, sem propagar mais.
    for no in todos_os_nos:
        if no not in saldo_por_no:
            necessidade = necessidade_por_no.get(no, 0.0)
            estoque, of_qtd, oc_qtd = pos_por_no.get(no, (0.0, 0.0, 0.0))
            saldo_por_no[no] = estoque + of_qtd + oc_qtd - necessidade
    return necessidade_por_no, saldo_por_no

def _buscar_llc_tipo_desc(cursor, empresa_id, codigos):
    # LLC oficial do ERP, procedencia e descricao por item, consultados a parte
    # para itens sem movimento tambem terem LLC: {cod: (llc|None, tipo, desc)}.
    if not codigos:
        return {}
    placeholders = ", ".join(f":c{i}" for i in range(len(codigos)))
    params = {f"c{i}": cod for i, cod in enumerate(codigos)}
    params["empresa_id"] = empresa_id
    cursor.execute(montar_ctes(f"""
        SELECT civ.COD_ITEM, MAX(p.LLC), MAX(civ.ITEG_TP_ITEM), MAX(civ.ITEM_DESC_TECNICA)
          FROM CLI_ITENS_VW civ
          LEFT JOIN FOCCO3I.TITENS_PLANEJAMENTO p ON p.ITEMPR_ID = civ.ITEMPR_ID
         WHERE civ.EMPR_ID = :empresa_id AND civ.COD_ITEM IN ({placeholders})
         GROUP BY civ.COD_ITEM
    """), params)
    resultado = {}
    for cod, llc, tipo, desc in cursor.fetchall():
        resultado[cod] = (int(llc) if llc is not None else None, tipo, desc or "")
    return resultado

def _buscar_posicao_agregada(cursor, empresa_id, codigos):
    # Posicao (Estoque/OF/OC) somada entre as mascaras: {cod: (estoque, of, oc)}.
    if not codigos:
        return {}
    placeholders = ", ".join(f":c{i}" for i in range(len(codigos)))
    params = {f"c{i}": cod for i, cod in enumerate(codigos)}
    params["empresa_id"] = empresa_id

    cursor.execute(montar_ctes(f"""
        SELECT COD_ITEM, SUM(ESTOQUE)
          FROM (
                SELECT civ.COD_ITEM,
                       NVL(CASE WHEN tm.ID IS NULL THEN sldt.T_QTDE ELSE sldm.M_QTDE END, 0) ESTOQUE
                  FROM CLI_ITENS_VW civ
                  LEFT JOIN FOCCO3I.TMASC_ITEM tm
                    ON tm.ITEMPR_ID = civ.ITEMPR_ID AND civ.ITEM_CONFIGURADO = 1
                  LEFT JOIN SLD_ESTQ_TOT sldt
                    ON sldt.T_EMPR_ID = civ.EMPR_ID AND sldt.T_ITEM_ID = civ.ITEM_ID
                  LEFT JOIN SLD_ESTQ_MASC sldm
                    ON sldm.M_EMPR_ID = civ.EMPR_ID AND sldm.M_ITEM_ID = civ.ITEM_ID
                   AND sldm.M_TMASC_ITEM_ID = tm.ID
                 WHERE civ.EMPR_ID = :empresa_id
                   AND civ.COD_ITEM IN ({placeholders})
               )
         GROUP BY COD_ITEM
    """), params)
    estoque_por_codigo = {cod: float(estoque or 0) for cod, estoque in cursor.fetchall()}

    cursor.execute(montar_ctes(f"""
        SELECT COD_ITEM, SUM(OF_QTD), SUM(OC_QTD)
          FROM (
                SELECT civ.COD_ITEM,
                       SUM(CASE WHEN x.tipo = 'ORD' THEN x.qtde ELSE 0 END) OF_QTD,
                       SUM(CASE WHEN x.tipo = 'PDC' THEN x.qtde ELSE 0 END) OC_QTD
                  FROM MAZ_PLANEJAMENTO_PRODUCAO_VW x
                  JOIN CLI_ITENS_VW civ ON x.ITEMPR_ID = civ.ITEMPR_ID
                 WHERE x.EMPR_ID = :empresa_id
                   AND civ.COD_ITEM IN ({placeholders})
                 GROUP BY civ.COD_ITEM, civ.ITEM_ID, x.EMPR_ID, x.TMASC_ITEM_ID
               )
         GROUP BY COD_ITEM
    """), params)
    resultado = {}
    for cod, of_qtd, oc_qtd in cursor.fetchall():
        resultado[cod] = (estoque_por_codigo.get(cod, 0.0), float(of_qtd or 0), float(oc_qtd or 0))
    for cod in codigos:
        resultado.setdefault(cod, (estoque_por_codigo.get(cod, 0.0), 0.0, 0.0))
    return resultado

def _buscar_posicao_mascara(cursor, empresa_id, cod_item, tmasc_item_id):
    # Posicao (Estoque/OF/OC) e nome da mascara de um item numa mascara especifica.
    cursor.execute("SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = :id", {"id": tmasc_item_id})
    r = cursor.fetchone()
    mascara = r[0] if r and r[0] else "-"

    cursor.execute(montar_ctes("""
        SELECT NVL(sldm.M_QTDE, 0)
          FROM CLI_ITENS_VW civ
          LEFT JOIN SLD_ESTQ_MASC sldm
            ON sldm.M_EMPR_ID = civ.EMPR_ID AND sldm.M_ITEM_ID = civ.ITEM_ID
           AND sldm.M_TMASC_ITEM_ID = :tmasc_item_id
         WHERE civ.EMPR_ID = :empresa_id AND civ.COD_ITEM = :cod_item
         FETCH FIRST 1 ROW ONLY
    """), {"empresa_id": empresa_id, "cod_item": cod_item, "tmasc_item_id": tmasc_item_id})
    r_estoque = cursor.fetchone()
    estoque = float(r_estoque[0] or 0) if r_estoque else 0.0

    cursor.execute(montar_ctes("""
        SELECT SUM(OF_QTD), SUM(OC_QTD)
          FROM (
                SELECT SUM(CASE WHEN x.tipo = 'ORD' THEN x.qtde ELSE 0 END) OF_QTD,
                       SUM(CASE WHEN x.tipo = 'PDC' THEN x.qtde ELSE 0 END) OC_QTD
                  FROM MAZ_PLANEJAMENTO_PRODUCAO_VW x
                  JOIN CLI_ITENS_VW civ ON x.ITEMPR_ID = civ.ITEMPR_ID
                 WHERE x.EMPR_ID = :empresa_id
                   AND civ.COD_ITEM = :cod_item
                   AND x.TMASC_ITEM_ID = :tmasc_item_id
                 GROUP BY x.EMPR_ID, civ.ITEM_ID, x.TMASC_ITEM_ID
               )
    """), {"empresa_id": empresa_id, "cod_item": cod_item, "tmasc_item_id": tmasc_item_id})
    r2 = cursor.fetchone()
    of_qtd, oc_qtd = (float(r2[0] or 0), float(r2[1] or 0)) if r2 else (0.0, 0.0)
    return estoque, of_qtd, oc_qtd, mascara
#endregion

#region Rotas: PPCP
def _soma_tipos(*tipos):
    # SUM da QTDE da view de planejamento para os TIPOs dados (NULL se nenhum).
    lista = ", ".join(f"'{t}'" for t in tipos)
    return f"SUM(CASE WHEN tipo IN ({lista}) THEN qtde END)"

@app.get("/api/ppcp/mps")
@rota_api
def ppcp_mps(empresa_id: int = 1):
    # Formulas e origem de cada coluna: Claude outputs/função-MPS-calculos.md. Tres camadas porque
    # o Oracle nao deixa um SELECT usar alias definido no proprio SELECT:
    # c (agrega a view) -> d (projecao/necessidade) -> externa (politica de lote).
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes(f"""
            SELECT COD_ITEM, ITEM_DESC_TECNICA, MASCARA, ESTOQUE, ORDENS, PEDIDOS_VENDA,
                   PREVISAO, MED_VENDA, TR, L_MIN, L_ECON, DIAS_POLITICA, ESTOQUE_POLITICA,
                   PROCEDENCIA, ESTOQUE_SEG_EFETIVO, PROJ_QTDE,
                   CASE WHEN MED_VENDA IS NULL OR MED_VENDA <= 0 THEN NULL
                        ELSE ROUND(PROJ_QTDE / MED_VENDA, 1) END COBERTURA_MES,
                   NEC_PRODUCAO,
                   CASE WHEN NEC_COM_SEGURANCA <= 0 THEN 0
                        WHEN NEC_COM_SEGURANCA <= NVL(L_MIN, 0) THEN NVL(L_MIN, 0)
                        WHEN NVL(L_ECON, 0) = 0 THEN CEIL(NEC_COM_SEGURANCA)
                        ELSE NVL(L_MIN, 0) + CEIL((NEC_COM_SEGURANCA - NVL(L_MIN, 0)) / L_ECON) * L_ECON
                   END NEC_PROD_POLITICA,
                   TRUNC(SYSDATE) + NVL(TR, 0) LP_SUGERIDO,
                   NFS_MED3M
              FROM (
                    SELECT d.*,
                           GREATEST(NEC_PRODUCAO, NVL(ESTOQUE_SEG_EFETIVO, 0) - PROJ_QTDE, 0) NEC_COM_SEGURANCA
                      FROM (
                            SELECT c.*,
                                   NVL(ESTOQUE, 0) + NVL(ORDENS, 0) - DEMANDA_TOTAL PROJ_QTDE,
                                   GREATEST(0, DEMANDA_TOTAL - (NVL(ESTOQUE, 0) + NVL(ORDENS, 0))) NEC_PRODUCAO,
                                   GREATEST(NVL(ESTOQUE_POLITICA, 0), NVL(MED_VENDA, 0) * NVL(DIAS_POLITICA, 0) / 30) ESTOQUE_SEG_EFETIVO
                              FROM (
                                    SELECT civ.COD_ITEM, civ.ITEM_DESC_TECNICA,
                                           civc.MASCARA,
                                           NVL(CASE WHEN x.TMASC_ITEM_ID IS NULL THEN sldt.T_QTDE ELSE sldm.M_QTDE END, 0) ESTOQUE,
                                           NVL({_soma_tipos('ORD', 'PDC')}, 0) ORDENS,
                                           {_soma_tipos('PDV_LIB', 'PDV_BLQ', 'DEM')} PEDIDOS_VENDA,
                                           {_soma_tipos('PV')} PREVISAO,
                                           {_soma_tipos('NFS_MED3M')} NFS_MED3M,
                                           GREATEST(NVL({_soma_tipos('PV')}, 0), NVL({_soma_tipos('PDV_LIB')}, 0))
                                               + NVL({_soma_tipos('DEM')}, 0) DEMANDA_TOTAL,
                                           COALESCE(civc.CONS_MEDIO, civ.ITPL_CONS_MEDIO) MED_VENDA,
                                           COALESCE(civc.TEMPO_REP, civ.ITPL_TEMPO_REP) TR,
                                           COALESCE(civc.LOTE_MIN, civ.LOTE_MIN) L_MIN,
                                           COALESCE(civc.LOTE_MULT, civ.LOTE_MULT) L_ECON,
                                           COALESCE(civc.COB_SEG, civ.ITPL_COB_SEG) DIAS_POLITICA,
                                           COALESCE(civc.ESTQ_SEG, civ.ITPL_ESTQ_SEG) ESTOQUE_POLITICA,
                                           civ.ITEG_TP_ITEM PROCEDENCIA
                                      -- A linha 'SLD' (QTDE 0) garante que item com saldo mas sem movimento
                                      -- em aberto entre no GROUP BY; o saldo vem de SLD_ESTQ_TOT/MASC.
                                      FROM (
                                            SELECT v.TIPO, v.EMPR_ID, v.ITEMPR_ID, v.TMASC_ITEM_ID, v.QTDE
                                              FROM MAZ_PLANEJAMENTO_PRODUCAO_VW v
                                            UNION ALL
                                            SELECT DISTINCT 'SLD', s.S_EMPR_ID, ie.ID, s.S_TMASC_ITEM_ID, 0
                                              FROM SLD_ESTQ s
                                              JOIN FOCCO3I.TITENS_EMPR ie
                                                ON ie.ITEM_ID = s.S_ITEM_ID AND ie.EMPR_ID = s.S_EMPR_ID
                                             WHERE s.S_DISP = 1
                                           ) x
                                      JOIN CLI_ITENS_VW civ ON x.ITEMPR_ID = civ.ITEMPR_ID
                                      -- Parametros por mascara (civc) tem prioridade sobre os do item (civ).
                                      LEFT JOIN CLI_CONF_ITENS_VW civc ON x.TMASC_ITEM_ID = civc.TMASC_ITEM_ID
                                      LEFT JOIN SLD_ESTQ_TOT sldt
                                        ON sldt.T_EMPR_ID = x.EMPR_ID AND sldt.T_ITEM_ID = civ.ITEM_ID
                                      LEFT JOIN SLD_ESTQ_MASC sldm
                                        ON sldm.M_EMPR_ID = x.EMPR_ID AND sldm.M_ITEM_ID = civ.ITEM_ID
                                       AND sldm.M_TMASC_ITEM_ID = x.TMASC_ITEM_ID
                                     WHERE x.EMPR_ID = :empresa_id
                                     GROUP BY civ.COD_ITEM, civ.ITEM_DESC_TECNICA, civc.MASCARA, x.EMPR_ID,
                                              civ.ITEM_ID, x.TMASC_ITEM_ID,
                                              civ.ITPL_CONS_MEDIO, civ.ITPL_TEMPO_REP, civ.LOTE_MIN, civ.LOTE_MULT,
                                              civ.ITPL_COB_SEG, civ.ITPL_ESTQ_SEG, civ.ITEG_TP_ITEM,
                                              civc.CONS_MEDIO, civc.TEMPO_REP, civc.LOTE_MIN, civc.LOTE_MULT,
                                              civc.COB_SEG, civc.ESTQ_SEG, sldt.T_QTDE, sldm.M_QTDE
                                   ) c
                           ) d
                   )
             WHERE NVL(ESTOQUE, 0) != 0 OR NVL(ORDENS, 0) != 0 OR NVL(PEDIDOS_VENDA, 0) != 0
                OR NVL(PREVISAO, 0) != 0 OR NVL(NEC_PRODUCAO, 0) != 0
             ORDER BY COD_ITEM
        """), {"empresa_id": empresa_id})
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows, "count": len(rows)}

@app.get("/api/ppcp/planejadores")
@rota_api
def ppcp_planejadores(empresa_id: int = 1):
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT DISTINCT ITPL_COD_FUNC, ITPL_NOME_FUNC
              FROM CLI_ITENS_VW
             WHERE EMPR_ID = :empresa_id AND ITPL_COD_FUNC IS NOT NULL
             ORDER BY ITPL_NOME_FUNC
        """), {"empresa_id": empresa_id})
        rows = [list(row) for row in cursor.fetchall()]
        return {"rows": rows}

@app.get("/api/ppcp/item-linhas-planejamento")
@rota_api
def ppcp_item_linhas_planejamento(cod_item: str, tipos: str, empresa_id: int = 1):
    # Linhas detalhadas (por pedido/ordem) de um item na MAZ_PLANEJAMENTO_PRODUCAO_VW -
    # a mesma view que alimenta os totais (Estoque/Ordens/Demandas) do MPS. Usada no
    # drill-down (duplo clique) das colunas Ordens/Demandas: "tipos" e' uma lista
    # separada por virgula dos tipos da view a trazer (ORD, PDC, PDV_LIB, PDV_BLQ, DEM).
    # DETALHE1/DETALHE2 ja vem formatados pela view (numero do pedido/ordem, cliente ou
    # fornecedor, data), entao não precisa nenhum join manual com TORDENS/TPED_COMPRA -
    # e garante que o drill-down sempre bate com o total mostrado na tabela.
    tipos_lista = [t.strip() for t in tipos.split(",") if t.strip()]
    if not tipos_lista:
        return {"columns": [], "rows": [], "count": 0}
    with db_cursor() as (_conn, cursor):
        binds = {"empresa_id": empresa_id, "cod_item": cod_item}
        placeholders = []
        for i, tipo in enumerate(tipos_lista):
            chave = f"tipo{i}"
            binds[chave] = tipo
            placeholders.append(f":{chave}")
        cursor.execute(montar_ctes(f"""
            SELECT TIPO, QTDE, DT_ENTREGA_IPDV, DETALHE1, DETALHE2
              FROM (
                    SELECT x.TIPO, x.QTDE, x.DT_ENTREGA_IPDV, x.DETALHE1, x.DETALHE2
                      FROM MAZ_PLANEJAMENTO_PRODUCAO_VW x
                      JOIN CLI_ITENS_VW Z ON (Z.ITEMPR_ID = x.ITEMPR_ID)
                     WHERE x.EMPR_ID = :empresa_id
                       AND Z.COD_ITEM = :cod_item
                       AND x.TIPO IN ({",".join(placeholders)})
                     ORDER BY x.DT_ENTREGA_IPDV
                   )
             WHERE ROWNUM <= 300
        """), binds)
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows, "count": len(rows)}

@app.get("/api/ppcp/ordens-analise-planejador")
@rota_api
def ppcp_ordens_analise_planejador(empresa_id: int = 1, planejador: str | None = None):
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT z.cod_item, z.item_desc_tecnica,
                   (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = o.tmasc_item_id) MASCARA,
                   z.itpl_cod_func,
                   NUM_ORDEM, O.DT_INICIAL, O.DT_FINAL, O.DT_LIBERACAO,
                   DECODE(O.IMPRESSA, 1, 'S', 0, 'N') IMPRESSA, O.QTDE, O.QTDE_PENDENTE,
                   z.llc, Z.itpl_tempo_rep
              FROM FOCCO3I.TORDENS o
              JOIN CLI_ITENS_VW z ON (o.itpl_id = z.itpl_id)
             WHERE o.empr_id = :empresa_id
               AND o.final = 0
               AND (:planejador IS NULL OR z.itpl_cod_func = :planejador)
             ORDER BY o.dt_inicial
        """), {"empresa_id": empresa_id, "planejador": planejador or None})
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows, "count": len(rows)}

def _in_lotes(valores, tam=500):
    # Fatia uma lista em lotes (o Oracle limita o IN a 1000 elementos).
    valores = list(valores)
    for i in range(0, len(valores), tam):
        yield valores[i:i + tam]

def _sit_demanda_ind(pendente, saldo, ofs_pendente, of_max_id):
    # Porte do ramo "por demanda" de OTIMIZA.MAZ_RET_SIT_DEM_ORD_FC (demanda
    # aberta, QTDE_PENDENTE > 0). Retorna:
    #   1          saldo disponivel cobre a demanda
    #   3          falta e as OFs abertas do item (+mascara, se houver) nao cobrem
    #   of_max_id  falta, mas as OFs abertas cobrem: ID da maior OF aberta
    # O chamador troca o ID da OF pelo -ID do roteiro final (_ind_com_roteiro).
    if saldo >= pendente:
        return 1
    falta = pendente - saldo
    if ofs_pendente < falta:
        return 3
    return of_max_id

def _ind_com_roteiro(ind, roteiro_final_por_ordem):
    # Se IND e' o ID de uma OF (> 3), troca por -ID do ultimo roteiro com
    # FINAL=1 (maior SEQ); sem roteiro final, mantem o ID da OF.
    if ind is not None and ind > 3:
        return roteiro_final_por_ordem.get(ind, ind)
    return ind

def _mensagem_sit_demanda(ind, num_ordem_por_id, rot_por_id):
    # Texto de MENSAGEM a partir de IND (mesma tabela do CASE que havia no SQL).
    # num_ordem_por_id: {ordem_id: num_ordem}; rot_por_id: {rot_id: (num_ordem, cod_operacao, descricao)}.
    if ind == -1:
        return None
    fixas = {0: "Requisitada", 4: "Em trânsito", 1: "Em estoque", 3: "Sem ordem", 9: "Item comprado"}
    if ind in fixas:
        return fixas[ind]
    if ind > 0:
        num = num_ordem_por_id.get(ind)
        sufixo = f"na OF {num} (sem apontamento)" if num is not None else ""
    else:
        info = rot_por_id.get(-ind)
        if info is None:
            sufixo = ""
        else:
            num, cod_op, desc_op = info
            sufixo = f"na OF {num if num is not None else ''} ({cod_op if cod_op is not None else ''}-{desc_op if desc_op is not None else ''})"
    return "Em produção " + sufixo

@app.get("/api/ppcp/ordem-demandas")
@rota_api
def ppcp_ordem_demandas(num_ordem: str, empresa_id: int = 1):
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT O.ID, O.NUM_ORDEM, z.COD_ITEM, z.ITEM_DESC_TECNICA,
                   (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = O.TMASC_ITEM_ID) MASCARA,
                   O.DT_INICIAL, O.DT_FINAL, O.QTDE, O.QTDE_PENDENTE
              FROM FOCCO3I.TORDENS O
              JOIN CLI_ITENS_VW z ON (O.ITPL_ID = z.ITPL_ID)
             WHERE O.NUM_ORDEM = :num_ordem
               AND O.EMPR_ID = :empresa_id
               AND O.FINAL = 0
        """), {"num_ordem": num_ordem, "empresa_id": empresa_id})
        cab = cursor.fetchone()
        if not cab:
            raise HTTPException(status_code=404, detail="Ordem aberta não encontrada para essa empresa/numero.")
        ordem_id = cab[0]
        cabecalho = {
            "id": cab[0],
            "num_ordem": cab[1],
            "cod_item": cab[2],
            "item_desc_tecnica": cab[3],
            "mascara": cab[4],
            "dt_inicial": str(cab[5]) if cab[5] else None,
            "dt_final": str(cab[6]) if cab[6] else None,
            "qtde": cab[7],
            "qtde_pendente": cab[8],
        }

        # Linhas das demandas (sem a funcao OTIMIZA.MAZ_RET_SIT_DEM_ORD_FC): a
        # situacao (IND/MENSAGEM) e' calculada abaixo em Python, em lote. As 4
        # ultimas colunas (D_*) sao auxiliares e saem da resposta.
        cursor.execute(montar_ctes("""
            SELECT COD_ITEM, TMASC_ITEM_ID, DESC_TECNICA, TP_ITEM, QTDE, QTDE_PENDENTE,
                   CASE WHEN NVL(CASE WHEN x.TMASC_ITEM_ID IS NULL THEN sldt.T_QTDE ELSE sldm.M_QTDE END, 0) < QTDE_PENDENTE
                        THEN 'INSUFICIENTE' ELSE 'OK' END SITUACAO_ESTOQUE,
                   NVL(CASE WHEN x.TMASC_ITEM_ID IS NULL THEN sldt.T_QTDE ELSE sldm.M_QTDE END, 0) ESTOQUE_ATUAL,
                   (SELECT tm.COD_UNID_MED
                      FROM FOCCO3I.TITENS_ESTOQUE te JOIN FOCCO3I.TUNID_MED tm ON (te.UNID_MED_ID = tm.ID)
                     WHERE te.ITEMPR_ID = x.ITEMPR_ID) UM,
                   x.ID D_ID, x.FINAL D_FINAL, x.ITPL_ID D_ITPL_ID, x.TEM_EST D_TEM_EST
              FROM (
                SELECT
                    I.COD_ITEM, D.TMASC_ITEM_ID, I.DESC_TECNICA, D.FINAL, D.QTDE_PENDENTE, D.QTDE,
                    ENG.TP_ITEM, IE.EMPR_ID, IE.ITEM_ID, P.ITEMPR_ID, D.ITPL_ID, D.ID,
                    (SELECT COUNT(*) FROM FOCCO3I.TITENS_ESTOQUE EST WHERE EST.ITEMPR_ID = ENG.ITEMPR_ID) TEM_EST
                FROM FOCCO3I.TDEMANDAS D, FOCCO3I.TITENS_PLANEJAMENTO P, FOCCO3I.TITENS_EMPR IE,
                     FOCCO3I.TITENS I, FOCCO3I.TITENS_ENGENHARIA ENG
               WHERE D.ORDEM_ID = :ordem_id
                 AND P.ID = D.ITPL_ID
                 AND IE.ID = P.ITEMPR_ID
                 AND I.ID = IE.ITEM_ID
                 AND ENG.ITEMPR_ID = IE.ID
              ) x
              LEFT JOIN SLD_ESTQ_TOT sldt ON sldt.T_EMPR_ID = x.EMPR_ID AND sldt.T_ITEM_ID = x.ITEM_ID
              LEFT JOIN SLD_ESTQ_MASC sldm ON sldm.M_EMPR_ID = x.EMPR_ID AND sldm.M_ITEM_ID = x.ITEM_ID
                                          AND sldm.M_TMASC_ITEM_ID = x.TMASC_ITEM_ID
             ORDER BY TP_ITEM, COD_ITEM, x.ID
        """), {"ordem_id": ordem_id, "empresa_id": empresa_id})
        columns, rows = _linhas_com_datas_str(cursor)
        n_vis = len(columns) - 4  # colunas visiveis (as 4 ultimas sao auxiliares)

        # OFs abertas por (ITPL_ID, mascara) dos itens das demandas desta ordem.
        cursor.execute("""
            SELECT O.ITPL_ID, O.TMASC_ITEM_ID, SUM(O.QTDE_PENDENTE), MAX(O.ID)
              FROM FOCCO3I.TORDENS O
             WHERE O.EMPR_ID = :empresa_id AND O.FINAL = 0
               AND O.ITPL_ID IN (SELECT D.ITPL_ID FROM FOCCO3I.TDEMANDAS D WHERE D.ORDEM_ID = :ordem_id)
             GROUP BY O.ITPL_ID, O.TMASC_ITEM_ID
        """, {"empresa_id": empresa_id, "ordem_id": ordem_id})
        ofs_por_itpl = {}
        for itpl_id, masc_id, soma, max_id in cursor.fetchall():
            ofs_por_itpl.setdefault(itpl_id, []).append((masc_id, soma or 0, max_id))

        # IND por demanda (o -1 / 0 / 1 / 3 / ID da OF do antigo MAZ_RET_SIT_DEM_ORD_FC).
        inds = []
        possivel = None  # quantas unidades da ordem o ESTOQUE atual permite (gargalo entre os componentes)
        for r in rows:
            masc_id, qtde_pend = r[1], r[5]
            estoque, d_final, itpl_id, tem_est = r[7], r[n_vis + 1], r[n_vis + 2], r[n_vis + 3]
            if not (d_final == 0 and qtde_pend is not None and qtde_pend > 0):
                inds.append(-1)
            elif not tem_est:
                inds.append(0)  # a funcao so olhava itens com TITENS_ESTOQUE
            else:
                if r[3] in ("F", "C") and cab[8]:
                    # consumo por unidade da ordem = pendente da demanda / pendente da ordem
                    cap = math.floor((estoque or 0) * cab[8] / qtde_pend + 1e-9)
                    if possivel is None or cap < possivel[0]:
                        possivel = (max(cap, 0), r[0])
                if masc_id is None:
                    cand = ofs_por_itpl.get(itpl_id, [])
                else:
                    cand = [c for c in ofs_por_itpl.get(itpl_id, []) if c[0] == masc_id]
                soma_ofs = sum(c[1] for c in cand)
                max_id = max((c[2] for c in cand), default=None)
                inds.append(_sit_demanda_ind(qtde_pend, estoque or 0, soma_ofs, max_id))

        # OF -> -ID do roteiro final (maior SEQ, FINAL=1), so' para IND > 3.
        ids_of = sorted({i for i in inds if i is not None and i > 3})
        roteiro_final = {}
        for lote in _in_lotes(ids_of):
            binds = {f"o{k}": v for k, v in enumerate(lote)}
            cursor.execute(
                "SELECT ORDEM_ID, ID, SEQ FROM FOCCO3I.TORDENS_ROT WHERE FINAL = 1 AND ORDEM_ID IN ("
                + ",".join(f":{k}" for k in binds) + ")", binds)
            melhor = {}
            for ordem_rot, rot_id, seq in cursor.fetchall():
                # ORDER BY SEQ DESC do Oracle poe NULL primeiro; empate de SEQ: o primeiro lido.
                chave = (seq is None, seq if seq is not None else 0)
                if ordem_rot not in melhor or chave > melhor[ordem_rot][0]:
                    melhor[ordem_rot] = (chave, rot_id)
            for ordem_rot, (_chave, rot_id) in melhor.items():
                roteiro_final[ordem_rot] = -rot_id
        inds = [_ind_com_roteiro(i, roteiro_final) for i in inds]

        # Textos: OF sem apontamento (IND > 0) e OF/operacao do roteiro (IND < 0).
        ids_num = sorted({i for i in inds if i is not None and i > 0 and i not in (1, 3, 4, 9)})
        ids_rot = sorted({-i for i in inds if i is not None and i < -1})
        num_ordem_por_id, rot_por_id = {}, {}
        for lote in _in_lotes(ids_num):
            binds = {f"o{k}": v for k, v in enumerate(lote)}
            cursor.execute("SELECT ID, NUM_ORDEM FROM FOCCO3I.TORDENS WHERE ID IN ("
                           + ",".join(f":{k}" for k in binds) + ")", binds)
            num_ordem_por_id.update({i: n for i, n in cursor.fetchall()})
        for lote in _in_lotes(ids_rot):
            binds = {f"r{k}": v for k, v in enumerate(lote)}
            cursor.execute(
                "SELECT R.ID, O.NUM_ORDEM, OP.COD_OPERACAO, OP.DESCRICAO"
                "  FROM FOCCO3I.TORDENS O, FOCCO3I.TORDENS_ROT R, FOCCO3I.TOPERACAO OP"
                " WHERE R.ID IN (" + ",".join(f":{k}" for k in binds) + ")"
                "   AND O.ID = R.ORDEM_ID AND OP.ID = R.OPERACAO_ID", binds)
            rot_por_id.update({i: (n, c, d) for i, n, c, d in cursor.fetchall()})

        columns = columns[:n_vis] + ["MENSAGEM"]
        rows = [r[:n_vis] + [_mensagem_sit_demanda(ind, num_ordem_por_id, rot_por_id)]
                for r, ind in zip(rows, inds)]
        if possivel is not None:
            cabecalho["possivel"] = min(possivel[0], cab[8])
            cabecalho["limitante"] = possivel[1]
        return {"cabecalho": cabecalho, "columns": columns, "rows": rows, "count": len(rows)}

# ---- Análise de Ordens Abertas (semáforos F/C por ordem) -------------------------------------------
# Porte do ramo "por ORDEM" de OTIMIZA.MAZ_RET_SIT_DEM_ORD_FC (lido do banco em 2026-11-27), feito em
# lote: uma consulta traz todas as demandas pendentes das ordens do filtro, outra traz as OFs abertas
# por item, e a regra roda em Python (a função original rodava uma consulta por ordem e por demanda).
#   Para cada demanda pendente (D.FINAL=0, QTDE_PENDENTE>0) de item do tipo pedido (F ou C) que tenha
#   TITENS_ESTOQUE: saldo do item (+máscara, se houver) cobre -> 1; senão, as OFs abertas do item
#   (+máscara) cobrem o que falta -> 2; senão -> 3. A ordem recebe o MAIOR valor (0 = nenhuma demanda
#   pendente desse tipo). Cada demanda é comparada com o saldo inteiro: o saldo NÃO é reservado entre
#   demandas nem entre ordens (igual ao ERP).
ANALISE_ORDENS_DIAS_PADRAO = 120  # data fim padrão: hoje + 120 dias (o "H+120" do MKQ original)
ANALISE_ORDENS_MAX_ORDENS = 300   # teto de números de ordem digitados no filtro
ANALISE_ORDENS_PLANO_MRP = 10     # plano da mensagem do MRP (o mesmo de /api/ordens-producao/listar)

def _sit_demanda_ordem(pendente, saldo, ofs_pendente):
    # Situação de UMA demanda aberta no nível da ordem: 1 estoque cobre / 2 OFs cobrem / 3 nada cobre.
    if saldo >= pendente:
        return 1
    return 3 if ofs_pendente < (pendente - saldo) else 2

def _resumir_ordem_fc(demandas, ofs_por_itpl):
    # demandas: [(tp_item, itpl_id, masc_id, pendente, saldo)] de UMA ordem;
    # ofs_por_itpl: {itpl_id: {masc_id: soma_pendente_das_OFs_abertas}}.
    # Devolve {"F": 0-3, "C": 0-3, "pend": n, "estoque": n, "of": n, "falta": n} (contagens só de F e C).
    res = {"F": 0, "C": 0, "pend": 0, "estoque": 0, "of": 0, "falta": 0}
    for tp, itpl_id, masc_id, pendente, saldo in demandas:
        if tp not in ("F", "C"):
            continue
        por_masc = ofs_por_itpl.get(itpl_id, {})
        if masc_id is None:
            soma_ofs = sum(por_masc.values())      # sem máscara: todas as OFs abertas do item
        else:
            soma_ofs = por_masc.get(masc_id, 0)    # com máscara: só as da mesma máscara
        ind = _sit_demanda_ordem(pendente, saldo, soma_ofs)
        res[tp] = max(res[tp], ind)
        res["pend"] += 1
        res["estoque" if ind == 1 else "of" if ind == 2 else "falta"] += 1
    return res

@app.get("/api/ppcp/analise-ordens")
@rota_api
def ppcp_analise_ordens(empresa_id: int = 1, planejador: str | None = None, data_fim: str | None = None,
                        ordens: str | None = None, impressa: str | None = None, cod_material: str | None = None):
    # Ordens abertas (FINAL=0) até data_fim, com os semáforos F (fabricados) e C (comprados) e as
    # contagens de demandas por situação. Filtros opcionais: planejador (código), lista de números de
    # ordem, impressa ('S' / 'N') e código de um material que a ordem consome (demanda pendente ou não).
    try:
        dt_fim = date.fromisoformat(data_fim) if data_fim else date.today() + timedelta(days=ANALISE_ORDENS_DIAS_PADRAO)
    except ValueError:
        raise HTTPException(status_code=400, detail="data_fim inválida (use AAAA-MM-DD).")
    if impressa not in (None, "", "S", "N"):
        raise HTTPException(status_code=400, detail="impressa deve ser S ou N.")
    nums = [t for t in re.split(r"[\s,;]+", ordens or "") if t]
    if any(not t.isdigit() for t in nums):
        raise HTTPException(status_code=400, detail="ordens: informe só números, separados por vírgula.")
    if len(nums) > ANALISE_ORDENS_MAX_ORDENS:
        raise HTTPException(status_code=400, detail=f"ordens: no máximo {ANALISE_ORDENS_MAX_ORDENS} números.")

    # Filtro das ordens (mesmo texto nas consultas de ordens e de demandas; sem função na coluna do WHERE).
    filtro = ["O.EMPR_ID = :empresa_id", "O.FINAL = 0", "O.DT_FINAL < :dt_fim_mais1"]
    binds = {"empresa_id": empresa_id, "dt_fim_mais1": datetime.combine(dt_fim + timedelta(days=1), datetime.min.time())}
    if planejador:
        filtro.append("Z.ITPL_COD_FUNC = :planejador")
        binds["planejador"] = planejador
    if nums:
        chaves = []
        for i, t in enumerate(nums):
            binds[f"n{i}"] = int(t)
            chaves.append(f":n{i}")
        filtro.append("O.NUM_ORDEM IN (" + ",".join(chaves) + ")")
    if impressa:
        filtro.append("O.IMPRESSA = :impressa")
        binds["impressa"] = 1 if impressa == "S" else 0
    if cod_material:
        filtro.append("""O.ID IN (SELECT DM.ORDEM_ID
                                     FROM FOCCO3I.TDEMANDAS DM
                                     JOIN FOCCO3I.TITENS_PLANEJAMENTO PM ON PM.ID = DM.ITPL_ID
                                     JOIN FOCCO3I.TITENS_EMPR EM ON EM.ID = PM.ITEMPR_ID
                                     JOIN FOCCO3I.TITENS IM ON IM.ID = EM.ITEM_ID
                                    WHERE IM.COD_ITEM LIKE :cod_material ESCAPE '\\')""")
        # parcial: "0151" acha 40.010.0151 (busca por trecho; % e _ digitados não viram curinga)
        trecho = cod_material.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        binds["cod_material"] = f"%{trecho}%"
    where = " AND ".join(filtro)

    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes(f"""
            SELECT O.ID, O.NUM_ORDEM, O.TIPO_ORDEM, O.DT_INICIAL, O.DT_FINAL, O.DT_LIBERACAO, O.IMPRESSA,
                   O.QTDE, O.QTDE_PENDENTE, Z.ITPL_COD_FUNC, Z.LLC, Z.ITPL_TEMPO_REP,
                   Z.COD_ITEM, O.TMASC_ITEM_ID, Z.ITEM_DESC_TECNICA,
                   (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = O.TMASC_ITEM_ID) MASCARA,
                   (SELECT E.COD_DESENHO
                      FROM FOCCO3I.TITENS_ENGENHARIA E
                      JOIN FOCCO3I.TITENS_PLANEJAMENTO PL ON PL.ITEMPR_ID = E.ITEMPR_ID
                     WHERE PL.ID = O.ITPL_ID AND ROWNUM = 1) DESENHO,
                   O.CREATED_BY,
                   (SELECT REPLACE(P.MENSAGEM, ' para', '')
                      FROM FOCCO3I.TPERFIL_ITENS P
                     WHERE P.PLANO_ID = :plano_mrp AND P.EMPR_ID = O.EMPR_ID AND P.ITPL_ID = O.ITPL_ID
                       AND P.TIPO_ORD_DEM = O.TIPO_ORDEM AND P.REFERENCIA = TO_CHAR(O.NUM_ORDEM)
                       AND ROWNUM = 1) MENSAGEM_MRP
              FROM FOCCO3I.TORDENS O
              JOIN CLI_ITENS_VW Z ON Z.ITPL_ID = O.ITPL_ID
             WHERE {where}
             ORDER BY O.DT_INICIAL, O.NUM_ORDEM
        """), {**binds, "plano_mrp": ANALISE_ORDENS_PLANO_MRP})
        linhas = cursor.fetchall()

        # Origem (I = interno, T = terceiro): maior ORIGEM entre as operações do roteiro, só das abertas.
        cursor.execute("""
            SELECT R.ORDEM_ID, MAX(OP.ORIGEM)
              FROM FOCCO3I.TORDENS_ROT R
              JOIN FOCCO3I.TORDENS O ON O.ID = R.ORDEM_ID
              JOIN FOCCO3I.TOPERACAO OP ON OP.ID = R.OPERACAO_ID
             WHERE O.EMPR_ID = :empresa_id AND O.FINAL = 0
             GROUP BY R.ORDEM_ID
        """, {"empresa_id": empresa_id})
        origem_por_ordem = {oid: orig for oid, orig in cursor.fetchall()}

        # Demandas pendentes de itens F/C (com TITENS_ESTOQUE) das ordens do filtro, já com o saldo.
        cursor.execute(montar_ctes(f"""
            SELECT D.ORDEM_ID, ENG.TP_ITEM, D.ITPL_ID, D.TMASC_ITEM_ID, D.QTDE_PENDENTE,
                   NVL(CASE WHEN D.TMASC_ITEM_ID IS NULL THEN SLDT.T_QTDE ELSE SLDM.M_QTDE END, 0) SALDO
              FROM FOCCO3I.TORDENS O
              JOIN CLI_ITENS_VW Z ON Z.ITPL_ID = O.ITPL_ID
              JOIN FOCCO3I.TDEMANDAS D ON D.ORDEM_ID = O.ID AND D.FINAL = 0 AND D.QTDE_PENDENTE > 0
              JOIN FOCCO3I.TITENS_PLANEJAMENTO P ON P.ID = D.ITPL_ID
              JOIN FOCCO3I.TITENS_EMPR TE ON TE.ID = P.ITEMPR_ID
              JOIN FOCCO3I.TITENS_ENGENHARIA ENG ON ENG.ITEMPR_ID = P.ITEMPR_ID AND ENG.TP_ITEM IN ('F', 'C')
              LEFT JOIN SLD_ESTQ_TOT SLDT ON SLDT.T_EMPR_ID = O.EMPR_ID AND SLDT.T_ITEM_ID = TE.ITEM_ID
              LEFT JOIN SLD_ESTQ_MASC SLDM ON SLDM.M_EMPR_ID = O.EMPR_ID AND SLDM.M_ITEM_ID = TE.ITEM_ID
                                          AND SLDM.M_TMASC_ITEM_ID = D.TMASC_ITEM_ID
             WHERE EXISTS (SELECT 1 FROM FOCCO3I.TITENS_ESTOQUE EST WHERE EST.ITEMPR_ID = ENG.ITEMPR_ID)
               AND {where}
        """), binds)
        demandas_por_ordem = {}
        for ordem_id, tp, itpl_id, masc_id, pendente, saldo in cursor.fetchall():
            demandas_por_ordem.setdefault(ordem_id, []).append((tp, itpl_id, masc_id, pendente or 0, saldo or 0))

        # OFs abertas por (item, máscara) - a cobertura que a regra considera.
        cursor.execute("""
            SELECT O.ITPL_ID, O.TMASC_ITEM_ID, SUM(O.QTDE_PENDENTE)
              FROM FOCCO3I.TORDENS O
             WHERE O.EMPR_ID = :empresa_id AND O.FINAL = 0
             GROUP BY O.ITPL_ID, O.TMASC_ITEM_ID
        """, {"empresa_id": empresa_id})
        ofs_por_itpl = {}
        for itpl_id, masc_id, soma in cursor.fetchall():
            ofs_por_itpl.setdefault(itpl_id, {})[masc_id] = soma or 0

    hoje = date.today()
    saida = []
    vistos = set()  # CLI_ITENS_VW pode repetir a linha do item (um TITENS_ESTOQUE por almoxarifado)
    for (oid, num, tipo, dt_ini, dt_fin, dt_lib, imp, qtde, qtde_pend, cod_func, llc, tempo_rep,
         cod_item, masc_id, desc, mascara, desenho, criado_por, msg_mrp) in linhas:
        if oid in vistos:
            continue
        vistos.add(oid)
        r = _resumir_ordem_fc(demandas_por_ordem.get(oid, []), ofs_por_itpl)
        saida.append({
            "id": oid, "numOrdem": num, "tipoOrdem": tipo, "origem": origem_por_ordem.get(oid) or "",
            "dtInicial": _fmt_data_br(dt_ini), "dtFinal": _fmt_data_br(dt_fin), "dtLiberacao": _fmt_data_br(dt_lib),
            "dtFinalTs": _ts_ms(dt_fin), "atrasada": bool(dt_fin and dt_fin.date() < hoje),
            "impressa": "S" if imp == 1 else "N",
            "qtde": float(qtde or 0), "qtdePendente": float(qtde_pend or 0),
            "planejador": cod_func or "", "llc": llc, "tempoRep": tempo_rep,
            "codItem": cod_item, "mascaraId": masc_id, "descricao": desc or "", "mascara": mascara or "",
            "desenho": desenho or "", "criadoPor": (criado_por or "").split(" (")[0].strip(),
            "mensagemMrp": (msg_mrp or "").strip(),
            "sitF": r["F"], "sitC": r["C"],
            "demPend": r["pend"], "demEstoque": r["estoque"], "demOf": r["of"], "demFalta": r["falta"],
        })
    return {"ordens": saida, "count": len(saida), "dataFim": dt_fim.isoformat()}


@app.get("/api/ppcp/posicao-estrutura")
@rota_api
def ppcp_posicao_estrutura(cod_item: str, quantidade: float = 1, tmasc_item_id: int | None = None, empresa_id: int = 1):
    # Explosao de estrutura (BOM) a partir de um item raiz e uma quantidade
    # desejada dele - responde "pra fazer X unidades deste item, o que falta:
    # tem estoque, ja tem OF/OC aberta cobrindo, ou realmente falta"?
    #
    # O calculo faz "netting" nivel a nivel (igual MRP classico), não só
    # multiplica a quantidade pedida por toda a arvore: se o ESTOQUE+OC de um
    # item ja cobre a necessidade dele, considera-se que NADA precisa ser
    # fabricado desse item - logo os componentes dele não herdam nenhuma
    # demanda (ou herdam só a parte que falta, se a cobertura for parcial).
    # Sem isso, um item com estoque de sobra no nivel de cima continuaria
    # "pedindo" material pros filhos mesmo sem nenhuma ordem nova realmente
    # planejada pra ele.
    #
    # OF (ordem de fabricação) em aberto do proprio item não entra nessa
    # conta de cobertura pra fins de repasse aos filhos (ver comentario em
    # _nettar_estrutura) - só entra no SALDO exibido pra ele mesmo. Uma OF
    # ainda e' producao que vai acontecer, entao ainda depende dos
    # componentes dela; tratar OF como se fosse estoque pronto escondia falta
    # real de componente por baixo de uma ordem que talvez nem consiga sair
    # do papel.
    #
    # Pra isso funcionar certo quando o mesmo item aparece em mais de um
    # ramo da arvore (a necessidade dele tem que ser a SOMA de todos os pais
    # antes de nettar, uma unica vez), o processamento segue a ordem
    # topologica calculada aqui mesmo (Kahn) - garante que todo pai e'
    # processado (e a necessidade dele repassada) antes de qualquer filho,
    # mesmo que o filho tenha varios pais em profundidades diferentes.
    # Independe do LLC oficial do ERP (usado só pra exibicao); calcular a
    # propria ordem evita depender de FOCCO3I.TITENS_PLANEJAMENTO.LLC estar
    # correto/preenchido pra todo item da arvore.
    #
    # Cada ocorrencia do item na arvore ainda vira uma linha na tabela (mesmo
    # item usado em 2 submontagens aparece 2x, na ordem de explosao/
    # profundidade), mas a NECESSIDADE/SALDO mostrados sao os do item como um
    # todo (resultado do netting acima), entao toda ocorrencia do mesmo
    # codigo mostra o mesmo numero.
    with db_cursor() as (conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT ITEM_ID, ITEMPR_ID, COD_ITEM
              FROM CLI_ITENS_VW
             WHERE EMPR_ID = :empresa_id AND UPPER(COD_ITEM) = UPPER(:cod_item)
             FETCH FIRST 1 ROW ONLY
        """), {"empresa_id": empresa_id, "cod_item": cod_item})
        root = cursor.fetchone()
        if not root:
            raise HTTPException(status_code=404, detail="Item não encontrado.")
        root_item_id, root_itempr_id, cod_item = root  # normaliza pro codigo com a grafia exata do banco (busca acima e' case-insensitive)
        root_no = (root_item_id, tmasc_item_id)

        adjacencia, no_para_cod = _montar_estrutura_via_ep(cursor, root_itempr_id, tmasc_item_id)
        no_para_cod.setdefault(root_no, cod_item)
        ordem_topologica, profundidade = _ordem_topologica_estrutura(adjacencia, [root_no])

        # Explosao depth-first (Python) só pra definir a ORDEM DE EXIBICAO
        # das linhas (uma por ocorrencia, indentada como uma estrutura
        # tradicional) - "caminho" e' o conjunto de NOS ancestrais deste
        # ramo especifico, entao um no repetido em ramos DIFERENTES continua
        # aparecendo normalmente; só para de descer se ele reaparecer no
        # MESMO ramo (ciclo real).
        resultado = []  # [(nivel, no, cod), ...] em ordem de explosao
        pai_da_linha = []  # indice (em resultado) da linha-pai de cada ocorrencia; None na raiz
        def explodir(no, cod, nivel, caminho, idx_pai=None):
            idx_atual = len(resultado)
            resultado.append((nivel, no, cod))
            pai_da_linha.append(idx_pai)
            if no in caminho:
                return
            novo_caminho = caminho | {no}
            for filho_no, filho_cod, _qtde_unit in adjacencia.get(no, []):
                explodir(filho_no, filho_cod, nivel + 1, novo_caminho, idx_atual)
        explodir(root_no, cod_item, 0, frozenset())

        codigos = list({cod for _nivel, _no, cod in resultado})

        llc_tipo_desc = _buscar_llc_tipo_desc(cursor, empresa_id, codigos)
        llc_por_codigo = {cod: v[0] for cod, v in llc_tipo_desc.items()}
        tipo_por_codigo = {cod: v[1] for cod, v in llc_tipo_desc.items()}
        desc_por_codigo = {cod: v[2] for cod, v in llc_tipo_desc.items()}

        pos_por_codigo = _buscar_posicao_agregada(cursor, empresa_id, codigos)

        # Posicao por NO: qualquer no configuravel (mascara resolvida pela
        # procedure, não só a raiz) usa a posicao da SUA propria mascara;
        # os demais usam a posicao agregada/generica de cima. Ver
        # Claude outputs/feat-migracao-cli-aux-ep-pr-concluida.md.
        pares_com_mascara = {(cod, no[1]) for _nivel, no, cod in resultado if no[1] is not None}
        pos_por_par, mascara_por_par = _buscar_posicoes_e_mascaras_por_par(cursor, empresa_id, pares_com_mascara)

        pos_por_no = {}
        mascara_por_no = {}
        for _nivel, no, cod in resultado:
            if no[1] is not None:
                pos_por_no[no] = pos_por_par.get((cod, no[1]), (0.0, 0.0, 0.0))
                mascara_por_no[no] = mascara_por_par.get((cod, no[1]), "-")
            else:
                pos_por_no[no] = pos_por_codigo.get(cod, (0.0, 0.0, 0.0))
                mascara_por_no[no] = "-"

        cursor.close()
        conn.close()

        necessidade_por_no, saldo_por_no = _nettar_estrutura(
            adjacencia, ordem_topologica, {root_no: quantidade}, pos_por_no, no_para_cod.keys()
        )

        def montar_linha(no, nivel_estrutural, cod):
            estoque, of_qtd, oc_qtd = pos_por_no.get(no, (0.0, 0.0, 0.0))
            necessidade = necessidade_por_no.get(no, 0.0)
            saldo = saldo_por_no.get(no, estoque + of_qtd + oc_qtd - necessidade)
            llc = llc_por_codigo.get(cod)
            nivel_exibido = llc if llc is not None else profundidade.get(no, nivel_estrutural)
            tipo_item = tipo_por_codigo.get(cod)
            descricao = desc_por_codigo.get(cod, "")
            mascara = mascara_por_no.get(no, "-")
            return [nivel_exibido, cod, descricao, mascara, necessidade, estoque, of_qtd, oc_qtd, saldo, tipo_item]

        # Colunas extras no FIM (o front localiza por nome): NUM_NIVEL = profundidade real da
        # ocorrencia neste ramo (o NUM_LLC e' o nivel global do item no ERP e pode divergir dela);
        # ID_LINHA/ID_PAI = posicao da linha e da linha-pai, para o modo "Classificar" (arvore).
        rows = [
            montar_linha(no, nivel, cod) + [nivel, i, pai_da_linha[i]]
            for i, (nivel, no, cod) in enumerate(resultado)
        ]

        return {
            "columns": ["NUM_LLC", "COD_ITEM", "DESCRICAO", "MASCARA", "NECESSIDADE", "ESTOQUE", "OF", "OC", "SALDO", "TIPO_ITEM", "NUM_NIVEL", "ID_LINHA", "ID_PAI"],
            "rows": rows,
            "count": len(rows),
        }

@app.get("/api/ppcp/posicao-itens")
@rota_api
def ppcp_posicao_itens(itens: str, empresa_id: int = 1):
    # Explode e netta VARIOS itens de uma vez (mesmo algoritmo nivel-a-nivel
    # de /api/ppcp/posicao-estrutura, ver o comentario la), mas CONSOLIDADO
    # por codigo em vez de uma linha por ocorrencia: o usuario quer montar um
    # cenario com varios itens (ex: "quero produzir 3 de A e 5 de B") e ver
    # tudo que precisa comprar/fabricar JUNTO - um parafuso usado tanto em A
    # quanto em B aparece UMA vez só, com a necessidade dos dois somada, sem
    # indicar de qual "pai" ele veio (não faz sentido com varias raizes ao
    # mesmo tempo, por isso sem indentacao/LLC por ocorrencia aqui).
    #
    # "itens" e' um JSON (lista de {cod_item, quantidade, tmasc_item_id?})
    # codificado na query string - GET com corpo JSON na query pra manter o
    # mesmo padrão (só GET) do resto do arquivo.
    try:
        lista_itens = json.loads(itens)
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="Parâmetro 'itens' inválido (esperado JSON).")
    if not isinstance(lista_itens, list) or not lista_itens:
        raise HTTPException(status_code=400, detail="Informe ao menos um item.")

    entradas = []
    for it in lista_itens:
        cod = str((it or {}).get("cod_item", "")).strip()
        if not cod:
            continue
        try:
            quantidade = float(it.get("quantidade", 0) or 0)
        except (TypeError, ValueError):
            quantidade = 0.0
        if quantidade <= 0:
            continue
        tmasc_item_id = it.get("tmasc_item_id")
        try:
            tmasc_item_id = int(tmasc_item_id) if tmasc_item_id else None
        except (TypeError, ValueError):
            tmasc_item_id = None
        entradas.append({"cod_item": cod, "quantidade": quantidade, "tmasc_item_id": tmasc_item_id})
    if not entradas:
        raise HTTPException(status_code=400, detail="Informe ao menos um item com quantidade válida.")

    with db_cursor() as (conn, cursor):
        # Resolve cada item digitado (case-insensitive) pra ITEM_ID/ITEMPR_ID +
        # grafia exata - só segue adiante com os que existirem.
        codigos_digitados = sorted({e["cod_item"] for e in entradas})
        placeholders = ", ".join(f"UPPER(:c{i})" for i in range(len(codigos_digitados)))
        params_cod = {f"c{i}": cod for i, cod in enumerate(codigos_digitados)}
        params_cod["empresa_id"] = empresa_id
        cursor.execute(montar_ctes(f"""
            SELECT ITEM_ID, ITEMPR_ID, COD_ITEM
              FROM CLI_ITENS_VW
             WHERE EMPR_ID = :empresa_id AND UPPER(COD_ITEM) IN ({placeholders})
        """), params_cod)
        resolvidos_por_upper = {}
        for item_id, itempr_id, cod_canonico in cursor.fetchall():
            resolvidos_por_upper.setdefault(cod_canonico.upper(), (item_id, itempr_id, cod_canonico))

        raizes = []
        nao_encontrados = []
        for e in entradas:
            achado = resolvidos_por_upper.get(e["cod_item"].upper())
            if not achado:
                nao_encontrados.append(e["cod_item"])
                continue
            item_id, itempr_id, cod_canonico = achado
            raizes.append({"item_id": item_id, "itempr_id": itempr_id, "cod": cod_canonico, "quantidade": e["quantidade"], "tmasc_item_id": e["tmasc_item_id"]})
        if not raizes:
            raise HTTPException(status_code=404, detail="Nenhum dos itens informados foi encontrado.")

        # Cada RAIZ vira uma ou mais "instancias" - uma por (item_id,
        # TMASC_ITEM_ID) distinto pedida pra ela - soma a quantidade se o
        # mesmo par (codigo, mascara) foi digitado mais de uma vez. Cada
        # instancia e' um NO proprio (ver _montar_estrutura_via_ep), entao a
        # MESMA raiz configuravel pedida em mascaras diferentes (ex.:
        # DEHM32T 500MM e DEHM32T 600MM) automaticamente vira duas linhas
        # separadas, cada uma nettada contra a posicao da sua propria
        # mascara - sem precisar de nenhum caso especial pra isso (a chave
        # (item_id, tmasc_item_id) ja' resolve).
        instancias_raiz = {}
        itempr_por_no_raiz = {}
        for r in raizes:
            no = (r["item_id"], r["tmasc_item_id"])
            instancias_raiz[no] = instancias_raiz.get(no, 0.0) + r["quantidade"]
            itempr_por_no_raiz[no] = r["itempr_id"]

        # A procedure CLI_AUX_EP_PR TRUNCATA CLI_AUX_EP_WK a cada chamada
        # (ver _montar_estrutura_via_ep), entao cada raiz e' explodida e LIDA
        # antes de chamar a próxima - não da pra rodar todas de uma vez e ler
        # junto no final. As adjacencias de cada raiz sao mescladas num dict
        # aninhado (por PAR pai->filho) pra descartar automaticamente arestas
        # repetidas quando duas raizes compartilham o mesmo componente (o
        # mesmo vinculo do BOM, encontrado por caminhos diferentes, sempre
        # tem o mesmo qtde/cod - nunca conflita).
        adjacencia_bruta = {}  # {no_pai: {no_filho: (cod_filho, qtde)}}
        no_para_cod = {}
        for no_raiz, itempr_id in itempr_por_no_raiz.items():
            _item_id_raiz, tmasc_item_id_raiz = no_raiz
            adj_raiz, cod_raiz = _montar_estrutura_via_ep(cursor, itempr_id, tmasc_item_id_raiz)
            no_para_cod.update(cod_raiz)
            for pai_no, filhos in adj_raiz.items():
                destino = adjacencia_bruta.setdefault(pai_no, {})
                for filho_no, filho_cod, qtde in filhos:
                    destino[filho_no] = (filho_cod, qtde)
        for r in raizes:
            no_para_cod.setdefault((r["item_id"], r["tmasc_item_id"]), r["cod"])

        adjacencia = {
            pai_no: [(filho_no, cod, qtde) for filho_no, (cod, qtde) in filhos.items()]
            for pai_no, filhos in adjacencia_bruta.items()
        }

        raizes_nos = list(instancias_raiz.keys())
        ordem_topologica, _profundidade = _ordem_topologica_estrutura(adjacencia, raizes_nos)

        codigos_todos = list({cod for cod in no_para_cod.values()})
        llc_tipo_desc = _buscar_llc_tipo_desc(cursor, empresa_id, codigos_todos)
        pos_por_codigo = _buscar_posicao_agregada(cursor, empresa_id, codigos_todos)

        # Posicao por NO (raiz ou componente) - mesma logica de
        # /api/ppcp/posicao-estrutura: no com mascara resolvida usa a
        # posicao daquela mascara especifica, os demais usam a agregada.
        pares_com_mascara = {(cod, no[1]) for no, cod in no_para_cod.items() if no[1] is not None}
        pos_por_par, mascara_por_par = _buscar_posicoes_e_mascaras_por_par(cursor, empresa_id, pares_com_mascara)

        pos_por_no = {}
        for no, cod in no_para_cod.items():
            if no[1] is not None:
                pos_por_no[no] = pos_por_par.get((cod, no[1]), (0.0, 0.0, 0.0))
            else:
                pos_por_no[no] = pos_por_codigo.get(cod, (0.0, 0.0, 0.0))

        cursor.close()
        conn.close()

        necessidade_por_no, _saldo_por_no = _nettar_estrutura(
            adjacencia, ordem_topologica, dict(instancias_raiz), pos_por_no, no_para_cod.keys()
        )

        # Consolida por (CODIGO, MASCARA) - não por no/ocorrencia - só o que
        # não e' raiz: o mesmo componente alcancado a partir de raizes
        # diferentes soma a necessidade antes de comparar com o estoque,
        # "todos os parafusos numa linha só, sem saber se veio do pai A ou
        # B". A chave de consolidacao inclui a mascara (TMASC_ITEM_ID) e não
        # só o codigo: um componente configuravel (ex.: 30.010.3264, que
        # tem variacao 500MM/600MM) alcancado em mascaras DIFERENTES por
        # ramos diferentes agora vira uma linha POR MASCARA, cada uma com
        # sua propria posicao - sao pecas fisicamente diferentes, misturar
        # o estoque delas numa linha só seria errado. Um componente sem
        # mascara (não configuravel) continua consolidado só por codigo,
        # como antes (todo no dele tem tmasc_item_id=None, entao cai no
        # mesmo grupo (cod, None) de qualquer forma). Quando o MESMO par
        # (codigo, mascara) e' alcancado por mais de um NO (o mesmo
        # vinculo/mascara reencontrado por caminhos diferentes), a posicao
        # exibida soma a de cada um desses nos - generaliza pra qualquer
        # nivel a mesma correcao que ja fizemos pra raiz (ver
        # "Claude outputs/licoes-auditorias-e-correcoes.md", secao 4). As
        # raizes ja tem linha(s) propria(s) montada(s) acima, uma por
        # instancia/mascara.
        raizes_nos_set = set(raizes_nos)
        necessidade_por_grupo = {}
        nos_por_grupo = {}
        for no, cod in no_para_cod.items():
            if no in raizes_nos_set:
                continue
            _item_id, tmasc_item_id = no
            grupo = (cod, tmasc_item_id)
            necessidade_por_grupo[grupo] = necessidade_por_grupo.get(grupo, 0.0) + necessidade_por_no.get(no, 0.0)
            nos_por_grupo.setdefault(grupo, set()).add(no)

        posicao_consolidada_por_grupo = {}
        for grupo, nos in nos_por_grupo.items():
            est = of_ = oc_ = 0.0
            for no in nos:
                e, o, c = pos_por_no.get(no, (0.0, 0.0, 0.0))
                est += e
                of_ += o
                oc_ += c
            posicao_consolidada_por_grupo[grupo] = (est, of_, oc_)

        def chave_ordenacao(cod, llc_override=None):
            llc = llc_override if llc_override is not None else llc_tipo_desc.get(cod, (None, None, ""))[0]
            return (llc if llc is not None else 999, cod)

        linhas = []  # [(chave_ordenacao, linha), ...] - raizes (por instancia) + componentes, ordenados juntos no final
        for no in raizes_nos:
            cod = no_para_cod[no]
            llc, tipo, desc = llc_tipo_desc.get(cod, (None, None, ""))
            estoque, of_qtd, oc_qtd = pos_por_no.get(no, (0.0, 0.0, 0.0))
            quantidade = instancias_raiz[no]
            saldo = estoque + of_qtd + oc_qtd - quantidade
            mascara = mascara_por_par.get((cod, no[1]), "-") if no[1] is not None else "-"
            linha = [llc, cod, desc, mascara, quantidade, estoque, of_qtd, oc_qtd, saldo, tipo]
            linhas.append((chave_ordenacao(cod, llc), linha))

        for (cod, tmasc_item_id), necessidade in necessidade_por_grupo.items():
            llc, tipo, desc = llc_tipo_desc.get(cod, (None, None, ""))
            estoque, of_qtd, oc_qtd = posicao_consolidada_por_grupo.get((cod, tmasc_item_id), (0.0, 0.0, 0.0))
            saldo = estoque + of_qtd + oc_qtd - necessidade
            mascara = mascara_por_par.get((cod, tmasc_item_id), "-") if tmasc_item_id is not None else "-"
            linha = [llc, cod, desc, mascara, necessidade, estoque, of_qtd, oc_qtd, saldo, tipo]
            linhas.append((chave_ordenacao(cod, llc), linha))

        linhas.sort(key=lambda par: par[0])
        rows = [linha for _chave, linha in linhas]

        resposta = {
            "columns": ["NUM_LLC", "COD_ITEM", "DESCRICAO", "MASCARA", "NECESSIDADE", "ESTOQUE", "OF", "OC", "SALDO", "TIPO_ITEM"],
            "rows": rows,
            "count": len(rows),
        }
        if nao_encontrados:
            resposta["avisos"] = ["Item(ns) não encontrado(s), ignorado(s): " + ", ".join(nao_encontrados)]
        return resposta

# O Oracle não aceita mais de 1000 expressoes numa lista IN - uma explosao de
# estrutura grande passa disso, entao as consultas por codigo vao em lotes.
LIMITE_IN_ORACLE = 1000

def _consultar_em_lotes(cursor, sql_template, codigos, params_fixos):
    # sql_template tem um "{placeholders}" no lugar da lista do IN; os codigos
    # viram bind variables (:cod0, :cod1, ...) - nunca interpolados no SQL.
    resultado = []
    for inicio in range(0, len(codigos), LIMITE_IN_ORACLE):
        lote = codigos[inicio:inicio + LIMITE_IN_ORACLE]
        placeholders = ", ".join(f":cod{i}" for i in range(len(lote)))
        params = dict(params_fixos)
        params.update({f"cod{i}": cod for i, cod in enumerate(lote)})
        cursor.execute(sql_template.format(placeholders=placeholders), params)
        resultado.extend(cursor.fetchall())
    return resultado

def _agrupar_quantidades(bruto, campo_qtde):
    # Dedup por cod_item somando as quantidades - o mesmo codigo pode vir
    # repetido na lista enviada pelo frontend.
    agrupado = {}
    for entrada in bruto if isinstance(bruto, list) else []:
        cod = str((entrada or {}).get("cod_item", "")).strip()
        if not cod:
            continue
        try:
            qtde = float((entrada or {}).get(campo_qtde, 0) or 0)
        except (TypeError, ValueError):
            continue
        agrupado[cod] = agrupado.get(cod, 0.0) + qtde
    return agrupado

@app.get("/api/ppcp/relatorio-financeiro")
@rota_api
def ppcp_relatorio_financeiro(
    empresa_id: int = 1,
    itens_raiz: str = "[]",
    itens_falta: str = "[]",
):
    try:
        raiz_bruto = json.loads(itens_raiz)
        falta_bruto = json.loads(itens_falta)
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="json_invalido")

    qtde_por_raiz = _agrupar_quantidades(raiz_bruto, "quantidade")
    qtde_por_falta = _agrupar_quantidades(falta_bruto, "saldo_negativo")

    sql_saida = """
        WITH RANKED AS (
          SELECT t.COD_ITEM, t.DESC_TECNICA, TO_CHAR(ts.DT_EMIS,'YYYY-MM-DD') DT_NF,
                 tn.PRECO_UNIT,
                 ROW_NUMBER() OVER (PARTITION BY t.COD_ITEM ORDER BY ts.DT_EMIS DESC) RN
            FROM FOCCO3I.TNFS_SAIDA ts
            JOIN FOCCO3I.TITENS_NFS tn       ON ts.ID = tn.NFS_ID
            JOIN FOCCO3I.TTIPOS_NF tp        ON tp.ID = tn.TPNF_ID
            JOIN FOCCO3I.TITENS_COMERCIAL tc ON tn.ITCM_ID = tc.ID
            JOIN FOCCO3I.TITENS_EMPR te      ON tc.ITEMPR_ID = te.ID
            JOIN FOCCO3I.TITENS t            ON te.ITEM_ID = t.ID
           WHERE ts.SIT_NF <> 'C' AND tp.RECEITA = 1
             AND ts.EMPR_ID = :empresa_id
             AND t.COD_ITEM IN ({placeholders})
        )
        SELECT COD_ITEM, DESC_TECNICA, DT_NF, PRECO_UNIT FROM RANKED WHERE RN = 1
    """

    sql_entrada = """
        WITH RANKED AS (
          SELECT it.COD_ITEM, it.DESC_TECNICA, f.DESCRICAO FORNECEDOR,
                 tn.PRECO_UNIT, TO_CHAR(te.DT_ENT,'YYYY-MM-DD') DT_NF,
                 umn.COD_UNID_MED NF_UM,
                 -- QTDE_CORRIGIDA e' a QTDE ja convertida pra unidade de estoque
                 -- (parafuso vem por cento: QTDE 4 CT = QTDE_CORRIGIDA 400 UN).
                 -- Dividir o valor da linha por ela da o preco por unidade de
                 -- estoque, que e' a unidade em que o netting devolve a falta.
                 tn.VLR_TOTAL / NULLIF(tn.QTDE_CORRIGIDA, 0) PRECO_UM_ESTOQUE,
                 ROW_NUMBER() OVER (PARTITION BY it.COD_ITEM ORDER BY te.DT_ENT DESC) RN
            FROM FOCCO3I.TNFS_ENTRADA te
            JOIN FOCCO3I.TITENS_NFE tn          ON tn.NFE_ID = te.ID
            JOIN FOCCO3I.TFORNECEDORES f        ON f.ID = te.TFOR_ID
            JOIN FOCCO3I.TITENS_SUPRIMENTOS its ON its.ID = tn.ITES_ID
            JOIN FOCCO3I.TITENS_EMPR ite2       ON ite2.ID = its.ITEMPR_ID
            JOIN FOCCO3I.TITENS it              ON it.ID = ite2.ITEM_ID
            LEFT JOIN FOCCO3I.TUNID_MED umn     ON umn.ID = tn.UNID_MED_ID
           WHERE te.EMPR_ID = :empresa_id
             AND it.COD_ITEM IN ({placeholders})
        )
        SELECT COD_ITEM, DESC_TECNICA, FORNECEDOR, PRECO_UNIT, DT_NF, NF_UM, PRECO_UM_ESTOQUE
          FROM RANKED WHERE RN = 1
    """

    # LOTE_MIN/LOTE_MULT e a unidade de ESTOQUE do item. O netting e o lote estao
    # ambos nessa unidade; o preco da NF nao - ver a conversao mais abaixo.
    sql_planejamento = """
        SELECT it.COD_ITEM, ies.UNID_MED_ID, ume.COD_UNID_MED,
               NVL(p.LOTE_MIN, 0), NVL(p.LOTE_MULT, 0)
          FROM FOCCO3I.TITENS it
          JOIN FOCCO3I.TITENS_EMPR ie        ON ie.ITEM_ID = it.ID
          JOIN FOCCO3I.TITENS_ESTOQUE ies    ON ies.ITEMPR_ID = ie.ID
          LEFT JOIN FOCCO3I.TITENS_PLANEJAMENTO p ON p.ITEMPR_ID = ie.ID
          LEFT JOIN FOCCO3I.TUNID_MED ume    ON ume.ID = ies.UNID_MED_ID
         WHERE ie.EMPR_ID = :empresa_id
           AND it.COD_ITEM IN ({placeholders})
    """

    with db_cursor() as (_conn, cursor):
        preco_saida = {}
        if qtde_por_raiz:
            for cod, desc, dt_nf, preco_unit in _consultar_em_lotes(
                cursor, sql_saida, sorted(qtde_por_raiz), {"empresa_id": empresa_id}
            ):
                preco_saida[cod] = (desc or "", dt_nf, float(preco_unit or 0))

        preco_entrada = {}
        planejamento = {}
        if qtde_por_falta:
            codigos_falta = sorted(qtde_por_falta)
            for cod, desc, fornecedor, preco_unit, dt_nf, nf_um, preco_um_estoque in _consultar_em_lotes(
                cursor, sql_entrada, codigos_falta, {"empresa_id": empresa_id}
            ):
                preco_entrada[cod] = {
                    "descricao": desc or "",
                    "fornecedor": fornecedor or "",
                    "preco_nf": float(preco_unit or 0),
                    "dt_nf": dt_nf,
                    "um_nf": nf_um or "",
                    "preco_unit": float(preco_um_estoque) if preco_um_estoque is not None else None,
                }

            for cod, _um_id, um_cod, lote_min, lote_mult in _consultar_em_lotes(
                cursor, sql_planejamento, codigos_falta, {"empresa_id": empresa_id}
            ):
                planejamento[cod] = {
                    "um": um_cod or "",
                    "lote_min": float(lote_min or 0),
                    "lote_mult": float(lote_mult or 0),
                }

    maquinas = []
    faturamento_total = 0.0
    for cod in sorted(qtde_por_raiz):
        quantidade = qtde_por_raiz[cod]
        achado = preco_saida.get(cod)
        if achado:
            descricao, dt_nf, preco_unit = achado
            valor_total = quantidade * preco_unit
        else:
            descricao, dt_nf, preco_unit, valor_total = "", None, None, 0.0
        faturamento_total += valor_total
        maquinas.append({
            "cod_item": cod,
            "descricao": descricao,
            "quantidade": quantidade,
            "preco_unit": preco_unit,
            "valor_total": valor_total,
            "dt_ultima_nf": dt_nf,
        })

    por_fornecedor = {}
    sem_preco = []
    custo_mp_total = 0.0
    for cod in sorted(qtde_por_falta):
        qtde_falta = qtde_por_falta[cod]
        achado = preco_entrada.get(cod)
        plan = planejamento.get(cod, {})
        lote_min = plan.get("lote_min", 0.0)
        lote_mult = plan.get("lote_mult", 0.0)

        # Politica de compra: nunca menos que o lote minimo e, se houver multiplo,
        # arredonda pra cima. Tudo na unidade de estoque, igual ao netting.
        qtde_comprar = max(qtde_falta, lote_min)
        if lote_mult > 0:
            qtde_comprar = math.ceil(qtde_comprar / lote_mult - 1e-9) * lote_mult

        if not achado or achado["preco_unit"] is None:
            sem_preco.append({
                "cod_item": cod,
                "descricao": achado["descricao"] if achado else "",
                "qtde_falta": qtde_falta,
                "lote_min": lote_min,
                "qtde_comprar": qtde_comprar,
                "um_estoque": plan.get("um", ""),
            })
            continue

        valor_total = qtde_comprar * achado["preco_unit"]
        custo_mp_total += valor_total
        por_fornecedor.setdefault(achado["fornecedor"], []).append({
            "cod_item": cod,
            "descricao": achado["descricao"],
            "qtde_falta": qtde_falta,
            "lote_min": lote_min,
            "qtde_comprar": qtde_comprar,
            "um_estoque": plan.get("um", ""),
            "preco_unit": achado["preco_unit"],
            "preco_nf": achado["preco_nf"],
            "um_nf": achado["um_nf"],
            "valor_total": valor_total,
            "dt_ultima_nf": achado["dt_nf"],
        })

    fornecedores = [
        {"fornecedor": fornecedor, "itens": itens, "subtotal": sum(i["valor_total"] for i in itens)}
        for fornecedor, itens in por_fornecedor.items()
    ]
    fornecedores.sort(key=lambda f: f["subtotal"], reverse=True)

    return {
        "maquinas": maquinas,
        "faturamento_total": faturamento_total,
        "fornecedores": fornecedores,
        "custo_mp_total": custo_mp_total,
        "sem_preco": sem_preco,
    }

@app.get("/api/ppcp/dados-planejamento")
@rota_api
def ppcp_dados_planejamento(empresa_id: int = 1, cod_item:  str | None = None, descricao:  str | None = None):
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            SELECT COD_ITEM, DESC_TECNICA, COD_UNID_MED, TIPO, CONF, SIT,
                   COD_GRP_ITE, DESCRICAO, TEMPO_REP, COB_SEG, CONS_MEDIO,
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
                   AND ie.empr_id = :empresa_id
                   AND i.sit = 1
                   AND (:cod_item IS NULL OR UPPER(i.COD_ITEM) LIKE UPPER('%' || :cod_item || '%'))
                   AND (:descricao IS NULL OR UPPER(i.DESC_TECNICA) LIKE UPPER('%' || :descricao || '%'))
              ) x
             ORDER BY COD_ITEM
        """, {
            "empresa_id": empresa_id,
            "cod_item": cod_item or None,
            "descricao": descricao or None,
        })
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows, "count": len(rows)}
#endregion

#region Rotas: Estrutura (BOM)
@app.get("/api/estrutura/itens-sugestao")
@rota_api
def estrutura_itens_sugestao(termo: str, empresa_id: int = 1):
    # Autocomplete do campo de busca do relatorio "Posicao de Planejamento por
    # Estrutura" - so sugere itens que tem estrutura cadastrada.
    termo = (termo or "").strip()
    if len(termo) < 2:
        return {"itens": []}
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT DISTINCT civ.COD_ITEM, civ.ITEM_DESC_TECNICA
              FROM CLI_ITENS_VW civ
              JOIN FOCCO3I.TCAD_EST_ITE t ON t.PAI_ID = civ.ITEM_ID AND t.EMPR_ID = civ.EMPR_ID
             WHERE civ.EMPR_ID = :empresa_id
               AND (t.DT_FIM IS NULL OR t.DT_FIM >= TRUNC(SYSDATE))
               AND UPPER(civ.COD_ITEM) LIKE UPPER(:termo) || '%'
             ORDER BY civ.COD_ITEM
             FETCH FIRST 15 ROWS ONLY
        """), {"empresa_id": empresa_id, "termo": termo})
        itens = [{"cod_item": r[0], "descricao": r[1]} for r in cursor.fetchall()]
        return {"itens": itens}

@app.get("/api/estrutura/mascaras-item")
@rota_api
def estrutura_mascaras_item(cod_item: str, empresa_id: int = 1):
    # Usado pelo relatorio "Posicao de Planejamento por Estrutura" para saber,
    # antes de explodir a estrutura, se o item raiz e configuravel (tem
    # variacoes de mascara) - se tiver, o front obriga o usuario a escolher
    # uma mascara antes de buscar (o estoque/OF/OC do item variam por config).
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT ITEMPR_ID, ITEM_CONFIGURADO
              FROM CLI_ITENS_VW
             WHERE EMPR_ID = :empresa_id AND UPPER(COD_ITEM) = UPPER(:cod_item)
             FETCH FIRST 1 ROW ONLY
        """), {"empresa_id": empresa_id, "cod_item": cod_item})
        row = cursor.fetchone()
        if not row:
            # Chamado a cada pausa de digitacao (ver relatorios.js
            # verificarMascaraIM) - enquanto o usuario ainda esta digitando o
            # codigo, "não encontrado" e' estado normal (não um erro), entao
            # responde 200 com lista vazia em vez de 404 pra não poluir o
            # console/log a cada letra digitada.
            return {"mascaras": []}
        itempr_id, configurado = row
        mascaras = []
        if configurado:
            # Exige TITENS_PLAN_CONF, como o ERP: mascara sem configuracao de
            # planejamento e' resto de erro de configurador ("*** ERRO
            # CARACTERISTICA ... SEM RESPOSTA ***") e nao aparece no Focco
            # (3 em toda a base em 2026-10-16, nenhuma com estoque/ordem).
            cursor.execute("""
                SELECT m.ID, m.MASCARA
                  FROM FOCCO3I.TMASC_ITEM m
                 WHERE m.ITEMPR_ID = :itempr_id
                   AND m.SIT = 1
                   AND EXISTS (SELECT 1 FROM FOCCO3I.TITENS_PLAN_CONF p
                                WHERE p.TMASC_ITEM_ID = m.ID)
                 ORDER BY m.MASCARA
            """, {"itempr_id": itempr_id})
            mascaras = [{"id": r[0], "mascara": r[1]} for r in cursor.fetchall()]
        return {"mascaras": mascaras}

@app.get("/api/estrutura/listar")
@rota_api
def estrutura_listar(empresa_id: int = 1):
    # Lista a estrutura CADASTRADA (um produto por pai/mascara, com seus componentes
    # diretos) para a janela Estrutura. Nao usa CLI_AUX_EP_PR de proposito: aqui se
    # confere o cadastro, nao se netta necessidade (ver Claude outputs/feat-migracao-cli-aux-ep-pr-concluida.md).
    #
    # Fonte: FOCCO3I.TCAD_EST_ITE. PAI_ID/FILHO_ID sao TITENS.ID (item base), mas a
    # lista de componentes de um produto configurado VARIA por mascara: um vinculo pode
    # ter regras de configuracao em FOCCO3I.TEST_CONF_VAR (ex.: MP60MAXX -> 30.010.2108
    # so entra com CANHAO = "CANHAO COM GIRO"). Para produto configurado
    # (TITENS.CONFIGURADO=1) sai um produto por mascara ativa (TMASC_ITEM), cada um com
    # os componentes que a regra libera para aquela mascara e a quantidade da regra
    # (ver _filtrar_componentes_por_mascara). Validado em 2026-10-22 contra a funcao do
    # ERP FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM em todas as mascaras ativas (homol).
    # A DES_FORMULA do vinculo continua sem ser resolvida (vale a quantidade crua).
    #
    # Filtros (regras em licoes-auditorias-e-correcoes.md):
    #   - vinculo vigente: DT_FIM nulo ou >= hoje (DT_INI nao e filtrado);
    #   - pai e filho ativos: ITEM_SIT = 1 e ITEMPR_ID_SIT = 1 na CLI_ITENS_VW.
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT pai.ITEMPR_ID, pai.COD_ITEM, pai.ITEM_DESC_TECNICA, pai.COD_UNID_MED, pai.ITEM_CONFIGURADO,
                   t.SEQ_ORD, t.QTDE,
                   filho.COD_ITEM, filho.ITEM_DESC_TECNICA, filho.COD_UNID_MED, filho.ITEG_TP_ITEM,
                   t.TP_ESTRUTURA, t.ID, filho.ITEMPR_ID, filho.ITEM_CONFIGURADO
              FROM FOCCO3I.TCAD_EST_ITE t
              JOIN CLI_ITENS_VW pai ON pai.ITEM_ID = t.PAI_ID AND pai.EMPR_ID = t.EMPR_ID
              JOIN CLI_ITENS_VW filho ON filho.ITEM_ID = t.FILHO_ID AND filho.EMPR_ID = t.EMPR_ID
             WHERE t.EMPR_ID = :empresa_id
               AND (t.DT_FIM IS NULL OR t.DT_FIM >= TRUNC(SYSDATE))
               AND pai.ITEM_SIT = 1 AND pai.ITEMPR_ID_SIT = 1
               AND filho.ITEM_SIT = 1 AND filho.ITEMPR_ID_SIT = 1
             ORDER BY pai.COD_ITEM, t.SEQ_ORD
        """), {"empresa_id": empresa_id})
        estrutura_rows = cursor.fetchall()

        # Mascaras ativas dos pais que tem estrutura vigente (mesmos filtros acima).
        cursor.execute("""
            SELECT m.ITEMPR_ID, m.ID, m.MASCARA
              FROM FOCCO3I.TMASC_ITEM m
             WHERE m.SIT = 1
               -- mesma regra de /api/estrutura/mascaras-item: sem TITENS_PLAN_CONF
               -- e' mascara de erro do configurador, que o ERP nao mostra
               AND EXISTS (SELECT 1 FROM FOCCO3I.TITENS_PLAN_CONF p WHERE p.TMASC_ITEM_ID = m.ID)
               AND EXISTS (
                     SELECT 1 FROM FOCCO3I.TCAD_EST_ITE t
                       JOIN FOCCO3I.TITENS_EMPR ie ON ie.ITEM_ID = t.PAI_ID AND ie.EMPR_ID = t.EMPR_ID
                       JOIN FOCCO3I.TITENS i ON i.ID = t.PAI_ID
                      WHERE t.EMPR_ID = :empresa_id AND ie.ID = m.ITEMPR_ID
                        AND (t.DT_FIM IS NULL OR t.DT_FIM >= TRUNC(SYSDATE))
                        AND i.SIT = 1 AND ie.SIT = 1
                   )
             ORDER BY m.ITEMPR_ID, m.MASCARA
        """, {"empresa_id": empresa_id})
        mascara_rows = cursor.fetchall()

        # Regras de configuracao dos vinculos + respostas de cada mascara. Exige
        # SELECT em TEST_CONF_VAR, TVARS_EST_CONF e TCONFIG_ITENS (ver
        # schema.sql); sem o grant, cai no comportamento antigo
        # (lista crua em todas as mascaras) em vez de derrubar a janela.
        regras_por_vinculo, respostas_por_mascara, regras_ok = _carregar_regras_configuracao(cursor, empresa_id)
        cursor.close()

        bases = {}
        ordem_bases = []
        for row in estrutura_rows:
            (pai_itempr_id, pai_cod, pai_desc, pai_um, pai_configurado,
             seq_ord, qtde, filho_cod, filho_desc, filho_um, filho_tp_item, tp_estrutura,
             vinculo_id, filho_itempr_id, filho_configurado) = row
            base = bases.get(pai_itempr_id)
            if base is None:
                base = {
                    "itemprId": pai_itempr_id,
                    "codigo": pai_cod,
                    "descricao": pai_desc,
                    "unidade": pai_um or "",
                    "configurado": bool(pai_configurado),
                    "componentes": [],
                }
                bases[pai_itempr_id] = base
                ordem_bases.append(base)
            base["componentes"].append({
                "codigo": filho_cod,
                "descricao": filho_desc,
                "unidade": filho_um or "",
                "quantidade": float(qtde or 0),
                "tipoItem": filho_tp_item,
                # Fantasma é atributo do vinculo (TP_ESTRUTURA = 'F'; outros: 'N', 'I'), não
                # do item. Não confundir com tipoItem ('F' = Fabricado).
                "fantasma": tp_estrutura == "F",
                "mascaraIdFilho": "",
                "seqOrd": seq_ord,
                # Campos internos (removidos antes de responder): vinculo para achar a
                # regra, itempr/configurado do filho para resolver a mascara dele.
                "_vinculoId": vinculo_id,
                "_filhoItemprId": filho_itempr_id,
                "_filhoConfigurado": bool(filho_configurado),
            })

        # Um produto por mascara (ou um so, sem mascara, para item nao configurado).
        mascaras_por_itempr = {}
        for row in mascara_rows:
            itempr_id, masc_id, mascara = row
            mascaras_por_itempr.setdefault(itempr_id, []).append((masc_id, mascara))

        produtos = []
        for base in ordem_bases:
            comps_crus = base["componentes"]
            busca = (base["codigo"] + " " + (base["descricao"] or "")).lower()
            variantes = mascaras_por_itempr.get(base["itemprId"]) if base["configurado"] else None
            if not variantes:
                variantes = [(None, "")]
            for masc_id, mascara in variantes:
                if masc_id and regras_ok:
                    comps = _filtrar_componentes_por_mascara(
                        comps_crus, masc_id, regras_por_vinculo, respostas_por_mascara)
                else:
                    comps = [_componente_publico(c) for c in comps_crus]
                total_fab = sum(1 for c in comps if c["tipoItem"] == "F")
                total_comp = sum(1 for c in comps if c["tipoItem"] == "C")
                produtos.append({
                    "id": str(base["itemprId"]) + ("-" + str(masc_id) if masc_id else ""),
                    "mascaraItemIdP": str(masc_id) if masc_id else "",
                    "codigo": base["codigo"],
                    "descricao": base["descricao"],
                    "unidade": base["unidade"],
                    "mascara": mascara or "",
                    "componentes": comps,
                    "totalFabricados": total_fab,
                    "totalComprados": total_comp,
                    "busca": busca,
                })
        # regrasMascara=False: sem acesso as tabelas de regra; a lista saiu crua
        # (igual em todas as mascaras), como antes de 2026-10-22.
        return {"produtos": produtos, "count": len(produtos), "regrasMascara": regras_ok}


def _carregar_regras_configuracao(cursor, empresa_id):
    # Devolve (regras_por_vinculo, respostas_por_mascara, ok).
    #   regras_por_vinculo: {TCAD_EST_ITE.ID: [(ordem, regra_id, condicao, tcarac_id,
    #                        {tvar_id...}, qtde), ...]} ja ordenado por ORDEM_EXEC;
    #   respostas_por_mascara: {TMASC_ITEM.ID: {"itempr": ITEMPR_ID,
    #                           "resp": {tcarac_id: {tvar_id...}}}} (so mascaras ativas
    #                           com TITENS_PLAN_CONF, mesma regra da lista de mascaras).
    try:
        cursor.execute("""
            SELECT c.CAD_EST_IT_ID, c.ID, c.ORDEM_EXEC, c.CONDICAO, c.TCARAC_ID, c.QTDE, v.TVAR_ID
              FROM FOCCO3I.TEST_CONF_VAR c
              JOIN FOCCO3I.TCAD_EST_ITE t ON t.ID = c.CAD_EST_IT_ID
              LEFT JOIN FOCCO3I.TVARS_EST_CONF v ON v.EST_CF_VAR_ID = c.ID
             WHERE t.EMPR_ID = :empresa_id
               AND (t.DT_FIM IS NULL OR t.DT_FIM >= TRUNC(SYSDATE))
               AND (c.DT_INI IS NULL OR c.DT_INI <= SYSDATE)
               AND (c.DT_FIM IS NULL OR c.DT_FIM >= TRUNC(SYSDATE))
        """, {"empresa_id": empresa_id})
        regra_rows = cursor.fetchall()
        cursor.execute("""
            SELECT ci.TMASC_ITEM_ID, m.ITEMPR_ID, ci.TCARAC_ID, ci.TVAR_ID
              FROM FOCCO3I.TCONFIG_ITENS ci
              JOIN FOCCO3I.TMASC_ITEM m ON m.ID = ci.TMASC_ITEM_ID AND m.SIT = 1
              JOIN FOCCO3I.TITENS_EMPR ie ON ie.ID = m.ITEMPR_ID AND ie.EMPR_ID = :empresa_id
             WHERE ci.TVAR_ID IS NOT NULL
               AND EXISTS (SELECT 1 FROM FOCCO3I.TITENS_PLAN_CONF p WHERE p.TMASC_ITEM_ID = m.ID)
        """, {"empresa_id": empresa_id})
        resposta_rows = cursor.fetchall()
    except oracledb.DatabaseError as exc:
        log_evento(
            "AVISO estrutura_listar: regras de configuracao por mascara indisponiveis "
            f"({exc}). Lista sai crua em todas as mascaras; conferir os grants de "
            "TEST_CONF_VAR/TVARS_EST_CONF/TCONFIG_ITENS em schema.sql.",
            erro=True)
        return {}, {}, False

    regras = {}
    for vinculo_id, regra_id, ordem, condicao, tcarac_id, qtde, tvar_id in regra_rows:
        lista = regras.setdefault(vinculo_id, {})
        regra = lista.get(regra_id)
        if regra is None:
            regra = lista[regra_id] = {"ordem": ordem or 0, "id": regra_id,
                                       "condicao": (condicao or "O").upper(),
                                       "tcarac": tcarac_id, "tvars": set(), "qtde": qtde}
        if tvar_id is not None:
            regra["tvars"].add(tvar_id)
    regras_por_vinculo = {
        v: sorted(lista.values(), key=lambda r: (r["ordem"], r["id"]))
        for v, lista in regras.items()
    }

    respostas = {}
    for masc_id, itempr_id, tcarac_id, tvar_id in resposta_rows:
        info = respostas.setdefault(masc_id, {"itempr": itempr_id, "resp": {}})
        info["resp"].setdefault(tcarac_id, set()).add(tvar_id)
    return regras_por_vinculo, respostas, True


def _avaliar_regras_vinculo(regras, resp):
    # Mesma logica do ERP (conferida contra MAN_PLA_SELECIONA_FILHOS_ITEM): as regras
    # do vinculo sao avaliadas em ORDEM_EXEC; cada uma casa se a resposta da mascara
    # para a caracteristica (TCARAC_ID) esta entre as variaveis da regra; a CONDICAO
    # de cada regra ('E'/'O') a liga ao resultado das anteriores (a da primeira nao
    # conta). A quantidade e a da primeira regra que casou.
    # Devolve (entra, qtde_da_regra_ou_None).
    resultado = None
    qtde = None
    for r in regras:
        casou = bool(r["tvars"] & resp.get(r["tcarac"], set()))
        if resultado is None:
            resultado = casou
        elif r["condicao"] == "E":
            resultado = resultado and casou
        else:
            resultado = resultado or casou
        if casou and qtde is None:
            qtde = r["qtde"]
    return bool(resultado), qtde


def _resolver_mascara_filho(filho_itempr_id, resp_pai, respostas_por_mascara):
    # Mascara do filho configuravel sob uma mascara do pai: a unica mascara ativa do
    # filho cujas respostas estao TODAS contidas nas respostas do pai (bateu com o
    # TMASC_ITEM_ID devolvido pelo ERP nos 17 vinculos configuravel->configuravel em
    # 2026-10-22). Ambiguo ou sem candidato -> "" (como antes). Sao poucos casos
    # (dezenas), entao a varredura simples de respostas_por_mascara basta.
    candidatas = [
        masc_id for masc_id, info in respostas_por_mascara.items()
        if info["itempr"] == filho_itempr_id and info["resp"]
        and all(vars_ <= resp_pai.get(tc, set()) for tc, vars_ in info["resp"].items())
    ]
    return str(candidatas[0]) if len(candidatas) == 1 else ""


def _componente_publico(c, **sobrescrever):
    publico = {k: v for k, v in c.items() if not k.startswith("_")}
    publico.update(sobrescrever)
    return publico


def _filtrar_componentes_por_mascara(comps, masc_id, regras_por_vinculo, respostas_por_mascara):
    resp = (respostas_por_mascara.get(masc_id) or {}).get("resp", {})
    saida = []
    for c in comps:
        regras = regras_por_vinculo.get(c["_vinculoId"])
        extra = {}
        if regras:
            entra, qtde_regra = _avaliar_regras_vinculo(regras, resp)
            if not entra:
                continue
            if qtde_regra is not None:
                extra["quantidade"] = float(qtde_regra)
        if c["_filhoConfigurado"] and resp:
            extra["mascaraIdFilho"] = _resolver_mascara_filho(
                c["_filhoItemprId"], resp, respostas_por_mascara)
        saida.append(_componente_publico(c, **extra))
    return saida
#endregion

#region Rotas: Roteiros
@app.get("/api/roteiros/listar")
@rota_api
def roteiros_listar(empresa_id: int = 1):
    # Tabela fonte:
    # FOCCO3I.TROTEIRO - ao contrario do nome, cada LINHA da tabela ja e uma
    # operacao do roteiro (ITEMPR_ID + SEQ + OPERACAO_ID), não um cabecalho.
    # Filtros pra pegar so o roteiro "oficial" vigente hoje
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            SELECT i.COD_ITEM, i.DESC_TECNICA,
                   r.SEQ, op.COD_OPERACAO, op.DESCRICAO,
                   ct.COD_CENTRO, ct.DESCRICAO,
                   r.TEMPO_CORRIGIDO, um.COD_UNID_MED
              FROM FOCCO3I.TROTEIRO r
              JOIN FOCCO3I.TITENS_EMPR ie ON ie.ID = r.ITEMPR_ID
              JOIN FOCCO3I.TITENS i ON i.ID = ie.ITEM_ID
              JOIN FOCCO3I.TOPERACAO op ON op.ID = r.OPERACAO_ID
              LEFT JOIN FOCCO3I.TCENTROS_TRAB ct ON ct.ID = r.CENTR_TRAB_ID
              LEFT JOIN FOCCO3I.TUNID_MED um ON um.ID = r.UNID_MED_ID
             WHERE ie.EMPR_ID = :empresa_id
               AND r.ALTERNATIVO = 0
               AND r.INATIVA = 0
               AND TRUNC(SYSDATE) BETWEEN r.DT_INICIO AND NVL(r.DT_FIM, DATE '9999-12-31')
             ORDER BY i.COD_ITEM, r.SEQ
        """, {"empresa_id": empresa_id})
        rows = cursor.fetchall()
        cursor.close()

        roteiros = {}
        ordem = []
        for row in rows:
            (cod_item, desc_tecnica, seq, cod_operacao, desc_operacao,
             cod_centro, desc_centro, tempo, cod_unid_med) = row
            item = roteiros.get(cod_item)
            if item is None:
                item = {
                    "codigo": cod_item,
                    "descricao": desc_tecnica,
                    "operacoes": [],
                    "busca": (cod_item + " " + (desc_tecnica or "")).lower(),
                }
                roteiros[cod_item] = item
                ordem.append(item)
            item["operacoes"].append({
                "seq": seq,
                "operacao": (str(cod_operacao) + " - " + desc_operacao) if desc_operacao else str(cod_operacao),
                "centroTrabalho": (cod_centro + " - " + desc_centro) if (cod_centro and desc_centro) else (cod_centro or ""),
                "tempo": float(tempo or 0),
                "unidMed": cod_unid_med or "",
                "origem": "",
            })
        return {"roteiros": ordem, "count": len(ordem)}
#endregion

#region Rotas: Fiscal
@app.get("/api/fiscal/notas-entrada")
@rota_api
def fiscal_notas_entrada(empresa_id: int = 1, cod_item: str | None = None, descricao:  str | None = None, dt_ini:  str | None = None, dt_fim:  str | None = None, num_nf: str | None = None, fornecedor: str | None = None):
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            SELECT it.COD_ITEM, it.DESC_TECNICA ITEM_DESC,
                   te.DT_ENT, te.NUM_NF, f.DESCRICAO FORNECEDOR,
                   tn.QTDE, te.DT_EMIS, tn.VLR_TOTAL,
                   -- Conversão de unidade na entrada: QTDE está na unidade da NF (ex.: KG) e
                   -- QTDE_CORRIGIDA na unidade de estoque (ex.: UN), via FATOR_CONVERSAO.
                   -- É a quantidade que o ERP mostra; o front sinaliza quando diferem.
                   tn.QTDE_CORRIGIDA QTDE_ESTQ, tn.FATOR_CONVERSAO,
                   (SELECT um.COD_UNID_MED FROM FOCCO3I.TUNID_MED um WHERE um.ID = tn.UNID_MED_ID) UNID_NF,
                   (SELECT MAX(um2.COD_UNID_MED)
                      FROM FOCCO3I.TITENS_ESTOQUE ies
                      JOIN FOCCO3I.TUNID_MED um2 ON um2.ID = ies.UNID_MED_ID
                     WHERE ies.ITEMPR_ID = ite2.ID) UNID_ESTQ
              FROM FOCCO3I.TNFS_ENTRADA te
              JOIN FOCCO3I.TITENS_NFE tn ON tn.NFE_ID = te.ID
              JOIN FOCCO3I.TFORNECEDORES f ON te.TFOR_ID = f.ID
              JOIN FOCCO3I.TITENS_SUPRIMENTOS its ON tn.ITES_ID = its.ID
              JOIN FOCCO3I.TITENS_EMPR ite2 ON its.ITEMPR_ID = ite2.ID
              JOIN FOCCO3I.TITENS it ON ite2.ITEM_ID = it.ID
              JOIN FOCCO3I.TTIPOS_NF_ENT tne ON tn.TTP_NF_ENT_ID = tne.ID
             WHERE te.EMPR_ID = :empresa_id
               AND (:dt_ini IS NULL OR te.DT_ENT >= TO_DATE(:dt_ini, 'YYYY-MM-DD'))
               AND (:dt_fim IS NULL OR te.DT_ENT <= TO_DATE(:dt_fim, 'YYYY-MM-DD'))
               AND (:cod_item IS NULL OR UPPER(it.COD_ITEM) LIKE UPPER('%' || :cod_item || '%'))
               AND (:descricao IS NULL OR UPPER(it.DESC_TECNICA) LIKE UPPER('%' || :descricao || '%'))
               AND (:num_nf IS NULL OR UPPER(TO_CHAR(te.NUM_NF)) LIKE UPPER('%' || :num_nf || '%'))
               AND (:fornecedor IS NULL OR UPPER(f.DESCRICAO) LIKE UPPER('%' || :fornecedor || '%'))
             ORDER BY te.DT_ENT, te.NUM_NF, tn.NUM_ITE
        """, {
            "dt_ini": dt_ini or None,
            "dt_fim": dt_fim or None,
            "empresa_id": empresa_id,
            "cod_item": cod_item or None,
            "descricao": descricao or None,
            "num_nf": num_nf or None,
            "fornecedor": fornecedor or None,
        })
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows, "count": len(rows)}

@app.get("/api/fiscal/notas-saida")
@rota_api
def fiscal_notas_saida(empresa_id: int = 1, cod_item:  str | None = None, descricao:  str | None = None, dt_ini:  str | None = None, dt_fim:  str | None = None, num_nf: str | None = None, cliente: str | None = None):
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            SELECT t4.COD_ITEM, t4.DESC_TECNICA ITEM_DESC, mt.MASCARA,
                   ts.DT_EMIS, ts.NUM_NF, cli.DESCRICAO CLIENTE,
                   tn.QTDE, tn.VLR_CONTABIL
              FROM FOCCO3I.TNFS_SAIDA ts
              JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
              JOIN FOCCO3I.TITENS_COMERCIAL tc ON tn.ITCM_ID = tc.ID
              JOIN FOCCO3I.TTIPOS_NF tn2 ON tn.TPNF_ID = tn2.ID
              JOIN FOCCO3I.TNATUREZAS_OPERACAO to2 ON tn2.NAOP_ID = to2.ID
              JOIN FOCCO3I.TITENS_EMPR te ON tc.ITEMPR_ID = te.ID
              JOIN FOCCO3I.TITENS t4 ON te.ITEM_ID = t4.ID
              JOIN FOCCO3I.TCLIENTES cli ON cli.ID = ts.CLI_ID
              LEFT JOIN FOCCO3I.TMASC_ITEM mt ON mt.ID = tn.TMASC_ITEM_ID
             WHERE ts.DT_CANC IS NULL
               AND ts.EMPR_ID = :empresa_id
               AND (:dt_ini IS NULL OR ts.DT_EMIS >= TO_DATE(:dt_ini, 'YYYY-MM-DD'))
               AND (:dt_fim IS NULL OR ts.DT_EMIS <= TO_DATE(:dt_fim, 'YYYY-MM-DD'))
               AND (:cod_item IS NULL OR UPPER(t4.COD_ITEM) LIKE UPPER('%' || :cod_item || '%'))
               AND (:descricao IS NULL OR UPPER(t4.DESC_TECNICA) LIKE UPPER('%' || :descricao || '%'))
               AND (:num_nf IS NULL OR UPPER(TO_CHAR(ts.NUM_NF)) LIKE UPPER('%' || :num_nf || '%'))
               AND (:cliente IS NULL OR UPPER(cli.DESCRICAO) LIKE UPPER('%' || :cliente || '%'))
             ORDER BY ts.DT_EMIS, ts.NUM_NF
        """, {
            "dt_ini": dt_ini or None,
            "dt_fim": dt_fim or None,
            "empresa_id": empresa_id,
            "cod_item": cod_item or None,
            "descricao": descricao or None,
            "num_nf": num_nf or None,
            "cliente": cliente or None,
        })
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows, "count": len(rows)}

# Faturamento: duas medidas, ambas por item de NF (TITENS_NFS, alias tn).
# Detalhes da conferencia contra o ERP em licoes-auditorias-e-correcoes.md.
#
# Valor de produtos (liquido de desconto e das reducoes de zona franca): usado nos
# rankings por produto/mascara. Nao inclui IPI/frete, entao nao bate com o total oficial.
FATURAMENTO_VALOR_SQL = "(tn.VLR_LIQ - NVL(tn.VLR_DESC, 0) - NVL(tn.VLR_DESC_ZF, 0) - NVL(tn.VLR_PIS_ZF, 0) - NVL(tn.VLR_COFINS_ZF, 0))"

# Total oficial: VLR_CONTABIL bate nota a nota com o faturamento do ERP. E o valor
# do "Faturamento do mes" no dashboard.
FATURAMENTO_TOTAL_SQL = "tn.VLR_CONTABIL"

# Quebra do total: VLR_CONTABIL = produtos + IPI + frete + outras despesas (seguro,
# despesas acessorias, ICMS-ST e ajustes de ZF). O ICMS ja esta embutido em produtos,
# entao o card de Impostos (IPI + ICMS) e informativo e nao soma ao total.
FATURAMENTO_IMPOSTO_SQL = "(NVL(tn.VLR_IPI, 0) + NVL(tn.VLR_ICMS, 0))"
FATURAMENTO_FRETE_SQL = "NVL(tn.VLR_FRETE, 0)"
FATURAMENTO_OUTRAS_DESPESAS_SQL = (
    f"({FATURAMENTO_TOTAL_SQL} - {FATURAMENTO_VALOR_SQL} - NVL(tn.VLR_IPI, 0) - NVL(tn.VLR_FRETE, 0))"
)

# Join e filtro comuns: so nota nao cancelada de tipo que gera receita.
FATURAMENTO_JOIN_TIPO_NF = "JOIN FOCCO3I.TTIPOS_NF tp ON tp.ID = tn.TPNF_ID"
FATURAMENTO_FILTRO_RECEITA = "ts.SIT_NF <> 'C' AND tp.RECEITA = 1"

def primeiro_dia_meses_atras(quantidade):
    # Dia 1 do mes (hoje - quantidade meses), como "YYYY-MM-DD": inicio da janela padrao.
    agora = datetime.now()
    mes_total = agora.month - 1 - quantidade
    ano = agora.year + mes_total // 12
    mes = mes_total % 12 + 1
    return datetime(ano, mes, 1).strftime("%Y-%m-%d")

# Senha do grafico "Faturamento - ultimos 12 meses": o endpoint recusa (401) chamada
# sem o header X-Senha-Faturamento correto, nao basta esconder o grafico no HTML.
SENHA_FATURAMENTO_MENSAL = "197312"

def _exigir_senha_faturamento_mensal(senha: str | None):
    if not senha or not secrets.compare_digest(senha.encode("utf-8"), SENHA_FATURAMENTO_MENSAL.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Senha incorreta.")

@app.get("/api/fiscal/faturamento-mensal")
@rota_api
def fiscal_faturamento_mensal(empresa_id: int = 1, x_senha_faturamento: str | None = Header(default=None)):
    _exigir_senha_faturamento_mensal(x_senha_faturamento)
    with db_cursor() as (_conn, cursor):
        cursor.execute(f"""
            SELECT TO_CHAR(ts.DT_EMIS, 'YYYY-MM') MES, SUM({FATURAMENTO_TOTAL_SQL}) VLR_TOTAL
              FROM FOCCO3I.TNFS_SAIDA ts
              JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
              {FATURAMENTO_JOIN_TIPO_NF}
             WHERE {FATURAMENTO_FILTRO_RECEITA}
               AND ts.EMPR_ID = :empresa_id
               AND ts.DT_EMIS >= ADD_MONTHS(TRUNC(SYSDATE, 'MM'), -11)
             GROUP BY TO_CHAR(ts.DT_EMIS, 'YYYY-MM')
             ORDER BY MES
        """, {"empresa_id": empresa_id})
        rows = [list(row) for row in cursor.fetchall()]
        return {"rows": rows}

@app.get("/api/fiscal/faturamento-resumo-mes")
@rota_api
def fiscal_faturamento_resumo_mes(empresa_id: int = 1, dt_ini: str | None = None, dt_fim: str | None = None, x_senha_faturamento: str | None = Header(default=None)):
    """
    Quebra do faturamento do periodo (cards do grafico mensal): produtos, impostos
    (IPI+ICMS, informativo), frete e outras despesas. produtos + IPI + frete + outras
    = total oficial (FATURAMENTO_TOTAL_SQL). Padrao: do dia 1 do mes ate hoje.
    """
    # Mesma senha do grafico mensal (2026-10-08): os 4 cards + total tambem
    # ficam ocultos no frontend ate a senha ser digitada.
    _exigir_senha_faturamento_mensal(x_senha_faturamento)
    dt_ini_efetivo = dt_ini or datetime.now().strftime("%Y-%m-01")
    dt_fim_efetivo = dt_fim or datetime.now().strftime("%Y-%m-%d")
    with db_cursor() as (_conn, cursor):
        cursor.execute(f"""
            SELECT SUM({FATURAMENTO_VALOR_SQL}) PRODUTOS,
                   SUM(NVL(tn.VLR_IPI, 0)) IPI,
                   SUM(NVL(tn.VLR_ICMS, 0)) ICMS,
                   SUM({FATURAMENTO_FRETE_SQL}) FRETE,
                   SUM({FATURAMENTO_OUTRAS_DESPESAS_SQL}) OUTRAS_DESPESAS,
                   SUM({FATURAMENTO_TOTAL_SQL}) TOTAL
              FROM FOCCO3I.TNFS_SAIDA ts
              JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
              {FATURAMENTO_JOIN_TIPO_NF}
             WHERE {FATURAMENTO_FILTRO_RECEITA}
               AND ts.EMPR_ID = :empresa_id
               AND ts.DT_EMIS >= TO_DATE(:dt_ini, 'YYYY-MM-DD')
               AND ts.DT_EMIS <= TO_DATE(:dt_fim, 'YYYY-MM-DD')
        """, {
            "empresa_id": empresa_id,
            "dt_ini": dt_ini_efetivo,
            "dt_fim": dt_fim_efetivo,
        })
        row = cursor.fetchone() or (0, 0, 0, 0, 0, 0)
        produtos, ipi, icms, frete, outras_despesas, total = [float(v or 0) for v in row]
        return {
            "dt_ini": dt_ini_efetivo,
            "dt_fim": dt_fim_efetivo,
            "produtos": produtos,
            "impostos": ipi + icms,
            "ipi": ipi,
            "icms": icms,
            "frete": frete,
            "outras_despesas": outras_despesas,
            "total": total,
        }

@app.get("/api/fiscal/faturamento-por-produto")
@rota_api
def fiscal_faturamento_por_produto(empresa_id: int = 1, dt_ini:  str | None = None, dt_fim:  str | None = None, order_by: str = "valor", limit: int = 15):
    if order_by not in ("valor", "qtde"):
        raise HTTPException(status_code=400, detail="order_by_invalido")
    dt_ini_efetivo = dt_ini or primeiro_dia_meses_atras(11)
    dt_fim_efetivo = dt_fim or datetime.now().strftime("%Y-%m-%d")
    order_col = "VLR_TOTAL" if order_by == "valor" else "QTDE_TOTAL"
    with db_cursor() as (_conn, cursor):
        cursor.execute(f"""
            SELECT COD_ITEM, ITEM_DESC, VLR_TOTAL, QTDE_TOTAL FROM (
              SELECT t4.COD_ITEM, t4.DESC_TECNICA ITEM_DESC,
                     SUM({FATURAMENTO_VALOR_SQL}) VLR_TOTAL, SUM(tn.QTDE) QTDE_TOTAL
                FROM FOCCO3I.TNFS_SAIDA ts
                JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
                {FATURAMENTO_JOIN_TIPO_NF}
                JOIN FOCCO3I.TITENS_COMERCIAL tc ON tn.ITCM_ID = tc.ID
                JOIN FOCCO3I.TITENS_EMPR te ON tc.ITEMPR_ID = te.ID
                JOIN FOCCO3I.TITENS t4 ON te.ITEM_ID = t4.ID
               WHERE {FATURAMENTO_FILTRO_RECEITA}
                 AND ts.EMPR_ID = :empresa_id
                 AND ts.DT_EMIS >= TO_DATE(:dt_ini, 'YYYY-MM-DD')
                 AND ts.DT_EMIS <= TO_DATE(:dt_fim, 'YYYY-MM-DD')
                 AND t4.COD_ITEM <> :cod_item_excluido
               GROUP BY t4.COD_ITEM, t4.DESC_TECNICA
               ORDER BY {order_col} DESC
            )
             WHERE ROWNUM <= :limit
        """, {
            "empresa_id": empresa_id,
            "dt_ini": dt_ini_efetivo,
            "dt_fim": dt_fim_efetivo,
            "limit": limit,
            "cod_item_excluido": COD_ITEM_EXCLUIDO_FATURAMENTO,
        })
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows}

@app.get("/api/fiscal/faturamento-por-mascara")
@rota_api
def fiscal_faturamento_por_mascara(empresa_id: int = 1, dt_ini:  str | None = None, dt_fim:  str | None = None, order_by: str = "valor", limit: int = 15):
    if order_by not in ("valor", "qtde"):
        raise HTTPException(status_code=400, detail="order_by_invalido")
    dt_ini_efetivo = dt_ini or primeiro_dia_meses_atras(11)
    dt_fim_efetivo = dt_fim or datetime.now().strftime("%Y-%m-%d")
    order_col = "VLR_TOTAL" if order_by == "valor" else "QTDE_TOTAL"
    with db_cursor() as (_conn, cursor):
        cursor.execute(f"""
            SELECT LABEL, VLR_TOTAL, QTDE_TOTAL FROM (
              SELECT t4.COD_ITEM || ' - ' || NVL(mt.MASCARA, '(Sem máscara)') LABEL,
                     SUM({FATURAMENTO_VALOR_SQL}) VLR_TOTAL, SUM(tn.QTDE) QTDE_TOTAL
                FROM FOCCO3I.TNFS_SAIDA ts
                JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
                {FATURAMENTO_JOIN_TIPO_NF}
                JOIN FOCCO3I.TITENS_COMERCIAL tc ON tn.ITCM_ID = tc.ID
                JOIN FOCCO3I.TITENS_EMPR te ON tc.ITEMPR_ID = te.ID
                JOIN FOCCO3I.TITENS t4 ON te.ITEM_ID = t4.ID
                LEFT JOIN FOCCO3I.TMASC_ITEM mt ON mt.ID = tn.TMASC_ITEM_ID
               WHERE {FATURAMENTO_FILTRO_RECEITA}
                 AND ts.EMPR_ID = :empresa_id
                 AND ts.DT_EMIS >= TO_DATE(:dt_ini, 'YYYY-MM-DD')
                 AND ts.DT_EMIS <= TO_DATE(:dt_fim, 'YYYY-MM-DD')
                 AND t4.COD_ITEM <> :cod_item_excluido
               GROUP BY t4.COD_ITEM, NVL(mt.MASCARA, '(Sem máscara)')
               ORDER BY {order_col} DESC
            )
             WHERE ROWNUM <= :limit
        """, {
            "empresa_id": empresa_id,
            "dt_ini": dt_ini_efetivo,
            "dt_fim": dt_fim_efetivo,
            "limit": limit,
            "cod_item_excluido": COD_ITEM_EXCLUIDO_FATURAMENTO,
        })
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows}

@app.get("/api/fiscal/faturamento-detalhado")
@rota_api
def fiscal_faturamento_detalhado(empresa_id: int = 1, dt_ini:  str | None = None, dt_fim:  str | None = None):
    dt_ini_efetivo = dt_ini or primeiro_dia_meses_atras(11)
    dt_fim_efetivo = dt_fim or datetime.now().strftime("%Y-%m-%d")
    with db_cursor() as (_conn, cursor):
        cursor.execute(f"""
            SELECT ts.NUM_NF, ts.DT_EMIS,
                   cli.COD_CLI, cli.DESCRICAO CLIENTE,
                   t4.COD_ITEM, t4.DESC_TECNICA ITEM_DESC,
                   NVL(mt.MASCARA, '(Sem máscara)') MASCARA,
                   tn.QTDE, tn.PRECO_UNIT, tn.VLR_BRUTO, tn.VLR_DESC, tn.VLR_LIQ,
                   tn.VLR_ICMS, tn.VLR_IPI, tn.VLR_PIS, tn.VLR_COFINS, tn.VLR_CONTABIL,
                   {FATURAMENTO_VALOR_SQL} VALOR_FATURAMENTO
              FROM FOCCO3I.TNFS_SAIDA ts
              JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
              {FATURAMENTO_JOIN_TIPO_NF}
              JOIN FOCCO3I.TITENS_COMERCIAL tc ON tn.ITCM_ID = tc.ID
              JOIN FOCCO3I.TITENS_EMPR te ON tc.ITEMPR_ID = te.ID
              JOIN FOCCO3I.TITENS t4 ON te.ITEM_ID = t4.ID
              JOIN FOCCO3I.TCLIENTES cli ON cli.ID = ts.CLI_ID
              LEFT JOIN FOCCO3I.TMASC_ITEM mt ON mt.ID = tn.TMASC_ITEM_ID
             WHERE {FATURAMENTO_FILTRO_RECEITA}
               AND ts.EMPR_ID = :empresa_id
               AND ts.DT_EMIS >= TO_DATE(:dt_ini, 'YYYY-MM-DD')
               AND ts.DT_EMIS <= TO_DATE(:dt_fim, 'YYYY-MM-DD')
               AND t4.COD_ITEM <> :cod_item_excluido
             ORDER BY ts.DT_EMIS, cli.DESCRICAO, t4.COD_ITEM
        """, {
            "empresa_id": empresa_id,
            "dt_ini": dt_ini_efetivo,
            "dt_fim": dt_fim_efetivo,
            "cod_item_excluido": COD_ITEM_EXCLUIDO_FATURAMENTO,
        })
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows}
#endregion

#region Rotas: Perfil do Item
@app.get("/api/perfil-item/planos")
@rota_api
def perfil_item_planos(empresa_id: int = 1):
    """
    Portado de perfilItem.js:listarPlanos. Lista os planos de MRP
    (FOCCO3I.TPLANOS) de uma empresa - usado para alimentar o seletor de
    "Plano" da tela de Perfil do Item.

    Entrada: empresa_id (query, default 1).
    """
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            SELECT ID, COD_PLANO, DESCRICAO
              FROM FOCCO3I.TPLANOS
             WHERE EMPR_ID = :empresa_id
             ORDER BY COD_PLANO
        """, {"empresa_id": empresa_id})
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows, "count": len(rows)}

def _executar_perfil(cursor, sql, binds):
    # Executa SQL que usa as CTEs PRF_* (montar_ctes) passando so' os binds que o
    # texto realmente menciona (o driver recusa bind nomeado que nao existe no SQL).
    sql = montar_ctes(sql)
    usados = {m.lower() for m in re.findall(r"(?<![\w:]):([A-Za-z_]\w*)", sql)}
    cursor.execute(sql, {k: v for k, v in binds.items() if k.lower() in usados})

@app.get("/api/perfil-item/listar")
@rota_api
def perfil_item_listar(
    plano: int,
    empresa_id: int = 1,
    tipo_item: str = "X",
    llc: int = -1,  # -1 = "Todos"
    descricao: str = "",
    posicao: int = 0,
    estoq: int = 1,
):
    # Antes chamava OTIMIZA.CLI_PERFIL_PR (que gravava em OTM_MENSAGEM, montava SQL
    # dinamico concatenando "descricao" e exigia commit). Agora le direto do FOCCO3I
    # pelas CTEs PRF_* (ver PRF_ITENS_CTE), tudo com bind e so' leitura.
    # So' existe o ramo "Do calculo" (posicao=0), o unico que o front usa.
    if posicao != 0:
        raise HTTPException(status_code=400, detail="posicao diferente de 0 não é mais suportada.")
    with db_cursor() as (_conn, cursor):
        _executar_perfil(cursor, """
            SELECT X.LLC, X.COD_ITEM, X.DESC_ITEM,
                   (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = X.TMASC_ITEM_ID) MASCARA,
                   (SELECT TCI.COD_GRP_ITE FROM FOCCO3I.TITENS_SUPRIMENTOS S
                      JOIN FOCCO3I.TGRP_CLAS_ITE TCI ON S.GRP_CLAS_ID = TCI.ID
                     WHERE S.ITEMPR_ID = X.ITEMPR_ID) CLASSE,
                   X.ITEMPR_ID, X.TMASC_ITEM_ID
              FROM PRF_IT X ORDER BY X.LLC, X.DESC_ITEM
        """, {
            "empresa_id": empresa_id, "plano": plano, "tipo_item": tipo_item, "llc": llc,
            "descricao": descricao, "estoq": estoq, "f_itempr_id": None, "f_tmasc_id": None,
        })
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows, "count": len(rows)}

@app.get("/api/perfil-item/detalhe")
@rota_api
def perfil_item_detalhe(
    itempr_id: int,
    plano: int,
    empresa_id: int = 1,
    tmasc_item_id: int = 0,
    posicao: int = 0,
    estoq: int = 1,
):
    """
    Portado de OTM/queries/cli/ppcp/con_perfil.MKQ (blocos DADOS/PARAM/RESUM),
    chamado a partir de um item ja identificado (clique na arvore de
    perfil_item_listar).
    Antes chamava OTIMIZA.CLI_PERFIL_PR de novo e lia a GTT CLI_PERFIL_WK; agora
    le direto do FOCCO3I pelas CTEs PRF_* restritas a este item (:f_itempr_id /
    :f_tmasc_id). Ramo "Do calculo" (posicao=0): os dados vem de
    FOCCO3I.TPERFIL_ITENS (ultimo calculo de MRP gravado pro plano) - e' de la'
    tambem que vem a mensagem de sugestao tipo "Antecipar"/"Cancelar" (só existe
    pra ordens ja reais, nunca pra planejadas). posicao=1 ("Atual", que passava
    por OTIMIZA.CLI_MONTA_FILHOS_PDV_COM_PR) nunca foi usado pelo front.
    """
    if posicao != 0:
        raise HTTPException(status_code=400, detail="posicao diferente de 0 não é mais suportada.")
    with db_cursor() as (_conn, cursor):
        masc = tmasc_item_id or 0
        binds = {
            "empresa_id": empresa_id, "plano": plano, "tipo_item": "X", "llc": -1, "descricao": "",
            "estoq": estoq, "f_itempr_id": itempr_id, "f_tmasc_id": masc,
            "v_itempr_id": itempr_id, "v_tmasc_item_id": masc,
        }

        # Parametros de planejamento (linha ID>0 - unica linha, a do proprio item)
        _executar_perfil(cursor, """
            SELECT COD_ITEM, DESC_ITEM, UNID_MED, TP_PLAN, TEMPO_REP, TEMPO_SEG,
                   AGRUPAMENTO, COB_SEG, CONSUMO_MEDIO, ESTQ_SEG, LOTE_MIN, LOTE_MULT,
                   ESTOQUE_INICIAL
              FROM PRF_WK
             WHERE ID > 0 AND ITEMPR_ID = :v_itempr_id AND NVL(TMASC_ITEM_ID, 0) = :v_tmasc_item_id
        """, binds)
        col_param = [d[0] for d in (cursor.description or [])]
        row_param = list(cursor.fetchone() or [])

        # Linha do tempo: SALDO INICIAL + cada evento (ID<0), com saldo
        # projetado corrido (replica sum(EP) over (...) do .mkq original).
        _executar_perfil(cursor, """
            SELECT TIPO, REFERENCIA, DT_INI, DT_FIM, QUANTIDADE,
                   SUM(EP) OVER (ORDER BY ORDKEY, ID, TIPO) ESTQ_PROJ,
                   REPLACE(MENSAGEM, ' para', '') MENSAGEM
              FROM (
                    SELECT 0 ID, CAST(NULL AS VARCHAR2(3)) TIPO, 'SALDO INICIAL' REFERENCIA,
                           CAST(NULL AS DATE) DT_INI, CAST(NULL AS DATE) DT_FIM,
                           SYSDATE - 100000 ORDKEY, CAST(NULL AS NUMBER) QUANTIDADE,
                           ESTOQUE_INICIAL EP, CAST(NULL AS VARCHAR2(4000)) MENSAGEM
                      FROM PRF_WK
                     WHERE ID > 0 AND ITEMPR_ID = :v_itempr_id AND NVL(TMASC_ITEM_ID, 0) = :v_tmasc_item_id
                    UNION ALL
                    SELECT ID, TP_PLAN, COD_ITEM, DT_INI, DT_FIM, DT_FIM,
                           ESTQ_SEG, CASE WHEN TP_PLAN LIKE 'D%' THEN -1 ELSE 1 END * ESTQ_SEG,
                           DESC_ITEM
                      FROM PRF_WK
                     WHERE ID < 0 AND ITEMPR_ID = :v_itempr_id AND NVL(TMASC_ITEM_ID, 0) = :v_tmasc_item_id
                   )
             ORDER BY ORDKEY, ID, TIPO
        """, binds)
        col_dados = [d[0] for d in (cursor.description or [])]
        rows_dados = [list(r) for r in cursor.fetchall()]

        # Resumo por natureza (mesma classificacao do bloco RESUM do .mkq).
        _executar_perfil(cursor, """
            SELECT SUBSTR(NATUREZA, 4) NATUREZA, SUM(QTDE) QUANTIDADE
              FROM (
                    SELECT '01.SALDO INICIAL' NATUREZA, ESTOQUE_INICIAL QTDE
                      FROM PRF_WK
                     WHERE ID > 0 AND ITEMPR_ID = :v_itempr_id AND NVL(TMASC_ITEM_ID, 0) = :v_tmasc_item_id
                    UNION ALL
                    SELECT CASE
                               WHEN TP_PLAN = 'DD'      THEN '02.DEMANDAS DD'
                               WHEN TP_PLAN = 'DC'      THEN '02.DEMANDAS DC'
                               WHEN TP_PLAN = 'DP'      THEN '02.DEMANDAS DP'
                               WHEN TP_PLAN = 'DIF'     THEN '02.DEMANDAS DIF'
                               WHEN TP_PLAN = 'DIP'     THEN '02.DEMANDAS DIP'
                               WHEN TP_PLAN = 'DE'      THEN '02.DEMANDAS DE'
                               WHEN TP_PLAN LIKE 'D%'   THEN '02.DEMANDAS'
                               WHEN TP_PLAN LIKE 'O%P'  THEN '04.ORDENS PLANEJADAS'
                               ELSE '03.ORDENS LIBERADAS/FIRMES'
                           END NATUREZA,
                           ESTQ_SEG QTDE
                      FROM PRF_WK
                     WHERE ID < 0 AND ITEMPR_ID = :v_itempr_id AND NVL(TMASC_ITEM_ID, 0) = :v_tmasc_item_id
                   )
             GROUP BY NATUREZA
             ORDER BY NATUREZA
        """, binds)
        col_resumo = [d[0] for d in (cursor.description or [])]
        rows_resumo = [list(r) for r in cursor.fetchall()]

        # Estoque atual por almoxarifado (drill do Saldo Inicial).
        cursor.execute(montar_ctes("""
            SELECT AX.COD_ALMOX, AX.DESCRICAO,
                   NVL((SELECT SUM(s.S_QTDE)
                          FROM SLD_ESTQ s
                         WHERE s.S_EMPR_ID = :empresa_id
                           AND s.S_ITEM_ID = I.ITEM_ID
                           AND s.S_ALMOX_ID = AX.ID
                           AND (:tmasc_item_id = 0 OR s.S_TMASC_ITEM_ID = :tmasc_item_id)), 0) SALDO
              FROM FOCCO3I.TALMOXARIFADOS AX
              JOIN FOCCO3I.TITENS_EMPR I ON I.ID = :itempr_id
             WHERE AX.EMPR_ID = :empresa_id AND AX.ESTOQUE_DISPONIVEL = 1
             ORDER BY AX.COD_ALMOX
        """), {"empresa_id": empresa_id, "tmasc_item_id": masc, "itempr_id": itempr_id})
        col_estoque = [d[0] for d in (cursor.description or [])]
        rows_estoque = [list(r) for r in cursor.fetchall() if r[2] not in (None, 0)]

        def _fmt(rows):
            for row in rows:
                for i, val in enumerate(row):
                    if val is not None and hasattr(val, "isoformat"):
                        row[i] = str(val)
            return rows

        return {
            "parametros": {"columns": col_param, "row": _fmt([row_param])[0] if row_param else None},
            "dados": {"columns": col_dados, "rows": _fmt(rows_dados)},
            "resumo": {"columns": col_resumo, "rows": _fmt(rows_resumo)},
            "estoque": {"columns": col_estoque, "rows": _fmt(rows_estoque)},
        }

@app.get("/api/perfil-item/origem-demandas")
@rota_api
def perfil_item_origem_demandas(refs: str, plano: int, empresa_id: int = 1):
    # Resolve a REFERENCIA das linhas de demanda (DD) da Linha do Tempo do Perfil
    # do Item (ex.: "OFA.27666573") para o item DONO da ordem: codigo, descricao,
    # ITEMPR_ID e mascara - usado pelo tooltip e pelo duplo clique no front.
    # "refs" = lista separada por virgula de "TIPO.NUMERO". Ordens reais vem de
    # TORDENS; ordens planejadas (OFP), que ainda nao existem em TORDENS, vem do
    # ultimo calculo do plano (TPERFIL_ITENS).
    pares = []
    for ref in (refs or "").split(","):
        tipo, _, num = ref.strip().partition(".")
        if tipo and num.isdigit() and len(pares) < 200:
            pares.append((tipo, num))
    if not pares:
        return {"itens": {}}
    nums = sorted({n for _, n in pares})
    resultado = {}
    with db_cursor() as (_conn, cursor):
        for tabela, sql in (
            ("ordens", """
                SELECT o.TIPO_ORDEM, TO_CHAR(o.NUM_ORDEM), z.ITEMPR_ID, z.COD_ITEM, z.ITEM_DESC_TECNICA, o.TMASC_ITEM_ID
                  FROM FOCCO3I.TORDENS o
                  JOIN CLI_ITENS_VW z ON z.ITPL_ID = o.ITPL_ID
                 WHERE o.EMPR_ID = :empresa_id AND TO_CHAR(o.NUM_ORDEM) IN ({ph})
            """),
            ("plano", """
                SELECT p.TIPO_ORD_DEM, p.REFERENCIA, z.ITEMPR_ID, z.COD_ITEM, z.ITEM_DESC_TECNICA, p.TMASC_ITEM_ID
                  FROM FOCCO3I.TPERFIL_ITENS p
                  JOIN CLI_ITENS_VW z ON z.ITPL_ID = p.ITPL_ID
                 WHERE p.PLANO_ID = :plano AND p.EMPR_ID = :empresa_id AND p.REFERENCIA IN ({ph})
            """),
        ):
            binds = {"empresa_id": empresa_id}
            if tabela == "plano":
                binds["plano"] = plano
            ph = []
            for i, n in enumerate(nums):
                binds[f"n{i}"] = n
                ph.append(f":n{i}")
            cursor.execute(montar_ctes(sql.format(ph=",".join(ph))), binds)
            for tipo, num, itempr_id, cod, desc, masc in cursor.fetchall():
                resultado.setdefault(f"{tipo}.{num}", {
                    "itempr_id": itempr_id, "cod_item": cod, "descricao": desc, "tmasc_item_id": masc or 0,
                })
    return {"itens": resultado}
#endregion

#region Rotas: Extrato de Item
def _int_ou_none(v):
    # Params opcionais do front chegam como "" quando o campo esta vazio.
    try:
        return int(str(v).strip()) if v not in (None, "") else None
    except ValueError:
        return None

@app.get("/api/estoque/itens-sugestao")
@rota_api
def estoque_itens_sugestao(termo: str, empresa_id: int = 1):
    # Autocomplete do Extrato de Item - qualquer item da empresa (comprado ou
    # fabricado), ao contrario de /api/estrutura/itens-sugestao, que so lista
    # itens com estrutura cadastrada.
    termo = (termo or "").strip()
    if len(termo) < 2:
        return {"itens": []}
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT DISTINCT COD_ITEM, ITEM_DESC_TECNICA
              FROM CLI_ITENS_VW
             WHERE EMPR_ID = :empresa_id
               AND UPPER(COD_ITEM) LIKE UPPER(:termo) || '%'
             ORDER BY COD_ITEM
             FETCH FIRST 15 ROWS ONLY
        """), {"empresa_id": empresa_id, "termo": termo})
        return {"itens": [{"cod_item": r[0], "descricao": r[1]} for r in cursor.fetchall()]}

@app.get("/api/estoque/almoxarifados")
@rota_api
def estoque_almoxarifados(empresa_id: int = 1, cod_item: str | None = None):
    # Lista de depositos (almoxarifados) da empresa, pro filtro do Extrato de Item.
    # Com cod_item, so os depositos em que aquele item teve movimento (mesma regra de
    # deposito do extrato: entrada = ALMOX_ID_DEST, saida = ALMOX_ID_ORIG).
    cod = (cod_item or "").strip() or None
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            SELECT a.ID, a.COD_ALMOX, a.DESCRICAO
              FROM FOCCO3I.TALMOXARIFADOS a
             WHERE a.EMPR_ID = :empresa_id
               AND (:cod_item IS NULL OR a.ID IN (
                    SELECT CASE WHEN c.ENT_SAI = 'E' THEN m.ALMOX_ID_DEST ELSE m.ALMOX_ID_ORIG END
                      FROM FOCCO3I.TCUSTO_ESTQ c
                      JOIN FOCCO3I.TITENS_ESTOQUE te ON te.ID = c.ITESTQ_ID
                      JOIN FOCCO3I.TMOV_ESTQ m ON m.ID = c.MOV_ESTQ_ID
                     WHERE UPPER(te.COD_ITEM) = UPPER(:cod_item)
                       AND c.EMPR_ID = :empresa_id))
             ORDER BY LPAD(a.COD_ALMOX, 6, '0')
        """, {"empresa_id": empresa_id, "cod_item": cod})
        return {"almoxarifados": [{"id": r[0], "cod": r[1], "descricao": r[2]} for r in cursor.fetchall()]}

@app.get("/api/estoque/extrato-item")
@rota_api
def estoque_extrato_item(cod_item: str, empresa_id: int = 1, dt_ini: str | None = None, dt_fim: str | None = None,
                         tmasc_item_id: str | None = None, almox_id: str | None = None):
    # Extrato de movimentos de um item (tela "Consulta Extrato de Item(ns)" do ERP), mais
    # recente primeiro. TCUSTO_ESTQ ja traz o saldo corrente (qtde e valor) de cada
    # movimento; o vinculo com o item e' TCUSTO_ESTQ.ITESTQ_ID -> TITENS_ESTOQUE.ID.
    # Deposito de cada movimento: entrada = ALMOX_ID_DEST, saida = ALMOX_ID_ORIG (uma
    # transferencia gera um par saida+entrada com o mesmo LCTO). Sem filtro de deposito o
    # saldo e' o do ERP (todos os depositos); com filtro, o saldo e' o corrente daquele
    # deposito (soma desde o inicio do historico) e o Saldo Valor = saldo x custo medio.
    cod = (cod_item or "").strip()
    if not cod:
        raise HTTPException(status_code=400, detail="Informe o codigo do item.")
    # data invalida = 400 (antes chegava ao Oracle e virava 500 por ORA-01830/01843)
    d_ini = _est_parse_data(dt_ini, None)
    d_fim = _est_parse_data(dt_fim, None)
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            WITH mov AS (
                SELECT c.DT, c.LCTO, c.MOV_ESTQ_ID, c.ENT_SAI, c.QTDE, c.VALOR_MOVTO,
                       c.CUSTO_MED, c.SALDO_QTDE, c.SALDO_VLR, t.SIGLA ESP, t.DESCRICAO ESP_DESC, m.NRO_DOC,
                       CASE WHEN c.ENT_SAI = 'E' THEN m.ALMOX_ID_DEST ELSE m.ALMOX_ID_ORIG END ALMOX_ID,
                       -- Conversao de unidade na NF de origem (TMOV_ESTQ.ITNFE_ID -> TITENS_NFE.ID):
                       -- o extrato mostra a unidade do sistema (estoque); estas colunas dizem o que veio na NF.
                       inf.QTDE NF_QTDE, inf.QTDE_CORRIGIDA NF_QTDE_ESTQ, inf.FATOR_CONVERSAO NF_FATOR,
                       (SELECT u.COD_UNID_MED FROM FOCCO3I.TUNID_MED u WHERE u.ID = inf.UNID_MED_ID) UNID_NF,
                       (SELECT u.COD_UNID_MED FROM FOCCO3I.TUNID_MED u WHERE u.ID = te.UNID_MED_ID) UNID_ESTQ
                  FROM FOCCO3I.TCUSTO_ESTQ c
                  JOIN FOCCO3I.TITENS_ESTOQUE te ON te.ID = c.ITESTQ_ID
                  JOIN FOCCO3I.TMOV_ESTQ m ON m.ID = c.MOV_ESTQ_ID
                  LEFT JOIN FOCCO3I.TITENS_NFE inf ON inf.ID = m.ITNFE_ID
                  LEFT JOIN FOCCO3I.TTP_MOV_ESTQ t ON t.ID = c.TMVES_ID
                 WHERE UPPER(te.COD_ITEM) = UPPER(:cod_item)
                   AND c.EMPR_ID = :empresa_id
                   AND (:tmasc IS NULL OR c.TMASC_ITEM_ID = :tmasc)
            ), calc AS (
                SELECT mov.*,
                       SUM(CASE WHEN ENT_SAI = 'E' THEN QTDE ELSE -QTDE END)
                           OVER (ORDER BY DT, LCTO, MOV_ESTQ_ID ROWS UNBOUNDED PRECEDING) SLD_ALMOX
                  FROM mov
                 WHERE (:almox IS NULL OR ALMOX_ID = :almox)
            )
            SELECT DT, ESP, NRO_DOC DOCUMENTO, ENT_SAI,
                   CASE WHEN ESP IN ('TRA', 'TRL', 'TRI', 'TRW', 'TDW') THEN 'T'
                        WHEN ENT_SAI = 'E' THEN 'E' ELSE 'S' END TIPO_MOV,
                   QTDE,
                   ROUND(CASE WHEN QTDE <> 0 THEN VALOR_MOVTO / QTDE END, 2) VLR_UNIT,
                   ROUND(CUSTO_MED, 2) CUSTO_MED,
                   CASE WHEN :almox IS NULL THEN SALDO_QTDE ELSE SLD_ALMOX END SALDO_QTDE,
                   CASE WHEN :almox IS NULL THEN ROUND(SALDO_VLR, 2) ELSE ROUND(SLD_ALMOX * CUSTO_MED, 2) END SALDO_VLR,
                   MOV_ESTQ_ID,
                   NF_QTDE, NF_QTDE_ESTQ, NF_FATOR, UNID_NF, UNID_ESTQ, ESP_DESC
              FROM calc
             WHERE (:dt_ini IS NULL OR DT >= TO_DATE(:dt_ini, 'YYYY-MM-DD'))
               AND (:dt_fim IS NULL OR DT <= TO_DATE(:dt_fim, 'YYYY-MM-DD'))
             ORDER BY DT DESC, LCTO DESC, MOV_ESTQ_ID DESC
        """, {
            "cod_item": cod,
            "empresa_id": empresa_id,
            "tmasc": _int_ou_none(tmasc_item_id),
            "almox": _int_ou_none(almox_id),
            "dt_ini": d_ini.isoformat() if d_ini else None,
            "dt_fim": d_fim.isoformat() if d_fim else None,
        })
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows, "count": len(rows)}

def _mov_texto_almox(cod, desc):
    # "1 - MATERIA PRIMA E COMPONENTES"; vazio quando o movimento nao tem deposito.
    cod, desc = (cod or "").strip(), (desc or "").strip()
    return f"{cod} - {desc}" if cod and desc else (cod or desc or None)

@app.get("/api/estoque/extrato-item/movimento")
@rota_api
def estoque_extrato_item_movimento(mov_estq_id: int, empresa_id: int = 1):
    # Dados complementares de UM movimento do extrato (janela "Dados do Movimento" do ERP,
    # que o front abre com duplo clique na linha). mov_estq_id e' a coluna oculta MOV_ESTQ_ID
    # do /extrato-item (TMOV_ESTQ.ID = TCUSTO_ESTQ.MOV_ESTQ_ID).
    #
    # Usuario: TMOV_ESTQ.USUARIO vem como "FREC0200#I#JULIANA (MAZI39) / fiscal / MAZI\\MAZI39"; o ERP
    # mostra so o trecho antes do primeiro " / " (o texto completo segue em usuario_completo).
    # Custo do movimento = VALOR_MOVTO / QTDE (TMOV_ESTQ.VALOR e' o preco da nota, nao o custo).
    # Origem/Destino (validados contra o ERP):
    #   NFE (entrada): origem = fornecedor (TMOV_ESTQ.FORN_ID); destino = deposito de destino.
    #   NFS (saida): origem = fornecedor da nota (TNFS_SAIDA.FORN_ID = transportadora, como o ERP
    #   mostra); destino = cliente (TNFS_SAIDA.NOME).
    # Demais especies (REP, EPP, TRA, ...): ainda NAO conferido contra o ERP - origem/destino saem
    # dos depositos (ALMOX_ID_ORIG/DEST) e, quando ha ordem de producao, ela entra no lado oposto
    # ao deposito (EPP: origem; REP: destino).
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            SELECT m.DT, m.DT_SIST, m.USUARIO, m.EMPR_ID, m.LCTO, t.SIGLA ESP, t.DESCRICAO ESP_DESC,
                   m.ENT_SAI, c.QTDE, c.VALOR_MOVTO / NULLIF(c.QTDE, 0) CUSTO_MOVTO, c.CUSTO_MED,
                   m.LOTE, m.OBS, m.ITNFS_ID,
                   f.DESCRICAO FORNECEDOR,
                   ns.NOME CLIENTE_NFS, fs.DESCRICAO FORN_NFS, ns.NOME_TRP TRANSP_NFS,
                   ao.COD_ALMOX COD_ORIG, ao.DESCRICAO DESC_ORIG,
                   ad.COD_ALMOX COD_DEST, ad.DESCRICAO DESC_DEST,
                   o.NUM_ORDEM
              FROM FOCCO3I.TMOV_ESTQ m
              JOIN FOCCO3I.TCUSTO_ESTQ c ON c.MOV_ESTQ_ID = m.ID
              LEFT JOIN FOCCO3I.TTP_MOV_ESTQ t ON t.ID = c.TMVES_ID
              LEFT JOIN FOCCO3I.TFORNECEDORES f ON f.ID = m.FORN_ID
              LEFT JOIN FOCCO3I.TITENS_NFS ins ON ins.ID = m.ITNFS_ID
              LEFT JOIN FOCCO3I.TNFS_SAIDA ns ON ns.ID = ins.NFS_ID
              LEFT JOIN FOCCO3I.TFORNECEDORES fs ON fs.ID = ns.FORN_ID
              LEFT JOIN FOCCO3I.TALMOXARIFADOS ao ON ao.ID = m.ALMOX_ID_ORIG
              LEFT JOIN FOCCO3I.TALMOXARIFADOS ad ON ad.ID = m.ALMOX_ID_DEST
              LEFT JOIN FOCCO3I.TORDENS o ON o.ID = m.ORDEM_ID
             WHERE m.ID = :mov AND c.EMPR_ID = :empresa_id
             FETCH FIRST 1 ROWS ONLY
        """, {"mov": mov_estq_id, "empresa_id": empresa_id})
        linha = cursor.fetchone()
        if linha is None:
            raise HTTPException(status_code=404, detail="Movimento nao encontrado.")
        d = dict(zip([c[0] for c in (cursor.description or [])], linha))

    alm_orig = _mov_texto_almox(d["COD_ORIG"], d["DESC_ORIG"])
    alm_dest = _mov_texto_almox(d["COD_DEST"], d["DESC_DEST"])
    ordem = f"Ordem {d['NUM_ORDEM']}" if d["NUM_ORDEM"] is not None else None
    if d["ITNFS_ID"] is not None:
        origem, destino = d["FORN_NFS"] or d["TRANSP_NFS"], d["CLIENTE_NFS"]
    elif d["FORNECEDOR"]:
        origem, destino = d["FORNECEDOR"], alm_dest
    elif d["ENT_SAI"] == "E":
        origem, destino = alm_orig or ordem, alm_dest
    else:
        origem, destino = alm_orig, alm_dest or ordem

    usuario_completo = (d["USUARIO"] or "").strip()
    esp = " - ".join(x for x in (d["ESP"], d["ESP_DESC"]) if x) or None
    return {"movimento": {
        "data_movto": d["DT"].strftime("%d/%m/%Y") if d["DT"] else None,
        "data_sistema": d["DT_SIST"].strftime("%d/%m/%Y %H:%M:%S") if d["DT_SIST"] else None,
        "usuario": usuario_completo.split(" / ")[0] or None,
        "usuario_completo": usuario_completo or None,
        "empresa": d["EMPR_ID"],
        "lancamento": d["LCTO"],
        "especie": esp,
        "qtde": d["QTDE"],
        "custo_movto": d["CUSTO_MOVTO"],
        "custo_medio": d["CUSTO_MED"],
        "lote": d["LOTE"],
        "obs": d["OBS"],
        "origem": origem,
        "destino": destino,
    }}
#endregion

#region Rotas: Estoque
@app.get("/api/estoque/saldo")
@rota_api
def estoque_saldo(empresa_id: int = 1):
    # Saldo atual por item+almoxarifado+mascara: linha do ultimo ANO_MES de TESTQ,
    # sem saldo zerado e sem o almoxarifado 900. Mesma regra das CTEs SLD_ESTQ*,
    # mas aqui com custo e por almoxarifado (por isso nao usa as CTEs).
    #
    # Custo: custo corrente = ultimo movimento de FOCCO3I.TCUSTO_ESTQ, arredondado em 2 casas. Na falta
    # dele, o ultimo fechamento de FOCCO3I.TCUSTO_MEDIO e, por fim, TESTQ.CUSTO_MED
    # (que vem zerado em boa parte dos itens fabricados).
    with db_cursor() as (_conn, cursor):
        # Performance: antes eram 3 subqueries correlacionadas (uma por linha de TESTQ),
        # ~9,9 s; agora cada tabela e' lida uma vez (analitica/GROUP BY), ~1,3 s, com
        # resultado identico (testado: mesmas 1792 linhas, mesmos totais e hash).
        # O MAX(ANO_MES) de TESTQ continua SEM filtro de empresa, como antes.
        cursor.execute("""
            WITH est AS (
              SELECT t.ITESTQ_ID, t.EMPR_ID, t.TMASC_ITEM_ID, t.SLD_ATUAL, t.CUSTO_MED,
                     t.ALMOX_ID, t.UNID_MED_ID, t.ANO_MES,
                     MAX(t.ANO_MES) OVER (
                       PARTITION BY t.ALMOX_ID, t.ITESTQ_ID, NVL(t.TMASC_ITEM_ID, 0)
                     ) MX_AM
                FROM FOCCO3I.TESTQ t
            ),
            cest AS (
              SELECT ce.ITESTQ_ID, ce.EMPR_ID, NVL(ce.TMASC_ITEM_ID, 0) MASC,
                     MAX(ce.CUSTO_MED) KEEP (DENSE_RANK LAST ORDER BY ce.DT, ce.ID) CUSTO
                FROM FOCCO3I.TCUSTO_ESTQ ce
               WHERE ce.EMPR_ID = :empresa_id
               GROUP BY ce.ITESTQ_ID, ce.EMPR_ID, NVL(ce.TMASC_ITEM_ID, 0)
            ),
            tcm AS (
              SELECT y.ITESTQ_ID, y.EMPR_ID, NVL(y.TMASC_ITEM_ID, 0) MASC, y.CUSTO_MED, y.ANO_MES,
                     MAX(y.ANO_MES) OVER (
                       PARTITION BY y.ITESTQ_ID, NVL(y.TMASC_ITEM_ID, 0)
                     ) MX_AM
                FROM FOCCO3I.TCUSTO_MEDIO y
               WHERE y.EMPR_ID = :empresa_id
            )
            SELECT ie.COD_ITEM, it.DESC_TECNICA, um.COD_UNID_MED,
                   ROUND(NVL(cest.CUSTO, NVL(tc.CUSTO_MED, estq.CUSTO_MED)), 2) CUSTO_MED,
                   estq.SLD_ATUAL,
                   ax.COD_ALMOX, ax.DESCRICAO DES_ALMOX,
                   estq.TMASC_ITEM_ID, tm.MASCARA
              FROM est estq
              JOIN FOCCO3I.TITENS_ESTOQUE ie ON ie.ID = estq.ITESTQ_ID
              JOIN FOCCO3I.TITENS_EMPR iempr ON iempr.ID = ie.ITEMPR_ID
              JOIN FOCCO3I.TITENS it ON it.ID = iempr.ITEM_ID
              JOIN FOCCO3I.TALMOXARIFADOS ax ON ax.ID = estq.ALMOX_ID
              LEFT JOIN FOCCO3I.TUNID_MED um ON um.ID = NVL(estq.UNID_MED_ID, ie.UNID_MED_ID)
              LEFT JOIN FOCCO3I.TMASC_ITEM tm ON tm.ID = estq.TMASC_ITEM_ID
              LEFT JOIN cest ON cest.ITESTQ_ID = estq.ITESTQ_ID
                AND cest.EMPR_ID = estq.EMPR_ID
                AND cest.MASC = NVL(estq.TMASC_ITEM_ID, 0)
              LEFT JOIN tcm tc ON tc.ITESTQ_ID = estq.ITESTQ_ID
                AND tc.EMPR_ID = estq.EMPR_ID
                AND tc.MASC = NVL(estq.TMASC_ITEM_ID, 0)
                AND tc.ANO_MES = tc.MX_AM
             WHERE estq.EMPR_ID = :empresa_id
               AND estq.SLD_ATUAL <> 0
               AND ax.COD_ALMOX <> '900'
               AND estq.ANO_MES = estq.MX_AM
             ORDER BY ie.COD_ITEM, ax.COD_ALMOX
        """, {"empresa_id": empresa_id})
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows, "count": len(rows)}
#endregion

#region Rotas: Análise de Estoque
# Portado do projeto "Dashboard de Estoque x Compras x Faturado" (estoque_dashboard.py).
# Le o razao de custos (FOCCO3I.TCUSTO_ESTQ) item a item: estoque nas duas datas, parado, excesso,
# compra evitavel, idade do estoque, compras por classe. Somente SELECT, so FOCCO3I.
# Classes: pelo prefixo de TGRP_CLAS_ITE.COD_GRP_ITE (10.=PA, 30.=PE, 40.010=MP, 40.020=MD, 40.040=EMB,
# 40.050/40.070/80.=CONS, resto OUT).
# Faturado do drill-down usa as constantes FATURAMENTO_* (VLR_CONTABIL), igual ao dashboard de Faturamento.
EST_CATEGORIAS = [
    ("MP", "MP - Materia-prima"), ("MD", "MD - Material direto"), ("EMB", "EMB - Embalagem"),
    ("CONS", "CONS - Consumo"), ("PA", "PA - Produto acabado"), ("PE", "PE - Semiacabado"), ("OUT", "OUT - Outros"),
]
EST_COD_CATS = [c for c, _ in EST_CATEGORIAS]
EST_COMPRAVEIS = ("MP", "MD", "EMB", "CONS")
EST_FAIXAS = ["A_0-90", "B_91-180", "C_181-365", "D_+365", "E_nunca"]
EST_SIGLAS_CONSUMO = ("REP", "REQ", "RMQ", "REM", "RQT", "RET")
EST_CHAVES_ORDEM = {"v1": "v1", "v0": "v0", "parado": "parado_v", "excesso": "exc_giro", "evit90": "vevit90",
                    "compras": "vbuy", "dep900": "dep900_v", "saida": "saida_v"}

def _est_f(v):
    return float(v) if v is not None else 0.0

def _est_d(v):
    # datetime/date do Oracle -> date
    if v is None:
        return None
    return v.date() if hasattr(v, "date") else v

def _est_iso(v):
    return v.isoformat() if v is not None else None

def _est_parse_data(txt, padrao):
    if not txt:
        return padrao
    try:
        return datetime.strptime(txt[:10], "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Data invalida: {txt} (use AAAA-MM-DD)")

def _est_parse_mes(mes):
    # 'YYYY-MM' -> (primeiro dia do mes, primeiro dia do mes seguinte). Invalido -> 400.
    if not mes or not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", mes):
        raise HTTPException(status_code=400, detail=f"Mes invalido: {mes} (use AAAA-MM)")
    m0 = datetime.strptime(mes + "-01", "%Y-%m-%d").date()
    return m0, _est_mes_inicio(m0, 1)

def _est_mes_inicio(d, delta_meses=0):
    m = d.year * 12 + (d.month - 1) + delta_meses
    return date(m // 12, m % 12 + 1, 1)

def _est_cat_sql(expr):
    return (f"CASE WHEN {expr} LIKE '10.%' THEN 'PA' WHEN {expr} LIKE '30.%' THEN 'PE' "
            f"WHEN {expr} LIKE '40.010.%' THEN 'MP' WHEN {expr} LIKE '40.020.%' THEN 'MD' "
            f"WHEN {expr} LIKE '40.040.%' THEN 'EMB' "
            f"WHEN {expr} LIKE '40.050.%' OR {expr} LIKE '40.070.%' OR {expr} LIKE '80.%' THEN 'CONS' ELSE 'OUT' END")

def _est_cat_py(cod):
    cod = cod or "-"
    if cod.startswith("10."): return "PA"
    if cod.startswith("30."): return "PE"
    if cod.startswith("40.010."): return "MP"
    if cod.startswith("40.020."): return "MD"
    if cod.startswith("40.040."): return "EMB"
    if cod.startswith(("40.050.", "40.070.", "80.")): return "CONS"
    return "OUT"

# Item a item: saldo nas duas datas (ultimo lancamento do razao ate o fim do dia, desempate por DT, LCTO, ID -
# o ID sozinho inverte apontamento+estorno no mesmo dia), fluxos da janela, ultima saida/compra e "compra
# evitavel". Binds: :emp, :d0 (data inicial), :d1 (data final). Janela de fluxos: (:d0, :d1].
EST_SQL_ITENS = """
WITH snaps AS (SELECT :d0 + 1 lim, 0 k FROM dual UNION ALL SELECT :d1 + 1, 1 FROM dual),
g AS (SELECT ie.id itestq_id, g.cod_grp_ite cod, g.descricao grp_desc, ie.itempr_id,
        __CAT__ cat
      FROM focco3i.titens_estoque ie JOIN focco3i.tgrp_clas_ite g ON g.id = ie.grp_clas_id),
led AS (
  SELECT c.id, c.lcto, c.itestq_id, NVL(c.tmasc_item_id,0) masc, c.dt, c.qtde, c.valor_movto v, c.saldo_qtde, c.saldo_vlr, mv.sigla
  FROM focco3i.tcusto_estq c JOIN focco3i.ttp_mov_estq mv ON mv.id = c.tmves_id
  WHERE c.empr_id = :emp AND c.dt < :d1 + 1),
sn AS (
  SELECT itestq_id, masc,
         SUM(CASE WHEN k=0 THEN saldo_qtde END) q0, SUM(CASE WHEN k=0 THEN saldo_vlr END) v0,
         SUM(CASE WHEN k=1 THEN saldo_qtde END) q1, SUM(CASE WHEN k=1 THEN saldo_vlr END) v1
  FROM (SELECT s.k, l.itestq_id, l.masc, l.saldo_qtde, l.saldo_vlr,
               ROW_NUMBER() OVER (PARTITION BY s.k, l.itestq_id, l.masc ORDER BY l.dt DESC, l.lcto DESC, l.id DESC) rn
        FROM led l JOIN snaps s ON l.dt < s.lim) WHERE rn = 1 GROUP BY itestq_id, masc),
fl AS (
  SELECT itestq_id, masc,
    SUM(CASE WHEN sigla='NFE' AND dt >= :d0 + 1 THEN qtde ELSE 0 END) qbuy,
    SUM(CASE WHEN sigla='NFE' AND dt >= :d0 + 1 THEN v ELSE 0 END) vbuy,
    SUM(CASE WHEN sigla IN ('REP','REQ','RMQ','REM','RQT','RET') AND dt >= :d0 + 1 THEN qtde ELSE 0 END) qcons,
    SUM(CASE WHEN sigla IN ('REP','REQ','RMQ','REM','RQT','RET') AND dt >= :d0 + 1 THEN v ELSE 0 END) vcons,
    SUM(CASE WHEN sigla='NFS' AND dt >= :d0 + 1 THEN qtde ELSE 0 END) qven,
    SUM(CASE WHEN sigla='NFS' AND dt >= :d0 + 1 THEN v ELSE 0 END) vven,
    MAX(CASE WHEN sigla IN ('REP','REQ','RMQ','REM','RQT','RET','NFS') THEN dt END) last_exit,
    MAX(CASE WHEN sigla IN ('REP','REQ','RMQ','REM','RQT','RET','NFS') AND dt < :d0 + 1 THEN dt END) last_exit0,
    MAX(CASE WHEN sigla='NFE' THEN dt END) last_buy
  FROM led GROUP BY itestq_id, masc),
pl AS (SELECT l.id, l.itestq_id, l.masc, l.dt, l.qtde, l.v, l.saldo_qtde - l.qtde saldo_antes FROM led l JOIN g ON g.itestq_id = l.itestq_id
       WHERE l.sigla='NFE' AND l.dt >= :d0 + 1 AND l.qtde > 0 AND g.cat IN ('MP','MD','EMB','CONS')),
ex AS (SELECT itestq_id, masc, dt, qtde FROM led WHERE sigla IN ('REP','REQ','RMQ','REM','RQT','RET','NFS') AND dt >= :d0 + 1),
pe AS (
  SELECT p.itestq_id, p.masc, p.qtde, p.v, p.dt, p.saldo_antes,
         NVL((SELECT SUM(x.qtde) FROM ex x WHERE x.itestq_id=p.itestq_id AND x.masc=p.masc AND x.dt > p.dt AND x.dt <= p.dt + 90),0) c90,
         NVL((SELECT SUM(x.qtde) FROM ex x WHERE x.itestq_id=p.itestq_id AND x.masc=p.masc AND x.dt > p.dt AND x.dt <= p.dt + 180),0) c180
  FROM pl p),
ev AS (
  SELECT itestq_id, masc,
    SUM(CASE WHEN dt <= :d1 - 90 THEN v ELSE 0 END) vaval90,
    SUM(CASE WHEN dt <= :d1 - 90 THEN v * LEAST(qtde, GREATEST(0, saldo_antes - c90)) / qtde ELSE 0 END) vevit90,
    SUM(CASE WHEN dt <= :d1 - 180 THEN v ELSE 0 END) vaval180,
    SUM(CASE WHEN dt <= :d1 - 180 THEN v * LEAST(qtde, GREATEST(0, saldo_antes - c180)) / qtde ELSE 0 END) vevit180
  FROM pe GROUP BY itestq_id, masc),
t9 AS (
  SELECT itestq_id, masc, SUM(sld_atual) q900 FROM (
    SELECT e.itestq_id, NVL(e.tmasc_item_id,0) masc, e.sld_atual,
           ROW_NUMBER() OVER (PARTITION BY e.itestq_id, NVL(e.tmasc_item_id,0), NVL(e.ite_lote_id,0) ORDER BY e.ano_mes DESC, e.id DESC) rn
    FROM focco3i.testq e JOIN focco3i.talmoxarifados ax ON ax.id = e.almox_id
    WHERE e.empr_id = :emp AND ax.cod_almox = '900' AND e.ano_mes <= TRUNC(:d1,'MM')) WHERE rn = 1 GROUP BY itestq_id, masc)
SELECT g.cat, g.cod grp, g.grp_desc, it.cod_item, SUBSTR(it.desc_tecnica,1,80) dsc, k.itestq_id, k.masc,
       (SELECT MAX(mi.mascara) FROM focco3i.tmasc_item mi WHERE mi.id = k.masc) mascara,
       NVL(sn.q0,0) q0, NVL(sn.v0,0) v0, NVL(sn.q1,0) q1, NVL(sn.v1,0) v1, NVL(t9.q900,0) q900,
       NVL(fl.qbuy,0) qbuy, NVL(fl.vbuy,0) vbuy, NVL(fl.qcons,0) qcons, NVL(fl.vcons,0) vcons, NVL(fl.qven,0) qven, NVL(fl.vven,0) vven,
       fl.last_exit, fl.last_exit0, fl.last_buy,
       NVL(ev.vaval90,0) vaval90, NVL(ev.vevit90,0) vevit90, NVL(ev.vaval180,0) vaval180, NVL(ev.vevit180,0) vevit180
FROM (SELECT itestq_id, masc FROM sn UNION SELECT itestq_id, masc FROM fl WHERE qbuy <> 0) k
JOIN g ON g.itestq_id = k.itestq_id
JOIN focco3i.titens_empr ie2 ON ie2.id = g.itempr_id JOIN focco3i.titens it ON it.id = ie2.item_id
LEFT JOIN sn ON sn.itestq_id = k.itestq_id AND sn.masc = k.masc
LEFT JOIN fl ON fl.itestq_id = k.itestq_id AND fl.masc = k.masc
LEFT JOIN ev ON ev.itestq_id = k.itestq_id AND ev.masc = k.masc
LEFT JOIN t9 ON t9.itestq_id = k.itestq_id AND t9.masc = k.masc
WHERE NVL(sn.q0,0) <> 0 OR NVL(sn.q1,0) <> 0 OR NVL(fl.qbuy,0) <> 0
""".replace("__CAT__", _est_cat_sql("g.cod_grp_ite"))

EST_COLS_ITENS = ["cat", "grp", "grp_desc", "cod_item", "dsc", "itestq_id", "masc", "mascara", "q0", "v0", "q1", "v1", "q900",
                  "qbuy", "vbuy", "qcons", "vcons", "qven", "vven", "last_exit", "last_exit0", "last_buy",
                  "vaval90", "vevit90", "vaval180", "vevit180"]

def _est_buscar_ultimo_lancamento(empresa_id):
    with db_cursor() as (_conn, cursor):
        cursor.execute("SELECT MAX(dt) FROM FOCCO3I.TCUSTO_ESTQ WHERE empr_id = :emp", {"emp": empresa_id})
        return _est_d(cursor.fetchone()[0])

def _est_buscar_itens_brutos(empresa_id, d0, d1):
    with db_cursor(call_timeout_ms=ESTOQUE_ANALISE_CALL_TIMEOUT_MS) as (_conn, cursor):
        cursor.arraysize = 1000
        cursor.execute(EST_SQL_ITENS, {"emp": empresa_id, "d0": d0, "d1": d1})
        itens = []
        for r in cursor.fetchall():
            it = dict(zip(EST_COLS_ITENS, r))
            for k in ("q0", "v0", "q1", "v1", "q900", "qbuy", "vbuy", "qcons", "vcons", "qven", "vven",
                      "vaval90", "vevit90", "vaval180", "vevit180"):
                it[k] = _est_f(it[k])
            for k in ("last_exit", "last_exit0", "last_buy"):
                it[k] = _est_d(it[k])
            it["itestq_id"] = int(it["itestq_id"]); it["masc"] = int(it["masc"] or 0)
            it["dsc"] = (it["dsc"] or "").replace("\n", " ").strip()
            itens.append(it)
        return itens

def _est_buscar_item_movimentos(empresa_id, itestq_id, masc, d1):
    # Razao dos ultimos 36 meses + saldo anterior + saldo por deposito de UM item.
    ini = _est_mes_inicio(d1, -35)
    sql_mov = """
        SELECT c.dt, mv.sigla, c.ent_sai, c.qtde, c.valor_movto, c.saldo_qtde, c.saldo_vlr
        FROM FOCCO3I.TCUSTO_ESTQ c JOIN FOCCO3I.TTP_MOV_ESTQ mv ON mv.id = c.tmves_id
        WHERE c.empr_id = :emp AND c.itestq_id = :it AND NVL(c.tmasc_item_id,0) = :masc AND c.dt >= :ini AND c.dt < :d1 + 1
        ORDER BY c.dt, c.lcto, c.id"""
    sql_ant = """
        SELECT * FROM (SELECT c.saldo_qtde, c.saldo_vlr FROM FOCCO3I.TCUSTO_ESTQ c
        WHERE c.empr_id = :emp AND c.itestq_id = :it AND NVL(c.tmasc_item_id,0) = :masc AND c.dt < :ini
        ORDER BY c.dt DESC, c.lcto DESC, c.id DESC) WHERE ROWNUM = 1"""
    sql_dep = """
        SELECT cod_almox, descricao, SUM(sld_atual) FROM (
          SELECT ax.cod_almox, ax.descricao, e.sld_atual,
                 ROW_NUMBER() OVER (PARTITION BY e.almox_id, NVL(e.ite_lote_id,0) ORDER BY e.ano_mes DESC, e.id DESC) rn
          FROM FOCCO3I.TESTQ e JOIN FOCCO3I.TALMOXARIFADOS ax ON ax.id = e.almox_id
          WHERE e.empr_id = :emp AND e.itestq_id = :it AND NVL(e.tmasc_item_id,0) = :masc AND e.ano_mes <= TRUNC(:d1,'MM'))
        WHERE rn = 1 GROUP BY cod_almox, descricao HAVING SUM(sld_atual) <> 0 ORDER BY 1"""
    b = {"emp": empresa_id, "it": itestq_id, "masc": masc}
    with db_cursor(call_timeout_ms=ESTOQUE_ANALISE_CALL_TIMEOUT_MS) as (_conn, cursor):
        cursor.execute(sql_mov, {**b, "ini": ini, "d1": d1})
        mov = [{"dt": _est_iso(_est_d(r[0])), "sigla": r[1], "es": r[2], "qtde": _est_f(r[3]), "v": _est_f(r[4]),
                "sq": _est_f(r[5]), "sv": _est_f(r[6])} for r in cursor.fetchall()]
        cursor.execute(sql_ant, {**b, "ini": ini})
        ant = cursor.fetchone()
        cursor.execute(sql_dep, {**b, "d1": d1})
        deps = [{"cod": str(r[0]), "desc": r[1] or "", "q": _est_f(r[2])} for r in cursor.fetchall()]
    return mov, ((_est_f(ant[0]), _est_f(ant[1])) if ant else (0.0, 0.0)), deps

# Cache em memoria do resultado pesado, chaveado por (empresa_id, d0, d1). Cobertura/limite ficam fora
# da chave: sao aplicados depois, em Python (_est_enriquecer).
_est_cache_lock = threading.Lock()   # protege so os dicionarios abaixo (acesso curto)
_est_cache: dict = {}   # (empresa_id, d0, d1) -> {"ts": epoch, "itens": [...], "ger": iso}
_est_chave_locks: dict = {}   # chave -> Lock: uma consulta pesada por chave, sem travar outras empresas/periodos
EST_CACHE_MAX_CHAVES = 6

def _est_itens_cache(empresa_id, d0, d1, forcar=False):
    chave = (empresa_id, d0, d1)
    with _est_cache_lock:
        lock = _est_chave_locks.setdefault(chave, threading.Lock())
    with lock:  # evita varias consultas identicas em paralelo; chaves diferentes seguem em paralelo
        with _est_cache_lock:
            c = _est_cache.get(chave)
        if c and not forcar and time.time() - c["ts"] < ESTOQUE_ANALISE_CACHE_TTL_S:
            return c
        inicio = time.monotonic()
        itens = _est_buscar_itens_brutos(empresa_id, d0, d1)
        log_evento(f"Analise de estoque: {len(itens)} itens ({time.monotonic() - inicio:.1f}s) emp={empresa_id} {d0}..{d1}")
        c = {"ts": time.time(), "itens": itens, "ger": datetime.now().isoformat(timespec="seconds")}
        with _est_cache_lock:
            _est_cache[chave] = c
            # limite de chaves: descarta as mais antigas (e os locks delas)
            while len(_est_cache) > EST_CACHE_MAX_CHAVES:
                velha = min(_est_cache, key=lambda k: _est_cache[k]["ts"])
                _est_cache.pop(velha, None)
                _est_chave_locks.pop(velha, None)
        return c

def _est_faixa(dias):
    if dias is None: return "E_nunca"
    if dias <= 90: return "A_0-90"
    if dias <= 180: return "B_91-180"
    if dias <= 365: return "C_181-365"
    return "D_+365"

def _est_enriquecer(itens, d0, d1, cobertura, limite):
    meses = max((d1 - d0).days / 30.4375, 0.1)
    out = []
    for it in itens:
        q0, v0, q1, v1 = it["q0"], it["v0"], it["q1"], it["v1"]
        saida_q = it["qcons"] + it["qven"]
        saida_v = it["vcons"] + it["vven"]
        saida_m = saida_q / meses
        custo1 = v1 / q1 if q1 else None
        dias = (d1 - it["last_exit"]).days if it["last_exit"] else None
        dias0 = (d0 - it["last_exit0"]).days if it["last_exit0"] else None
        parado = q1 > 0 and (dias is None or dias > limite)
        parado0 = q0 > 0 and (dias0 is None or dias0 > limite)
        exc_q = max(0.0, q1 - saida_m * cobertura) if q1 > 0 else 0.0
        exc_v = exc_q * custo1 if (custo1 is not None and exc_q > 0) else 0.0
        if q0:
            ef_q = (q1 - q0) * (v0 / q0)
        elif q1:
            ef_q = (q1 - q0) * (v1 / q1)
        else:
            ef_q = 0.0
        var = v1 - v0
        e = dict(it)
        e.update(
            saida_q=saida_q, saida_v=saida_v, saida_m=saida_m,
            cobertura=(q1 / saida_m if saida_m > 0 else (999.0 if q1 > 0 else 0.0)),
            dias=dias, parado=parado, parado_v=v1 if parado else 0.0, parado0_v=v0 if parado0 else 0.0,
            exc_v=exc_v, exc_giro=0.0 if parado else exc_v,
            ef_q=ef_q, ef_p=var - ef_q, var=var,
            dep900_v=(q1 and it["q900"] and it["q900"] * (v1 / q1)) or 0.0,
            faixa1=_est_faixa(dias) if q1 > 0 else None, faixa0=_est_faixa(dias0) if q0 > 0 else None,
        )
        out.append(e)
    return out

def _est_somar(itens):
    s: dict[str, Any] = {"n": 0, "est0": 0.0, "est1": 0.0, "ef_q": 0.0, "ef_p": 0.0, "compras": 0.0, "saida": 0.0, "parado": 0.0, "parado0": 0.0,
             "excesso": 0.0, "evit90": 0.0, "evit180": 0.0, "aval90": 0.0, "dep900": 0.0}
    idade: dict[str, dict[Any, float]] = {"ini": {f: 0.0 for f in EST_FAIXAS}, "fim": {f: 0.0 for f in EST_FAIXAS}}
    for e in itens:
        s["n"] += 1 if e["q1"] > 0 else 0
        s["est0"] += e["v0"]; s["est1"] += e["v1"]; s["ef_q"] += e["ef_q"]; s["ef_p"] += e["ef_p"]
        s["compras"] += e["vbuy"]; s["saida"] += e["saida_v"]; s["parado"] += e["parado_v"]; s["parado0"] += e["parado0_v"]
        s["excesso"] += e["exc_giro"]; s["evit90"] += e["vevit90"]; s["evit180"] += e["vevit180"]; s["aval90"] += e["vaval90"]
        s["dep900"] += e["dep900_v"]
        if e["faixa1"]: idade["fim"][e["faixa1"]] += e["v1"]
        if e["faixa0"]: idade["ini"][e["faixa0"]] += e["v0"]
    s["var"] = s["est1"] - s["est0"]
    r: dict[str, Any] = {k: (round(v, 2) if isinstance(v, float) else v) for k, v in s.items()}
    r["idade"] = {a: {f: round(v, 2) for f, v in d.items()} for a, d in idade.items()}
    return r

EST_COLS_RESUMO = (["CAT", "NOME", "N_ITENS", "EST_INI", "EST_ATUAL", "EF_QTDE", "EF_PRECO", "COMPRAS", "SAIDAS", "PARADO",
                    "PARADO_INI", "EXCESSO", "EVIT_90", "EVIT_180", "AVAL_90", "DEP_900"]
                   + [f"IDADE_INI_{f[0]}" for f in EST_FAIXAS] + [f"IDADE_FIM_{f[0]}" for f in EST_FAIXAS])

def _est_linhas_resumo(itens):
    # Uma linha por classe, sempre as 7 na ordem de EST_CATEGORIAS.
    por_cat = {c: [] for c in EST_COD_CATS}
    for e in itens:
        por_cat[e["cat"]].append(e)
    rows = []
    for c, nome in EST_CATEGORIAS:
        s = _est_somar(por_cat[c])
        rows.append([c, nome, s["n"], s["est0"], s["est1"], s["ef_q"], s["ef_p"], s["compras"], s["saida"], s["parado"],
                     s["parado0"], s["excesso"], s["evit90"], s["evit180"], s["aval90"], s["dep900"]]
                    + [s["idade"]["ini"][f] for f in EST_FAIXAS] + [s["idade"]["fim"][f] for f in EST_FAIXAS])
    return {"columns": EST_COLS_RESUMO, "rows": rows, "count": len(rows)}

EST_COLS_GRUPOS = ["GRUPO", "DESCRICAO", "N_ITENS", "EST_INI", "EST_ATUAL", "PARADO", "EXCESSO", "COMPRAS", "EVIT_90"]

def _est_linhas_grupos(itens, cat):
    gr = {}
    for e in itens:
        if e["cat"] == cat:
            gr.setdefault((e["grp"], e["grp_desc"] or ""), []).append(e)
    rows = []
    for (g, d), v in sorted(gr.items(), key=lambda kv: (kv[0][0] or "", kv[0][1])):
        s = _est_somar(v)
        rows.append([g, d, s["n"], s["est0"], s["est1"], s["parado"], s["excesso"], s["compras"], s["evit90"]])
    return {"columns": EST_COLS_GRUPOS, "rows": rows, "count": len(rows)}

EST_COLS_ITENS_API = ["ID", "MASC_ID", "COD_ITEM", "DESCRICAO", "MASCARA", "CAT", "GRUPO", "QTDE_INI", "EST_INI", "QTDE_ATUAL",
                      "EST_ATUAL", "SAIDA_MES", "COBERTURA_MESES", "DIAS_SEM_SAIDA", "PARADO", "EXCESSO", "COMPRAS", "EVIT_90",
                      "DEP_900", "ULT_SAIDA", "ULT_COMPRA", "FAIXA", "SAIDAS", "EF_QTDE", "EF_PRECO"]

def _est_item_linha(e):
    return [e["itestq_id"], e["masc"], e["cod_item"], e["dsc"], e["mascara"] or "", e["cat"], e["grp"],
            round(e["q0"], 3), round(e["v0"], 2), round(e["q1"], 3), round(e["v1"], 2),
            round(e["saida_m"], 3), round(e["cobertura"], 1), e["dias"], round(e["parado_v"], 2),
            round(e["exc_giro"], 2), round(e["vbuy"], 2), round(e["vevit90"], 2), round(e["dep900_v"], 2),
            _est_iso(e["last_exit"]), _est_iso(e["last_buy"]), e["faixa1"], round(e["saida_v"], 2),
            round(e["ef_q"], 2), round(e["ef_p"], 2)]

def _est_selecionar_itens(itens, cats, grp, faixa, ref, ordem):
    sel = [e for e in itens if (not cats or e["cat"] in cats) and (not grp or e["grp"] == grp)
           and (e["q1"] != 0 or e["q0"] != 0 or e["vbuy"] != 0)]
    if faixa:
        campo = "faixa0" if ref == "ini" else "faixa1"
        sel = [e for e in sel if e[campo] == faixa]
    chave = EST_CHAVES_ORDEM.get(ordem, "v1")
    sel.sort(key=lambda e: e[chave], reverse=True)
    return sel

def _est_serie_item(mov, q_ant, d1):
    # 36 meses (ate o mes de d1): quantidades por tipo de movimento e saldo de fim de mes (carrega o anterior).
    meses = {}
    m = _est_mes_inicio(d1, -35)
    while m <= d1:
        k = m.strftime("%Y-%m")
        meses[k] = {"mes": k, "compras": 0.0, "consumo": 0.0, "vendas": 0.0, "outras_e": 0.0, "outras_s": 0.0, "saldo": None}
        m = _est_mes_inicio(m, 1)
    for x in mov:
        r = meses.get(x["dt"][:7])
        if r is None: continue
        if x["sigla"] == "NFE": r["compras"] += x["qtde"]
        elif x["sigla"] in EST_SIGLAS_CONSUMO: r["consumo"] += x["qtde"]
        elif x["sigla"] == "NFS": r["vendas"] += x["qtde"]
        elif x["es"] == "E": r["outras_e"] += x["qtde"]
        else: r["outras_s"] += x["qtde"]
        r["saldo"] = x["sq"]
    ultimo = q_ant
    rows = []
    for k in sorted(meses):
        r = meses[k]
        if r["saldo"] is None: r["saldo"] = ultimo
        ultimo = r["saldo"]
        rows.append([k, round(r["compras"], 3), round(r["consumo"], 3), round(r["vendas"], 3),
                     round(r["outras_e"], 3), round(r["outras_s"], 3), round(r["saldo"], 3)])
    return {"columns": ["MES", "COMPRAS", "CONSUMO", "VENDAS", "OUTRAS_E", "OUTRAS_S", "SALDO"], "rows": rows, "count": len(rows)}

def _est_pivot_compras(meses_lista, dados, mes_corrente):
    # dados: [(mes 'YYYY-MM', classe, valor)] -> uma linha por mes, uma coluna por classe (0 onde nao houve compra).
    d = {(a, b): v for a, b, v in dados}
    rows = [[k] + [round(d.get((k, c), 0.0), 2) for c in EST_COD_CATS] + [1 if k == mes_corrente else 0] for k in meses_lista]
    return {"columns": ["MES"] + EST_COD_CATS + ["PARCIAL"], "rows": rows, "count": len(rows)}

def _est_contexto(empresa_id, dt_ini, dt_fim, cobertura, limite, atualizar=False):
    if not (math.isfinite(cobertura) and cobertura > 0) or limite <= 0:
        raise HTTPException(status_code=400, detail="Cobertura e limite devem ser maiores que zero.")
    ult = _est_buscar_ultimo_lancamento(empresa_id)
    d1 = _est_parse_data(dt_fim, ult)
    if d1 is None:
        raise HTTPException(status_code=404, detail="Empresa sem lancamentos no razao de estoque.")
    d0 = _est_parse_data(dt_ini, d1 - timedelta(days=365))
    if d0 >= d1:
        raise HTTPException(status_code=400, detail="A data inicial deve ser anterior a data final.")
    c = _est_itens_cache(empresa_id, d0, d1, atualizar)
    return d0, d1, c, _est_enriquecer(c["itens"], d0, d1, cobertura, limite)

def _est_cats_param(cat):
    # 'MP,MD' -> ['MP','MD']; vazio -> [] (todas). Classe desconhecida -> 400.
    cats = [x.strip().upper() for x in (cat or "").split(",") if x.strip()]
    invalidas = [x for x in cats if x not in EST_COD_CATS]
    if invalidas:
        raise HTTPException(status_code=400, detail=f"Classe invalida: {','.join(invalidas)}")
    return cats

@app.get("/api/estoque-analise/config")
@rota_api
def estoque_analise_config(empresa_id: int = 1):
    ult = _est_buscar_ultimo_lancamento(empresa_id)
    return {"dt_ini": _est_iso(ult - timedelta(days=365)) if ult else None, "dt_fim": _est_iso(ult),
            "cobertura": 3, "limite": 180}

@app.get("/api/estoque-analise/resumo")
@rota_api
def estoque_analise_resumo(empresa_id: int = 1, dt_ini: str = "", dt_fim: str = "", cobertura: float = 3, limite: int = 180, atualizar: int = 0):
    d0, d1, c, itens = _est_contexto(empresa_id, dt_ini, dt_fim, cobertura, limite, bool(atualizar))
    r = _est_linhas_resumo(itens)
    r.update(dt_ini=_est_iso(d0), dt_fim=_est_iso(d1), cobertura=cobertura, limite=limite, gerado_em=c["ger"], n_itens=len(itens))
    return r

@app.get("/api/estoque-analise/grupos")
@rota_api
def estoque_analise_grupos(cat: str, empresa_id: int = 1, dt_ini: str = "", dt_fim: str = "", cobertura: float = 3, limite: int = 180):
    cats = _est_cats_param(cat)
    if len(cats) != 1:
        raise HTTPException(status_code=400, detail="Informe uma classe em cat.")
    _d0, _d1, _c, itens = _est_contexto(empresa_id, dt_ini, dt_fim, cobertura, limite)
    return _est_linhas_grupos(itens, cats[0])

@app.get("/api/estoque-analise/itens")
@rota_api
def estoque_analise_itens(empresa_id: int = 1, cat: str = "", grp: str = "", faixa: str = "", ref: str = "fim", dt_ini: str = "",
                          dt_fim: str = "", cobertura: float = 3, limite: int = 180, ordem: str = "v1",
                          max_linhas: int = Query(300, alias="max")):
    cats = _est_cats_param(cat)
    _d0, _d1, _c, itens = _est_contexto(empresa_id, dt_ini, dt_fim, cobertura, limite)
    sel = _est_selecionar_itens(itens, cats, grp, faixa, ref, ordem)
    rows = [_est_item_linha(e) for e in sel[:max(1, min(max_linhas, 5000))]]
    return {"columns": EST_COLS_ITENS_API, "rows": rows, "count": len(rows), "total": len(sel)}

@app.get("/api/estoque-analise/item")
@rota_api
def estoque_analise_item(itestq_id: int, empresa_id: int = 1, masc: int = 0, dt_ini: str = "", dt_fim: str = "", cobertura: float = 3, limite: int = 180):
    _d0, d1, _c, itens = _est_contexto(empresa_id, dt_ini, dt_fim, cobertura, limite)
    base = next((e for e in itens if e["itestq_id"] == itestq_id and e["masc"] == masc), None)
    mov, (q_ant, _v_ant), deps = _est_buscar_item_movimentos(empresa_id, itestq_id, masc, d1)
    lanc = [[x["dt"], x["sigla"], x["es"], round(x["qtde"], 3), round(x["v"], 2), round(x["sq"], 3), round(x["sv"], 2)]
            for x in list(reversed(mov))[:150]]
    return {
        "item": {"columns": EST_COLS_ITENS_API, "rows": [_est_item_linha(base)] if base else [], "count": 1 if base else 0},
        "serie": _est_serie_item(mov, q_ant, d1),
        "depositos": {"columns": ["COD_ALMOX", "DESCRICAO", "QTDE"], "rows": [[x["cod"], x["desc"], round(x["q"], 3)] for x in deps], "count": len(deps)},
        "lancamentos": {"columns": ["DT", "SIGLA", "ES", "QTDE", "VALOR", "SALDO_QTDE", "SALDO_VLR"], "rows": lanc, "count": len(lanc)},
    }

# Compras: VLR_TOTAL do item da NF de entrada, pelos lancamentos NFE do razao.
@app.get("/api/estoque-analise/compras-mensal")
@rota_api
def estoque_analise_compras_mensal(empresa_id: int = 1, meses: int = 12):
    n = max(1, min(meses, 36))
    expr = _est_cat_sql("NVL(g.cod_grp_ite,'-')")
    with db_cursor(call_timeout_ms=ESTOQUE_ANALISE_CALL_TIMEOUT_MS) as (_conn, cursor):
        cursor.execute(f"""
            SELECT TO_CHAR(TRUNC(c.dt,'MM'),'YYYY-MM') mes, {expr} cat, SUM(i.vlr_total) v
              FROM FOCCO3I.TCUSTO_ESTQ c
              JOIN FOCCO3I.TTP_MOV_ESTQ t ON t.id = c.tmves_id
              JOIN FOCCO3I.TMOV_ESTQ m ON m.id = c.mov_estq_id
              JOIN FOCCO3I.TITENS_NFE i ON i.id = m.itnfe_id
              JOIN FOCCO3I.TITENS_ESTOQUE ie ON ie.id = c.itestq_id
              LEFT JOIN FOCCO3I.TGRP_CLAS_ITE g ON g.id = ie.grp_clas_id
             WHERE c.empr_id = :emp AND t.sigla = 'NFE'
               AND c.dt >= ADD_MONTHS(TRUNC(SYSDATE,'MM'), -(:n - 1)) AND c.dt < TRUNC(SYSDATE) + 1
             GROUP BY TO_CHAR(TRUNC(c.dt,'MM'),'YYYY-MM'), {expr}
             ORDER BY 1, 2
        """, {"emp": empresa_id, "n": n})
        dados = [(r[0], r[1], _est_f(r[2])) for r in cursor.fetchall()]
    hoje = datetime.now().date()
    lista, m = [], _est_mes_inicio(hoje, -(n - 1))
    while m <= hoje:
        lista.append(m.strftime("%Y-%m")); m = _est_mes_inicio(m, 1)
    return _est_pivot_compras(lista, dados, hoje.strftime("%Y-%m"))

@app.get("/api/estoque-analise/compras-mes")
@rota_api
def estoque_analise_compras_mes(mes: str, empresa_id: int = 1):
    m0, m1 = _est_parse_mes(mes)
    with db_cursor(call_timeout_ms=ESTOQUE_ANALISE_CALL_TIMEOUT_MS) as (_conn, cursor):
        cursor.execute("""
            SELECT NVL(g.cod_grp_ite,'-') grp, g.descricao grp_desc, it.cod_item, SUBSTR(it.desc_tecnica,1,80) dsc,
                   SUM(c.qtde) qtde, SUM(i.vlr_total) v, COUNT(*) lanc
              FROM FOCCO3I.TCUSTO_ESTQ c
              JOIN FOCCO3I.TTP_MOV_ESTQ t ON t.id = c.tmves_id
              JOIN FOCCO3I.TMOV_ESTQ m ON m.id = c.mov_estq_id
              JOIN FOCCO3I.TITENS_NFE i ON i.id = m.itnfe_id
              JOIN FOCCO3I.TITENS_ESTOQUE ie ON ie.id = c.itestq_id
              JOIN FOCCO3I.TITENS_EMPR ie2 ON ie2.id = ie.itempr_id
              JOIN FOCCO3I.TITENS it ON it.id = ie2.item_id
              LEFT JOIN FOCCO3I.TGRP_CLAS_ITE g ON g.id = ie.grp_clas_id
             WHERE c.empr_id = :emp AND t.sigla = 'NFE' AND c.dt >= :m0 AND c.dt < :m1
             GROUP BY NVL(g.cod_grp_ite,'-'), g.descricao, it.cod_item, SUBSTR(it.desc_tecnica,1,80)
        """, {"emp": empresa_id, "m0": m0, "m1": m1})
        rows = [[_est_cat_py(r[0]), r[0], r[1] or "", r[2], (r[3] or "").replace("\n", " "),
                 round(_est_f(r[4]), 3), round(_est_f(r[5]), 2), int(r[6])] for r in cursor.fetchall()]
    return {"columns": ["CLASSE", "GRUPO", "GRUPO_DESC", "COD_ITEM", "DESCRICAO", "QTDE", "VALOR", "LANCAMENTOS"],
            "rows": rows, "count": len(rows)}

@app.get("/api/estoque-analise/faturado-mes")
@rota_api
def estoque_analise_faturado_mes(mes: str, empresa_id: int = 1):
    # Aberta (sem senha) por decisao do usuario: so esta secao; /api/fiscal/* continua protegido.
    m0, m1 = _est_parse_mes(mes)
    with db_cursor() as (_conn, cursor):
        cursor.execute(f"""
            SELECT cli.COD_CLI, cli.DESCRICAO CLIENTE, ts.NUM_NF, ts.DT_EMIS, SUM({FATURAMENTO_TOTAL_SQL}) VALOR
              FROM FOCCO3I.TNFS_SAIDA ts
              JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
              {FATURAMENTO_JOIN_TIPO_NF}
              JOIN FOCCO3I.TCLIENTES cli ON cli.ID = ts.CLI_ID
             WHERE {FATURAMENTO_FILTRO_RECEITA}
               AND ts.EMPR_ID = :emp AND ts.DT_EMIS >= :m0 AND ts.DT_EMIS < :m1
             GROUP BY cli.COD_CLI, cli.DESCRICAO, ts.NUM_NF, ts.DT_EMIS
             ORDER BY ts.DT_EMIS, ts.NUM_NF
        """, {"emp": empresa_id, "m0": m0, "m1": m1})
        rows = [[str(r[0]), r[1] or "", r[2], _est_iso(_est_d(r[3])), round(_est_f(r[4]), 2)] for r in cursor.fetchall()]
    return {"columns": ["COD_CLI", "CLIENTE", "NUM_NF", "DT_EMIS", "VALOR"], "rows": rows, "count": len(rows)}
@app.get("/api/estoque-analise/faturado-mensal")
@rota_api
def estoque_analise_faturado_mensal(empresa_id: int = 1, meses: int = 12):
    # Faturado (VLR_CONTABIL, mesmo criterio do dashboard de Faturamento) por mes; mesma janela de compras-mensal.
    n = max(1, min(meses, 36))
    with db_cursor() as (_conn, cursor):
        cursor.execute(f"""
            SELECT TO_CHAR(ts.DT_EMIS, 'YYYY-MM') MES, SUM({FATURAMENTO_TOTAL_SQL}) VALOR
              FROM FOCCO3I.TNFS_SAIDA ts
              JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
              {FATURAMENTO_JOIN_TIPO_NF}
             WHERE {FATURAMENTO_FILTRO_RECEITA}
               AND ts.EMPR_ID = :emp
               AND ts.DT_EMIS >= ADD_MONTHS(TRUNC(SYSDATE,'MM'), -(:n - 1)) AND ts.DT_EMIS < TRUNC(SYSDATE) + 1
             GROUP BY TO_CHAR(ts.DT_EMIS, 'YYYY-MM')
             ORDER BY 1
        """, {"emp": empresa_id, "n": n})
        dados = {r[0]: _est_f(r[1]) for r in cursor.fetchall()}
    hoje = datetime.now().date()
    rows, m = [], _est_mes_inicio(hoje, -(n - 1))
    while m <= hoje:
        k = m.strftime("%Y-%m")
        rows.append([k, round(dados.get(k, 0.0), 2)]); m = _est_mes_inicio(m, 1)
    return {"columns": ["MES", "VALOR"], "rows": rows, "count": len(rows)}

#endregion

#region Rotas: Pedidos de Venda
@app.get("/api/pedidos-venda/listar")
@rota_api
def pedidos_venda_listar(empresa_id: int = 1):
    # TIPO = 'PDV' exclui orcamento ('ORC') e simulacao ('SIM'), que tambem
    # moram nessa tabela com o mesmo NUM_PEDIDO.
    # SIT_PDV na tabela so guarda 'LIB'/'BLQ'. Como aqui so entram pedidos com
    # saldo pendente, o status "Atendido" que a tela sabe filtrar nunca deve
    # aparecer nesse conjunto - mantido o SIT_PDV cru, sem decode.
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            SELECT pv.ID, pv.NUM_PEDIDO, pv.DT_EMIS,
                   cli.DESCRICAO CLIENTE, pv.OBS, cli.OBS OBS_CLI,
                   pv.SIT_PDV, pv.POS_PDV, pv.SIT_PDV_COM, pv.SIT_PDV_FIN, pv.QTDE_SLDO,
                   dv.DESCRICAO DIVISAO_VENDA, cid.CIDADE, ufs.UF,
                   pv.VLR_BRUTO, pv.VLR_LIQ, pv.VLR_LIQ_IPI, pv.VLR_IPI,
                   pv.VLR_DESC_PDV, pv.VLR_ACRES_PDV,
                   it.NUM_ITEM, i.COD_ITEM, i.DESC_TECNICA, um.COD_UNID_MED,
                   it.TMASC_ITEM_ID, tm.MASCARA,
                   it.QTDE, it.DT_ENTREGA, it.PRECO_UNIT,
                   it.VLR_BRUTO, it.VLR_IPI, it.VLR_LIQ_IPI
              FROM FOCCO3I.TPEDIDOS_VENDA pv
              LEFT JOIN FOCCO3I.TCLIENTES cli ON cli.ID = pv.CLI_ID
              LEFT JOIN FOCCO3I.TDIVISOES_VENDAS dv ON dv.ID = pv.DIVD_ID
              LEFT JOIN FOCCO3I.TESTABELECIMENTOS est ON est.ID = pv.EST_ID_FAT
              LEFT JOIN FOCCO3I.TCIDADES cid ON cid.ID = est.CID_ID
              LEFT JOIN FOCCO3I.TUFS ufs ON ufs.ID = cid.UF_ID
              JOIN FOCCO3I.TITENS_PDV it ON it.PDV_ID = pv.ID
              JOIN FOCCO3I.TITENS_COMERCIAL icm ON icm.ID = it.ITCM_ID
              JOIN FOCCO3I.TITENS_EMPR iempr ON iempr.ID = icm.ITEMPR_ID
              JOIN FOCCO3I.TITENS i ON i.ID = iempr.ITEM_ID
              LEFT JOIN FOCCO3I.TUNID_MED um ON um.ID = it.UNID_MED_ID
              LEFT JOIN FOCCO3I.TMASC_ITEM tm ON tm.ID = it.TMASC_ITEM_ID
             WHERE pv.EMPR_ID = :empresa_id
               AND pv.TIPO = 'PDV'
               AND pv.DT_CANC IS NULL
               AND pv.DT_EXCL IS NULL
               AND pv.QTDE_SLDO > 0
             ORDER BY pv.ID, it.NUM_ITEM
        """, {"empresa_id": empresa_id})
        rows = cursor.fetchall()

        pedidos = {}
        ordem = []
        for row in rows:
            (pv_id, num_pedido, dt_emis, cliente, obs, obs_cli, sit_pdv, pos_pdv, sit_pdv_com, sit_pdv_fin,
             _qtde_sldo, divisao_venda, cidade, uf, vlr_bruto, vlr_liq, vlr_liq_ipi, vlr_ipi,
             vlr_desc_pdv, vlr_acres_pdv,
             num_item, cod_item, desc_tecnica, cod_unid_med, tmasc_item_id, mascara,
             it_qtde, it_dt_entrega, it_preco_unit, it_vlr_bruto, it_vlr_ipi, it_vlr_liq_ipi) = row
            ped = pedidos.get(pv_id)
            if ped is None:
                ped = {
                    "id": str(pv_id),
                    "numPedido": num_pedido,
                    "dtEmissao": _fmt_data_br(dt_emis),
                    "cliente": cliente or "",
                    "obs": obs or "",
                    "obsCli": obs_cli or "",
                    "sitPdv": sit_pdv,
                    "posPdv": pos_pdv,
                    "endUfCid": (cidade + "/" + uf) if cidade else "",
                    "divisaoVenda": divisao_venda or "",
                    "cfSituacao": "Analise:" + (sit_pdv_com or "-") + " Liberacao:" + (sit_pdv_fin or "-"),
                    "cfPosicao": pos_pdv,
                    "cfVlrBrt": float(vlr_bruto or 0),
                    "cfVlrLiq": float(vlr_liq or 0),
                    "cfVlrLiqIpi": float(vlr_liq_ipi or 0),
                    "cfVlrIpi": float(vlr_ipi or 0),
                    "csVlrDescPdv": float(vlr_desc_pdv or 0),
                    "csVlrAcresPdv": float(vlr_acres_pdv or 0),
                    "itens": [],
                }
                pedidos[pv_id] = ped
                ordem.append(ped)
            mascara_id = str(tmasc_item_id) if tmasc_item_id else ""
            ped["itens"].append({
                "numItem": num_item,
                "codigo": cod_item,
                "descricao": desc_tecnica,
                "mascaraId": mascara_id,
                "mascaraDesc": mascara or "",
                "qtde": float(it_qtde or 0),
                "dtEntrega": _fmt_data_br(it_dt_entrega),
                "precoUnit": float(it_preco_unit or 0),
                "vlrBrt": float(it_vlr_bruto or 0),
                "unidade": cod_unid_med or "",
                "vlrIpi": float(it_vlr_ipi or 0),
                "vlrLiqIpi": float(it_vlr_liq_ipi or 0),
            })
        for ped in ordem:
            ped["totalItens"] = len(ped["itens"])
        return {"pedidos": ordem, "count": len(ordem)}
#endregion

#region Rotas: Pedidos de Compra
def _carregar_terceiros_pedidos_compra(cursor, empresa_id):
    # Vinculo pedido de compra (industrializacao) -> ordem de terceiro -> OF.
    # Cadeia: TPEDC_ITEM.TORDENS_TERC_ID -> TORDENS_TERC.ID; TORDENS_TERC.ORDEM_ID -> TORDENS.ID.
    # Devolve ({TPEDC_ITEM.ID: {...}}, ok). ok=False quando o usuario do app nao tem
    # SELECT em TORDENS_TERC (ver schema.sql): a lista de pedidos sai
    # sem o vinculo em vez de derrubar a janela. Consulta separada (e nao JOIN na principal)
    # justamente para que a falta do grant nao quebre o carregamento dos pedidos.
    try:
        cursor.execute("""
            SELECT ip.ID, t.NUM_ORDEM, o.NUM_ORDEM, o.TIPO_ORDEM, o.FINAL, i.COD_ITEM
              FROM FOCCO3I.TPED_COMPRA pc
              JOIN FOCCO3I.TPEDC_ITEM ip ON ip.TPEDC_ID = pc.ID
              JOIN FOCCO3I.TORDENS_TERC t ON t.ID = ip.TORDENS_TERC_ID
              JOIN FOCCO3I.TORDENS o ON o.ID = t.ORDEM_ID
              LEFT JOIN FOCCO3I.TITENS_PLANEJAMENTO pl ON pl.ID = o.ITPL_ID
              LEFT JOIN FOCCO3I.TITENS_EMPR ie ON ie.ID = pl.ITEMPR_ID
              LEFT JOIN FOCCO3I.TITENS i ON i.ID = ie.ITEM_ID
             WHERE pc.EMPR_ID = :empresa_id
               AND (ip.QTDE - NVL(ip.QTDE_ATENDIDA, 0) - NVL(ip.QTDE_CANC, 0)) > 0
        """, {"empresa_id": empresa_id})
        rows = cursor.fetchall()
    except oracledb.DatabaseError as exc:
        log_evento(
            "AVISO pedidos_compra_listar: vinculo com ordem de terceiro indisponivel "
            f"({exc}). Pedidos saem sem o vinculo; conferir o grant de TORDENS_TERC em "
            "schema.sql.",
            erro=True)
        return {}, False
    return {
        item_id: {
            "numOrdem": num_terc,
            "ofNum": of_num,
            "ofTipo": of_tipo or "",
            "ofCodItem": of_cod_item or "",
            "ofAberta": of_final == 0,
        }
        for item_id, num_terc, of_num, of_tipo, of_final, of_cod_item in rows
    }, True


@app.get("/api/pedidos-compra/listar")
@rota_api
def pedidos_compra_listar(empresa_id: int = 1):
    # TIPO ('OCL'/'OCS') não e filtrado - ao contrario de pedidos de venda
    # (que tem 'ORC'/'SIM' para excluir), aqui os dois tipos encontrados sao
    # ordens de compra de verdade (sem equivalente a orcamento nessa tabela).
    #
    # Fornecedor/endereco/cidade/UF vem direto de TFORNECEDORES (sem o desvio
    # por TESTABELECIMENTOS que pedidos de venda precisou - aqui e o proprio
    # cadastro do fornecedor que tem CID_ID).
    #
    # Mensagem do MRP por item de pedido ("Cancelar.", "Antecipar para ..."):
    # mesma fonte e mesmo plano fixo de /api/ordens-producao/listar
    # TODO: Implementar futuramente nas configurações a seleção de plano por empresa.
    plano_mrp_id = 10
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            SELECT pc.ID, pc.COD_PEDC, pc.DT_EMIS, pc.OBSERVACAO,
                   f.DESCRICAO, f.ENDERECO, f.BAIRRO, cid.CIDADE, ufs.UF,
                   pc.POSICAO, pc.TIPO,
                   pc.TOT_BRUTO, pc.TOT_LIQUIDO, pc.TOT_LIQUIDO_IPI,
                   ip.SEQ_IT, i.COD_ITEM, i.DESC_TECNICA, um.COD_UNID_MED,
                   ip.OBS, ip.QTDE, ip.QTDE_ATENDIDA, ip.QTDE_CANC,
                   ip.DT_ENTREGA, ip.PRECO_UNITARIO,
                   ip.TOT_BRUTO, ip.TOT_LIQUIDO, ip.TOT_LIQUIDO_IPI, ip.POSICAO,
                   (SELECT MAX(REPLACE(p.MENSAGEM, ' para', ''))
                      FROM FOCCO3I.TPERFIL_ITENS p
                     WHERE p.PLANO_ID = :plano_mrp_id
                       AND p.EMPR_ID = pc.EMPR_ID
                       AND p.REFERENCIA_ID = ip.ID
                       AND p.TIPO_ORD_DEM LIKE 'OC%') MENSAGEM_MRP,
                   ip.ID,
                   -- Conversao de unidade: ip.QTDE esta na unidade do pedido (ex.: KG) e
                   -- ip.QTDE_CORRIGIDA na unidade de estoque (ex.: UN). O front sinaliza quando diferem.
                   ip.QTDE_CORRIGIDA,
                   (SELECT MAX(um2.COD_UNID_MED)
                      FROM FOCCO3I.TITENS_ESTOQUE ies
                      JOIN FOCCO3I.TUNID_MED um2 ON um2.ID = ies.UNID_MED_ID
                     WHERE ies.ITEMPR_ID = iempr.ID) UNID_ESTQ
              FROM FOCCO3I.TPED_COMPRA pc
              JOIN FOCCO3I.TFORNECEDORES f ON f.ID = pc.TFOR_ID
              LEFT JOIN FOCCO3I.TCIDADES cid ON cid.ID = f.CID_ID
              LEFT JOIN FOCCO3I.TUFS ufs ON ufs.ID = cid.UF_ID
              JOIN FOCCO3I.TPEDC_ITEM ip ON ip.TPEDC_ID = pc.ID
              JOIN FOCCO3I.TITENS_SUPRIMENTOS isup ON isup.ID = ip.ITEM_ID
              JOIN FOCCO3I.TITENS_EMPR iempr ON iempr.ID = isup.ITEMPR_ID
              JOIN FOCCO3I.TITENS i ON i.ID = iempr.ITEM_ID
              LEFT JOIN FOCCO3I.TUNID_MED um ON um.ID = ip.UNID_MED_ID
             WHERE pc.EMPR_ID = :empresa_id
               AND (ip.QTDE - NVL(ip.QTDE_ATENDIDA, 0) - NVL(ip.QTDE_CANC, 0)) > 0
             ORDER BY pc.ID, ip.SEQ_IT
        """, {"empresa_id": empresa_id, "plano_mrp_id": plano_mrp_id})
        rows = cursor.fetchall()
        terceiros, terceiros_ok = _carregar_terceiros_pedidos_compra(cursor, empresa_id)

        pedidos = {}
        ordem = []
        for row in rows:
            (pc_id, cod_pedc, dt_emis, observacao, fornecedor, endereco, bairro, cidade, uf,
             posicao, tipo, vlr_bruto, vlr_liquido, vlr_liquido_ipi,
             seq_it, cod_item, desc_tecnica, cod_unid_med,
             it_obs, it_qtde, it_qtde_atend, it_qtde_canc,
             it_dt_entrega, it_preco_unit, it_vlr_bruto, it_vlr_liquido, it_vlr_liquido_ipi, it_posicao,
             it_mensagem_mrp, it_id, it_qtde_estq, it_unid_estq) = row
            ped = pedidos.get(pc_id)
            if ped is None:
                ped = {
                    "id": str(pc_id),
                    "numPedido": cod_pedc,
                    "dtEmissao": _fmt_data_br(dt_emis),
                    "cliente": fornecedor or "",
                    "endForn": endereco or "",
                    "bairroForn": bairro or "",
                    "ufForn": uf or "",
                    "cidadeForn": cidade or "",
                    "obs": observacao or "",
                    "sitPdv": posicao,
                    "posPdv": posicao,
                    "tipo": tipo or "",
                    "vlrBruto": float(vlr_bruto or 0),
                    "vlrLiquido": float(vlr_liquido or 0),
                    "vlrLiqIpi": float(vlr_liquido_ipi or 0),
                    "cfVlrBrt": float(vlr_bruto or 0),
                    "cfVlrLiq": float(vlr_liquido or 0),
                    "cfSituacao": posicao,
                    "cfPosicao": posicao,
                    "itens": [],
                }
                pedidos[pc_id] = ped
                ordem.append(ped)
            ped["itens"].append({
                "numItem": seq_it,
                "codigo": cod_item,
                "descricao": desc_tecnica,
                "obs": it_obs or "",
                "qtde": float(it_qtde or 0),
                "qtdeEstq": float(it_qtde_estq) if it_qtde_estq is not None else None,
                "unidadeEstq": it_unid_estq or "",
                "dtEntrega": _fmt_data_br(it_dt_entrega),
                "dtEntregaTs": _ts_ms(it_dt_entrega),
                "precoUnit": float(it_preco_unit or 0),
                "vlrBrt": float(it_vlr_bruto or 0),
                "unidade": cod_unid_med or "",
                "vlrLiq": float(it_vlr_liquido or 0),
                "vlrLiqIpi": float(it_vlr_liquido_ipi or 0),
                "qtdAtendida": float(it_qtde_atend or 0),
                "qtdCancelada": float(it_qtde_canc or 0),
                "posicao": it_posicao,
                "mensagemMrp": (it_mensagem_mrp or "").strip(),
                "ordemTerceiro": terceiros.get(it_id),
            })
        for ped in ordem:
            ped["totalItens"] = len(ped["itens"])
        return {"pedidos": ordem, "count": len(ordem), "vinculoTerceiro": terceiros_ok}
#endregion

#region Rotas: Suprimentos (Recebimento)
# Recebimento de material (Relatorios > Suprimentos > Recebimento). A lista de pedidos vem de
# /api/pedidos-compra/listar (reaproveitada pelo front); aqui so ficam as MARCACOES que o
# recebimento faz por item de pedido (chegou, parcial, divergente, recusado, avariado) e o envio
# do resumo por e-mail. Marcacoes em data/recebimento/<empresa_id>/marcacoes.json (escrita atomica);
# NAO gravam nada no ERP. Gravar exige a senha do usuario (header X-Senha-Recebimento).
#
# E-mail: o front abre o cliente de e-mail do usuario (mailto:) com o resumo pronto; o servidor so
# guarda quem sao os destinatarios (RECEB_EMAIL_PARA no .env, separado por ; ou ,) e quais marcacoes
# ja foram enviadas (POST /api/recebimento/marcar-enviado). Nao ha SMTP no servidor.
RECEB_DIR = RAIZ_PROJETO / "data" / "recebimento"
_receb_lock = threading.Lock()
# Cada item de pedido tem uma LISTA de recebimentos (chegadas): 10 hoje + 5 amanha = duas linhas, com
# data, quantidade, NF, transportadora e responsavel proprios. A situacao do item (parcial/completo)
# e' calculada no front pela soma das quantidades contra a quantidade base (pendente no ERP no 1o recebimento).
# Flag de cada chegada: chegou (ok), divergente, avariado, recusado (recusado nao entra na soma recebida).
RECEB_FLAGS = {
    "chegou": "Chegou",
    "divergente": "Divergente",
    "avariado": "Avariado",
    "recusado": "Recusado",
}
RECEB_EMAIL_PARA_PADRAO = "pcpmaquinas@mazi.com.br;pcpautomotiva@mazi.com.br;compras@mazi.com.br"
# PROVISORIO ate existir um cadastro de usuarios.
RECEB_USUARIOS = {"841284": "Eduardo", "853330": "Josue"}
_RECEB_CTX = (("numPedido", 30), ("fornecedor", 120), ("codigo", 40), ("descricao", 160), ("unidade", 10))


def _receb_usuario_por_senha(senha):
    # Devolve o nome do usuario dono da senha ou levanta 401 (o front reabre o modal de senha).
    if senha:
        for s, nome in RECEB_USUARIOS.items():
            if secrets.compare_digest(senha.encode("utf-8"), s.encode("utf-8")):
                return nome
    raise HTTPException(status_code=401, detail="Senha incorreta.")


def _receb_texto(valor, limite: int) -> str:
    return str(valor if valor is not None else "").strip()[:limite]


def _receb_num(valor):
    if valor is None or valor == "":
        return None
    try:
        n = float(str(valor).replace(",", "."))
    except ValueError:
        raise HTTPException(status_code=400, detail="Quantidade inválida.")
    if not math.isfinite(n) or n < 0:
        raise HTTPException(status_code=400, detail="Quantidade inválida.")
    return n


def _receb_data_iso(valor):
    texto = _receb_texto(valor, 10)
    if not texto:
        return datetime.now().strftime("%Y-%m-%d")
    try:
        return datetime.strptime(texto, "%Y-%m-%d").strftime("%Y-%m-%d")
    except ValueError:
        raise HTTPException(status_code=400, detail="Data de chegada inválida.")


def _receb_destinatarios() -> list:
    bruto = os.environ.get("RECEB_EMAIL_PARA") or RECEB_EMAIL_PARA_PADRAO
    return [e for e in re.split(r"[;,\s]+", bruto) if e]


def _receb_arquivo(empresa_id: int) -> Path:
    return RECEB_DIR / str(int(empresa_id)) / "marcacoes.json"


def _receb_novo_id() -> str:
    return secrets.token_hex(4)


def _receb_normalizar(item: dict) -> dict:
    # Migra o formato da 1a versao (uma unica marcacao com "flag" no topo) para a lista de recebimentos.
    if isinstance(item.get("recebimentos"), list):
        return item
    novo = {k: item.get(k) for k in ("pedidoId", "numItem", "numPedido", "fornecedor", "codigo", "descricao", "unidade")}
    novo["qtdeBase"] = item.get("qtdePedida") or 0
    novo["recebimentos"] = []
    if item.get("flag"):
        novo["recebimentos"].append({
            "id": "legado",  # id fixo: a migracao roda a cada leitura ate a 1a gravacao
            "flag": "chegou" if item["flag"] == "parcial" else item["flag"],
            "qtd": item.get("qtdRecebida") if item.get("qtdRecebida") is not None else (item.get("qtdePedida") or 0),
            "dtChegada": item.get("dtChegada") or (item.get("atualizadoEm") or "")[:10] or None,
            "nf": item.get("nf") or "", "transportadora": item.get("transportadora") or "",
            "obs": item.get("obs") or "", "usuario": item.get("usuario") or "", "login": item.get("login") or "",
            "criadoEm": item.get("atualizadoEm"), "enviadoEm": item.get("enviadoEm"),
        })
    return novo


def _receb_carregar(empresa_id: int) -> dict:
    bruto = _ler_json(_receb_arquivo(empresa_id), {}) or {}
    return {k: _receb_normalizar(v) for k, v in bruto.items()}


def _int_obrig(valor) -> int:
    # int() que recusa None (TypeError, como o int(None) de antes) e satisfaz o verificador de tipos.
    if valor is None:
        raise TypeError("valor obrigatório")
    return int(valor)


def _receb_chave(body: dict) -> tuple:
    try:
        pedido_id = _int_obrig(body.get("pedidoId"))
        num_item = _int_obrig(body.get("numItem"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Pedido/item inválido.")
    return pedido_id, num_item, f"{pedido_id}:{num_item}"


@app.get("/api/recebimento/login")
@rota_api
def recebimento_login(x_senha_recebimento: str | None = Header(default=None)):
    return {"usuario": _receb_usuario_por_senha(x_senha_recebimento)}


@app.get("/api/recebimento/marcacoes")
@rota_api
def recebimento_marcacoes(empresa_id: int = 1):
    with _receb_lock:
        marcacoes = _receb_carregar(empresa_id)
    return {
        "marcacoes": marcacoes,
        "flags": [{"id": k, "label": v} for k, v in RECEB_FLAGS.items()],
        "destinatarios": _receb_destinatarios(),
    }


@app.put("/api/recebimento/recebimento")
@rota_api
def recebimento_salvar(body: dict, empresa_id: int = 1,
                       x_senha_recebimento: str | None = Header(default=None)):
    # Cria uma chegada (sem recId) ou corrige uma existente (com recId). Corrigir zera "enviadoEm".
    login = _receb_usuario_por_senha(x_senha_recebimento)
    pedido_id, num_item, chave = _receb_chave(body)
    flag = _receb_texto(body.get("flag"), 20)
    if flag not in RECEB_FLAGS:
        raise HTTPException(status_code=400, detail="Situação inválida.")
    qtd = _receb_num(body.get("qtd"))
    if not qtd:
        raise HTTPException(status_code=400, detail="Informe a quantidade desta chegada.")
    rec_id = _receb_texto(body.get("recId"), 20)
    dados = {
        "flag": flag,
        "qtd": qtd,
        "dtChegada": _receb_data_iso(body.get("dtChegada")),
        "nf": _receb_texto(body.get("nf"), 40),
        "transportadora": _receb_texto(body.get("transportadora"), 80),
        "obs": _receb_texto(body.get("obs"), 300),
        "usuario": _receb_texto(body.get("usuario"), 60) or login,
        "login": login,  # dono da senha usada (o campo "usuario" e' editavel)
    }
    agora = datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
    with _receb_lock:
        marcacoes = _receb_carregar(empresa_id)
        item = marcacoes.get(chave)
        if item is None:
            if rec_id:
                raise HTTPException(status_code=404, detail="Item sem recebimentos.")
            item = {"pedidoId": pedido_id, "numItem": num_item, "recebimentos": [],
                    # contexto gravado junto para o e-mail nao depender de nova consulta ao Oracle
                    "qtdeBase": _receb_num(body.get("qtdeBase")) or 0}
            for campo, limite in _RECEB_CTX:
                item[campo] = _receb_texto(body.get(campo), limite)
            marcacoes[chave] = item
        if rec_id:
            alvo = next((r for r in item["recebimentos"] if r.get("id") == rec_id), None)
            if alvo is None:
                raise HTTPException(status_code=404, detail="Chegada não encontrada.")
            alvo.update(dados)
            alvo["atualizadoEm"] = agora
            alvo["enviadoEm"] = None
        else:
            item["recebimentos"].append({"id": _receb_novo_id(), **dados, "criadoEm": agora, "enviadoEm": None})
        _gravar_json_atomico(_receb_arquivo(empresa_id), marcacoes)
    return {"ok": True, "chave": chave, "marcacao": item}


@app.delete("/api/recebimento/recebimento")
@rota_api
def recebimento_excluir(pedido_id: int, num_item: int, rec_id: str, empresa_id: int = 1,
                        x_senha_recebimento: str | None = Header(default=None)):
    _receb_usuario_por_senha(x_senha_recebimento)
    chave = f"{pedido_id}:{num_item}"
    with _receb_lock:
        marcacoes = _receb_carregar(empresa_id)
        item = marcacoes.get(chave)
        if item is None or not any(r.get("id") == rec_id for r in item["recebimentos"]):
            raise HTTPException(status_code=404, detail="Chegada não encontrada.")
        item["recebimentos"] = [r for r in item["recebimentos"] if r.get("id") != rec_id]
        if not item["recebimentos"]:
            marcacoes.pop(chave)
            item = None
        _gravar_json_atomico(_receb_arquivo(empresa_id), marcacoes)
    return {"ok": True, "chave": chave, "marcacao": item}


@app.post("/api/recebimento/marcar-enviado")
@rota_api
def recebimento_marcar_enviado(body: dict, empresa_id: int = 1,
                               x_senha_recebimento: str | None = Header(default=None)):
    _receb_usuario_por_senha(x_senha_recebimento)
    # O front abriu o e-mail (mailto:) e o usuario confirmou o envio: marca as chegadas como enviadas.
    itens = body.get("itens")
    if not isinstance(itens, list) or not itens:
        raise HTTPException(status_code=400, detail="Nenhuma chegada informada.")
    pedidos = {(str(i.get("chave")), str(i.get("recId"))) for i in itens if isinstance(i, dict)}
    agora = datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
    marcadas = 0
    with _receb_lock:
        marcacoes = _receb_carregar(empresa_id)
        for chave, item in marcacoes.items():
            for r in item["recebimentos"]:
                if (chave, r.get("id")) in pedidos and not r.get("enviadoEm"):
                    r["enviadoEm"] = agora
                    marcadas += 1
        _gravar_json_atomico(_receb_arquivo(empresa_id), marcacoes)
    return {"ok": True, "marcadas": marcadas, "enviadoEm": agora}
#endregion

#region Rotas: Ordens de Produção
@app.get("/api/ordens-producao/listar")
@rota_api
def ordens_producao_listar(empresa_id: int = 1):
    # Escopo: ordens abertas (FINAL=0), excluindo TIPO_ORDEM='OFE' (ordem de
    # fabricação externa/terceirizada)
    # Lista enxuta (sem roteiro/apontamentos/componentes) - usada so pra montar
    # a tabela agrupada por item. O detalhe completo de cada ordem (roteiro,
    # apontamentos, componentes) e buscado sob demanda ao abrir o modal, em
    # /api/ordens-producao/detalhe, pra não carregar centenas de ordens com
    # historico de apontamento inteiro de uma vez so.
    #
    # Mensagem do MRP ("Cancelar.", "Antecipar para dd/mm/aaaa." etc.): vem de
    # FOCCO3I.TPERFIL_ITENS, o ultimo calculo de MRP gravado pro plano - a mesma
    # fonte da coluna MENSAGEM do relatorio "Perfil do Item (por Plano)". Como e'
    # o ultimo calculo, pode estar defasada se a ordem mudou depois dele.
    # Ligacao com a ordem: REFERENCIA = numero da ordem (texto) + TIPO_ORD_DEM =
    # TIPO_ORDEM + ITPL_ID (REFERENCIA_ID vem nulo nessas linhas, nao serve).
    # TODO: Implementar futuramente nas configurações a seleção de plano por empresa.
    plano_mrp_id = 10
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT o.ID, o.NUM_ORDEM, o.TIPO_ORDEM, o.SITUACAO,
                   z.COD_ITEM, z.ITEM_DESC_TECNICA, z.COD_UNID_MED,
                   o.TMASC_ITEM_ID,
                   o.QTDE, o.QTDE_ENTREGUE, o.QTDE_PENDENTE, o.QTDE_REFUGO,
                   o.DT_INICIAL, o.DT_FINAL,
                   REPLACE(p.MENSAGEM, ' para', '') MENSAGEM_MRP
              FROM FOCCO3I.TORDENS o
              JOIN CLI_ITENS_VW z ON z.ITPL_ID = o.ITPL_ID
              LEFT JOIN FOCCO3I.TPERFIL_ITENS p
                ON p.PLANO_ID = :plano_mrp_id
               AND p.EMPR_ID = o.EMPR_ID
               AND p.ITPL_ID = o.ITPL_ID
               AND p.TIPO_ORD_DEM = o.TIPO_ORDEM
               AND p.REFERENCIA = TO_CHAR(o.NUM_ORDEM)
             WHERE o.EMPR_ID = :empresa_id
               AND o.FINAL = 0
               AND o.TIPO_ORDEM <> 'OFE'
             ORDER BY o.DT_INICIAL
        """), {"empresa_id": empresa_id, "plano_mrp_id": plano_mrp_id})
        rows = cursor.fetchall()

        # Centros de trabalho de cada ordem: todos os centros distintos que
        # aparecem no roteiro dela (qualquer operacao, ja finalizada ou não)
        # - uma ordem pode passar por varios centros ao longo do roteiro.
        cursor.execute("""
            SELECT r.ORDEM_ID, r.SEQ, ct.COD_CENTRO, ct.DESCRICAO
              FROM FOCCO3I.TORDENS_ROT r
              JOIN FOCCO3I.TORDENS o ON o.ID = r.ORDEM_ID
              LEFT JOIN FOCCO3I.TCENTROS_TRAB ct ON ct.ID = r.CENTR_TRAB_ID
             WHERE o.EMPR_ID = :empresa_id
               AND o.FINAL = 0
               AND o.TIPO_ORDEM <> 'OFE'
             ORDER BY r.ORDEM_ID, r.SEQ
        """, {"empresa_id": empresa_id})
        rot_rows = cursor.fetchall()

        centros_por_ordem = {}
        for (rot_ordem_id, _seq, cod_centro, desc_centro) in rot_rows:
            if not cod_centro:
                continue
            vistos = centros_por_ordem.setdefault(rot_ordem_id, {})
            vistos.setdefault(cod_centro, desc_centro or "")

        ordens = []
        for row in rows:
            (oid, num_ordem, tipo_ordem, situacao, cod_item, desc_tecnica, cod_unid_med,
             tmasc_item_id, qtde, qtde_entregue, qtde_pendente, qtde_refugo,
             dt_inicial, dt_final, mensagem_mrp) = row
            centros = centros_por_ordem.get(oid, {})
            ordens.append({
                "id": str(oid),
                "numOrdem": num_ordem,
                "tipoOrdem": tipo_ordem,
                "codItem": cod_item,
                "mascaraId": str(tmasc_item_id) if tmasc_item_id else "",
                "descricao": desc_tecnica,
                "unidMed": cod_unid_med or "",
                "qtde": float(qtde or 0),
                "qtdeEntregue": float(qtde_entregue or 0),
                "qtdeRefugo": float(qtde_refugo or 0),
                "qtdePendente": float(qtde_pendente or 0),
                "situacao": SITUACAO_ORDEM_MAP.get(situacao, situacao),
                "dtInicial": _fmt_data_br(dt_inicial),
                "dtFinal": _fmt_data_br(dt_final),
                "dtInicialTs": _ts_ms(dt_inicial),
                "dtFinalTs": _ts_ms(dt_final),
                "centrosTrabalho": [{"cod": cod, "desc": desc} for cod, desc in centros.items()],
                "mensagemMrp": (mensagem_mrp or "").strip(),
            })
        return {"ordens": ordens, "count": len(ordens)}

@app.get("/api/ordens-producao/abertas-emissao")
@rota_api
def ordens_producao_abertas_emissao(empresa_id: int = 1):
    # Pagina /ordens: OFA/OFM abertas (FINAL=0) com data e hora de emissao.
    # TORDENS.DT_EMISSAO e' DATE mas sempre vem 00:00:00 (so guarda o dia); a hora
    # real esta em CREATED_ON (momento em que o ERP gravou a ordem). Conferido em
    # 2026-11-04: nas 469 ordens abertas OFA/OFM TRUNC(CREATED_ON) = DT_EMISSAO.
    # Datas/horas saem como texto do proprio Oracle (TO_CHAR) para nao depender de
    # fuso do cliente. Sem filtro por funcao em coluna do WHERE.
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT o.NUM_ORDEM, o.TIPO_ORDEM, z.COD_ITEM, z.ITEM_DESC_TECNICA,
                   TO_CHAR(o.DT_EMISSAO, 'DD/MM/YYYY') DT_EMIS,
                   TO_CHAR(o.CREATED_ON, 'HH24:MI:SS') HR_EMIS,
                   TO_CHAR(o.CREATED_ON, 'YYYY-MM-DD"T"HH24:MI:SS') EMIS_ISO,
                   o.CREATED_BY
              FROM FOCCO3I.TORDENS o
              JOIN CLI_ITENS_VW z ON z.ITPL_ID = o.ITPL_ID
             WHERE o.EMPR_ID = :empresa_id
               AND o.FINAL = 0
               AND o.TIPO_ORDEM IN ('OFA', 'OFM')
             ORDER BY o.CREATED_ON DESC, o.NUM_ORDEM DESC
        """), {"empresa_id": empresa_id})
        rows = cursor.fetchall()
    ordens = [{
        "numOrdem": num, "tipoOrdem": tipo, "codItem": cod, "descricao": desc or "",
        "dtEmissao": dt_emis or "", "hrEmissao": hr_emis or "", "emissaoIso": iso or "",
        # CREATED_BY vem como "ALAN (MAZI27) / pcp2 / MAZI\\MAZI27": o nome e' o que
        # vem antes do primeiro " (" ; o texto inteiro vai junto para o tooltip.
        "usuario": (criado_por or "").split(" (")[0].strip(), "usuarioCompleto": criado_por or "",
    } for (num, tipo, cod, desc, dt_emis, hr_emis, iso, criado_por) in rows]
    return {"ordens": ordens, "count": len(ordens)}

@app.get("/api/ordens-producao/detalhe")
@rota_api
def ordens_producao_detalhe(num_ordem: str, empresa_id: int = 1):
    # Detalhe completo de UMA ordem (roteiro + apontamentos + motivos de
    # refugo + componentes/demandas), buscado sob demanda quando o modal da
    # ordem e aberto (ver /api/ordens-producao/listar acima).
    with db_cursor() as (conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT o.ID, o.NUM_ORDEM, o.TIPO_ORDEM, o.SITUACAO,
                   z.COD_ITEM, z.ITEM_DESC_TECNICA, z.COD_UNID_MED,
                   o.TMASC_ITEM_ID,
                   o.QTDE, o.QTDE_ENTREGUE, o.QTDE_PENDENTE, o.QTDE_REFUGO,
                   o.DT_INICIAL, o.DT_FINAL, o.DT_EMISSAO, o.DT_LIBERACAO,
                   o.CREATED_BY, TO_CHAR(o.CREATED_ON, 'HH24:MI:SS')
              FROM FOCCO3I.TORDENS o
              JOIN CLI_ITENS_VW z ON z.ITPL_ID = o.ITPL_ID
             WHERE o.NUM_ORDEM = :num_ordem
               AND o.EMPR_ID = :empresa_id
               AND o.FINAL = 0
        """), {"num_ordem": num_ordem, "empresa_id": empresa_id})
        cab = cursor.fetchone()
        if not cab:
            raise HTTPException(status_code=404, detail="Ordem aberta não encontrada para essa empresa/número.")
        (oid, num_ordem_v, tipo_ordem, situacao, cod_item, desc_tecnica, cod_unid_med,
         tmasc_item_id, qtde, qtde_entregue, qtde_pendente, qtde_refugo,
         dt_inicial, dt_final, dt_emissao, dt_liberacao,
         criado_por, criado_em) = cab
        ordem_id = oid

        cursor.execute("""
            SELECT r.ID, r.SEQ, op.COD_OPERACAO, op.DESCRICAO, ct.COD_CENTRO, ct.DESCRICAO,
                   r.TEMPO, r.TEMPO_PREPAR,
                   m.ID, m.DT_APONT, m.QUANTIDADE, m.TEMPO, m.FINAL, m.TIPO_APONT,
                   m.USUARIO, m.QTDE_REFUGO, f.NOME,
                   ref.QTDE, mr.DESCRICAO
              FROM FOCCO3I.TORDENS_ROT r
              JOIN FOCCO3I.TOPERACAO op ON op.ID = r.OPERACAO_ID
              LEFT JOIN FOCCO3I.TCENTROS_TRAB ct ON ct.ID = r.CENTR_TRAB_ID
              LEFT JOIN FOCCO3I.TORDENS_MOVTO m ON m.TORDEN_ROT_ID = r.ID
              LEFT JOIN FOCCO3I.TFUNCIONARIOS f ON f.ID = m.FUNC_ID
              LEFT JOIN FOCCO3I.TORDENS_MOVTO_REF ref ON ref.ORDEM_MOVT_ID = m.ID
              LEFT JOIN FOCCO3I.TMOTIVOS_REF mr ON mr.ID = ref.TMOTIV_REF_ID
             WHERE r.ORDEM_ID = :ordem_id
             ORDER BY r.SEQ, m.DT_APONT, ref.ID
        """, {"ordem_id": ordem_id})
        rot_rows = cursor.fetchall()

        roteiro_por_id = {}
        roteiro = []
        movtos_por_id = {}
        total_apontamentos = 0
        for row in rot_rows:
            (rot_id, seq, cod_operacao, desc_operacao, cod_centro, desc_centro,
             tempo, tempo_prepar, mov_id, dt_apont, quantidade, mov_tempo, mov_final,
             tipo_apont, usuario, qtde_refugo_mov, func_nome, ref_qtde, ref_desc) = row
            op = roteiro_por_id.get(rot_id)
            if op is None:
                op = {
                    "seq": seq,
                    "codOperacao": cod_operacao,
                    "descOperacao": desc_operacao,
                    "codCentro": cod_centro or "",
                    "descCentro": desc_centro or "",
                    "tempo": float(tempo or 0),
                    "tempoPreparo": float(tempo_prepar or 0),
                    "origem": "",
                    "componentes": [],
                    "apontamentos": [],
                }
                roteiro_por_id[rot_id] = op
                roteiro.append(op)
            if mov_id is not None:
                mov = movtos_por_id.get(mov_id)
                if mov is None:
                    mov = {
                        "data": _fmt_data_br(dt_apont),
                        "dataTs": _ts_ms(dt_apont),
                        "quantidade": float(quantidade or 0),
                        "tempo": float(mov_tempo or 0),
                        "finalizado": "S" if mov_final else "N",
                        "tipoApontamento": tipo_apont or "",
                        "operador": func_nome or usuario or "",
                        "usuario": usuario or "",
                        "qtdeRefugo": float(qtde_refugo_mov or 0),
                        "motivosRefugo": [],
                    }
                    movtos_por_id[mov_id] = mov
                    op["apontamentos"].append(mov)
                    total_apontamentos += 1
                if ref_desc is not None:
                    mov["motivosRefugo"].append({"motivo": ref_desc, "qtde": float(ref_qtde or 0)})

        cursor.execute("""
            SELECT i.COD_ITEM, i.DESC_TECNICA, um.COD_UNID_MED, d.TMASC_ITEM_ID,
                   (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = d.TMASC_ITEM_ID) MASCARA,
                   d.QTDE, d.QTDE_REQUIS, d.QTDE_PENDENTE
              FROM FOCCO3I.TDEMANDAS d
              JOIN FOCCO3I.TITENS_PLANEJAMENTO p ON p.ID = d.ITPL_ID
              JOIN FOCCO3I.TITENS_EMPR ie ON ie.ID = p.ITEMPR_ID
              JOIN FOCCO3I.TITENS i ON i.ID = ie.ITEM_ID
              LEFT JOIN FOCCO3I.TITENS_ESTOQUE iest ON iest.ITEMPR_ID = ie.ID
              LEFT JOIN FOCCO3I.TUNID_MED um ON um.ID = iest.UNID_MED_ID
             WHERE d.ORDEM_ID = :ordem_id
        """, {"ordem_id": ordem_id})
        comp_rows = cursor.fetchall()

        # Industrializacao: ordem(ns) de terceiro desta OF e o(s) pedido(s) de compra
        # gerado(s) a partir delas. O vinculo e por OPERACAO do roteiro
        # (TORDENS_TERC.TORDEN_ROT_ID = TORDENS_ROT.ID); uma ordem de terceiro pode ter
        # 0 ou varios itens de pedido. Sem SELECT em TORDENS_TERC (ver
        # schema.sql) a lista sai vazia em vez de derrubar o modal.
        terc_rows = []
        try:
            cursor.execute("""
                SELECT t.ID, t.NUM_ORDEM, t.TORDEN_ROT_ID, t.QTDE,
                       pc.COD_PEDC, ip.SEQ_IT, ip.QTDE, ip.QTDE_ATENDIDA, ip.QTDE_CANC,
                       ip.DT_ENTREGA, f.DESCRICAO
                  FROM FOCCO3I.TORDENS_TERC t
                  LEFT JOIN FOCCO3I.TPEDC_ITEM ip ON ip.TORDENS_TERC_ID = t.ID
                  LEFT JOIN FOCCO3I.TPED_COMPRA pc ON pc.ID = ip.TPEDC_ID
                  LEFT JOIN FOCCO3I.TFORNECEDORES f ON f.ID = pc.TFOR_ID
                 WHERE t.ORDEM_ID = :ordem_id
                 ORDER BY t.NUM_ORDEM, pc.COD_PEDC, ip.SEQ_IT
            """, {"ordem_id": ordem_id})
            terc_rows = cursor.fetchall()
        except oracledb.DatabaseError as exc:
            log_evento(
                "AVISO ordens_producao_detalhe: vinculo com ordem de terceiro indisponivel "
                f"({exc}). Modal sai sem o bloco de industrializacao; conferir o grant de "
                "TORDENS_TERC em schema.sql.",
                erro=True)
        cursor.close()
        conn.close()

        terceiros = {}
        for (terc_id, terc_num, terc_rot_id, terc_qtde, cod_pedc, ped_seq, ped_qtde,
             ped_atend, ped_canc, ped_dt_entrega, ped_fornecedor) in terc_rows:
            terc = terceiros.get(terc_id)
            if terc is None:
                op_terc = roteiro_por_id.get(terc_rot_id)
                terc = {
                    "numOrdem": terc_num,
                    "qtde": float(terc_qtde or 0),
                    "seq": op_terc["seq"] if op_terc else None,
                    "descOperacao": op_terc["descOperacao"] if op_terc else "",
                    "pedidos": [],
                }
                terceiros[terc_id] = terc
            if cod_pedc is not None:
                ped_qtde_f = float(ped_qtde or 0)
                terc["pedidos"].append({
                    "numPedido": cod_pedc,
                    "numItem": ped_seq,
                    "fornecedor": ped_fornecedor or "",
                    "qtde": ped_qtde_f,
                    "saldo": max(0.0, ped_qtde_f - float(ped_atend or 0) - float(ped_canc or 0)),
                    "dtEntrega": _fmt_data_br(ped_dt_entrega),
                })

        componentes = []
        for row in comp_rows:
            (comp_cod_item, comp_desc, comp_um, comp_tmasc_id, comp_mascara,
             comp_qtde, comp_qtde_requis, comp_qtde_pend) = row
            componentes.append({
                "codItem": comp_cod_item,
                "mascaraId": str(comp_tmasc_id) if comp_tmasc_id else "",
                "descItem": comp_desc,
                "unidMed": comp_um or "",
                "qtdeNecessaria": float(comp_qtde or 0),
                "qtdeRequisitada": float(comp_qtde_requis or 0),
                "qtdePendenteNecessidade": float(comp_qtde_pend or 0),
                "mascaraDesc": comp_mascara or "",
            })
        # A tela so tem uma aba "Componentes" com tudo achatado (sem quebra por
        # operacao) - anexa a lista inteira na 1a operacao do roteiro (ou cria
        # uma operacao "vazia" so pra carregar os componentes, no caso raro de
        # ordem sem roteiro) pra manter o mesmo formato usado no front.
        if roteiro:
            roteiro[0]["componentes"] = componentes
        elif componentes:
            roteiro.append({
                "seq": None, "codOperacao": None, "descOperacao": "",
                "codCentro": "", "descCentro": "", "tempo": 0, "tempoPreparo": 0,
                "origem": "", "componentes": componentes, "apontamentos": [],
            })

        qtde_f = float(qtde or 0)
        qtde_entregue_f = float(qtde_entregue or 0)
        ordem = {
            "id": str(ordem_id),
            "numOrdem": num_ordem_v,
            "tipoOrdem": tipo_ordem,
            "codItem": cod_item,
            "mascaraId": str(tmasc_item_id) if tmasc_item_id else "",
            "descricao": desc_tecnica,
            "unidMed": cod_unid_med or "",
            "qtde": qtde_f,
            "qtdeEntregue": qtde_entregue_f,
            "qtdeRefugo": float(qtde_refugo or 0),
            "qtdePendente": float(qtde_pendente or 0),
            "situacao": SITUACAO_ORDEM_MAP.get(situacao, situacao),
            "dtInicial": _fmt_data_br(dt_inicial),
            "dtFinal": _fmt_data_br(dt_final),
            "dtInicialTs": _ts_ms(dt_inicial),
            "dtFinalTs": _ts_ms(dt_final),
            "dtEmissao": _fmt_data_br(dt_emissao),
            "dtLiberacao": _fmt_data_br(dt_liberacao),
            "criadoPor": (criado_por or "").split(" / ")[0].strip(),
            "criadoEm": criado_em or "",
            "percentualConcluido": round(qtde_entregue_f / qtde_f * 100) if qtde_f > 0 else 0,
            "totalComponentes": len(componentes),
            "totalApontamentos": total_apontamentos,
            "terceiros": list(terceiros.values()),
            "roteiro": roteiro,
        }
        return {"ordem": ordem}
#endregion

#region Rotas: Controle de Ordens (PCP / Almoxarife)
# Marcas compartilhadas entre usuarios: "PCP enviou a ordem" e "Almoxarife enviou para
# separacao". O "visto" continua local (IndexedDB de cada navegador), ver ordens.js.
# Arquivo por empresa: data/controle-ordens/<empresa_id>/ordens.json
#   {"ordens": {"<NUM_ORDEM>": {"pcp": {"em": "<iso>"}, "almox": {"em": "<iso>"}}},
#    "ultimaLimpeza": "AAAA-MM-DD"}
# Uma ordem sem nenhuma marca nao fica no arquivo. Toda segunda-feira (ou na primeira
# checagem apos 7 dias sem limpar) as ordens que nao estao mais abertas no ERP sao apagadas.
CONTROLE_ORDENS_DIR = RAIZ_PROJETO / "data" / "controle-ordens"
_controle_ordens_lock = threading.Lock()
_NUM_ORDEM_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
CONTROLE_ORDENS_SENHAS = {"pcp": "197312", "almox": "853330"}
CONTROLE_LIMPEZA_VERIFICA_A_CADA_S = 3600

def _caminho_controle_ordens(empresa_id: int) -> Path:
    return CONTROLE_ORDENS_DIR / str(int(empresa_id)) / "ordens.json"

def _ler_controle_ordens(empresa_id: int) -> dict:
    dado = _ler_json(_caminho_controle_ordens(empresa_id), None)
    if not isinstance(dado, dict) or not isinstance(dado.get("ordens"), dict):
        return {"ordens": {}, "ultimaLimpeza": (dado or {}).get("ultimaLimpeza") if isinstance(dado, dict) else None}
    return dado

@app.get("/api/controle-ordens")
@rota_api
def controle_ordens_listar(empresa_id: int = 1):
    with _controle_ordens_lock:
        dado = _ler_controle_ordens(empresa_id)
    return {"ordens": dado["ordens"]}

@app.put("/api/controle-ordens/{num_ordem}")
@rota_api
def controle_ordens_marcar(num_ordem: str, body: dict, papel: str, empresa_id: int = 1,
                           x_senha_controle: str | None = Header(default=None)):
    # papel = "pcp" | "almox"; body = {"marcado": true|false}. Marcar e desmarcar exigem a
    # senha do papel (header X-Senha-Controle).
    if papel not in CONTROLE_ORDENS_SENHAS:
        raise HTTPException(status_code=400, detail="Papel inválido (use 'pcp' ou 'almox').")
    senha_ok = CONTROLE_ORDENS_SENHAS[papel]
    if not x_senha_controle or not secrets.compare_digest(x_senha_controle.encode("utf-8"), senha_ok.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Senha incorreta.")
    if not _NUM_ORDEM_RE.match(num_ordem or ""):
        raise HTTPException(status_code=400, detail="Número de ordem inválido.")
    if not isinstance(body.get("marcado"), bool):
        raise HTTPException(status_code=400, detail="Campo 'marcado' (true/false) é obrigatório.")
    with _controle_ordens_lock:
        dado = _ler_controle_ordens(empresa_id)
        reg = dado["ordens"].get(num_ordem) or {}
        if body["marcado"]:
            reg[papel] = {"em": datetime.now().isoformat(timespec="seconds")}
        else:
            reg.pop(papel, None)
        if reg:
            dado["ordens"][num_ordem] = reg
        else:
            dado["ordens"].pop(num_ordem, None)
        _gravar_json_atomico(_caminho_controle_ordens(empresa_id), dado)
    return {"numOrdem": num_ordem, "registro": reg or None}

def _numeros_ordens_abertas(empresa_id: int) -> set:
    # Mesmo escopo de /api/ordens-producao/listar: abertas (FINAL=0) e fora as OFE.
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            SELECT o.NUM_ORDEM FROM FOCCO3I.TORDENS o
             WHERE o.EMPR_ID = :empresa_id AND o.FINAL = 0 AND o.TIPO_ORDEM <> 'OFE'
        """, {"empresa_id": empresa_id})
        return {str(r[0]) for r in cursor.fetchall()}

def limpar_controle_ordens(empresa_id: int) -> dict:
    # Mantem so as ordens que continuam abertas (e nao-OFE) no ERP; apaga o resto.
    # Se a consulta voltar vazia, nao apaga nada (provavel falha, nao "zero ordens abertas").
    with _controle_ordens_lock:
        dado = _ler_controle_ordens(empresa_id)
    guardadas = list(dado["ordens"].keys())
    removidas = []
    if guardadas:
        abertas = _numeros_ordens_abertas(empresa_id)
        if not abertas:
            raise RuntimeError("Consulta de ordens abertas voltou vazia; limpeza abortada.")
        removidas = [n for n in guardadas if n not in abertas]
    with _controle_ordens_lock:
        # Relê: pode ter havido marcação durante a consulta ao banco.
        dado = _ler_controle_ordens(empresa_id)
        for n in removidas:
            dado["ordens"].pop(n, None)
        dado["ultimaLimpeza"] = date.today().isoformat()
        _gravar_json_atomico(_caminho_controle_ordens(empresa_id), dado)
    log_evento(f"Controle de ordens (empresa {empresa_id}): {len(removidas)} removida(s), {len(dado['ordens'])} mantida(s)", ip="servidor")
    return {"removidas": removidas, "mantidas": len(dado["ordens"])}

@app.post("/api/controle-ordens/limpar")
@rota_api
def controle_ordens_limpar(empresa_id: int = 1, x_senha_controle: str | None = Header(default=None)):
    # Disparo manual da limpeza semanal (senha do PCP).
    if not x_senha_controle or not secrets.compare_digest(x_senha_controle.encode("utf-8"), CONTROLE_ORDENS_SENHAS["pcp"].encode("utf-8")):
        raise HTTPException(status_code=401, detail="Senha incorreta.")
    return limpar_controle_ordens(empresa_id)

def _limpeza_controle_vencida(ultima: str | None) -> bool:
    # Segunda-feira ainda nao limpa hoje, ou 7+ dias desde a ultima (servidor desligado na segunda).
    hoje = date.today()
    try:
        ult = date.fromisoformat(ultima) if ultima else None
    except ValueError:
        ult = None
    if ult is None:
        return hoje.weekday() == 0
    if ult >= hoje:
        return False
    return hoje.weekday() == 0 or (hoje - ult).days >= 7

def _rotina_limpeza_controle_ordens():
    while True:
        try:
            if CONTROLE_ORDENS_DIR.exists():
                for pasta in CONTROLE_ORDENS_DIR.iterdir():
                    if not (pasta.is_dir() and pasta.name.isdigit()):
                        continue
                    emp = int(pasta.name)
                    with _controle_ordens_lock:
                        ultima = _ler_controle_ordens(emp).get("ultimaLimpeza")
                    if _limpeza_controle_vencida(ultima):
                        limpar_controle_ordens(emp)
        except Exception as e:  # noqa: BLE001 -- thread de fundo: qualquer erro e' logado e o laco segue
            log_excecao("na limpeza semanal do controle de ordens", e)
        time.sleep(CONTROLE_LIMPEZA_VERIFICA_A_CADA_S)

def iniciar_rotina_limpeza_controle_ordens():
    threading.Thread(target=_rotina_limpeza_controle_ordens, name="limpeza-controle-ordens", daemon=True).start()
ao_iniciar.append(iniciar_rotina_limpeza_controle_ordens)  # o lifespan (oracle_server.py) chama depois que o pool sobe
#endregion

#region Rotas: Consumo de componentes da OF
# Relatorios > PPCP > Consumo de Componentes (espelha a FEST0111 do ERP): consome (requisicao planejada,
# TMVES_ID 110) componentes de uma OF. E' a UNICA rota que grava no Oracle: usa um usuario proprio de escrita
# (MAZI_CONSUMO, ver schema.sql) em um pool pequeno criado sob demanda, e chama os pacotes
# oficiais do ERP (DB_EST_MOV_ESTQ.DO_INSERT + DB_MAN_DEMANDAS.DO_UPDATE) - as triggers do ERP fazem o resto
# (saldo/custo, bloqueio de estoque negativo, QTDE_PENDENTE). Estorno continua na FEST0123 do ERP.
# Config (.env): DB_CONSUMO_USER, DB_CONSUMO_PASSWORD (sem elas a rota de gravar responde 503).
# Login: usuario e senha do Focco (login_focco.py); a gravacao recebe o token no header X-Focco-Token e grava o login validado.
CONSUMO_USER = os.environ.get("DB_CONSUMO_USER") or None
CONSUMO_PASS = os.environ.get("DB_CONSUMO_PASSWORD") or None
CONSUMO_ORIGEM = "MAZI_CONSUMO"
_consumo_pool = None
_consumo_pool_lock = threading.Lock()
_consumo_tokens = {}  # token -> (instante, resposta); evita duplo clique / reenvio
_consumo_tokens_lock = threading.Lock()
CONSUMO_TOKEN_TTL_S = 300

_CONSUMO_PLSQL = """
DECLARE
  v_dem    FOCCO3I.TDEMANDAS%ROWTYPE;
  v_ordem  FOCCO3I.TORDENS%ROWTYPE;
  v_itestq NUMBER;
  v_mov    FOCCO3I.TMOV_ESTQ%ROWTYPE;
  v_lcto   NUMBER;
BEGIN
  -- programa que aparece no USUARIO do estoque (ver _APONT_PLSQL)
  BEGIN FOCCO3I.FF_SESSION.SET_FORM('COLETOR'); EXCEPTION WHEN OTHERS THEN NULL; END;
  FOCCO3I.DB_MAN_DEMANDAS.DO_LOCK(:demanda_id);
  FOCCO3I.DB_MAN_DEMANDAS.LOAD(:demanda_id, v_dem);
  SELECT * INTO v_ordem FROM FOCCO3I.TORDENS WHERE ID = v_dem.ORDEM_ID;
  IF v_ordem.EMPR_ID <> :empresa_id THEN
    RAISE_APPLICATION_ERROR(-20001, 'Ordem de outra empresa.');
  END IF;
  IF v_ordem.FINAL = 1 THEN
    RAISE_APPLICATION_ERROR(-20002, 'OF ' || v_ordem.NUM_ORDEM || ' já encerrada.');
  END IF;
  IF v_dem.TIPO_DEMANDA <> 'DD' OR NVL(v_dem.FINAL, 0) = 1 THEN
    RAISE_APPLICATION_ERROR(-20003, 'Demanda não é um componente aberto.');
  END IF;
  IF :qtde <= 0 OR :qtde > NVL(v_dem.QTDE_PENDENTE, 0) THEN
    RAISE_APPLICATION_ERROR(-20004, 'Quantidade inválida; pendente = ' || v_dem.QTDE_PENDENTE);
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
  v_mov.TMVES_ID       := 110;
  v_mov.ENT_SAI        := 'S';
  v_mov.QTDE           := :qtde;
  v_mov.ALMOX_ID_ORIG  := v_dem.ALMOX_ID;
  v_mov.DEMANDA_ID     := v_dem.ID;
  v_mov.ORDEM_ID       := v_ordem.ID;
  v_mov.NRO_DOC        := TO_CHAR(v_ordem.NUM_ORDEM);
  v_mov.LCTO           := v_lcto;
  v_mov.USUARIO        := :usuario;
  FOCCO3I.DB_EST_MOV_ESTQ.DO_INSERT(v_mov);

  v_dem.QTDE_REQUIS    := NVL(v_dem.QTDE_REQUIS, 0) + :qtde;
  v_dem.DT_REQUISICAO  := TRUNC(SYSDATE);
  v_dem.LCTO           := v_lcto;
  v_dem.FINAL          := CASE WHEN v_dem.QTDE_REQUIS >= v_dem.QTDE THEN 1 ELSE 0 END;
  FOCCO3I.DB_MAN_DEMANDAS.DO_UPDATE(v_dem.ID, v_dem, FALSE);

  SELECT QTDE_REQUIS, QTDE_PENDENTE, FINAL INTO :o_requis, :o_pendente, :o_final
    FROM FOCCO3I.TDEMANDAS WHERE ID = :demanda_id;
  :o_mov_id := v_mov.ID;
  :o_lcto := v_lcto;
END;
"""


def _consumo_pool_obter():
    # Pool de escrita pequeno, criado na primeira gravacao (a maioria das sessoes nunca grava).
    global _consumo_pool
    if not CONSUMO_USER or not CONSUMO_PASS:
        raise HTTPException(status_code=503, detail="Consumo de componentes desativado: DB_CONSUMO_USER/DB_CONSUMO_PASSWORD não configurados no .env.")
    with _consumo_pool_lock:
        if _consumo_pool is None:
            _consumo_pool = oracledb.create_pool(
                user=CONSUMO_USER, password=CONSUMO_PASS, dsn=_build_dsn(),
                min=1, max=3, increment=1,
                getmode=oracledb.POOL_GETMODE_TIMEDWAIT, wait_timeout=30000,
                ping_interval=30, timeout=300, max_lifetime_session=3600,
            )
            log_evento(f"Pool Oracle de consumo criado (usuario {CONSUMO_USER})", ip="servidor")
        return _consumo_pool


def _consumo_limpa_msg_erp(msg: str) -> str:
    # O ERP embrulha o texto da regra entre "¬" dentro de um ORA-20999.
    m = re.search(r"¬(.*?)¬", msg, re.DOTALL)
    if m:
        return m.group(1).strip()
    return re.sub(r"ORA-\d+:\s*", "", msg.split("\n")[0]).strip()


def _consumo_traduzir_erro(e: "oracledb.DatabaseError") -> HTTPException:
    msg = str(e)
    m = re.search(r"ORA-(\d{5})", msg)
    cod = int(m.group(1)) if m else 0
    if 20001 <= cod <= 20004:
        return HTTPException(status_code=400 if cod in (20001, 20004) else 409, detail=_consumo_limpa_msg_erp(msg))
    if cod == 20999 or cod in (20000, 20998):
        return HTTPException(status_code=409, detail=_consumo_limpa_msg_erp(msg))
    if cod in (54, 30006):  # recurso ocupado: outra sessao (ERP) esta com a demanda travada
        return HTTPException(status_code=409, detail="A demanda está em uso por outra sessão (ERP). Tente de novo em instantes.")
    if cod in (942, 1031, 6550):
        return HTTPException(status_code=500, detail="O usuário de consumo não tem permissão suficiente no Oracle (ver schema.sql): " + _consumo_limpa_msg_erp(msg))
    return HTTPException(status_code=500, detail=_consumo_limpa_msg_erp(msg))


def _close_conn_seguro(conn):
    with contextlib.suppress(oracledb.Error):
        conn.close()


def _consumo_ler_ordem(cursor, num_ordem: str, empresa_id: int):
    # Cabecalho da OF + demandas DD (componentes) com requisitado/pendente/estoque.
    # Usada pelo Consumo de Componentes e pelas Etiquetas da OF. Levanta 404 se a ordem nao existir.
    cursor.execute(montar_ctes("""
            SELECT O.ID, O.NUM_ORDEM, O.TIPO_ORDEM, O.FINAL, z.COD_ITEM, z.ITEM_DESC_TECNICA,
                   (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = O.TMASC_ITEM_ID) MASCARA,
                   O.QTDE, O.QTDE_PENDENTE
              FROM FOCCO3I.TORDENS O
              JOIN CLI_ITENS_VW z ON (O.ITPL_ID = z.ITPL_ID)
             WHERE O.NUM_ORDEM = :num_ordem AND O.EMPR_ID = :empresa_id
        """), {"num_ordem": num_ordem, "empresa_id": empresa_id})
    cab = cursor.fetchone()
    if not cab:
        raise HTTPException(status_code=404, detail="Ordem não encontrada para essa empresa/número.")
    cabecalho = {
        "ordemId": cab[0], "numOrdem": cab[1], "tipoOrdem": cab[2], "final": cab[3],
        "codItem": cab[4], "descricao": cab[5], "mascara": cab[6], "qtde": cab[7], "qtdePendente": cab[8],
    }
    cursor.execute(montar_ctes("""
            SELECT D.ID DEMANDA_ID, I.COD_ITEM, I.DESC_TECNICA,
                   (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = D.TMASC_ITEM_ID) MASCARA,
                   (SELECT A.COD_ALMOX || ' - ' || A.DESCRICAO FROM FOCCO3I.TALMOXARIFADOS A WHERE A.ID = D.ALMOX_ID) ALMOX,
                   D.QTDE, NVL(D.QTDE_REQUIS, 0) QTDE_REQUIS, D.QTDE_PENDENTE, D.FINAL,
                   NVL(CASE WHEN D.TMASC_ITEM_ID IS NULL THEN sldt.T_QTDE ELSE sldm.M_QTDE END, 0) ESTOQUE,
                   (SELECT tm.COD_UNID_MED
                      FROM FOCCO3I.TITENS_ESTOQUE te JOIN FOCCO3I.TUNID_MED tm ON (te.UNID_MED_ID = tm.ID)
                     WHERE te.ITEMPR_ID = P.ITEMPR_ID) UM
              FROM FOCCO3I.TDEMANDAS D
              JOIN FOCCO3I.TITENS_PLANEJAMENTO P ON P.ID = D.ITPL_ID
              JOIN FOCCO3I.TITENS_EMPR IE ON IE.ID = P.ITEMPR_ID
              JOIN FOCCO3I.TITENS I ON I.ID = IE.ITEM_ID
              LEFT JOIN SLD_ESTQ_TOT sldt ON sldt.T_EMPR_ID = IE.EMPR_ID AND sldt.T_ITEM_ID = IE.ITEM_ID
              LEFT JOIN SLD_ESTQ_MASC sldm ON sldm.M_EMPR_ID = IE.EMPR_ID AND sldm.M_ITEM_ID = IE.ITEM_ID
                                          AND sldm.M_TMASC_ITEM_ID = D.TMASC_ITEM_ID
             WHERE D.ORDEM_ID = :ordem_id AND D.TIPO_DEMANDA = 'DD'
             ORDER BY I.COD_ITEM, D.ID
        """), {"ordem_id": cab[0], "empresa_id": empresa_id})
    columns, rows = _linhas_com_datas_str(cursor)
    return cabecalho, columns, rows


@app.get("/api/consumo-componentes/ordem")
@rota_api
def consumo_componentes_ordem(num_ordem: str, empresa_id: int = 1):
    # Componentes (demandas DD) da OF, com o que ja foi requisitado e o que falta.
    if not _NUM_ORDEM_RE.match(num_ordem or ""):
        raise HTTPException(status_code=400, detail="Número de ordem inválido.")
    with db_cursor() as (_conn, cursor):
        cabecalho, columns, rows = _consumo_ler_ordem(cursor, num_ordem, empresa_id)
    return {"cabecalho": cabecalho, "columns": columns, "rows": rows, "count": len(rows),
            "consumoAtivo": bool(CONSUMO_USER and CONSUMO_PASS)}


@app.get("/api/consumo-componentes/ordens-sugestao")
@rota_api
def consumo_componentes_ordens_sugestao(termo: str, empresa_id: int = 1):
    # Autocomplete do campo "OF": ordens ABERTAS cujo numero comeca com o que foi digitado (so digitos) ou
    # cujo codigo de item comeca com o texto. O numero e' NUMBER: em vez de TO_CHAR(NUM_ORDEM) (que
    # impediria o indice), vira faixa BETWEEN para os tamanhos de numero usuais (6 a 9 digitos).
    t = (termo or "").strip()
    if len(t) < 2 or len(t) > 32:
        return {"itens": []}
    binds: dict[str, Any] = {"empresa_id": empresa_id}
    if t.isdigit():
        partes = []
        for tam in (6, 7, 8, 9):
            if len(t) <= tam:
                k = tam - len(t)
                lo = int(t) * 10 ** k
                hi = lo + 10 ** k - 1
            else:
                lo, hi = 0, -1  # faixa vazia
            binds[f"lo{tam}"], binds[f"hi{tam}"] = lo, hi
            partes.append(f"O.NUM_ORDEM BETWEEN :lo{tam} AND :hi{tam}")
        filtro = "(" + " OR ".join(partes) + ")"
    else:
        binds["cod"] = t + "%"
        filtro = "z.COD_ITEM LIKE :cod"
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes(f"""
            SELECT * FROM (
              SELECT O.NUM_ORDEM, O.TIPO_ORDEM, z.COD_ITEM, z.ITEM_DESC_TECNICA
                FROM FOCCO3I.TORDENS O
                JOIN CLI_ITENS_VW z ON (O.ITPL_ID = z.ITPL_ID)
               WHERE O.EMPR_ID = :empresa_id AND O.FINAL = 0 AND {filtro}
               ORDER BY O.NUM_ORDEM
            ) WHERE ROWNUM <= 15
        """), binds)
        linhas = cursor.fetchall()
    return {"itens": [
        {"numOrdem": r[0], "tipoOrdem": r[1], "codItem": r[2], "descricao": (r[3] or "")[:60]} for r in linhas
    ]}


@app.post("/api/consumo-componentes/consumir")
@rota_api
def consumo_componentes_consumir(body: dict, empresa_id: int = 1, x_focco_token: str | None = Header(default=None)):
    # body = {demandaId, qtde, token (opcional, evita duplicar)}. Exige o login do Focco (header X-Focco-Token, ver login_focco.py):
    # o login validado e' o usuario gravado no ERP (TMOV_ESTQ.USUARIO = "COLETOR#I#<LOGIN>").
    papel = "focco"
    usuario = login_focco.exigir_permissao(x_focco_token, login_focco.PROG_CONSUMO, descricao="Requisição de Itens")["login"]
    try:
        demanda_id = _int_obrig(body.get("demandaId"))
        qtde = float(str(body.get("qtde")).replace(",", "."))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="demandaId e qtde são obrigatórios e numéricos.")
    if not math.isfinite(qtde) or qtde <= 0:
        raise HTTPException(status_code=400, detail="Quantidade deve ser maior que zero.")
    token = str(body.get("token") or "")[:64]
    via = "tela"
    if body.get("qr"):
        # Baixa pelo APK (etiqueta da OF): a demanda e a empresa vem do QR assinado, nao do corpo/URL.
        q = _etq_qr_ler(body.get("qr"))
        if q["demandaId"] != demanda_id:
            raise HTTPException(status_code=400, detail="demandaId não confere com o QR da etiqueta.")
        empresa_id = q["empresaId"]
        via = "qr"

    if token:
        agora = time.monotonic()
        with _consumo_tokens_lock:
            for k in [k for k, v in _consumo_tokens.items() if agora - v[0] > CONSUMO_TOKEN_TTL_S]:
                del _consumo_tokens[k]
            if token in _consumo_tokens:
                resp = dict(_consumo_tokens[token][1])
                resp["repetido"] = True
                return resp

    # A gravacao sai pelo pool do MAZI_CONSUMO; o USUARIO do estoque e' o login do Focco ("COLETOR#I#ALAN").
    conn = _consumo_pool_obter().acquire()
    try:
        conn.call_timeout = 60000
        cur = conn.cursor()
        o_requis, o_pend, o_final, o_mov, o_lcto = (cur.var(float), cur.var(float), cur.var(int), cur.var(int), cur.var(int))
        try:
            cur.execute(_CONSUMO_PLSQL, {
                "demanda_id": demanda_id, "empresa_id": empresa_id, "qtde": qtde,
                # sem "#I#": a trigger de TMOV_ESTQ ja poe esse prefixo na frente do USUARIO
                "usuario": usuario,
                "o_requis": o_requis, "o_pendente": o_pend, "o_final": o_final, "o_mov_id": o_mov, "o_lcto": o_lcto,
            })
            conn.commit()
        except oracledb.DatabaseError as e:
            with contextlib.suppress(oracledb.Error):
                conn.rollback()
            log_evento(f"Consumo RECUSADO demanda={demanda_id} qtde={qtde} usuario={usuario}: {str(e)[:300]}", erro=True)
            raise _consumo_traduzir_erro(e)
    finally:
        _close_conn_seguro(conn)

    resp = {"ok": True, "demandaId": demanda_id, "qtde": qtde, "movimentoId": o_mov.getvalue(0), "lcto": o_lcto.getvalue(0),
            "qtdeRequisitada": o_requis.getvalue(0), "qtdePendente": o_pend.getvalue(0), "final": o_final.getvalue(0)}
    log_evento(f"Consumo OK demanda={demanda_id} qtde={qtde} usuario={usuario} papel={papel} via={via} mov={resp['movimentoId']} lcto={resp['lcto']}", ip="servidor")
    if token:
        with _consumo_tokens_lock:
            _consumo_tokens[token] = (time.monotonic(), resp)
    return resp

#endregion

#region Rotas: Etiquetas da OF (QR assinado para baixa pelo APK)
# Analise de Ordens > Imprimir etiquetas: uma etiqueta por demanda DD da OF (todas, tambem servem de
# identificacao). O QR leva so "MZ1|E<empresa>|D<demanda>|O<num_ordem>|S<assinatura>": nenhuma senha e
# nenhuma quantidade (o APK busca o pendente ATUAL no servidor). A assinatura e' um HMAC-SHA256 (16 hex)
# com o segredo ETIQUETA_QR_SEGREDO do .env; sem ele, um segredo aleatorio e' gerado uma vez e guardado
# em data/etiquetas/qr_segredo.txt. Trocar o segredo invalida todas as etiquetas ja impressas.
ETIQUETA_QR_DIR = RAIZ_PROJETO / "data" / "etiquetas"
_ETQ_QR_RE = re.compile(r"^MZ1\|E(\d{1,4})\|D(\d{1,15})\|O([A-Za-z0-9_-]{1,32})\|S([0-9A-F]{16})$")
_etq_segredo = None
_etq_segredo_lock = threading.Lock()


def _etq_segredo_obter() -> bytes:
    global _etq_segredo
    with _etq_segredo_lock:
        if _etq_segredo is None:
            s = (os.environ.get("ETIQUETA_QR_SEGREDO") or "").strip()
            if not s:
                arq = ETIQUETA_QR_DIR / "qr_segredo.txt"
                if arq.exists():
                    s = arq.read_text(encoding="utf-8").strip()
                if not s:
                    ETIQUETA_QR_DIR.mkdir(parents=True, exist_ok=True)
                    s = secrets.token_hex(32)
                    arq.write_text(s, encoding="utf-8")
                    log_evento(f"Segredo das etiquetas (QR) gerado em {arq}", ip="servidor")
            _etq_segredo = s.encode("utf-8")
        return _etq_segredo


def _etq_assinar(corpo: str) -> str:
    return hmac.new(_etq_segredo_obter(), corpo.encode("utf-8"), hashlib.sha256).hexdigest()[:16].upper()


def _etq_qr_montar(empresa_id, demanda_id, num_ordem) -> str:
    corpo = f"MZ1|E{int(empresa_id)}|D{int(demanda_id)}|O{num_ordem}"
    return f"{corpo}|S{_etq_assinar(corpo)}"


def _etq_qr_ler(qr) -> dict:
    # Valida o texto lido do QR; levanta 400 se nao for etiqueta nossa ou se a assinatura nao bater.
    texto = str(qr or "").strip()
    m = _ETQ_QR_RE.match(texto)
    if not m:
        raise HTTPException(status_code=400, detail="Este QR não é uma etiqueta de OF do Gerenciador MAZI.")
    corpo = texto.rsplit("|S", 1)[0]
    if not hmac.compare_digest(m.group(4), _etq_assinar(corpo)):
        raise HTTPException(status_code=400, detail="Etiqueta com assinatura inválida (QR alterado ou de outro servidor).")
    return {"empresaId": int(m.group(1)), "demandaId": int(m.group(2)), "numOrdem": m.group(3)}


@app.get("/etiquetas", response_class=HTMLResponse)
def pagina_etiquetas():
    # Pagina de impressao (aberta pela Analise de Ordens): /etiquetas?ordem=<num>&empresa_id=<id>
    return _pagina(_WEB / "etiquetas" / "index.html")


@app.get("/api/etiquetas/ordem")
@rota_api
def etiquetas_ordem(num_ordem: str, empresa_id: int = 1):
    # Uma linha por demanda DD da OF, ja com o texto do QR assinado (o segredo nao sai do servidor).
    if not _NUM_ORDEM_RE.match(num_ordem or ""):
        raise HTTPException(status_code=400, detail="Número de ordem inválido.")
    with db_cursor() as (_conn, cursor):
        cabecalho, columns, rows = _consumo_ler_ordem(cursor, num_ordem, empresa_id)
    ix = {c: i for i, c in enumerate(columns)}
    itens = []
    for r in rows:
        itens.append({
            "demandaId": r[ix["DEMANDA_ID"]], "codItem": r[ix["COD_ITEM"]], "descricao": r[ix["DESC_TECNICA"]] or "",
            "mascara": r[ix["MASCARA"]] or "", "almox": r[ix["ALMOX"]] or "", "um": r[ix["UM"]] or "",
            "qtde": float(r[ix["QTDE"]] or 0), "qtdeRequisitada": float(r[ix["QTDE_REQUIS"]] or 0),
            "qtdePendente": float(r[ix["QTDE_PENDENTE"]] or 0), "final": int(r[ix["FINAL"]] or 0),
            "qr": _etq_qr_montar(empresa_id, r[ix["DEMANDA_ID"]], cabecalho["numOrdem"]),
        })
    return {"cabecalho": cabecalho, "itens": itens, "count": len(itens)}


@app.get("/api/consumo-componentes/demanda")
@rota_api
def consumo_componentes_demanda(qr: str):
    # Leitura do APK: valida o QR e devolve a situacao ATUAL da demanda (para a previa antes da baixa).
    q = _etq_qr_ler(qr)
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT D.ID, D.TIPO_DEMANDA, D.QTDE, NVL(D.QTDE_REQUIS, 0), NVL(D.QTDE_PENDENTE, 0), NVL(D.FINAL, 0),
                   I.COD_ITEM, I.DESC_TECNICA,
                   (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = D.TMASC_ITEM_ID) MASCARA,
                   (SELECT A.COD_ALMOX || ' - ' || A.DESCRICAO FROM FOCCO3I.TALMOXARIFADOS A WHERE A.ID = D.ALMOX_ID) ALMOX,
                   (SELECT tm.COD_UNID_MED
                      FROM FOCCO3I.TITENS_ESTOQUE te JOIN FOCCO3I.TUNID_MED tm ON (te.UNID_MED_ID = tm.ID)
                     WHERE te.ITEMPR_ID = P.ITEMPR_ID) UM,
                   NVL(CASE WHEN D.TMASC_ITEM_ID IS NULL THEN sldt.T_QTDE ELSE sldm.M_QTDE END, 0) ESTOQUE,
                   O.NUM_ORDEM, O.TIPO_ORDEM, NVL(O.FINAL, 0), O.QTDE_PENDENTE, IO.COD_ITEM, IO.DESC_TECNICA
              FROM FOCCO3I.TDEMANDAS D
              JOIN FOCCO3I.TORDENS O ON O.ID = D.ORDEM_ID
              JOIN FOCCO3I.TITENS_PLANEJAMENTO P ON P.ID = D.ITPL_ID
              JOIN FOCCO3I.TITENS_EMPR IE ON IE.ID = P.ITEMPR_ID
              JOIN FOCCO3I.TITENS I ON I.ID = IE.ITEM_ID
              JOIN FOCCO3I.TITENS_PLANEJAMENTO PO ON PO.ID = O.ITPL_ID
              JOIN FOCCO3I.TITENS_EMPR EO ON EO.ID = PO.ITEMPR_ID
              JOIN FOCCO3I.TITENS IO ON IO.ID = EO.ITEM_ID
              LEFT JOIN SLD_ESTQ_TOT sldt ON sldt.T_EMPR_ID = IE.EMPR_ID AND sldt.T_ITEM_ID = IE.ITEM_ID
              LEFT JOIN SLD_ESTQ_MASC sldm ON sldm.M_EMPR_ID = IE.EMPR_ID AND sldm.M_ITEM_ID = IE.ITEM_ID
                                          AND sldm.M_TMASC_ITEM_ID = D.TMASC_ITEM_ID
             WHERE D.ID = :demanda_id AND O.EMPR_ID = :empresa_id
        """), {"demanda_id": q["demandaId"], "empresa_id": q["empresaId"]})
        r = cursor.fetchone()
    if not r:
        raise HTTPException(status_code=404, detail="Demanda da etiqueta não existe mais no ERP.")
    (dem_id, tipo_dem, qtde, requis, pend, final, cod, desc, masc, almox, um, estoque,
     num_ordem, tipo_ordem, ordem_final, ordem_pend, cod_prod, desc_prod) = r
    if str(num_ordem) != q["numOrdem"]:
        raise HTTPException(status_code=409, detail=f"A demanda agora pertence à OF {num_ordem}, não à {q['numOrdem']} da etiqueta.")
    aberta = tipo_dem == "DD" and not final and not ordem_final and (pend or 0) > 0
    motivo = ("" if aberta else "OF encerrada." if ordem_final else
              "Componente já consumido por inteiro." if (final or (pend or 0) <= 0) else "Demanda não é um componente.")
    return {
        "empresaId": q["empresaId"], "demandaId": dem_id,
        "ordem": {"numOrdem": num_ordem, "tipoOrdem": tipo_ordem, "final": int(ordem_final),
                  "qtdePendente": float(ordem_pend or 0), "codItem": cod_prod, "descricao": desc_prod or ""},
        "codItem": cod, "descricao": desc or "", "mascara": masc or "", "almox": almox or "", "um": um or "",
        "qtde": float(qtde or 0), "qtdeRequisitada": float(requis or 0), "qtdePendente": float(pend or 0),
        "estoque": float(estoque or 0), "final": int(final),
        "podeConsumir": bool(aberta), "motivo": motivo, "consumoAtivo": bool(CONSUMO_USER and CONSUMO_PASS),
    }
#endregion

#region Rotas: Apontamento de ordens
# Relatorios > PPCP > Apontamento de Ordens (equivale a FPRD0201 do ERP): aponta a producao de uma operacao do
# roteiro da OF. Segunda rota que grava no Oracle (a outra e' o Consumo de Componentes) e usa o MESMO usuario de
# escrita (MAZI_CONSUMO, pool pequeno) - grants extras em schema.sql.
# Receita VALIDADA em experimentos na base de desenvolvimento (doc: Claude outputs/funcao-apontamento-ordens.md):
#   1) DB_MAN_ORDENS_MOVTO.DO_INSERT(TORDENS_MOVTO, LCTO nulo) grava o apontamento e o gatilho soma QTDE_ULT_OPER;
#   2) (refugo) INSERT em TORDENS_MOVTO_REF com motivo/causa;
#   3) FOCCO3I_PRODUCAO.INCLUI_BAIXA_AUTOMATICA_APONT(movto_id) baixa os componentes (TMOV_ESTQ 110, proporcional),
#      da entrada do produto (103, so as boas), atualiza TORDENS.QTDE_ENTREGUE/PENDENTE e TDEMANDAS, e preenche o LCTO.
# Estorno: FOCCO3I_PRODUCAO.EXCLUI_BAIXA_AUTOMATICA(movto_id) desfaz tudo E apaga o apontamento.
# NAO usar: ESTORNA_APONTAMENTO_OPER (trava na base de desenvolvimento) nem data futura (trava no DO_INSERT; bloqueada).
# Apontamento FINAL com quantidade menor que o saldo tambem travou na base de desenvolvimento, mas funcionou na
# homologacao (2026-12-10): liberado por padrao. APONT_PERMITE_FINAL_PARCIAL=0 volta a bloquear.
# Config opcional (.env): APONT_MAX_DIAS_RETRO (31), APONT_PERMITE_FINAL_PARCIAL (1), APONT_ESTORNO_QUALQUER (0).
APONT_ORIGEM = "MAZI_APONT"
APONT_CALL_TIMEOUT_MS = 45000
APONT_TIPOS_ORDEM = ("OFA", "OFM")
APONT_MAX_DIAS_RETRO = int(os.environ.get("APONT_MAX_DIAS_RETRO") or 31)
APONT_PERMITE_FINAL_PARCIAL = (os.environ.get("APONT_PERMITE_FINAL_PARCIAL") or "").strip() != "0"
APONT_ESTORNO_QUALQUER = (os.environ.get("APONT_ESTORNO_QUALQUER") or "") == "1"
_apont_tokens = {}  # token -> (instante, resposta); evita duplo clique / reenvio
_apont_tokens_lock = threading.Lock()

_APONT_PLSQL = """
DECLARE
  v          FOCCO3I.TORDENS_MOVTO%ROWTYPE;
  v_ord_id   NUMBER;  v_ord_final NUMBER;  v_tipo VARCHAR2(3);  v_empr NUMBER;
  v_rot_fin  NUMBER;  v_apont NUMBER;  v_origem VARCHAR2(1);  v_tempo_pad NUMBER;  v_homens NUMBER;
  v_atu      NUMBER;  v_erro VARCHAR2(4000);  v_lcto NUMBER;
BEGIN
  -- programa que aparece no USUARIO do estoque (a trigger TMOV_ESTQ_BEFINSUPD grava FF_SESSION.OBJECT || '#I#' || USUARIO);
  -- se falhar (ex.: sem EXECUTE em FF_SESSION) a gravacao segue, so' sem o nome do programa
  BEGIN FOCCO3I.FF_SESSION.SET_FORM('COLETOR'); EXCEPTION WHEN OTHERS THEN NULL; END;
  -- confere de novo, dentro da transacao, o que o front viu (a tela pode estar desatualizada)
  SELECT O.ID, O.FINAL, O.TIPO_ORDEM, O.EMPR_ID, R.FINAL, R.APONTAMENTO, OP.ORIGEM, NVL(R.TEMPO, 0), R.QTDE_HOMENS
    INTO v_ord_id, v_ord_final, v_tipo, v_empr, v_rot_fin, v_apont, v_origem, v_tempo_pad, v_homens
    FROM FOCCO3I.TORDENS_ROT R
    JOIN FOCCO3I.TORDENS O   ON O.ID  = R.ORDEM_ID
    JOIN FOCCO3I.TOPERACAO OP ON OP.ID = R.OPERACAO_ID
   WHERE R.ID = :rot_id;
  IF v_empr <> :empresa_id THEN RAISE_APPLICATION_ERROR(-20011, 'Operação de outra empresa.'); END IF;
  IF v_ord_final = 1 THEN RAISE_APPLICATION_ERROR(-20012, 'A OF já foi encerrada.'); END IF;
  IF v_tipo NOT IN ('OFA', 'OFM') THEN RAISE_APPLICATION_ERROR(-20013, 'Ordem ' || v_tipo || ': só OFA/OFM aceitam apontamento.'); END IF;
  IF v_rot_fin = 1 THEN RAISE_APPLICATION_ERROR(-20014, 'A operação já foi finalizada.'); END IF;
  IF v_origem = 'T' THEN RAISE_APPLICATION_ERROR(-20015, 'Operação de terceiro: o apontamento vem da entrada do serviço no ERP.'); END IF;
  IF v_apont <> 1 THEN RAISE_APPLICATION_ERROR(-20016, 'A operação não permite apontamento.'); END IF;

  v.ID            := FOCCO3I.SEQ_ID_TORDENS_MOVTO.NEXTVAL;
  v.QUANTIDADE    := :qtde;
  v.QTDE_REFUGO   := NULL;  -- NAO preencher: o INSERT em TORDENS_MOVTO_REF abaixo SOMA o refugo no apontamento (preencher dobrava)
  v.TIPO_APONT    := 'TP';
  v.FINAL         := :eh_final;
  v.DT_APONT      := :dt;
  v.TORDEN_ROT_ID := :rot_id;
  v.USUARIO       := :usuario;
  v.ORIGEM        := 'A';
  v.FUNC_ID       := :func_id;
  v.QTDE_HOMENS   := v_homens;
  v.TEMPO         := v_tempo_pad * :qtde * NVL(v_homens, 1);   -- regra observada em ~91% dos apontamentos do ERP
  v.LCTO          := NULL;                                      -- o pacote preenche com o LCTO da entrada 103
  FOCCO3I.DB_MAN_ORDENS_MOVTO.DO_INSERT(v);

  IF :refugo > 0 THEN
    INSERT INTO FOCCO3I.TORDENS_MOVTO_REF (ID, QTDE, ORDEM_MOVT_ID, TMOTIV_REF_ID, TCAUSA_REF_ID)
    VALUES (FOCCO3I.SEQ_ID_TORDENS_MOVTO_REF.NEXTVAL, :refugo, v.ID, :motivo_id, :causa_id);
  END IF;

  FOCCO3I.FOCCO3I_PRODUCAO.INCLUI_BAIXA_AUTOMATICA_APONT(v.ID, v_atu, v_erro);
  IF v_erro IS NOT NULL THEN RAISE_APPLICATION_ERROR(-20017, v_erro); END IF;

  SELECT LCTO INTO v_lcto FROM FOCCO3I.TORDENS_MOVTO WHERE ID = v.ID;
  :o_movto_id := v.ID;
  :o_lcto     := v_lcto;
END;
"""

_APONT_ESTORNO_PLSQL = """
DECLARE
  v_alert   FOCCO3I.FOCCO3I_PRODUCAO.TP_ALERT;
  v_erro    VARCHAR2(4000);
  v_usuario VARCHAR2(70);
  v_empr    NUMBER;
BEGIN
  BEGIN FOCCO3I.FF_SESSION.SET_FORM('COLETOR'); EXCEPTION WHEN OTHERS THEN NULL; END;
  SELECT M.USUARIO, O.EMPR_ID
    INTO v_usuario, v_empr
    FROM FOCCO3I.TORDENS_MOVTO M
    JOIN FOCCO3I.TORDENS_ROT R ON R.ID = M.TORDEN_ROT_ID
    JOIN FOCCO3I.TORDENS O     ON O.ID = R.ORDEM_ID
   WHERE M.ID = :movto_id;
  IF v_empr <> :empresa_id THEN RAISE_APPLICATION_ERROR(-20011, 'Apontamento de outra empresa.'); END IF;
  IF :so_da_tela = 1 AND SUBSTR(v_usuario, 1, LENGTH(:prefixo)) <> :prefixo THEN
    RAISE_APPLICATION_ERROR(-20018, 'Este apontamento não foi feito por esta tela: estorne pela FPRD0201 do ERP.');
  END IF;
  FOCCO3I.FOCCO3I_PRODUCAO.EXCLUI_BAIXA_AUTOMATICA(:movto_id, v_alert, v_erro);
  IF v_erro IS NOT NULL THEN RAISE_APPLICATION_ERROR(-20019, v_erro); END IF;
END;
"""


def _apont_num(valor, nome):
    try:
        n = float(str(valor).replace(",", "."))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail=f"{nome} deve ser numérico.")
    if not math.isfinite(n) or n < 0:
        raise HTTPException(status_code=400, detail=f"{nome} inválido.")
    return n


def _apont_fmt(n) -> str:
    return f"{float(n):.4f}".rstrip("0").rstrip(".") or "0"


def _apont_parse(body: dict, hoje: date | None = None) -> dict:
    # Normaliza e valida a ENTRADA (sem banco). O ERP aceita quantidade 0/negativa, apontamento sem funcionario e data
    # absurda (nos experimentos) e trava com data futura: a validacao e' nossa.
    hoje = hoje or date.today()
    try:
        rot_id = _int_obrig(body.get("rotId"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="rotId (operação) é obrigatório.")
    qtde = _apont_num(body.get("qtde") or 0, "Quantidade")
    refugo = _apont_num(body.get("refugo") or 0, "Refugo")
    if qtde + refugo <= 0:
        raise HTTPException(status_code=400, detail="Informe a quantidade produzida (ou o refugo).")
    try:
        func_id = _int_obrig(body.get("funcionarioId"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Informe o funcionário que apontou.")
    try:
        dt = date.fromisoformat(str(body.get("data") or "")[:10])
    except ValueError:
        raise HTTPException(status_code=400, detail="Data inválida (use AAAA-MM-DD).")
    if dt > hoje:
        raise HTTPException(status_code=400, detail="A data do apontamento não pode ser futura.")
    if dt < hoje - timedelta(days=APONT_MAX_DIAS_RETRO):
        raise HTTPException(status_code=400, detail=f"Data com mais de {APONT_MAX_DIAS_RETRO} dias no passado (o mês pode estar fechado no ERP).")
    motivo_id = causa_id = None
    if refugo > 0:
        try:
            motivo_id = _int_obrig(body.get("motivoId"))
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Informe o motivo do refugo.")
        if body.get("causaId") not in (None, "", 0, "0"):
            try:
                causa_id = _int_obrig(body.get("causaId"))
            except (TypeError, ValueError):
                raise HTTPException(status_code=400, detail="Causa do refugo inválida.")
    usuario = re.sub(r"[^\w .-]", "", str(body.get("usuario") or ""))[:30].strip()
    return {
        "rotId": rot_id, "qtde": qtde, "refugo": refugo, "funcionarioId": func_id, "data": dt,
        "final": bool(body.get("final")), "motivoId": motivo_id, "causaId": causa_id,
        "usuario": usuario, "token": str(body.get("token") or "")[:64],
    }


def _apont_saldos(qtde_of: float, roteiro: list) -> dict:
    # Quanto cada operacao ainda aceita. Usada pela tela E pela gravacao: o pacote do ERP aceita quantidade acima do
    # que as operacoes anteriores produziram (visto na homologacao em 2026-12-10), entao a trava e' nossa.
    # roteiro = [{rotId, seq, descricao, obrigatorio, apontamento, final, boas, refugo, n}]
    #   lote     = o que ainda pode chegar a operacao: qtde da OF - refugo anterior, limitado as boas de cada
    #              operacao anterior ja FINALIZADA (finalizou com menos, o resto nao vem mais)
    #   restante = lote - o ja apontado na propria operacao (apontar menos que isso com "Final" e' final parcial)
    #   saldo    = o que da' para apontar AGORA: restante, limitado as boas da operacao anterior
    # So' operacoes obrigatorias e com apontamento limitam a seguinte; o refugo de qualquer uma sai do lote.
    saldos = {}
    for op in roteiro:
        anteriores = sorted((a for a in roteiro if a["seq"] < op["seq"]), key=lambda a: a["seq"])
        lote, ref_ant, anterior = float(qtde_of), 0.0, None
        for a in anteriores:
            lote -= a["refugo"]
            ref_ant += a["refugo"]
            if a["obrigatorio"] == 1 and a["apontamento"] == 1:
                if a["final"] == 1 and a["n"] > 0:
                    lote = min(lote, a["boas"])
                # operacao finalizada sem nenhum apontamento nao tem quantidade para limitar
                if not (a["final"] == 1 and a["n"] == 0):
                    anterior = a
        proprio = op["boas"] + op["refugo"]
        restante = max(lote - proprio, 0.0)
        saldo = restante
        if anterior is not None:
            saldo = min(restante, max(anterior["boas"] - proprio, 0.0))
        if op["final"] == 1:
            saldo = restante = 0.0
        saldos[op["rotId"]] = {
            "saldo": round(saldo, 6), "restante": round(restante, 6), "refugoAnterior": ref_ant,
            "anterior": f"{anterior['seq']} {anterior['descricao']}".strip() if anterior is not None and saldo < restante - 1e-9 else "",
        }
    return saldos


def _apont_bloqueio(ordem: dict, rot: dict) -> str:
    # Motivo pelo qual a operacao NAO aceita apontamento ("" = aceita). Mesma regra da tela e da gravacao.
    if ordem["final"] == 1:
        return "OF encerrada."
    if ordem["tipo"] not in APONT_TIPOS_ORDEM:
        return f"Ordem {ordem['tipo']}: só OFA/OFM aceitam apontamento."
    if rot["final"] == 1:
        return "Operação já finalizada."
    if rot["origem"] == "T":
        return "Operação de terceiro: o apontamento vem da entrada do serviço no ERP."
    if rot["apontamento"] != 1:
        return "Operação sem apontamento no roteiro."
    if rot["saldo"] <= 1e-9:
        if rot.get("anterior"):
            return f"Aguardando a operação anterior ({rot['anterior']}): nada liberado para apontar."
        return "Sem saldo a apontar nesta operação."
    return ""


def _apont_validar_contexto(ordem: dict, rot: dict, p: dict) -> None:
    motivo = _apont_bloqueio(ordem, rot)
    if motivo:
        raise HTTPException(status_code=409, detail=motivo)
    total = p["qtde"] + p["refugo"]
    if total > rot["saldo"] + 1e-9:
        raise HTTPException(status_code=400, detail=f"Quantidade (boa + refugo = {_apont_fmt(total)}) maior que o saldo da operação ({_apont_fmt(rot['saldo'])}).")
    restante = rot.get("restante", rot["saldo"])
    if p["final"] and total < restante - 1e-9 and not APONT_PERMITE_FINAL_PARCIAL:
        raise HTTPException(status_code=400, detail=(
            "Apontamento FINAL com quantidade menor que o saldo está bloqueado neste servidor (APONT_PERMITE_FINAL_PARCIAL=0 no .env). "
            f"Aponte sem 'Final' ou informe tudo o que falta na operação ({_apont_fmt(restante)})."))


def _apont_ler_roteiro(cursor, ordem_id: int) -> list:
    # Todas as operacoes da OF com o total ja apontado: o saldo de uma depende das anteriores (_apont_saldos).
    cursor.execute("""
        SELECT R.ID, R.SEQ, OP.DESCRICAO, R.OBRIGATORIO, R.APONTAMENTO, R.FINAL,
               NVL(S.BOAS, 0), NVL(S.REF, 0), NVL(S.N, 0)
          FROM FOCCO3I.TORDENS_ROT R
          JOIN FOCCO3I.TOPERACAO OP ON OP.ID = R.OPERACAO_ID
          LEFT JOIN (SELECT TORDEN_ROT_ID, SUM(NVL(QUANTIDADE, 0)) BOAS, SUM(NVL(QTDE_REFUGO, 0)) REF, COUNT(*) N
                       FROM FOCCO3I.TORDENS_MOVTO
                      WHERE TORDEN_ROT_ID IN (SELECT ID FROM FOCCO3I.TORDENS_ROT WHERE ORDEM_ID = :ordem_id)
                      GROUP BY TORDEN_ROT_ID) S ON S.TORDEN_ROT_ID = R.ID
         WHERE R.ORDEM_ID = :ordem_id
         ORDER BY R.SEQ
    """, {"ordem_id": ordem_id})
    return [{"rotId": rid, "seq": seq, "descricao": desc or "", "obrigatorio": int(obrig or 0), "apontamento": int(apont or 0),
             "final": int(final or 0), "boas": float(boas or 0), "refugo": float(ref or 0), "n": int(n or 0)}
            for (rid, seq, desc, obrig, apont, final, boas, ref, n) in cursor.fetchall()]


def _apont_ler_contexto(cursor, rot_id: int, empresa_id: int):
    cursor.execute("""
        SELECT O.ID, O.NUM_ORDEM, O.TIPO_ORDEM, O.FINAL, O.QTDE, O.QTDE_PENDENTE,
               R.SEQ, R.FINAL, R.APONTAMENTO, OP.ORIGEM, OP.DESCRICAO
          FROM FOCCO3I.TORDENS_ROT R
          JOIN FOCCO3I.TORDENS O    ON O.ID  = R.ORDEM_ID
          JOIN FOCCO3I.TOPERACAO OP ON OP.ID = R.OPERACAO_ID
         WHERE R.ID = :rot_id AND O.EMPR_ID = :empresa_id
    """, {"rot_id": rot_id, "empresa_id": empresa_id})
    r = cursor.fetchone()
    if not r:
        raise HTTPException(status_code=404, detail="Operação não encontrada para essa empresa.")
    (oid, num, tipo, ofinal, oqtde, opend, seq, rfinal, rapont, origem, desc) = r
    ordem = {"id": oid, "numOrdem": num, "tipo": tipo, "final": int(ofinal or 0), "qtde": float(oqtde or 0), "pendente": float(opend or 0)}
    rot = {"seq": seq, "final": int(rfinal or 0), "apontamento": int(rapont or 0), "origem": origem or "", "descricao": desc or ""}
    rot.update(_apont_saldos(ordem["qtde"], _apont_ler_roteiro(cursor, oid))[rot_id])
    return ordem, rot


def _apont_traduzir_erro(e) -> HTTPException:
    msg = str(e)
    m = re.search(r"ORA-(\d{5})", msg)
    cod = int(m.group(1)) if m else 0
    if "DPY-4024" in msg or cod == 3156 or "call timeout" in msg.lower():
        return HTTPException(status_code=504, detail=(
            f"O ERP não respondeu em {APONT_CALL_TIMEOUT_MS // 1000} s e a gravação foi cancelada (nada foi gravado). "
            "Na base de desenvolvimento isso acontece com apontamento final parcial ou data atípica."))
    if cod == 1403:
        return HTTPException(status_code=404, detail="Apontamento/operação não encontrado (talvez já tenha sido estornado).")
    if 20011 <= cod <= 20019:
        return HTTPException(status_code=400 if cod == 20011 else 409, detail=_consumo_limpa_msg_erp(msg))
    if cod in (942, 1031, 6550) or "PLS-00201" in msg:
        return HTTPException(status_code=500, detail="O usuário de escrita não tem permissão suficiente no Oracle (rodar schema.sql): " + _consumo_limpa_msg_erp(msg))
    return _consumo_traduzir_erro(e)


@app.get("/api/apontamento/ordem")
@rota_api
def apontamento_ordem(num_ordem: str, empresa_id: int = 1):
    # OF + roteiro (com o que ja foi apontado e o saldo de cada operacao) + componentes + historico de apontamentos.
    if not _NUM_ORDEM_RE.match(num_ordem or ""):
        raise HTTPException(status_code=400, detail="Número de ordem inválido.")
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT O.ID, O.NUM_ORDEM, O.TIPO_ORDEM, O.SITUACAO, O.FINAL, Z.COD_ITEM, Z.ITEM_DESC_TECNICA, Z.COD_UNID_MED,
                   (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = O.TMASC_ITEM_ID) MASCARA,
                   O.QTDE, O.QTDE_ENTREGUE, O.QTDE_PENDENTE, O.QTDE_REFUGO, O.DT_INICIAL, O.DT_FINAL,
                   (SELECT A.COD_ALMOX || ' - ' || A.DESCRICAO FROM FOCCO3I.TALMOXARIFADOS A WHERE A.ID = O.ALMOX_ID) ALMOX
              FROM FOCCO3I.TORDENS O
              JOIN CLI_ITENS_VW Z ON Z.ITPL_ID = O.ITPL_ID
             WHERE O.NUM_ORDEM = :num_ordem AND O.EMPR_ID = :empresa_id
        """), {"num_ordem": num_ordem, "empresa_id": empresa_id})
        c = cursor.fetchone()
        if not c:
            raise HTTPException(status_code=404, detail="Ordem não encontrada para essa empresa/número.")
        (ordem_id, num, tipo, situacao, ofinal, cod_item, desc, um, masc, qtde, entregue, pendente, refugo, dt_ini, dt_fin, almox) = c
        ordem = {"id": ordem_id, "numOrdem": num, "tipo": tipo, "final": int(ofinal or 0), "qtde": float(qtde or 0), "pendente": float(pendente or 0)}

        cursor.execute("""
            SELECT R.ID, R.SEQ, OP.COD_OPERACAO, OP.DESCRICAO, CT.COD_CENTRO, CT.DESCRICAO, OP.ORIGEM, R.OBRIGATORIO, R.APONTAMENTO, R.FINAL,
                   NVL(S.BOAS, 0), NVL(S.REF, 0), NVL(S.N, 0), R.TEMPO, R.QTDE_HOMENS
              FROM FOCCO3I.TORDENS_ROT R
              JOIN FOCCO3I.TOPERACAO OP ON OP.ID = R.OPERACAO_ID
              LEFT JOIN FOCCO3I.TCENTROS_TRAB CT ON CT.ID = R.CENTR_TRAB_ID
              LEFT JOIN (SELECT TORDEN_ROT_ID, SUM(NVL(QUANTIDADE, 0)) BOAS, SUM(NVL(QTDE_REFUGO, 0)) REF, COUNT(*) N
                           FROM FOCCO3I.TORDENS_MOVTO
                          WHERE TORDEN_ROT_ID IN (SELECT ID FROM FOCCO3I.TORDENS_ROT WHERE ORDEM_ID = :ordem_id)
                          GROUP BY TORDEN_ROT_ID) S ON S.TORDEN_ROT_ID = R.ID
             WHERE R.ORDEM_ID = :ordem_id
             ORDER BY R.SEQ
        """, {"ordem_id": ordem_id})
        operacoes = []
        linhas_rot = cursor.fetchall()
        saldos = _apont_saldos(float(qtde or 0), [
            {"rotId": l[0], "seq": l[1], "descricao": l[3] or "", "obrigatorio": int(l[7] or 0), "apontamento": int(l[8] or 0),
             "final": int(l[9] or 0), "boas": float(l[10] or 0), "refugo": float(l[11] or 0), "n": int(l[12] or 0)}
            for l in linhas_rot])
        for (rot_id, seq, cod_op, desc_op, cod_ct, desc_ct, origem, obrig, apont, rfinal, boas, ref, n, tempo, homens) in linhas_rot:
            rot = {"seq": seq, "final": int(rfinal or 0), "apontamento": int(apont or 0), "origem": origem or "", **saldos[rot_id]}
            bloqueio = _apont_bloqueio(ordem, rot)
            operacoes.append({
                "rotId": rot_id, "seq": seq, "codOperacao": cod_op, "descOperacao": desc_op, "codCentro": cod_ct or "", "descCentro": desc_ct or "",
                "origem": origem or "", "obrigatorio": int(obrig or 0), "apontamento": int(apont or 0), "final": int(rfinal or 0),
                "apontado": float(boas or 0), "refugo": float(ref or 0), "refugoAnterior": rot["refugoAnterior"], "saldo": rot["saldo"], "restante": rot["restante"], "nApont": int(n or 0),
                "tempoPadrao": float(tempo or 0), "homens": float(homens) if homens is not None else None,
                "bloqueio": bloqueio, "apontavel": not bloqueio,
            })

        cursor.execute("""
            SELECT M.ID, M.TORDEN_ROT_ID, R.SEQ, OP.DESCRICAO, M.DT_APONT, M.QUANTIDADE, M.QTDE_REFUGO, M.FINAL, M.USUARIO, M.LCTO,
                   F.COD_FUNC, F.NOME,
                   (SELECT LISTAGG(REF.QTDE || ' ' || MR.DESCRICAO, '; ') WITHIN GROUP (ORDER BY REF.ID)
                      FROM FOCCO3I.TORDENS_MOVTO_REF REF
                      JOIN FOCCO3I.TMOTIVOS_REF MR ON MR.ID = REF.TMOTIV_REF_ID
                     WHERE REF.ORDEM_MOVT_ID = M.ID)
              FROM FOCCO3I.TORDENS_MOVTO M
              JOIN FOCCO3I.TORDENS_ROT R ON R.ID = M.TORDEN_ROT_ID
              JOIN FOCCO3I.TOPERACAO OP  ON OP.ID = R.OPERACAO_ID
              LEFT JOIN FOCCO3I.TFUNCIONARIOS F ON F.ID = M.FUNC_ID
             WHERE R.ORDEM_ID = :ordem_id
             ORDER BY M.DT_APONT DESC, M.ID DESC
             FETCH FIRST 60 ROWS ONLY
        """, {"ordem_id": ordem_id})
        historico = []
        for (mid, rot_id, seq, desc_op, dt_apont, q, qref, mfinal, usuario, lcto, cod_func, nome_func, refs) in cursor.fetchall():
            historico.append({
                "movtoId": mid, "rotId": rot_id, "seq": seq, "operacao": desc_op, "data": _fmt_data_br(dt_apont), "dataTs": _ts_ms(dt_apont),
                "qtde": float(q or 0), "refugo": float(qref or 0), "refugoMotivos": refs or "", "final": int(mfinal or 0),
                "usuario": usuario or "", "lcto": lcto, "codFunc": cod_func or "", "funcionario": nome_func or "",
                "estornavel": bool(APONT_ESTORNO_QUALQUER or (usuario or "").startswith(APONT_ORIGEM + "-")),
            })

        _cab, colunas, linhas = _consumo_ler_ordem(cursor, num_ordem, empresa_id)
    ix = {n: i for i, n in enumerate(colunas)}
    q_ordem = float(qtde or 0) or 1.0
    componentes = [{
        "demandaId": r[ix["DEMANDA_ID"]], "codItem": r[ix["COD_ITEM"]], "descricao": r[ix["DESC_TECNICA"]] or "", "mascara": r[ix["MASCARA"]] or "",
        "almox": r[ix["ALMOX"]] or "", "um": r[ix["UM"]] or "", "qtde": float(r[ix["QTDE"]] or 0), "requisitado": float(r[ix["QTDE_REQUIS"]] or 0),
        "pendente": float(r[ix["QTDE_PENDENTE"]] or 0), "estoque": float(r[ix["ESTOQUE"]] or 0), "final": int(r[ix["FINAL"]] or 0),
        "porUnidade": float(r[ix["QTDE"]] or 0) / q_ordem,
    } for r in linhas]
    return {
        "cabecalho": {
            "ordemId": ordem_id, "numOrdem": num, "tipoOrdem": tipo, "situacao": situacao, "final": int(ofinal or 0),
            "codItem": cod_item, "descricao": desc or "", "mascara": masc or "", "um": um or "", "almoxEntrada": almox or "",
            "qtde": float(qtde or 0), "qtdeEntregue": float(entregue or 0), "qtdePendente": float(pendente or 0), "qtdeRefugo": float(refugo or 0),
            "dtInicial": _fmt_data_br(dt_ini), "dtFinal": _fmt_data_br(dt_fin),
        },
        "operacoes": operacoes, "componentes": componentes, "historico": historico,
        "apontamentoAtivo": bool(CONSUMO_USER and CONSUMO_PASS),
        "regras": {"maxDiasRetro": APONT_MAX_DIAS_RETRO, "permiteFinalParcial": APONT_PERMITE_FINAL_PARCIAL, "estornoQualquer": APONT_ESTORNO_QUALQUER},
    }


@app.get("/api/apontamento/funcionarios")
@rota_api
def apontamento_funcionarios(empresa_id: int = 1):
    # Funcionarios ativos (SIT=1) da empresa COM a funcao FUNC no ERP (TFUNCOES), para o seletor "quem apontou" (TORDENS_MOVTO.FUNC_ID = TFUNCIONARIOS.ID).
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            SELECT F.ID, F.COD_FUNC, F.NOME FROM FOCCO3I.TFUNCIONARIOS F
             WHERE F.EMPR_ID = :empresa_id AND F.SIT = 1
               AND EXISTS (SELECT 1 FROM FOCCO3I.TFUNCOES X WHERE X.FUNC_ID = F.ID AND X.COD_FUNCAO = 'FUNC')
             ORDER BY F.NOME
        """, {"empresa_id": empresa_id})
        itens = [{"id": r[0], "cod": r[1], "nome": r[2]} for r in cursor.fetchall()]
    return {"itens": itens}


@app.get("/api/apontamento/refugo-opcoes")
@rota_api
def apontamento_refugo_opcoes(empresa_id: int = 1):
    # Motivos (TMOTIVOS_REF) e causas (TCAUSAS_REFUGO) de refugo da empresa.
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            SELECT ID, COD_MOT_DEF, DESCRICAO FROM FOCCO3I.TMOTIVOS_REF
             WHERE EMPR_ID = :empresa_id AND NVL(IND_ATIVO, 1) = 1 ORDER BY DESCRICAO
        """, {"empresa_id": empresa_id})
        motivos = [{"id": r[0], "cod": r[1], "descricao": r[2]} for r in cursor.fetchall()]
        cursor.execute("""
            SELECT ID, COD_CAUSA, DES_CAUSA FROM FOCCO3I.TCAUSAS_REFUGO WHERE EMPR_ID = :empresa_id ORDER BY DES_CAUSA
        """, {"empresa_id": empresa_id})
        causas = [{"id": r[0], "cod": r[1], "descricao": r[2]} for r in cursor.fetchall()]
    return {"motivos": motivos, "causas": causas}


@app.post("/api/apontamento/apontar")
@rota_api
def apontamento_apontar(body: dict, empresa_id: int = 1, x_focco_token: str | None = Header(default=None)):
    # body = {rotId, qtde, refugo, motivoId, causaId, funcionarioId, data (AAAA-MM-DD), final, token}. Exige o login do Focco
    # (header X-Focco-Token): o login validado vai em TORDENS_MOVTO.USUARIO como "MAZI_APONT-<LOGIN>" (o prefixo marca os
    # apontamentos feitos por esta tela, que sao os que ela pode estornar).
    papel = "focco"
    usuario_focco = login_focco.exigir_permissao(x_focco_token, login_focco.PROG_APONTAMENTO, descricao="Apontamento de Operações da Ordem")["login"]
    p = _apont_parse(body)
    p["usuario"] = usuario_focco
    token = p["token"]
    if token:
        agora = time.monotonic()
        with _apont_tokens_lock:
            for k in [k for k, v in _apont_tokens.items() if agora - v[0] > CONSUMO_TOKEN_TTL_S]:
                del _apont_tokens[k]
            if token in _apont_tokens:
                resp = dict(_apont_tokens[token][1])
                resp["repetido"] = True
                return resp
    with db_cursor() as (_conn, cursor):
        ordem, rot = _apont_ler_contexto(cursor, p["rotId"], empresa_id)
    _apont_validar_contexto(ordem, rot, p)

    pool = _consumo_pool_obter()
    conn = pool.acquire()
    try:
        conn.call_timeout = APONT_CALL_TIMEOUT_MS
        cur = conn.cursor()
        o_movto, o_lcto = cur.var(int), cur.var(int)
        try:
            cur.execute(_APONT_PLSQL, {
                "rot_id": p["rotId"], "empresa_id": empresa_id, "qtde": p["qtde"], "refugo": p["refugo"], "eh_final": 1 if p["final"] else 0,
                "dt": datetime.combine(p["data"], datetime.min.time()), "usuario": f"{APONT_ORIGEM}-{p['usuario'] or papel}"[:70],
                "func_id": p["funcionarioId"], "motivo_id": p["motivoId"], "causa_id": p["causaId"],
                "o_movto_id": o_movto, "o_lcto": o_lcto,
            })
            movto_id, lcto = o_movto.getvalue(0), o_lcto.getvalue(0)
            conn.commit()
            cur.execute("SELECT QTDE_ENTREGUE, QTDE_PENDENTE, FINAL FROM FOCCO3I.TORDENS WHERE ID = :id", {"id": ordem["id"]})
            entregue, pend, final_ordem = cur.fetchone()
        except oracledb.DatabaseError as e:
            erro_txt = str(e)
            timeout = "DPY-4024" in erro_txt or "ORA-03156" in erro_txt
            if timeout:  # conexao no meio de uma chamada cancelada: nao devolve ao pool
                try:
                    pool.drop(conn)
                except Exception:
                    pass
                conn = None
            else:
                try:
                    conn.rollback()
                except Exception:
                    pass
            log_evento(f"Apontamento RECUSADO rot={p['rotId']} qtde={p['qtde']} refugo={p['refugo']} final={p['final']} usuario={p['usuario']}: {erro_txt[:300]}", erro=True)
            raise _apont_traduzir_erro(e)
    finally:
        if conn is not None:
            _close_conn_seguro(conn)

    resp = {"ok": True, "movtoId": movto_id, "lcto": lcto, "qtde": p["qtde"], "refugo": p["refugo"], "final": p["final"],
            "ordem": {"qtdeEntregue": float(entregue or 0), "qtdePendente": float(pend or 0), "final": int(final_ordem or 0)}}
    log_evento(f"Apontamento OK rot={p['rotId']} ordem={ordem['numOrdem']} qtde={p['qtde']} refugo={p['refugo']} final={p['final']} usuario={p['usuario']} papel={papel} movto={movto_id} lcto={lcto}", ip="servidor")
    if token:
        with _apont_tokens_lock:
            _apont_tokens[token] = (time.monotonic(), resp)
    return resp


@app.post("/api/apontamento/estornar")
@rota_api
def apontamento_estornar(body: dict, empresa_id: int = 1, x_focco_token: str | None = Header(default=None)):
    # body = {movtoId}. Desfaz o apontamento inteiro (movimentos de estoque + o proprio apontamento) pelo
    # EXCLUI_BAIXA_AUTOMATICA. Por padrao so' os feitos por esta tela (usuario MAZI_APONT-...). Exige o login do Focco.
    papel = "focco"
    usuario = login_focco.exigir_permissao(x_focco_token, login_focco.PROG_APONTAMENTO, descricao="Apontamento de Operações da Ordem")["login"]
    try:
        movto_id = _int_obrig(body.get("movtoId"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="movtoId é obrigatório.")
    pool = _consumo_pool_obter()
    conn = pool.acquire()
    try:
        conn.call_timeout = APONT_CALL_TIMEOUT_MS
        cur = conn.cursor()
        try:
            cur.execute(_APONT_ESTORNO_PLSQL, {
                "movto_id": movto_id, "empresa_id": empresa_id, "so_da_tela": 0 if APONT_ESTORNO_QUALQUER else 1, "prefixo": APONT_ORIGEM + "-",
            })
            conn.commit()
            cur.execute("SELECT COUNT(*) FROM FOCCO3I.TORDENS_MOVTO WHERE ID = :id", {"id": movto_id})
            ainda = cur.fetchone()[0]
        except oracledb.DatabaseError as e:
            erro_txt = str(e)
            if "DPY-4024" in erro_txt or "ORA-03156" in erro_txt:
                try:
                    pool.drop(conn)
                except Exception:
                    pass
                conn = None
            else:
                try:
                    conn.rollback()
                except Exception:
                    pass
            log_evento(f"Estorno de apontamento RECUSADO movto={movto_id} usuario={usuario}: {erro_txt[:300]}", erro=True)
            raise _apont_traduzir_erro(e)
    finally:
        if conn is not None:
            _close_conn_seguro(conn)
    if ainda:
        raise HTTPException(status_code=409, detail="O ERP não removeu o apontamento (confira na FPRD0201).")
    log_evento(f"Estorno de apontamento OK movto={movto_id} usuario={usuario} papel={papel}", ip="servidor")
    return {"ok": True, "movtoId": movto_id}
#endregion

#region Rotas: Carga Máquina
ORIGEM_OPERACAO_MAP = {"I": "Interno", "T": "Terceiro"}

@app.get("/api/carga-maquina/ordens")
@rota_api
def carga_maquina_ordens(empresa_id: int = 1, x_senha_faturamento: str | None = Header(default=None)):
    # Gerar (calcular) a Carga Maquina exige a mesma senha do Faturamento
    _exigir_senha_faturamento_mensal(x_senha_faturamento)
    # Fonte de dados do modulo Carga Maquina (agendamento fill-forward por
    # centro de trabalho): todas as ordens de producao abertas da empresa,
    # cada uma com seu roteiro completo (TORDENS_ROT) e, por operacao, os
    # componentes que ela consome (TORDENS_CON -> TDEMANDAS), usados no
    # calculo de disponibilidade de material. Endpoint "bulk" (3 queries,
    # zero N+1) porque a tela precisa do roteiro de TODAS as ordens abertas
    # de uma vez so para rodar o agendamento - diferente de
    # /api/ordens-producao/detalhe, que busca sob demanda pra UMA ordem
    # (e inclui apontamentos, que aqui não interessam).
    #
    # TORDENS_CON.TORDEN_ROT_ID e a FK que amarra um componente a operacao
    # especifica que o consome (join com TORDENS_ROT.ID) - ao contrario do
    # endpoint de detalhe, que usa TDEMANDAS "achatado" sem essa quebra.
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes("""
            SELECT o.ID, o.NUM_ORDEM, o.TIPO_ORDEM, o.SITUACAO,
                   z.COD_ITEM, z.ITEM_DESC_TECNICA, z.COD_UNID_MED,
                   o.TMASC_ITEM_ID,
                   o.QTDE, o.QTDE_ENTREGUE, o.QTDE_PENDENTE, o.QTDE_REFUGO,
                   o.DT_INICIAL, o.DT_FINAL
              FROM FOCCO3I.TORDENS o
              JOIN CLI_ITENS_VW z ON z.ITPL_ID = o.ITPL_ID
             WHERE o.EMPR_ID = :empresa_id
               AND o.FINAL = 0
               AND o.TIPO_ORDEM <> 'OFE'
             ORDER BY o.DT_INICIAL
        """), {"empresa_id": empresa_id})
        cab_rows = cursor.fetchall()

        ordens_por_id = {}
        ordem_ids = []
        for row in cab_rows:
            (oid, num_ordem, tipo_ordem, situacao, cod_item, desc_tecnica, cod_unid_med,
             tmasc_item_id, qtde, qtde_entregue, qtde_pendente, qtde_refugo,
             dt_inicial, dt_final) = row
            ordem = {
                "id": str(oid),
                "numOrdem": num_ordem,
                "tipoOrdem": tipo_ordem,
                "codItem": cod_item,
                "mascaraId": str(tmasc_item_id) if tmasc_item_id else "",
                "descricao": desc_tecnica,
                "unidMed": cod_unid_med or "",
                "qtde": float(qtde or 0),
                "qtdeEntregue": float(qtde_entregue or 0),
                "qtdeRefugo": float(qtde_refugo or 0),
                "qtdePendente": float(qtde_pendente or 0),
                "situacao": SITUACAO_ORDEM_MAP.get(situacao, situacao),
                "dtInicial": _fmt_data_br(dt_inicial),
                "dtFinal": _fmt_data_br(dt_final),
                "dtInicialTs": _ts_ms(dt_inicial),
                "dtFinalTs": _ts_ms(dt_final),
                "roteiro": [],
            }
            ordens_por_id[oid] = ordem
            ordem_ids.append(oid)

        if not ordem_ids:
            return {"ordens": [], "count": 0}

        cursor.execute("""
            SELECT r.ORDEM_ID, r.ID, r.SEQ, op.COD_OPERACAO, op.DESCRICAO, op.ORIGEM,
                   ct.COD_CENTRO, ct.DESCRICAO, r.TEMPO, r.TEMPO_PREPAR, um.COD_UNID_MED
              FROM FOCCO3I.TORDENS_ROT r
              JOIN FOCCO3I.TORDENS o ON o.ID = r.ORDEM_ID
              JOIN FOCCO3I.TOPERACAO op ON op.ID = r.OPERACAO_ID
              LEFT JOIN FOCCO3I.TCENTROS_TRAB ct ON ct.ID = r.CENTR_TRAB_ID
              LEFT JOIN FOCCO3I.TUNID_MED um ON um.ID = r.UNID_MED_ID
             WHERE o.EMPR_ID = :empresa_id
               AND o.FINAL = 0
               AND o.TIPO_ORDEM <> 'OFE'
             ORDER BY r.ORDEM_ID, r.SEQ
        """, {"empresa_id": empresa_id})
        rot_rows = cursor.fetchall()

        roteiro_por_id = {}
        for row in rot_rows:
            (ordem_id, rot_id, seq, cod_operacao, desc_operacao, origem,
             cod_centro, desc_centro, tempo, tempo_prepar, unid_med) = row
            ordem = ordens_por_id.get(ordem_id)
            if ordem is None:
                continue
            op = {
                "rotId": str(rot_id),
                "seq": seq,
                "codOperacao": cod_operacao,
                "descOperacao": desc_operacao,
                "origem": ORIGEM_OPERACAO_MAP.get(origem, origem or ""),
                "codCentro": cod_centro or "",
                "descCentro": desc_centro or "",
                "tempo": float(tempo or 0),
                "tempoPreparo": float(tempo_prepar or 0),
                "unidMed": unid_med or "",
                "componentes": [],
            }
            roteiro_por_id[rot_id] = op
            ordem["roteiro"].append(op)

        cursor.execute("""
            SELECT co.TORDEN_ROT_ID, i.COD_ITEM, i.DESC_TECNICA, d.TMASC_ITEM_ID,
                   (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = d.TMASC_ITEM_ID) MASCARA,
                   um.COD_UNID_MED, d.QTDE, d.QTDE_REQUIS, d.QTDE_PENDENTE
              FROM FOCCO3I.TORDENS_CON co
              JOIN FOCCO3I.TDEMANDAS d ON d.ID = co.DEMANDA_ID
              JOIN FOCCO3I.TORDENS o ON o.ID = d.ORDEM_ID
              JOIN FOCCO3I.TITENS_PLANEJAMENTO p ON p.ID = d.ITPL_ID
              JOIN FOCCO3I.TITENS_EMPR ie ON ie.ID = p.ITEMPR_ID
              JOIN FOCCO3I.TITENS i ON i.ID = ie.ITEM_ID
              LEFT JOIN FOCCO3I.TITENS_ESTOQUE iest ON iest.ITEMPR_ID = ie.ID
              LEFT JOIN FOCCO3I.TUNID_MED um ON um.ID = iest.UNID_MED_ID
             WHERE o.EMPR_ID = :empresa_id
               AND o.FINAL = 0
               AND o.TIPO_ORDEM <> 'OFE'
        """, {"empresa_id": empresa_id})
        comp_rows = cursor.fetchall()

        for row in comp_rows:
            (tordem_rot_id, cod_item, desc_tecnica, tmasc_item_id, mascara,
             unid_med, qtde, qtde_requis, qtde_pendente) = row
            op = roteiro_por_id.get(tordem_rot_id)
            if op is None:
                continue
            op["componentes"].append({
                "codItem": cod_item,
                "mascaraId": str(tmasc_item_id) if tmasc_item_id else "",
                "descItem": desc_tecnica,
                "unidMed": unid_med or "",
                "qtdeNecessaria": float(qtde or 0),
                "qtdeRequisitada": float(qtde_requis or 0),
                "qtdePendenteNecessidade": float(qtde_pendente or 0),
                "mascaraDesc": mascara or "",
            })

        ordens = [ordens_por_id[oid] for oid in ordem_ids]
        return {"ordens": ordens, "count": len(ordens)}

@app.get("/api/carga-maquina/config")
@rota_api
def carga_maquina_config_obter():
    # Config compartilhada (turnos/feriados/tempospadrão/recursosCentros),
    # ver CONFIG_PATH/_config_cache no
    # topo do arquivo. Devolve o dict inteiro; chave ausente = frontend usa
    # seu proprio default (mesmo padrão de antes, quando vinha do IndexedDB).
    with _config_lock:
        return dict(_config_cache)

@app.put("/api/carga-maquina/config")
@rota_api
def carga_maquina_config_salvar(body: dict, x_senha_faturamento: str | None = Header(default=None)):
    # Grava UMA chave por vez (corpo {"chave": ..., "valor": ...}), espelhando
    # a assinatura de CC.configSet no frontend - evita que uma aba sobrescreva
    # com um payload parcial/desatualizado as outras chaves salvas por outra aba.
    chave = body.get("chave")
    if not chave:
        raise HTTPException(status_code=400, detail="Campo 'chave' é obrigatório.")
    # Toda chave (turnos, feriados, recursosCentros, temposPadrao) altera o cálculo de todos:
    # exige a mesma senha do cálculo.
    _exigir_senha_faturamento_mensal(x_senha_faturamento)
    with _config_lock:
        _config_cache[chave] = body.get("valor")
        _save_config(_config_cache)
        return dict(_config_cache)

# ---------------------------------------------------------------------------
# Resultado do calculo da Carga Maquina (snapshot "atual" + cenarios)
# ---------------------------------------------------------------------------
CARGA_DADOS_DIR = RAIZ_PROJETO / "data" / "carga-maquina"
_dados_carga_lock = threading.Lock()
_ID_CENARIO_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

def _dir_carga_empresa(empresa_id: int) -> Path:
    return CARGA_DADOS_DIR / str(int(empresa_id))

def _gravar_json_atomico(caminho: Path, dado):
    caminho.parent.mkdir(parents=True, exist_ok=True)
    tmp = caminho.with_suffix(caminho.suffix + ".tmp")
    # separators compactos: o snapshot pode ter milhares de operacoes.
    tmp.write_text(json.dumps(dado, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(caminho)

def _ler_json(caminho: Path, padrao: Any = None) -> Any:
    if not caminho.exists():
        return padrao
    try:
        return json.loads(caminho.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return padrao

def _validar_id_cenario(cenario_id: str):
    if not _ID_CENARIO_RE.match(cenario_id or "") or cenario_id == "_indice":
        raise HTTPException(status_code=400, detail="Id de cenário inválido.")

@app.get("/api/carga-maquina/snapshot")
@rota_api
def carga_maquina_snapshot_obter(empresa_id: int = 1):
    # Devolve o registro salvo ({id, operacoes, meta}) ou null se ainda nao ha.
    with _dados_carga_lock:
        return _ler_json(_dir_carga_empresa(empresa_id) / "snapshot.json", None)

@app.put("/api/carga-maquina/snapshot")
@rota_api
def carga_maquina_snapshot_salvar(body: dict, empresa_id: int = 1):
    if not isinstance(body.get("operacoes"), list):
        raise HTTPException(status_code=400, detail="Campo 'operacoes' (lista) é obrigatório.")
    body["id"] = "atual"
    body["salvoNoServidorEm"] = int(time.time() * 1000)
    with _dados_carga_lock:
        _gravar_json_atomico(_dir_carga_empresa(empresa_id) / "snapshot.json", body)
    return {"ok": True, "salvoNoServidorEm": body["salvoNoServidorEm"]}

@app.get("/api/carga-maquina/cenarios")
@rota_api
def carga_maquina_cenarios_listar(empresa_id: int = 1):
    # So metadados (id, nome, criadoEm, totalOperacoes), mais novo primeiro.
    with _dados_carga_lock:
        indice = _ler_json(_dir_carga_empresa(empresa_id) / "cenarios" / "_indice.json", {})
    return sorted(indice.values(), key=lambda c: c.get("criadoEm") or 0, reverse=True)

@app.get("/api/carga-maquina/cenarios/{cenario_id}")
@rota_api
def carga_maquina_cenario_obter(cenario_id: str, empresa_id: int = 1):
    _validar_id_cenario(cenario_id)
    with _dados_carga_lock:
        cenario = _ler_json(_dir_carga_empresa(empresa_id) / "cenarios" / f"{cenario_id}.json", None)
    if cenario is None:
        raise HTTPException(status_code=404, detail="Cenário não encontrado.")
    return cenario

@app.put("/api/carga-maquina/cenarios/{cenario_id}")
@rota_api
def carga_maquina_cenario_salvar(cenario_id: str, body: dict, empresa_id: int = 1):
    _validar_id_cenario(cenario_id)
    if not isinstance(body.get("operacoes"), list) or not body.get("nome"):
        raise HTTPException(status_code=400, detail="Campos 'nome' e 'operacoes' são obrigatórios.")
    body["id"] = cenario_id
    pasta = _dir_carga_empresa(empresa_id) / "cenarios"
    with _dados_carga_lock:
        _gravar_json_atomico(pasta / f"{cenario_id}.json", body)
        indice = _ler_json(pasta / "_indice.json", {})
        indice[cenario_id] = {
            "id": cenario_id,
            "nome": body.get("nome"),
            "criadoEm": body.get("criadoEm"),
            "totalOperacoes": body.get("totalOperacoes", len(body["operacoes"])),
        }
        _gravar_json_atomico(pasta / "_indice.json", indice)
    return {"ok": True}

@app.delete("/api/carga-maquina/cenarios/{cenario_id}")
@rota_api
def carga_maquina_cenario_excluir(cenario_id: str, empresa_id: int = 1):
    _validar_id_cenario(cenario_id)
    pasta = _dir_carga_empresa(empresa_id) / "cenarios"
    with _dados_carga_lock:
        arq = pasta / f"{cenario_id}.json"
        if arq.exists():
            # Move em vez de apagar: protege contra exclusao acidental.
            lixeira = pasta / "_excluidos"
            lixeira.mkdir(parents=True, exist_ok=True)
            arq.replace(lixeira / f"{cenario_id}_{int(time.time())}.json")
        indice = _ler_json(pasta / "_indice.json", {})
        if indice.pop(cenario_id, None) is not None:
            _gravar_json_atomico(pasta / "_indice.json", indice)
    return {"ok": True}
#endregion

#region Rotas: Calendário de Máquinas (PPCP)
# Acompanha a produção das máquinas do PCP contra um PLANO congelado ("snap").
# - Snap: foto das ordens ABERTAS (FINAL=0) dos itens configurados, com o ID da ordem, a quantidade
#   pendente e o prazo do ERP (dtFinal) no momento da gravação. O plano de cada ordem é o dtFinal gravado
#   (a Carga Máquina NÃO entra aqui: suas datas ainda precisam de refinamento).
#   Vários snaps (cenários) por empresa em data/calendario-maquinas/<empresa_id>/snaps/<id>.json +
#   _indice.json; excluir move para snaps/_excluidos/. "Gerar" cria um snap novo (nome livre) ou, com
#   snap_id, ACUMULA ordens novas num snap existente (ordem já gravada mantém o gravadoEm original).
#   Snap legado: o antigo ordens.json (um só por empresa) vira o snap "snap_legado" na primeira leitura.
# - Realizado: apontamentos da ÚLTIMA operação do roteiro (TORDENS_MOVTO) - TORDENS.DT_ENTREGA só guarda
#   a última entrega, não serve para o dia a dia.
# - Fora do plano: apontamentos (a partir do dia do snap) de ordens dos mesmos itens que NÃO estão no snap
#   - inclusive ordens abertas e já encerradas (OFE) entre dois snaps, que o Gerar nunca enxerga.
# - Preços: data/calendario-maquinas/<empresa_id>/precos.json (semente da tabela de 13/08/2026 na empresa 1),
#   editado em Configurações > Calendário de Máquinas; base da estimativa de faturamento no front.
# A lista de máquinas fica em .../<empresa_id>/itens.json. Gerar, excluir snap e salvar lista/preços
# exigem a mesma senha do faturamento/cálculo (X-Senha-Faturamento).
MAQUINAS_DADOS_DIR = RAIZ_PROJETO / "data" / "calendario-maquinas"
# Semente da empresa 1, usada só enquanto itens.json não existe (lista passada pelo PCP em 2026-10-20).
ITENS_PADRAO_MAQUINAS = [
    "APOLO", "CMH16", "CSC12T", "CSM12T", "CSPHM60T", "CTC", "CTC2", "DAM3T", "DEHM32T",
    "DEHPM32T", "DPM3.1T", "DPR7", "DPSB16T", "DRM3.1T", "EPHM20/10T", "ESTM24", "FCM14",
    "HERCULES", "MAP55/21 DUPLA", "MAP55/21 SIMPLES", "MGHM32T", "MGM32T", "MHPM32T 500MM",
    "MHPM32T 600MM", "MP130", "MP60MAXX", "MP95 SLIM", "MPR11", "MPRE15", "MSR1", "RFLE3100G3K",
    "SHM20T", "TITAN",
]
MAX_ITENS_MAQUINAS = 300

# Tabela de preços "Máquinas - Vigência 13 Agosto 2026" (PJ contribuinte de ICMS), frete não incluso.
PRECOS_VIGENCIA_PADRAO = "2026-08-13"
# DEHM32T/DEHPM32T têm 3 variantes (400/500/600) na tabela e um só código no ERP: a marcada como
# padrão (500) é a usada na estimativa; MP60 MAXX 360 e TITAN KLL não têm código no ERP.
PRECOS_PADRAO_MAQUINAS = [
    # (codigo na tabela, codigo no ERP, descricao, IPI %, NCM, a vista, 1+3, 1+6, 1+9, 1+12, padrao p/ estimativa)
    ('MAP55/21 DUPLA', 'MAP55/21 DUPLA', 'Arqueadora de Molas Dupla Ação', 0.0, '84624900', 18730.0, 19740.0, 20530.0, 21340.0, 22190.0, False),
    ('MAP55/21 SIMPLES', 'MAP55/21 SIMPLES', 'Arqueadora de Molas Simples Ação', 0.0, '84624900', 18855.0, 19870.0, 20660.0, 21490.0, 22340.0, False),
    ('MAN 40', 'MAN40', 'Arqueadora de Molas', 0.0, '84624900', 30220.0, 31850.0, 33120.0, 34440.0, 35800.0, False),
    ('CMH 16', 'CMH16', 'Carrinho com Morsa Hidráulica', 0.0, '84798999', 6845.0, 7210.0, 7500.0, 7800.0, 8110.0, False),
    ('CSM 12T', 'CSM12T', 'Sacador de Feixe de Molas', 0.0, '84798999', 4580.0, 4830.0, 5020.0, 5220.0, 5430.0, False),
    ('MP60 MAXX', 'MP60MAXX', 'Desparafusadeira MP60 MAXX', 0.0, '84798999', 13870.0, 14620.0, 15200.0, 15810.0, 16430.0, False),
    ('MP60 MAXX 360', None, 'Desparafusadeira MAP60 com Giro 360', 0.0, '84798999', 14950.0, 15760.0, 16390.0, 17040.0, 17710.0, False),
    ('MP95 SLIM', 'MP95 SLIM', 'Desparafusadeira MP95 SLIM', 0.0, '84798999', 14670.0, 15460.0, 16080.0, 16720.0, 17380.0, False),
    ('MP 130 TOP', 'MP130', 'Desparafusadeira MP130 TOP', 0.0, '84798999', 16895.0, 17800.0, 18520.0, 19250.0, 20020.0, False),
    ('MPR11', 'MPR11', 'Rebitadeira Pneumática', 0.0, '84624900', 7620.0, 8030.0, 8350.0, 8680.0, 9030.0, False),
    ('DPR7', 'DPR7', 'Rebitadeira Pneumática de Bancada', 0.0, '84624900', 5785.0, 6100.0, 6340.0, 6590.0, 6850.0, False),
    ('MPRE 15', 'MPRE15', 'Rebitadeira Eletrohidráulica', 0.0, '84624900', 11375.0, 11990.0, 12470.0, 12960.0, 13480.0, False),
    ('DPM3.1T', 'DPM3.1T', 'Dispositivo de Rebitagem', 0.0, '84624900', 1000.0, 1050.0, 1100.0, 1140.0, 1180.0, False),
    ('CSC12T', 'CSC12T', 'Sacador de Caixa de Transmissão', 0.0, '84798999', 6225.0, 6560.0, 6820.0, 7090.0, 7370.0, False),
    ('DPSB 16T', 'DPSB16T', 'Sacador de Buchas', 0.0, '84798999', 7000.0, 7380.0, 7670.0, 7980.0, 8290.0, False),
    ('SHM 20T', 'SHM20T', 'Sacador Multifuncional', 0.0, '84798999', 8550.0, 9010.0, 9370.0, 9740.0, 10130.0, False),
    ('SPHM 60T', 'SPHM60T', 'Sacador Pino Manga Eixo', 0.0, '84798999', 9060.0, 9550.0, 9930.0, 10320.0, 10730.0, False),
    ('CSPHM 60T', 'CSPHM60T', 'Carrinho c/ Sacador Pino Manga de Eixo', 0.0, '84798999', 11550.0, 12170.0, 12660.0, 13160.0, 13680.0, False),
    ('TITAN', 'TITAN', 'Sacador de Pino Manga Eixo Universal', 0.0, '84798999', 9300.0, 9800.0, 10190.0, 10600.0, 11020.0, False),
    ('TITAN KLL', None, 'Sacador de Pino Manga Eixo Universal + KLL', 0.0, '84798999', 14950.0, 15760.0, 16390.0, 17040.0, 17710.0, False),
    ('HERCULES', 'HERCULES', 'Sacador de Buchas Hidropneumático', 0.0, '84798999', 9000.0, 9480.0, 9860.0, 10260.0, 10660.0, False),
    ('APOLO', 'APOLO', 'Sacador de Terminal da Barra de Direção', 0.0, '84798999', 5300.0, 5590.0, 5810.0, 6040.0, 6280.0, False),
    ('MSR1', 'MSR1', 'Sacador de Rodados', 0.0, '84798999', 3600.0, 3790.0, 3950.0, 4100.0, 4260.0, False),
    ('ESTM24', 'ESTM24', 'Sacador de Tambor de Freio', 0.0, '84798999', 5600.0, 5900.0, 6140.0, 6380.0, 6630.0, False),
    ('FCM14', 'FCM14', 'Furadeira de Chassis', 0.0, '84592900', 11215.0, 11820.0, 12290.0, 12780.0, 13290.0, False),
    ('EPHM 20/10T', 'EPHM20/10T', 'Esticador Puxador Hidráulico', 0.0, '84798999', 4840.0, 5100.0, 5300.0, 5520.0, 5730.0, False),
    ('ASRM 22', 'ASRM22', 'Alinhador de Semi Reboque', 5.2, '82079000', 5265.0, 5550.0, 5770.0, 6000.0, 6240.0, False),
    ('CTC2', 'CTC2', 'Chave Transmissão - 36 mm', 5.2, '82041100', 2400.0, 2530.0, 2630.0, 2740.0, 2840.0, False),
    ('CTC', 'CTC', 'Chave Transmissão - 38 mm', 5.2, '82041100', 2400.0, 2530.0, 2630.0, 2740.0, 2840.0, False),
    ('MGHM 32T', 'MGHM32T', 'Macaco Garrafa Hidropneumático', 0.0, '84254200', 1865.0, 1970.0, 2040.0, 2130.0, 2210.0, False),
    ('MGM 32T', 'MGM32T', 'Macaco Garrafa Hidráulico', 0.0, '84254200', 1430.0, 1510.0, 1570.0, 1630.0, 1690.0, False),
    ('DEHPM32T 400', 'DEHPM32T', 'Dispositivo Elevação Hidropneumático', 0.0, '84254200', 3750.0, 3950.0, 4110.0, 4270.0, 4440.0, False),
    ('DEHPM32T 500', 'DEHPM32T', 'Dispositivo Elevação Hidropneumático', 0.0, '84254200', 4025.0, 4240.0, 4410.0, 4590.0, 4770.0, True),
    ('DEHPM32T 600', 'DEHPM32T', 'Dispositivo Elevação Hidropneumático', 0.0, '84254200', 4095.0, 4320.0, 4490.0, 4670.0, 4850.0, False),
    ('DEHM32T 400', 'DEHM32T', 'Dispositivo Elevação Hidráulico', 0.0, '84254200', 2375.0, 2500.0, 2600.0, 2710.0, 2810.0, False),
    ('DEHM32T 500', 'DEHM32T', 'Dispositivo Elevação Hidráulico', 0.0, '84254200', 2525.0, 2660.0, 2770.0, 2880.0, 2990.0, True),
    ('DEHM32T 600', 'DEHM32T', 'Dispositivo Elevação Hidráulico', 0.0, '84254200', 2750.0, 2900.0, 3010.0, 3130.0, 3260.0, False),
]
PRECOS_COLUNAS = ("avista", "p3", "p6", "p9", "p12")   # À vista, 1+3, 1+6, 1+9, 1+12
MAX_PRECOS_MAQUINAS = 500

def _caminho_itens_maquinas(empresa_id: int) -> Path:
    return MAQUINAS_DADOS_DIR / str(int(empresa_id)) / "itens.json"

def _caminho_precos_maquinas(empresa_id: int) -> Path:
    return MAQUINAS_DADOS_DIR / str(int(empresa_id)) / "precos.json"

def _caminho_ordens_legado(empresa_id: int) -> Path:
    return MAQUINAS_DADOS_DIR / str(int(empresa_id)) / "ordens.json"

def _pasta_snaps(empresa_id: int) -> Path:
    return MAQUINAS_DADOS_DIR / str(int(empresa_id)) / "snaps"

def _binds_lista(prefixo: str, valores: list) -> tuple[str, dict]:
    # ":p0, :p1, ..." + dict de binds, para IN com lista variável.
    nomes = [f"{prefixo}{i}" for i in range(len(valores))]
    return ", ".join(":" + n for n in nomes), dict(zip(nomes, valores))

def _data_iso(v):
    return v.strftime("%Y-%m-%d") if v is not None else None

def _num(v):
    return float(v) if v is not None else None

def _codigos_maquinas(empresa_id: int) -> list[str]:
    with _dados_carga_lock:
        salvo = _ler_json(_caminho_itens_maquinas(empresa_id), None)
    if salvo is None:
        return list(ITENS_PADRAO_MAQUINAS) if int(empresa_id) == 1 else []
    return [i["cod"] for i in salvo.get("itens") or []]

def _descricoes_itens(cursor, empresa_id: int, codigos: list[str]) -> dict:
    # {COD_ITEM: descrição} só dos códigos que existem na empresa.
    if not codigos:
        return {}
    in_itens, binds = _binds_lista("c", codigos)
    binds["empresa_id"] = empresa_id
    cursor.execute(montar_ctes(f"""
        SELECT DISTINCT COD_ITEM, ITEM_DESC_TECNICA
          FROM CLI_ITENS_VW
         WHERE EMPR_ID = :empresa_id
           AND COD_ITEM IN ({in_itens})
    """), binds)
    return {cod: desc for (cod, desc) in cursor.fetchall()}

@app.get("/api/calendario-maquinas/itens")
@rota_api
def calendario_maquinas_itens(empresa_id: int = 1):
    # Lista configurada (com descrição). Sem itens.json ainda, devolve a semente da empresa.
    codigos = _codigos_maquinas(empresa_id)
    with db_cursor() as (_conn, cursor):
        descricoes = _descricoes_itens(cursor, empresa_id, codigos)
    return {"itens": [{"cod": c, "descricao": descricoes.get(c)} for c in codigos]}

@app.put("/api/calendario-maquinas/itens")
@rota_api
def calendario_maquinas_itens_salvar(body: dict, empresa_id: int = 1,
                                     x_senha_faturamento: str | None = Header(default=None)):
    _exigir_senha_faturamento_mensal(x_senha_faturamento)
    brutos = body.get("itens")
    if not isinstance(brutos, list):
        raise HTTPException(status_code=400, detail="Campo 'itens' (lista de códigos) é obrigatório.")
    codigos = []
    for c in brutos:
        c = str(c or "").strip()
        if c and c not in codigos:
            codigos.append(c)
    if len(codigos) > MAX_ITENS_MAQUINAS:
        raise HTTPException(status_code=400, detail=f"No máximo {MAX_ITENS_MAQUINAS} itens.")
    with db_cursor() as (_conn, cursor):
        descricoes = _descricoes_itens(cursor, empresa_id, codigos)
    invalidos = [c for c in codigos if c not in descricoes]
    if invalidos:
        raise HTTPException(status_code=400, detail="Código(s) inexistente(s) nesta empresa: " + ", ".join(invalidos))
    itens = [{"cod": c, "descricao": descricoes[c]} for c in sorted(codigos)]
    with _dados_carga_lock:
        _gravar_json_atomico(_caminho_itens_maquinas(empresa_id), {
            "itens": itens, "atualizadoEm": datetime.now().isoformat(timespec="seconds"),
        })
    return {"itens": itens}

# ---- Preços (base da estimativa de faturamento) -----------------------------------------------------
def _precos_padrao_maquinas() -> dict:
    itens = []
    for (cod, cod_erp, desc, ipi, ncm, *precos, padrao) in PRECOS_PADRAO_MAQUINAS:
        itens.append({"cod": cod, "codErp": cod_erp, "descricao": desc, "ipi": ipi, "ncm": ncm,
                      "padrao": padrao, "precos": dict(zip(PRECOS_COLUNAS, precos))})
    return {"vigencia": PRECOS_VIGENCIA_PADRAO, "colunaReferencia": "avista", "itens": itens, "atualizadoEm": None}

def _normalizar_precos(body: dict) -> dict:
    # Valida o corpo do PUT e devolve o dict a gravar. Levanta 400 com mensagem clara.
    coluna = body.get("colunaReferencia", "avista")
    if coluna not in PRECOS_COLUNAS:
        raise HTTPException(status_code=400, detail="colunaReferencia inválida (use: " + ", ".join(PRECOS_COLUNAS) + ").")
    brutos = body.get("itens")
    if not isinstance(brutos, list):
        raise HTTPException(status_code=400, detail="Campo 'itens' (lista de preços) é obrigatório.")
    if len(brutos) > MAX_PRECOS_MAQUINAS:
        raise HTTPException(status_code=400, detail=f"No máximo {MAX_PRECOS_MAQUINAS} itens.")
    vigencia = str(body.get("vigencia") or "").strip()[:10] or None
    itens, vistos, com_padrao = [], set(), set()
    for b in brutos:
        if not isinstance(b, dict):
            raise HTTPException(status_code=400, detail="Item de preço inválido.")
        cod = str(b.get("cod") or "").strip()
        if not cod:
            raise HTTPException(status_code=400, detail="Todo item precisa de código.")
        if cod in vistos:
            raise HTTPException(status_code=400, detail=f"Código repetido na tabela: {cod}.")
        vistos.add(cod)
        cod_erp = str(b.get("codErp") or "").strip() or None
        precos = {}
        for col in PRECOS_COLUNAS:
            v = (b.get("precos") or {}).get(col)
            if v is None or v == "":
                precos[col] = None
                continue
            try:
                v = float(v)
            except (TypeError, ValueError):
                raise HTTPException(status_code=400, detail=f"Preço inválido em {cod} ({col}).")
            if not math.isfinite(v) or v < 0:
                raise HTTPException(status_code=400, detail=f"Preço inválido em {cod} ({col}).")
            precos[col] = round(v, 2)
        if precos[coluna] is None:
            raise HTTPException(status_code=400, detail=f"{cod}: falta o preço da coluna de referência ({coluna}).")
        padrao = bool(b.get("padrao"))
        if padrao and cod_erp:
            if cod_erp in com_padrao:
                padrao = False          # só uma variante "padrão" por código do ERP
            com_padrao.add(cod_erp)
        try:
            ipi = round(float(b.get("ipi") or 0), 2)
        except (TypeError, ValueError):
            ipi = 0.0
        itens.append({"cod": cod, "codErp": cod_erp, "descricao": str(b.get("descricao") or "").strip(),
                      "ipi": ipi, "ncm": str(b.get("ncm") or "").strip(), "padrao": padrao, "precos": precos})
    return {"vigencia": vigencia, "colunaReferencia": coluna, "itens": itens,
            "atualizadoEm": datetime.now().isoformat(timespec="seconds")}

@app.get("/api/calendario-maquinas/precos")
@rota_api
def calendario_maquinas_precos(empresa_id: int = 1):
    # Preços gravados; sem precos.json, a semente da empresa 1 (tabela de 13/08/2026) ou lista vazia.
    with _dados_carga_lock:
        salvo = _ler_json(_caminho_precos_maquinas(empresa_id), None)
    if salvo is not None:
        return salvo
    if int(empresa_id) == 1:
        return _precos_padrao_maquinas()
    return {"vigencia": None, "colunaReferencia": "avista", "itens": [], "atualizadoEm": None}

@app.put("/api/calendario-maquinas/precos")
@rota_api
def calendario_maquinas_precos_salvar(body: dict, empresa_id: int = 1,
                                      x_senha_faturamento: str | None = Header(default=None)):
    _exigir_senha_faturamento_mensal(x_senha_faturamento)
    dado = _normalizar_precos(body)
    with _dados_carga_lock:
        _gravar_json_atomico(_caminho_precos_maquinas(empresa_id), dado)
    return dado

# ---- Snaps (planos congelados) ----------------------------------------------------------------------
def _validar_id_snap(snap_id: str):
    if not _ID_CENARIO_RE.match(snap_id or "") or snap_id == "_indice":
        raise HTTPException(status_code=400, detail="Id de snap inválido.")

def _meta_snap(snap: dict) -> dict:
    return {"id": snap["id"], "nome": snap.get("nome"), "criadoEm": snap.get("criadoEm"),
            "atualizadoEm": snap.get("atualizadoEm"), "totalOrdens": len(snap.get("ordens") or [])}

def _migrar_snap_legado(empresa_id: int):
    # Chamar sob _dados_carga_lock. Cria snaps/_indice.json (e o snap "snap_legado") uma única vez:
    # o ordens.json antigo permanece no disco, intacto.
    pasta = _pasta_snaps(empresa_id)
    if (pasta / "_indice.json").exists():
        return
    indice = {}
    legado = _ler_json(_caminho_ordens_legado(empresa_id), None)
    if legado and legado.get("ordens"):
        ordens = legado["ordens"]
        criado = min((o.get("gravadoEm") or "" for o in ordens if o.get("gravadoEm")), default=None)
        snap = {"id": "snap_legado", "nome": "Snap acumulado (migrado)", "criadoEm": criado or legado.get("atualizadoEm"),
                "atualizadoEm": legado.get("atualizadoEm"), "ordens": ordens}
        _gravar_json_atomico(pasta / "snap_legado.json", snap)
        indice["snap_legado"] = _meta_snap(snap)
    _gravar_json_atomico(pasta / "_indice.json", indice)

def _indice_snaps(empresa_id: int) -> dict:
    with _dados_carga_lock:
        _migrar_snap_legado(empresa_id)
        return _ler_json(_pasta_snaps(empresa_id) / "_indice.json", {})

def _ler_snap(empresa_id: int, snap_id: str | None):
    # Snap pedido, ou o mais recente se snap_id vier vazio. None se não houver nenhum.
    indice = _indice_snaps(empresa_id)
    if snap_id:
        sid: str = snap_id
    else:
        if not indice:
            return None
        sid = max(indice.values(), key=lambda m: m.get("criadoEm") or "")["id"]
    _validar_id_snap(sid)
    with _dados_carga_lock:
        snap = _ler_json(_pasta_snaps(empresa_id) / f"{sid}.json", None)
    if snap is None:
        raise HTTPException(status_code=404, detail="Snap não encontrado.")
    return snap

def _ordens_abertas_maquinas(cursor, empresa_id: int, codigos: list[str]) -> list:
    in_itens, binds = _binds_lista("c", codigos)
    binds["empresa_id"] = empresa_id
    cursor.execute(montar_ctes(f"""
        SELECT o.ID, o.NUM_ORDEM, o.TIPO_ORDEM, z.COD_ITEM, z.ITEM_DESC_TECNICA, z.COD_UNID_MED,
               o.QTDE, o.QTDE_PENDENTE, o.QTDE_ENTREGUE, o.DT_EMISSAO, o.DT_FINAL
          FROM FOCCO3I.TORDENS o
          JOIN CLI_ITENS_VW z ON z.ITPL_ID = o.ITPL_ID
         WHERE o.EMPR_ID = :empresa_id
           AND o.FINAL = 0
           AND z.COD_ITEM IN ({in_itens})
         ORDER BY z.COD_ITEM, o.DT_EMISSAO
    """), binds)
    return cursor.fetchall()

@app.get("/api/calendario-maquinas/snaps")
@rota_api
def calendario_maquinas_snaps(empresa_id: int = 1):
    # Metadados dos snaps (mais recente primeiro). Lista vazia se nunca gerou.
    indice = _indice_snaps(empresa_id)
    return {"snaps": sorted(indice.values(), key=lambda m: m.get("criadoEm") or "", reverse=True)}

@app.post("/api/calendario-maquinas/gerar")
@rota_api
def calendario_maquinas_gerar(empresa_id: int = 1, nome: str | None = None, snap_id: str | None = None,
                              x_senha_faturamento: str | None = Header(default=None)):
    # Sem snap_id: cria um snap NOVO (nome livre, padrão "Snap dd/mm/aaaa hh:mm"). Com snap_id: acumula
    # no snap existente só as ordens abertas que ainda não estão nele (as já gravadas não mudam).
    _exigir_senha_faturamento_mensal(x_senha_faturamento)
    codigos = _codigos_maquinas(empresa_id)
    if not codigos:
        raise HTTPException(status_code=400, detail="Nenhuma máquina configurada (Configurações > Calendário de Máquinas).")
    if snap_id:
        _validar_id_snap(snap_id)
    with db_cursor() as (_conn, cursor):
        rows = _ordens_abertas_maquinas(cursor, empresa_id, codigos)

    agora_dt = datetime.now()
    agora = agora_dt.isoformat(timespec="seconds")
    novas = 0
    with _dados_carga_lock:
        _migrar_snap_legado(empresa_id)
        pasta = _pasta_snaps(empresa_id)
        indice = _ler_json(pasta / "_indice.json", {})
        if snap_id:
            snap = _ler_json(pasta / f"{snap_id}.json", None)
            if snap is None:
                raise HTTPException(status_code=404, detail="Snap não encontrado.")
        else:
            nome_final = (nome or "").strip()[:80] or "Snap " + agora_dt.strftime("%d/%m/%Y %H:%M")
            snap = {"id": f"snap_{int(time.time() * 1000)}", "nome": nome_final, "criadoEm": agora, "ordens": []}
        ja_gravadas = {o["id"] for o in snap["ordens"]}
        for (oid, num, tipo, cod, desc, um, qtde, pend, ent, emi, fim) in rows:
            if oid in ja_gravadas:
                continue
            snap["ordens"].append({
                "id": oid, "numOrdem": num, "tipoOrdem": tipo,
                "codItem": cod, "descricao": desc, "um": um, "qtde": _num(qtde),
                "qtdePendenteGravacao": _num(pend), "qtdeEntregueGravacao": _num(ent),
                "dtEmissao": _data_iso(emi), "dtFinal": _data_iso(fim), "gravadoEm": agora,
            })
            novas += 1
        snap["atualizadoEm"] = agora
        _gravar_json_atomico(pasta / f"{snap['id']}.json", snap)
        indice[snap["id"]] = _meta_snap(snap)
        _gravar_json_atomico(pasta / "_indice.json", indice)
        meta = indice[snap["id"]]
    return {"ok": True, "novas": novas, "total": meta["totalOrdens"], "snap": meta}

@app.delete("/api/calendario-maquinas/snaps/{snap_id}")
@rota_api
def calendario_maquinas_snap_excluir(snap_id: str, empresa_id: int = 1,
                                     x_senha_faturamento: str | None = Header(default=None)):
    _exigir_senha_faturamento_mensal(x_senha_faturamento)
    _validar_id_snap(snap_id)
    with _dados_carga_lock:
        _migrar_snap_legado(empresa_id)
        pasta = _pasta_snaps(empresa_id)
        arq = pasta / f"{snap_id}.json"
        if arq.exists():
            # Move em vez de apagar: protege contra exclusão acidental (mesmo padrão dos cenários).
            lixeira = pasta / "_excluidos"
            lixeira.mkdir(parents=True, exist_ok=True)
            arq.replace(lixeira / f"{snap_id}_{int(time.time())}.json")
        indice = _ler_json(pasta / "_indice.json", {})
        if indice.pop(snap_id, None) is not None:
            _gravar_json_atomico(pasta / "_indice.json", indice)
    return {"ok": True}

def _desde_do_snap(snap: dict) -> datetime:
    # Dia (00:00) a partir do qual um apontamento fora do snap conta como "fora do plano".
    bruto = str(snap.get("criadoEm") or "")[:10]
    try:
        return datetime.strptime(bruto, "%Y-%m-%d")
    except ValueError:
        return datetime.now() - timedelta(days=30)

def _apontamentos_fora_do_snap(cursor, empresa_id: int, codigos: list[str], ids_snap: set, desde: datetime) -> list:
    # Produção (última operação do roteiro) de ordens dos itens configurados que NÃO estão no snap.
    # Inclui ordens encerradas (OFE) e de qualquer tipo. A soma por ordem/dia é feita numa subconsulta
    # ANTES de juntar com CLI_ITENS_VW, para uma duplicidade na view nunca dobrar a quantidade.
    if not codigos:
        return []
    in_itens, binds = _binds_lista("c", codigos)
    binds["empresa_id"] = empresa_id
    binds["desde"] = desde
    cursor.execute(montar_ctes(f"""
        SELECT o.ID, o.NUM_ORDEM, o.TIPO_ORDEM, o.FINAL, z.COD_ITEM, z.ITEM_DESC_TECNICA,
               o.QTDE, o.DT_EMISSAO, o.DT_FINAL, a.DIA, a.QTDE_APONT
          FROM (SELECT r.ORDEM_ID, TRUNC(m.DT_APONT) DIA, SUM(m.QUANTIDADE) QTDE_APONT
                  FROM FOCCO3I.TORDENS_ROT r
                  JOIN FOCCO3I.TORDENS_MOVTO m ON m.TORDEN_ROT_ID = r.ID
                 WHERE m.DT_APONT >= :desde
                   AND r.SEQ = (SELECT MAX(r2.SEQ) FROM FOCCO3I.TORDENS_ROT r2 WHERE r2.ORDEM_ID = r.ORDEM_ID)
                 GROUP BY r.ORDEM_ID, TRUNC(m.DT_APONT)) a
          JOIN FOCCO3I.TORDENS o ON o.ID = a.ORDEM_ID
          JOIN CLI_ITENS_VW z ON z.ITPL_ID = o.ITPL_ID
         WHERE o.EMPR_ID = :empresa_id
           AND z.COD_ITEM IN ({in_itens})
         ORDER BY a.DIA, z.COD_ITEM
    """), binds)
    saida = []
    for (oid, num, tipo, final, cod, desc, qtde, emi, fim, dia, q) in cursor.fetchall():
        if oid in ids_snap or not q or q <= 0:
            continue
        saida.append({"ordemId": oid, "numOrdem": num, "tipoOrdem": tipo, "final": final, "codItem": cod,
                      "descricao": desc, "qtdeOrdem": _num(qtde), "dtEmissao": _data_iso(emi),
                      "dtFinal": _data_iso(fim), "data": _data_iso(dia), "qtde": _num(q)})
    return saida

@app.get("/api/calendario-maquinas/dados")
@rota_api
def calendario_maquinas_dados(empresa_id: int = 1, snap_id: str | None = None):
    # Snap (o pedido ou o mais recente) + status atual de cada ordem + produção por dia + apontamentos
    # fora do plano. null se nunca gerou.
    snap = _ler_snap(empresa_id, snap_id)
    if not snap:
        return None
    ordens = snap.get("ordens") or []
    status = {}
    producao = []
    ids = [o["id"] for o in ordens]
    codigos = _codigos_maquinas(empresa_id)
    with db_cursor() as (_conn, cursor):
        for i in range(0, len(ids), 1000):
            in_ids, binds = _binds_lista("o", ids[i:i + 1000])
            cursor.execute(f"""
                SELECT ID, FINAL, TIPO_ORDEM, QTDE, QTDE_ENTREGUE, QTDE_PENDENTE
                  FROM FOCCO3I.TORDENS
                 WHERE ID IN ({in_ids})
            """, binds)
            for (oid, final, tipo, qtde, ent, pend) in cursor.fetchall():
                status[oid] = {"final": final, "tipoOrdemAtual": tipo, "qtdeAtual": _num(qtde),
                               "qtdeEntregueAtual": _num(ent), "qtdePendenteAtual": _num(pend)}
            cursor.execute(f"""
                SELECT r.ORDEM_ID, TRUNC(m.DT_APONT), SUM(m.QUANTIDADE)
                  FROM FOCCO3I.TORDENS_ROT r
                  JOIN FOCCO3I.TORDENS_MOVTO m ON m.TORDEN_ROT_ID = r.ID
                 WHERE r.ORDEM_ID IN ({in_ids})
                   AND r.SEQ = (SELECT MAX(r2.SEQ) FROM FOCCO3I.TORDENS_ROT r2
                                 WHERE r2.ORDEM_ID = r.ORDEM_ID)
                 GROUP BY r.ORDEM_ID, TRUNC(m.DT_APONT)
                 ORDER BY 2
            """, binds)
            producao.extend({"ordemId": oid, "data": _data_iso(dt), "qtde": _num(q)}
                            for (oid, dt, q) in cursor.fetchall())
        fora = _apontamentos_fora_do_snap(cursor, empresa_id, codigos, set(ids), _desde_do_snap(snap))
    for o in ordens:
        o.update(status.get(o["id"], {}))
    return {"snap": _meta_snap(snap), "atualizadoEm": snap.get("atualizadoEm"), "ordens": ordens,
            "producao": producao, "foraDoPlano": fora}

# --- Posição das máquinas (grade Estoque / OF / Vendas / Desejado / Projeção, com drill por máscara) ---
# Estoque = SÓ o depósito escolhido (a tela escolhe "EXPEDICAO MAQUINAS"); OF e vendas não dependem de depósito.
# "Desejado" = quantidade que o PCP quer ter em estoque de cada máquina+máscara; fica em
# data/calendario-maquinas/<empresa_id>/desejado.json (lista [{cod, tmascId, mascara, qtde}]; tmascId 0 = sem máscara)
# e só é gravado com a senha (X-Senha-Faturamento), como o resto do Calendário de Máquinas.
MAX_DESEJADO_QTDE = 1_000_000

def _caminho_desejado_maquinas(empresa_id: int) -> Path:
    return MAQUINAS_DADOS_DIR / str(int(empresa_id)) / "desejado.json"

def _ler_desejado_maquinas(empresa_id: int) -> dict:
    # {(cod, tmasc_id): {"cod", "tmascId", "mascara", "qtde"}}
    with _dados_carga_lock:
        bruto = _ler_json(_caminho_desejado_maquinas(empresa_id), {}) or {}
    saida = {}
    for it in bruto.get("itens") or []:
        try:
            saida[(str(it["cod"]), int(it.get("tmascId") or 0))] = {
                "cod": str(it["cod"]), "tmascId": int(it.get("tmascId") or 0),
                "mascara": it.get("mascara"), "qtde": float(it["qtde"])}
        except (KeyError, TypeError, ValueError):
            continue
    return saida

@app.put("/api/calendario-maquinas/desejado")
@rota_api
def calendario_maquinas_desejado_salvar(body: dict, empresa_id: int = 1,
                                        x_senha_faturamento: str | None = Header(default=None)):
    # Upsert só das linhas enviadas ({"itens": [{cod, tmascId, mascara, qtde}]}); qtde nula/vazia remove a linha.
    _exigir_senha_faturamento_mensal(x_senha_faturamento)
    brutos = body.get("itens")
    if not isinstance(brutos, list) or not brutos:
        raise HTTPException(status_code=400, detail="Campo 'itens' (lista) é obrigatório.")
    validos = set(_codigos_maquinas(empresa_id))
    novos = []
    for it in brutos:
        cod = str((it or {}).get("cod") or "").strip()
        if cod not in validos:
            raise HTTPException(status_code=400, detail=f"Máquina fora da lista do Calendário: {cod or '(vazio)'}")
        try:
            tmasc = int(it.get("tmascId") or 0)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail=f"Máscara inválida em {cod}.")
        qtde = it.get("qtde")
        if qtde in (None, ""):
            novos.append((cod, tmasc, None, None))
            continue
        try:
            q = float(qtde)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail=f"Quantidade inválida em {cod}.")
        if not (0 <= q <= MAX_DESEJADO_QTDE):          # também recusa NaN/infinito
            raise HTTPException(status_code=400, detail=f"Quantidade fora do intervalo (0 a {MAX_DESEJADO_QTDE}) em {cod}.")
        novos.append((cod, tmasc, q, (str(it.get("mascara") or "").strip() or None)))
    caminho = _caminho_desejado_maquinas(empresa_id)
    with _dados_carga_lock:
        bruto = _ler_json(caminho, {}) or {}
        atual = {}
        for it in bruto.get("itens") or []:
            try:
                atual[(str(it["cod"]), int(it.get("tmascId") or 0))] = it
            except (KeyError, TypeError, ValueError):
                continue
        for cod, tmasc, q, masc in novos:
            if q is None:
                atual.pop((cod, tmasc), None)
            else:
                atual[(cod, tmasc)] = {"cod": cod, "tmascId": tmasc, "mascara": masc, "qtde": q}
        _gravar_json_atomico(caminho, {"itens": list(atual.values()), "atualizadoEm": datetime.now().isoformat(timespec="seconds")})
    return {"ok": True, "gravados": len(novos)}

@app.get("/api/calendario-maquinas/posicao")
@rota_api
def calendario_maquinas_posicao(almox_id: int, empresa_id: int = 1):
    # Uma máquina por código da lista do Calendário (na ordem dela), com uma linha por máscara em "mascaras".
    #   estoque  = saldo do depósito almox_id (SLD_ESTQ - sem o filtro "disponível" das CTEs _TOT/_MASC,
    #              porque o depósito foi escolhido de propósito)
    #   ofAberta = QTDE_PENDENTE das ordens de fabricação abertas (tipo ORD da view de planejamento)
    #   vendas   = pedidos de venda em aberto, LIBERADOS + BLOQUEADOS (PDV_LIB + PDV_BLQ), por decisão do PCP
    #   desejado = desejado.json
    #   projecao = estoque + ofAberta - vendas - desejado   (>= 0 = dentro do planejado)
    # Máquina da lista que não existe no ERP vem zerada e sem descrição. tmascId 0 = item sem máscara.
    codigos = _codigos_maquinas(empresa_id)
    if not codigos:
        return {"almoxId": almox_id, "maquinas": []}
    in_itens, binds = _binds_lista("c", codigos)
    binds["empresa_id"] = empresa_id
    with db_cursor() as (_conn, cursor):
        cursor.execute(montar_ctes(f"""
            SELECT civ.COD_ITEM, x.TMASC_ITEM_ID, MAX(mi.MASCARA),
                   SUM(CASE WHEN x.TIPO = 'ORD' THEN x.QTDE END),
                   SUM(CASE WHEN x.TIPO IN ('PDV_LIB', 'PDV_BLQ') THEN x.QTDE END)
              FROM MAZ_PLANEJAMENTO_PRODUCAO_VW x
              JOIN CLI_ITENS_VW civ ON x.ITEMPR_ID = civ.ITEMPR_ID
              LEFT JOIN FOCCO3I.TMASC_ITEM mi ON mi.ID = x.TMASC_ITEM_ID
             WHERE x.EMPR_ID = :empresa_id
               AND civ.COD_ITEM IN ({in_itens})
             GROUP BY civ.COD_ITEM, x.TMASC_ITEM_ID
        """), binds)
        mov = cursor.fetchall()
        cursor.execute(montar_ctes(f"""
            SELECT i.COD_ITEM, s.S_TMASC_ITEM_ID, MAX(mi.MASCARA), SUM(s.S_QTDE)
              FROM (SELECT DISTINCT COD_ITEM, ITEM_ID
                      FROM CLI_ITENS_VW
                     WHERE EMPR_ID = :empresa_id
                       AND COD_ITEM IN ({in_itens})) i
              JOIN SLD_ESTQ s ON s.S_EMPR_ID = :empresa_id AND s.S_ITEM_ID = i.ITEM_ID
                             AND s.S_ALMOX_ID = :almox_id
              LEFT JOIN FOCCO3I.TMASC_ITEM mi ON mi.ID = s.S_TMASC_ITEM_ID
             GROUP BY i.COD_ITEM, s.S_TMASC_ITEM_ID
        """), {**binds, "almox_id": almox_id})
        est = cursor.fetchall()
        descricoes = _descricoes_itens(cursor, empresa_id, codigos)
    # (cod, tmasc) -> linha; as três fontes entram pela mesma chave
    linhas = {}
    def _linha(cod, tmasc, mascara=None):
        k = (cod, int(tmasc or 0))
        l = linhas.setdefault(k, {"tmascId": k[1], "mascara": None, "estoque": 0.0, "ofAberta": 0.0, "vendas": 0.0, "desejado": 0.0})
        if mascara and not l["mascara"]:
            l["mascara"] = mascara
        return l
    for (cod, tm, masc, of, vd) in mov:
        l = _linha(cod, tm, masc)
        l["ofAberta"] += _num(of) or 0.0
        l["vendas"] += _num(vd) or 0.0
    for (cod, tm, masc, q) in est:
        _linha(cod, tm, masc)["estoque"] += _num(q) or 0.0
    for (cod, tm), d in _ler_desejado_maquinas(empresa_id).items():
        if cod in codigos:
            _linha(cod, tm, d.get("mascara"))["desejado"] += d["qtde"]
    maquinas = []
    for cod in codigos:
        masks = [l for (c, _), l in linhas.items() if c == cod]
        if not masks:
            masks = [_linha(cod, 0)]
        masks.sort(key=lambda l: (l["tmascId"] != 0, l["mascara"] or ""))
        for l in masks:
            l["projecao"] = l["estoque"] + l["ofAberta"] - l["vendas"] - l["desejado"]
        tot = {k: sum(l[k] for l in masks) for k in ("estoque", "ofAberta", "vendas", "desejado", "projecao")}
        maquinas.append({"cod": cod, "descricao": descricoes.get(cod), **tot, "mascaras": masks})
    return {"almoxId": almox_id, "maquinas": maquinas}
#endregion

#region Nome empresas
@app.get("/api/empresas")
@rota_api
def listar_empresas():
    with db_cursor() as (_conn, cursor):
        cursor.execute("""
            SELECT COD_EMP AS id,
                  COALESCE(NOME_FAN, RAZAO_SOCIAL) AS nome
            FROM FOCCO3I.TEMPRESAS
            WHERE COD_EMP IN (1, 3, 5)
            ORDER BY COD_EMP
        """)
        rows = [{"id": int(r[0]), "nome": r[1]} for r in cursor.fetchall()]
    return rows
#endregion

#region Data do ultimo dado do ERP
# /api/health so diz se o banco responde; uma base restaurada/parada responde normalmente com dado
# velho. Esta rota diz ate quando vao os dados, para o front avisar. Datas futuras sao ignoradas.
# Tolerancia de 4 dias: cobre fim de semana + feriado sem alarme falso.
ERP_DADOS_ALERTA_DIAS = 4

@app.get("/api/erp/ultimo-dado")
@rota_api
def erp_ultimo_dado(empresa_id: int = 1):
    with db_cursor(call_timeout_ms=30000) as (_conn, cursor):
        cursor.execute("""
            SELECT TRUNC(SYSDATE),
                   (SELECT MAX(DT) FROM FOCCO3I.TMOV_ESTQ WHERE EMPR_ID = :empresa_id AND DT <= SYSDATE),
                   (SELECT MAX(DT_EMIS) FROM FOCCO3I.TNFS_SAIDA WHERE EMPR_ID = :empresa_id AND DT_EMIS <= SYSDATE),
                   (SELECT MAX(DT_EMIS) FROM FOCCO3I.TPEDIDOS_VENDA WHERE EMPR_ID = :empresa_id AND DT_EMIS <= SYSDATE),
                   (SELECT MAX(DT_EMISSAO) FROM FOCCO3I.TORDENS WHERE EMPR_ID = :empresa_id AND DT_EMISSAO <= SYSDATE)
              FROM DUAL
        """, {"empresa_id": empresa_id})
        hoje, *datas = cursor.fetchone()
    datas = [d for d in datas if d]
    if not datas:
        return {"ultimoDado": None, "diasSemDado": None, "alerta": False, "limiteDias": ERP_DADOS_ALERTA_DIAS}
    ultimo = max(datas)
    dias = (hoje.date() - ultimo.date()).days
    return {
        "ultimoDado": ultimo.date().isoformat(),
        "diasSemDado": dias,
        "alerta": dias > ERP_DADOS_ALERTA_DIAS,
        "limiteDias": ERP_DADOS_ALERTA_DIAS,
    }
#endregion

#region Rotas: Origem das demandas do MRP (drill down OCP -> OF -> ... -> produto final)
# O que faz: para cada OCP (ordem de compra planejada) do ultimo calculo gravado de um plano
# (FOCCO3I.TPERFIL_ITENS), descobre QUEM gerou a necessidade:
#   1o nivel = a demanda (DD) do mesmo item, com a mesma data de entrega do OCP, imediatamente
#              antes dele - a REFERENCIA dela ("OFA.27677621") e' a OF que consome o material.
#   ultimo nivel = sobe de OF em OF: no perfil do item da OF procura as demandas com a mesma data
#              de fim da OF; se a referencia for outra OF continua subindo; termina numa OFM
#              (maquina/produto final), num pedido (DC) ou numa demanda sem OF (DE/DP/DI).
# Tambem funciona com a OFP (ordem de fabricacao planejada) como assunto (?tipo=OFP): a OFP ja e' um "no" da
# cadeia acima, entao basta listar seus pais (demandas do item dela na mesma data de fim); e' o caso mais
# confiavel (a OFP e' posicionada pelo proprio MRP, a data casa quase sempre).
# Limitacao: a TPERFIL_ITENS nao grava a ligacao OF filha -> OF pai; ela e' inferida por item + data.
# OFs antigas ou com data ajustada podem nao achar o pai (campo "topo_inferido": false/true no front).

_OMRP_TIPOS_OF = ("OFA", "OFM", "OFP")
_OMRP_TIPOS_DEM = ("DD", "DP", "DC", "DE", "DI")
_OMRP_TIPOS_ASSUNTO = ("OCP", "OFP")   # o que o relatorio explica: compras planejadas ou fabricacao planejada
_OMRP_MAX_NIVEIS = 15
_OMRP_TTL_S = int(os.environ.get("ORIGEM_MRP_TTL_S", "300"))
_omrp_cache = {}
_omrp_lock = threading.Lock()

def _omrp_data(v):
    return v.strftime("%Y-%m-%d") if v else None

def _omrp_parse_of(ref):
    # "OFA.27677621" -> ("OFA", "27677621"); qualquer outra coisa (pedido "13779.58720.4") -> None
    if ref and len(ref) > 4 and ref[:2] == "OF" and ref[3] == "." and ref[4:].isascii() and ref[4:].isdigit():
        return ref[:3], ref[4:]
    return None

def _omrp_montar(linhas, extras=None, tipo="OCP"):
    """
    Funcao pura (sem banco) - recebe as linhas do plano e devolve (itens, ofs, pendentes).
    tipo: "OCP" (assunto = compra planejada) ou "OFP" (assunto = ordem de fabricacao planejada).
    linhas: tuplas (ID, TIPO_ORD_DEM, REFERENCIA, DT_INICIO, DT_FIM, QTDE, ESTQ_PROJETADO, ITPL_ID, COD_ITEM, DESCR)
    extras: {num_ordem: {"tipo","cod","desc","qtde","dt_fim"}} para OFs que nao tem linha no plano (vem de TORDENS)
    pendentes: numeros de OF citados como demanda mas sem dados (a rota consulta TORDENS e chama de novo).
    """
    extras = extras or {}
    dem_por_item, of_por_num, brutos = {}, {}, []
    for r in linhas:
        tp = r[1]
        if tp in _OMRP_TIPOS_DEM:
            dem_por_item.setdefault(r[7], []).append(r)
        elif tp in _OMRP_TIPOS_OF:
            of_por_num.setdefault(str(r[2]).strip(), r)
        if tp == tipo:
            brutos.append(r)

    ofs, pendentes = {}, set()

    def no_of(tipo_ref, num, pilha):
        sup = of_por_num.get(num)
        ext = extras.get(num)
        tipo = sup[1] if sup else (ext["tipo"] if ext else tipo_ref)
        chave = f"{tipo}.{num}"
        if chave in ofs:
            return chave
        info = {"tipo": tipo, "num": num, "cod": None, "desc": None, "qtde": None, "dt_fim": None,
                "pais": [], "topos": [], "topo_inferido": False}
        ofs[chave] = info
        if sup:
            info.update(cod=sup[8], desc=sup[9], qtde=sup[5], dt_fim=_omrp_data(sup[4]))
        elif ext:
            info.update(cod=ext["cod"], desc=ext["desc"], qtde=ext["qtde"], dt_fim=_omrp_data(ext["dt_fim"]))
        else:
            pendentes.add(num)
        topos = []
        if sup and len(pilha) < _OMRP_MAX_NIVEIS:
            vistos = set()
            for d in dem_por_item.get(sup[7], []):
                if d[4] != sup[4] or (d[1], d[2]) in vistos:   # so demandas na mesma data de fim da OF
                    continue
                vistos.add((d[1], d[2]))
                p = _omrp_parse_of(d[2])
                if p:
                    pk = no_of(p[0], p[1], pilha | {chave})
                    if pk == chave or pk in pilha:
                        continue
                    info["pais"].append({"of": pk, "qtde": d[5]})
                    topos.extend(ofs[pk]["topos"])
                else:
                    t = f"{d[1]}:{d[2] or ''}"
                    info["pais"].append({"dem": d[1], "ref": d[2], "qtde": d[5]})
                    topos.append(t)
        if not topos:
            topos = [chave]
            # OF sem pai: se for OFM, e' o topo (maquina). Se for OFA/OFP de um subconjunto (codigo 30.*),
            # o pai provavelmente existe e so nao foi achado (data ajustada) -> marca "pai nao identificado".
            # OFA/OFP de produto final (codigo sem 30., ex.: SHM20T, CTC) e' topo legitimo.
            info["topo_inferido"] = tipo != "OFM" and str(info["cod"] or "30.").startswith("30.")
        info["topos"] = list(dict.fromkeys(topos))
        return chave

    def item_base(o):
        return {"id": o[0], "ref": str(o[2]), "chave": None, "cod_item": o[8], "descricao": o[9], "qtde": o[5],
                "dt_inicio": _omrp_data(o[3]), "dt_fim": _omrp_data(o[4]), "estq_projetado": o[6],
                "origem": "ESTOQUE", "gerador": None, "dem": None, "topos": [], "_itpl": o[7]}

    itens = []
    for o in brutos:
        item = item_base(o)
        if tipo == "OFP":
            # o assunto e' a propria OFP: seus pais sao as demandas do item dela na data de fim (no_of ja os acha)
            k = no_of("OFP", str(o[2]).strip(), frozenset())
            item["chave"] = k
            pais = ofs[k]["pais"]
            pai_of = next((p for p in pais if "of" in p), None)
            pai_dem = next((p for p in pais if "dem" in p), None)
            if pai_of:
                item.update(origem="OF", gerador=pai_of["of"], topos=ofs[k]["topos"], qtde_dem=pai_of["qtde"])
            elif pai_dem:
                item.update(origem="PEDIDO" if pai_dem["dem"] == "DC" else "DEMANDA",
                            dem={"tipo": pai_dem["dem"], "ref": pai_dem["ref"], "qtde": pai_dem["qtde"]},
                            topos=ofs[k]["topos"], qtde_dem=pai_dem["qtde"])
            # sem nenhuma demanda na data: o MRP planejou a OFP para reposicao de estoque (origem ESTOQUE)
        else:
            cands = [d for d in dem_por_item.get(o[7], []) if d[4] == o[4] and d[0] < o[0]]
            cands.sort(key=lambda d: d[0], reverse=True)
            ger = next((d for d in cands if d[1] == "DD"), cands[0] if cands else None)
            if ger:
                p = _omrp_parse_of(ger[2])
                if p:
                    k = no_of(p[0], p[1], frozenset())
                    item.update(origem="OF", gerador=k, topos=ofs[k]["topos"], qtde_dem=ger[5])
                else:
                    item.update(origem="PEDIDO" if ger[1] == "DC" else "DEMANDA",
                                dem={"tipo": ger[1], "ref": ger[2], "qtde": ger[5]},
                                topos=[f"{ger[1]}:{ger[2] or ''}"], qtde_dem=ger[5])
        itens.append(item)
    return itens, ofs, pendentes

def _omrp_consultar(plano, empresa_id, tipo="OCP"):
    with db_cursor() as (_conn, cursor):
        cursor.arraysize = 5000
        cursor.execute("""
            SELECT p.ID, p.TIPO_ORD_DEM, p.REFERENCIA, p.DT_INICIO, p.DT_FIM, p.QTDE, p.ESTQ_PROJETADO,
                   p.ITPL_ID, t.COD_ITEM, NVL(ti.DESC_TECNICA, ti.DESC_RESUM)
              FROM FOCCO3I.TPERFIL_ITENS p
              JOIN FOCCO3I.TITENS_PLANEJAMENTO t ON t.ID = p.ITPL_ID
              LEFT JOIN FOCCO3I.TITENS_EMPR te ON te.ID = t.ITEMPR_ID
              LEFT JOIN FOCCO3I.TITENS ti ON ti.ID = te.ITEM_ID
             WHERE p.PLANO_ID = :plano AND p.EMPR_ID = :empresa_id
               AND p.TIPO_ORD_DEM IN ('OCP','DD','DP','DC','DE','DI','OFA','OFM','OFP')
             ORDER BY p.ID
        """, {"plano": plano, "empresa_id": empresa_id})
        linhas = cursor.fetchall()
        itens, ofs, pend = _omrp_montar(linhas, None, tipo)

        extras = {}
        pend = sorted(pend)
        for i in range(0, len(pend), 500):          # OFs citadas mas fora do plano: busca em TORDENS
            lote = pend[i:i + 500]
            binds = {"empresa_id": empresa_id}
            for j, n in enumerate(lote):
                binds[f"n{j}"] = int(n)   # NUM_ORDEM e' NUMBER: comparar como numero, nunca TO_CHAR(coluna) (ver abaixo)
            # Desempenho: TORDENS tem indice unico (EMPR_ID, NUM_ORDEM). Com TO_CHAR(o.NUM_ORDEM) no WHERE o
            # indice nao era usado e cada lote de 500 varria a tabela inteira; so' o SELECT pode converter.
            cursor.execute(f"""
                SELECT o.TIPO_ORDEM, o.NUM_ORDEM, t.COD_ITEM, NVL(ti.DESC_TECNICA, ti.DESC_RESUM), o.QTDE, o.DT_FINAL
                  FROM FOCCO3I.TORDENS o
                  JOIN FOCCO3I.TITENS_PLANEJAMENTO t ON t.ID = o.ITPL_ID
                  LEFT JOIN FOCCO3I.TITENS_EMPR te ON te.ID = t.ITEMPR_ID
                  LEFT JOIN FOCCO3I.TITENS ti ON ti.ID = te.ITEM_ID
                 WHERE o.EMPR_ID = :empresa_id AND o.NUM_ORDEM IN ({",".join(f':n{j}' for j in range(len(lote)))})
            """, binds)
            for tp, num, cod, desc, qtde, dt in cursor.fetchall():
                extras[str(int(num))] = {"tipo": tp, "cod": cod, "desc": desc, "qtde": qtde, "dt_fim": dt}
        if extras:
            itens, ofs, _ = _omrp_montar(linhas, extras, tipo)

        # classe (grupo de item) e unidade de medida dos itens do assunto (OCP ou OFP)
        cursor.execute("""
            SELECT P.ID, TCI.COD_GRP_ITE, TM.COD_UNID_MED
              FROM FOCCO3I.TITENS_PLANEJAMENTO P
              LEFT JOIN FOCCO3I.TITENS_SUPRIMENTOS S ON S.ITEMPR_ID = P.ITEMPR_ID
              LEFT JOIN FOCCO3I.TGRP_CLAS_ITE TCI ON TCI.ID = S.GRP_CLAS_ID
              LEFT JOIN FOCCO3I.TITENS_ESTOQUE TE ON TE.ITEMPR_ID = P.ITEMPR_ID
              LEFT JOIN FOCCO3I.TUNID_MED TM ON TM.ID = TE.UNID_MED_ID
             WHERE P.ID IN (SELECT DISTINCT ITPL_ID FROM FOCCO3I.TPERFIL_ITENS
                             WHERE PLANO_ID = :plano AND EMPR_ID = :empresa_id AND TIPO_ORD_DEM = :tipo)
        """, {"plano": plano, "empresa_id": empresa_id, "tipo": tipo})
        cls = {}
        for itpl, classe, um in cursor.fetchall():
            cls.setdefault(itpl, (classe, um))
        for o in itens:
            classe, um = cls.get(o.pop("_itpl"), (None, None))
            o["classe"], o["um"] = classe, um
        return itens, ofs, len(linhas)

@app.get("/api/perfil-item/origem-mrp")
@rota_api
def perfil_item_origem_mrp(plano: int, empresa_id: int = 1, forcar: int = 0, tipo: str = "OCP"):
    tipo = tipo.upper()
    if tipo not in _OMRP_TIPOS_ASSUNTO:
        raise HTTPException(status_code=400, detail="tipo deve ser OCP ou OFP")
    chave = (plano, empresa_id, tipo)
    agora = time.time()
    with _omrp_lock:
        hit = _omrp_cache.get(chave)
    if hit and not forcar and agora - hit["ts"] < _OMRP_TTL_S:
        return hit["dados"]
    itens, ofs, n_linhas = _omrp_consultar(plano, empresa_id, tipo)
    dados = {"plano": plano, "tipo": tipo, "gerado_em": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
             "linhas_plano": n_linhas, "count": len(itens), "itens": itens, "ofs": ofs}
    with _omrp_lock:
        _omrp_cache[chave] = {"ts": agora, "dados": dados}
    return dados
#endregion

if __name__ == "__main__":
    import oracle_server
    oracle_server.iniciar()

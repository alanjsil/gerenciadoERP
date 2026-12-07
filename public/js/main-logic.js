!(function () {
  var STORES = ["estoque", "estrutura", "ordens", "pedidosCompra", "pedidosVenda", "roteiros", "cargaMaquinaSnapshot", "cargaMaquinaCenarios"];
  var EMPRESA_KEY = "mazi_empresa_id";
  var EMPRESA_PADRAO = 1;
  var EMPRESAS_DISPONIVEIS = [
    { id: 1, nome: "Mazi Máquinas" },
    { id: 3, nome: "Mazi Automotiva" },
    { id: 5, nome: "Castersul" },
  ];
  var FETCH_TIMEOUT_MS = 60000;
  var dbPromise = null;
  var CACHE_ANTIGO_MS = 4 * 60 * 60 * 1000;
  var LIBS = {
    chart: "/vendor/chartjs-4.4.1/chart.umd.min.js",
    vis: "/vendor/vis-timeline-7.7.3/vis-timeline-graph2d.min.js",
    visCss: "/vendor/vis-timeline-7.7.3/vis-timeline-graph2d.min.css",
    fontes: "/vendor/google-fonts-20261020/fonts.css",
  };
  function empresaId() {
    var v = Number(localStorage.getItem(EMPRESA_KEY));
    return v &&
      EMPRESAS_DISPONIVEIS.some(function (e) {
        return e.id === v;
      })
      ? v
      : EMPRESA_PADRAO;
  }
  function listarEmpresas() {
    return EMPRESAS_DISPONIVEIS.slice();
  }
  function empresaNome() {
    var id = empresaId();
    var found = EMPRESAS_DISPONIVEIS.find(function (e) {
      return e.id === id;
    });
    return found ? found.nome : "Empresa " + id;
  }
  async function setEmpresaId(id) {
    id = Number(id);
    if (
      !EMPRESAS_DISPONIVEIS.some(function (e) {
        return e.id === id;
      }) ||
      id === empresaId()
    )
      return;
    localStorage.setItem(EMPRESA_KEY, String(id));
    for (var i = 0; i < STORES.length; i++) {
      try {
        await dbSubstituirStore(STORES[i], []);
      } catch (e) {}
    }
    location.reload();
  }
  function fmtNum(v, casas) {
    if (v === null || v === undefined || v === "") return "—";
    var n = Number(v);
    if (!isFinite(n)) return "—";
    return n.toLocaleString("pt-BR", { maximumFractionDigits: casas === undefined ? 3 : casas });
  }
  function wDataBRparaTs(dataBr) {
    if (!dataBr) return null;
    var partes = dataBr.split("/");
    if (partes.length !== 3) return null;
    var ano = partes[2].length === 4 ? Number(partes[2]) : Number("20" + partes[2]);
    var ts = new Date(ano, Number(partes[1]) - 1, Number(partes[0])).getTime();
    return isNaN(ts) ? null : ts;
  }
  function esc(s) {
    var div = document.createElement("div");
    div.textContent = s;
    return div.innerHTML;
  }
  function marcadorInfo(dica) {
    var m = document.createElement("span");
    m.textContent = "?";
    m.title = dica;
    m.setAttribute("aria-label", dica);
    m.style.cssText =
      "display:inline-block;width:16px;height:16px;line-height:16px;margin-left:6px;border-radius:50%;" +
      "background:#f5c518;color:#5a4500;font-size:11px;font-weight:bold;text-align:center;cursor:help;vertical-align:middle";
    return m;
  }
  function marcadorInfoHtml(dica) {
    return marcadorInfo(dica).outerHTML;
  }
  function exportarCSV(nome, colunas, linhas) {
    var out = [
      colunas
        .map(function (c) {
          return '"' + c.titulo.replace(/"/g, '""') + '"';
        })
        .join(";"),
    ];
    linhas.forEach(function (linha) {
      out.push(
        linha
          .map(function (valor, i) {
            var tipo = colunas[i] ? colunas[i].tipo : "texto";
            return tipo === "numero"
              ? Number(valor || 0)
                  .toFixed(2)
                  .replace(".", ",")
              : tipo === "cru"
                ? valor == null
                  ? ""
                  : String(valor)
                : '"' + String(valor == null ? "" : valor).replace(/"/g, '""') + '"';
          })
          .join(";"),
      );
    });
    var conteudo = String.fromCharCode(0xfeff) + out.join("\r\n");
    var blob = new Blob([conteudo], { type: "text/csv;charset=utf-8;" });
    var agora = new Date();
    function pad(n) {
      return String(n).padStart(2, "0");
    }
    var data = agora.getFullYear() + "-" + pad(agora.getMonth() + 1) + "-" + pad(agora.getDate());
    var hora = pad(agora.getHours()) + pad(agora.getMinutes()) + pad(agora.getSeconds());
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = nome + "_mazi_" + data + "-" + hora + ".csv";
    a.click();
    URL.revokeObjectURL(a.href);
  }
  function showLoading(msg) {
    document.getElementById("loadingText").textContent = msg || "Processando...";
    document.getElementById("loadingOverlay").classList.add("show");
  }
  function hideLoading() {
    document.getElementById("loadingOverlay").classList.remove("show");
  }
  async function fetchComTimeout(url, opcoes) {
    opcoes = opcoes || {};
    var timeoutMs = opcoes.timeoutMs || FETCH_TIMEOUT_MS;
    var controller = new AbortController();
    var timer = setTimeout(function () {
      controller.abort();
    }, timeoutMs);
    var opcoesFinais = {};
    for (var k in opcoes) {
      if (k !== "timeoutMs") opcoesFinais[k] = opcoes[k];
    }
    opcoesFinais.signal = controller.signal;
    try {
      return await fetch(url, opcoesFinais);
    } catch (e) {
      if (e && e.name === "AbortError") {
        var erroTimeout = new Error("Tempo limite excedido ao consultar o servidor (" + Math.round(timeoutMs / 1000) + "s).");
        erroTimeout.isTimeout = !0;
        throw erroTimeout;
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  function abrirDB() {
    return (
      dbPromise ||
      (dbPromise = new Promise(function (resolve, reject) {
        if (!("indexedDB" in window)) return reject(new Error("IndexedDB indisponivel."));
        var req = indexedDB.open("MaziMRP", 6);
        req.onupgradeneeded = function (e) {
          var dbc = e.target.result;
          if (!dbc.objectStoreNames.contains("estoque")) dbc.createObjectStore("estoque", { keyPath: "chave" });
          if (!dbc.objectStoreNames.contains("estrutura")) dbc.createObjectStore("estrutura", { keyPath: "id", autoIncrement: !0 }).createIndex("codigo", "codigo", { unique: !1 });
          if (!dbc.objectStoreNames.contains("ordens")) dbc.createObjectStore("ordens", { keyPath: "numOrdem" });
          if (!dbc.objectStoreNames.contains("pedidosCompra")) dbc.createObjectStore("pedidosCompra", { keyPath: "numPedido" });
          if (!dbc.objectStoreNames.contains("pedidosVenda")) dbc.createObjectStore("pedidosVenda", { keyPath: "numPedido" });
          if (!dbc.objectStoreNames.contains("roteiros")) dbc.createObjectStore("roteiros", { keyPath: "codigo" });
          if (!dbc.objectStoreNames.contains("cargaMaquinaSnapshot")) dbc.createObjectStore("cargaMaquinaSnapshot", { keyPath: "id" });
          if (!dbc.objectStoreNames.contains("cargaMaquinaCenarios")) dbc.createObjectStore("cargaMaquinaCenarios", { keyPath: "id" });
        };
        req.onsuccess = function (e) {
          resolve(e.target.result);
        };
        req.onerror = function (e) {
          reject(e.target.error);
        };
      }))
    );
  }
  async function dbGet(store, chave) {
    try {
      var dbc = await abrirDB();
      return await new Promise(function (resolve, reject) {
        var req = dbc.transaction(store, "readonly").objectStore(store).get(chave);
        req.onsuccess = function () {
          resolve(req.result || null);
        };
        req.onerror = function () {
          reject(req.error);
        };
      });
    } catch (e) {
      return null;
    }
  }
  async function dbPut(store, registro) {
    try {
      var dbc = await abrirDB();
      return await new Promise(function (resolve, reject) {
        var tx = dbc.transaction(store, "readwrite");
        tx.objectStore(store).put(registro);
        tx.oncomplete = function () {
          resolve(!0);
        };
        tx.onerror = function () {
          reject(tx.error);
        };
      });
    } catch (e) {
      console.error('IndexedDB: falha ao gravar no store "' + store + '":', e);
      return !1;
    }
  }
  async function dbGetAll(store) {
    try {
      var dbc = await abrirDB();
      return await new Promise(function (resolve, reject) {
        var req = dbc.transaction(store, "readonly").objectStore(store).getAll();
        req.onsuccess = function () {
          resolve(req.result || []);
        };
        req.onerror = function () {
          reject(req.error);
        };
      });
    } catch (e) {
      return [];
    }
  }
  async function dbCount(store) {
    try {
      var dbc = await abrirDB();
      return await new Promise(function (resolve, reject) {
        var req = dbc.transaction(store, "readonly").objectStore(store).count();
        req.onsuccess = function () {
          resolve(req.result || 0);
        };
        req.onerror = function () {
          reject(req.error);
        };
      });
    } catch (e) {
      return 0;
    }
  }
  async function dbSubstituirStore(store, registros) {
    var dbc = await abrirDB();
    var lista = registros || [];
    return await new Promise(function (resolve, reject) {
      var tx;
      try {
        var os = (tx = dbc.transaction(store, "readwrite")).objectStore(store);
        os.clear();
        lista.forEach(function (r) {
          os.put(r);
        });
      } catch (e) {
        if (tx) tx.abort();
        return reject(e);
      }
      tx.oncomplete = function () {
        resolve(!0);
      };
      tx.onerror = function () {
        reject(tx.error || new Error("Erro ao substituir dados de " + store + "."));
      };
      tx.onabort = function () {
        reject(tx.error || new Error("Transacao cancelada ao substituir dados de " + store + "."));
      };
    });
  }
  window.MaziIndex = {
    ordensPorId: new Map(),
    ordensPorItem: new Map(),
    produtosPorCodigo: new Map(),
    produtosPorCodigoMascara: new Map(),
    estoquePorChave: new Map(),
    pedidosCompraPorId: new Map(),
    roteirosPorCodigo: new Map(),
  };
  window.cacheDemandas = new Map();
  function indexarEstruturaPorCodigo(produtos) {
    var porCodigo = new Map();
    var porCodigoMascara = new Map();
    produtos.forEach(function (p) {
      if (!porCodigo.has(p.codigo)) porCodigo.set(p.codigo, p);
      porCodigoMascara.set(p.codigo + "|" + (p.mascaraItemIdP || ""), p);
    });
    return { porCodigo: porCodigo, porCodigoMascara: porCodigoMascara };
  }
  function construirIndices(tipo, registros) {
    var idx = window.MaziIndex;
    if (tipo === "ordens") {
      idx.ordensPorId.clear();
      idx.ordensPorItem.clear();
      registros.forEach(function (o) {
        if (o.tipoOrdem === "OFE") return;
        idx.ordensPorId.set(o.id, o);
        if (!idx.ordensPorItem.has(o.codItem)) idx.ordensPorItem.set(o.codItem, []);
        idx.ordensPorItem.get(o.codItem).push(o);
      });
    } else if (tipo === "estrutura") {
      var indices = indexarEstruturaPorCodigo(registros);
      idx.produtosPorCodigo = indices.porCodigo;
      idx.produtosPorCodigoMascara = indices.porCodigoMascara;
    } else if (tipo === "estoque") {
      idx.estoquePorChave.clear();
      registros.forEach(function (item) {
        idx.estoquePorChave.set(item.chave, item);
      });
    } else if (tipo === "pedidosCompra") {
      idx.pedidosCompraPorId.clear();
      registros.forEach(function (p) {
        idx.pedidosCompraPorId.set(p.numPedido, p);
      });
    } else if (tipo === "roteiros") {
      idx.roteirosPorCodigo.clear();
      registros.forEach(function (r) {
        idx.roteirosPorCodigo.set(r.codigo, r);
      });
    }
    window.cacheDemandas.clear();
  }
  function chaveCacheTs(store) {
    return "mazi_cache_ts_" + store + "_" + empresaId();
  }
  function cacheMarcar(store, ts) {
    try {
      localStorage.setItem(chaveCacheTs(store), String(ts || Date.now()));
    } catch (e) {}
  }
  async function cacheLer(store) {
    try {
      var registros = await dbGetAll(store);
      if (!registros || !registros.length) return null;
      var ts = null;
      try {
        ts = Number(localStorage.getItem(chaveCacheTs(store))) || null;
      } catch (e) {}
      return { registros: registros, ts: ts };
    } catch (e) {
      return null;
    }
  }
  function cacheStatus(el, ts, estado, msgErro) {
    if (typeof el === "string") el = document.getElementById(el);
    if (!el) return;
    var quando = ts ? "Atualizado em: " + new Date(ts).toLocaleString("pt-BR") : "Dados do cache local";
    var antigo = ts ? Date.now() - ts > CACHE_ANTIGO_MS : estado !== "ok";
    var txt = quando;
    if (estado === "atualizando") txt += " · atualizando…";
    else if (estado === "erro") txt += " · falha ao atualizar" + (msgErro ? " (" + msgErro + ")" : "");
    el.textContent = txt;
    el.title = estado === "erro" && msgErro ? msgErro : "";
    el.classList.toggle("cache-atualizando", estado === "atualizando");
    el.classList.toggle("cache-erro", estado === "erro");
    el.classList.toggle("cache-antigo", estado !== "ok" && antigo);
  }
  var _scriptsCarregados = {};
  function carregarScript(src) {
    if (!_scriptsCarregados[src]) {
      _scriptsCarregados[src] = new Promise(function (resolve, reject) {
        var s = document.createElement("script");
        s.src = src;
        s.onload = function () {
          resolve();
        };
        s.onerror = function () {
          delete _scriptsCarregados[src];
          reject(new Error("Falha ao carregar " + src));
        };
        document.head.appendChild(s);
      });
    }
    return _scriptsCarregados[src];
  }
  function carregarCSS(href) {
    if (document.querySelector('link[data-href="' + href + '"]')) return;
    var l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = href;
    l.setAttribute("data-href", href);
    document.head.appendChild(l);
  }
  var senhaSessao = null;
  var senhaPendente = null;
  var senhaLigada = !1;
  function fecharModalSenha(valor) {
    document.getElementById("mazi-senha").value = "";
    document.getElementById("mazi-modalSenha").classList.remove("show");
    var r = senhaPendente;
    senhaPendente = null;
    if (r) r(valor);
  }
  function pedirSenha(titulo, texto, erro) {
    if (!senhaLigada) {
      senhaLigada = !0;
      document.getElementById("mazi-fecharModalSenha").addEventListener("click", function () {
        fecharModalSenha(null);
      });
      document.getElementById("mazi-modalSenha").addEventListener("click", function (e) {
        if (e.target === this) fecharModalSenha(null);
      });
      document.getElementById("mazi-formSenha").addEventListener("submit", function (e) {
        e.preventDefault();
        var s = document.getElementById("mazi-senha").value;
        if (s) fecharModalSenha(s);
      });
    }
    if (senhaPendente) fecharModalSenha(null);
    return new Promise(function (resolve) {
      senhaPendente = resolve;
      document.getElementById("mazi-senhaTitulo").textContent = titulo;
      document.getElementById("mazi-senhaTexto").textContent = texto;
      document.getElementById("mazi-senhaErro").textContent = erro || "";
      document.getElementById("mazi-senha").value = "";
      document.getElementById("mazi-modalSenha").classList.add("show");
      setTimeout(function () {
        document.getElementById("mazi-senha").focus();
      }, 50);
    });
  }
  function lerSenhaTTL(chave) {
    try {
      var r = JSON.parse(sessionStorage.getItem("mazi_senha_" + chave) || "null");
      if (r && r.s && r.exp > Date.now()) return r;
    } catch (_) {}
    return null;
  }
  function gravarSenhaTTL(chave, senha, ttlMs) {
    var atual = lerSenhaTTL(chave);
    if (atual && atual.s === senha) return;
    try {
      sessionStorage.setItem("mazi_senha_" + chave, JSON.stringify({ s: senha, exp: Date.now() + ttlMs }));
    } catch (_) {}
  }
  function apagarSenhaTTL(chave) {
    try {
      sessionStorage.removeItem("mazi_senha_" + chave);
    } catch (_) {}
  }
  async function comSenha(titulo, texto, acao, opcoes) {
    var chave = opcoes && opcoes.chave;
    var ttlMs = (opcoes && opcoes.ttlMs) || 3600000;
    var erro = "";
    var guardada = chave ? lerSenhaTTL(chave) : null;
    var senha = chave ? (guardada && guardada.s) || null : senhaSessao;
    for (;;) {
      if (!senha) {
        senha = await pedirSenha(titulo, texto, erro);
        if (!senha) return null;
      }
      try {
        var r = await acao(senha);
        if (chave) gravarSenhaTTL(chave, senha, ttlMs);
        else senhaSessao = senha;
        return r;
      } catch (e) {
        if (!e.senhaInvalida) throw e;
        if (chave) apagarSenhaTTL(chave);
        else senhaSessao = null;
        senha = null;
        erro = "Senha incorreta.";
      }
    }
  }
  document.addEventListener("focusin", function (e) {
    var el = e.target;
    if (!el.matches || !el.matches('input[type="text"], input[type="search"], input[type="number"], input:not([type]), textarea')) return;
    if (el.readOnly || el.disabled || el.hasAttribute("data-sem-selecionar")) return;
    setTimeout(function () {
      if (document.activeElement !== el) return;
      try {
        el.select();
      } catch (_) {}
    }, 0);
  });
  var AUTO_EXPANDIR_MIN_CHARS = 4;
  var AUTO_EXPANDIR_MAX_GRUPOS = 10;
  var AUTO_EXPANDIR_JANELAS = ["ordens", "pdcompra", "pdvenda"];
  var autoExpandirSuprimido = {};
  AUTO_EXPANDIR_JANELAS.forEach(function (prefixo) {
    autoExpandirSuprimido[prefixo] = !1;
    document.addEventListener("input", function (e) {
      if (e.target && e.target.id === prefixo + "-busca") autoExpandirSuprimido[prefixo] = !1;
    });
  });
  function autoExpandirGrupos(prefixo, totalGrupos) {
    if (autoExpandirSuprimido[prefixo]) return !1;
    var campo = document.getElementById(prefixo + "-busca");
    var termo = campo ? campo.value.trim() : "";
    return termo.length >= AUTO_EXPANDIR_MIN_CHARS && totalGrupos > 0 && totalGrupos < AUTO_EXPANDIR_MAX_GRUPOS;
  }
  function suprimirAutoExpandir(prefixo) {
    autoExpandirSuprimido[prefixo] = !0;
  }
  (async function () {
    for (var i = 0; i < STORES.length; i++) {
      try {
        var registros = await dbGetAll(STORES[i]);
        if (registros && registros.length) construirIndices(STORES[i], registros);
      } catch (e) {}
    }
  })();
  window.Mazi = {
    LIBS: LIBS,
    autoExpandirGrupos: autoExpandirGrupos,
    suprimirAutoExpandir: suprimirAutoExpandir,
    comSenha: comSenha,
    cacheLer: cacheLer,
    cacheMarcar: cacheMarcar,
    cacheStatus: cacheStatus,
    carregarScript: carregarScript,
    carregarCSS: carregarCSS,
    fetchComTimeout: fetchComTimeout,
    fmtNum: fmtNum,
    dbGet: dbGet,
    dbPut: dbPut,
    dbSubstituirStore: dbSubstituirStore,
    wDataBRparaTs: wDataBRparaTs,
    construirIndices: construirIndices,
    esc: esc,
    marcadorInfo: marcadorInfo,
    marcadorInfoHtml: marcadorInfoHtml,
    exportarCSV: exportarCSV,
    showLoading: showLoading,
    hideLoading: hideLoading,
    storeTemDados: async function (store) {
      return (await dbCount(store)) > 0;
    },
    dbGetAll: dbGetAll,
    empresaId: empresaId,
    setEmpresaId: setEmpresaId,
    listarEmpresas: listarEmpresas,
    empresaNome: empresaNome,
    get MaziIndex() {
      return window.MaziIndex;
    },
    get cacheDemandas() {
      return window.cacheDemandas;
    },
  };
})();

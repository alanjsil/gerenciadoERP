!(function () {
  var STORES = ["estoque", "estrutura", "ordens", "pedidosCompra", "pedidosVenda", "roteiros", "cargaMaquinaSnapshot", "cargaMaquinaCenarios", "planoAlvoLinhas", "planoAlvoResultado"];
  var EMPRESA_KEY = "mazi_empresa_id";
  var EMPRESA_PADRAO = 1;
  var EMPRESAS_DISPONIVEIS = [
    { id: 1, nome: "Mazi Máquinas" },
    { id: 3, nome: "Mazi Automotiva" },
    { id: 5, nome: "Castersul" },
  ];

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

  // Timeout padrao pra chamadas fetch() a API local (/api/...) - sem isso,
  // se o backend travar numa query Oracle longa, o fetch fica pendurado
  // indefinidamente sem feedback nenhum pro usuario (loading preso na tela
  // pra sempre). 60s cobre relatorios pesados (ex.: carga-maquina/ordens,
  // ppcp/posicao-estrutura) sem soar como travado demais pro usuario.
  var FETCH_TIMEOUT_MS = 60000;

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
        erroTimeout.isTimeout = true;
        throw erroTimeout;
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  function wDataBRparaTs(dataBr) {
    if (!dataBr) return null;
    var partes = dataBr.split("/");
    if (partes.length !== 3) return null;
    var ano = partes[2].length === 4 ? Number(partes[2]) : Number("20" + partes[2]);
    var ts = new Date(ano, Number(partes[1]) - 1, Number(partes[0])).getTime();
    return isNaN(ts) ? null : ts;
  }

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

  var dbPromise = null;
  function abrirDB() {
    return (
      dbPromise ||
      (dbPromise = new Promise(function (resolve, reject) {
        if (!("indexedDB" in window)) return reject(new Error("IndexedDB indisponivel."));
        var req = indexedDB.open("MaziMRP", 6);
        req.onupgradeneeded = function (e) {
          var dbc = e.target.result;
          var tx = req.transaction;
          if (!dbc.objectStoreNames.contains("estoque")) dbc.createObjectStore("estoque", { keyPath: "chave" });
          if (!dbc.objectStoreNames.contains("estrutura")) dbc.createObjectStore("estrutura", { keyPath: "id", autoIncrement: true }).createIndex("codigo", "codigo", { unique: false });
          if (!dbc.objectStoreNames.contains("ordens")) dbc.createObjectStore("ordens", { keyPath: "numOrdem" });
          if (!dbc.objectStoreNames.contains("pedidosCompra")) dbc.createObjectStore("pedidosCompra", { keyPath: "numPedido" });
          if (!dbc.objectStoreNames.contains("pedidosVenda")) dbc.createObjectStore("pedidosVenda", { keyPath: "numPedido" });
          if (!dbc.objectStoreNames.contains("roteiros")) dbc.createObjectStore("roteiros", { keyPath: "codigo" });
          if (!dbc.objectStoreNames.contains("ordensVistas")) dbc.createObjectStore("ordensVistas", { keyPath: "numOrdem" });
          // Carga Maquina: config (turnos/feriados/recursos por centro/tempos
          // padrao, nao esvaziada ao trocar de empresa - mesmo comportamento
          // do modulo original), snapshot do ultimo agendamento calculado e
          // cenarios nomeados salvos pelo usuario (ambos esvaziados ao trocar
          // de empresa, ver STORES acima - referenciam numeros de ordem de
          // uma empresa especifica).
          if (!dbc.objectStoreNames.contains("cargaMaquinaConfig")) dbc.createObjectStore("cargaMaquinaConfig", { keyPath: "chave" });
          if (!dbc.objectStoreNames.contains("cargaMaquinaSnapshot")) dbc.createObjectStore("cargaMaquinaSnapshot", { keyPath: "id" });
          if (!dbc.objectStoreNames.contains("cargaMaquinaCenarios")) dbc.createObjectStore("cargaMaquinaCenarios", { keyPath: "id" });
          // Plano-Alvo (agendamento reverso, simulacao): plano digitado
          // (linhas item+mascara+quantidade+data-alvo) e o ultimo resultado
          // calculado - mesmo padrao snapshot do Carga Maquina, esvaziados ao
          // trocar de empresa (ver STORES acima).
          if (!dbc.objectStoreNames.contains("planoAlvoLinhas")) dbc.createObjectStore("planoAlvoLinhas", { keyPath: "id" });
          if (!dbc.objectStoreNames.contains("planoAlvoResultado")) dbc.createObjectStore("planoAlvoResultado", { keyPath: "id" });
          // "configuracoes" so guardava a chave "ordensVistas" (nunca foi uma
          // config de verdade) - migra o mapa numOrdem->timestamp pra store
          // dedicada e remove a store antiga.
          if (dbc.objectStoreNames.contains("configuracoes")) {
            var storeConfig = tx.objectStore("configuracoes");
            var storeVistas = tx.objectStore("ordensVistas");
            var getReq = storeConfig.get("ordensVistas");
            getReq.onsuccess = function () {
              var registro = getReq.result;
              var mapa = (registro && registro.valor) || {};
              Object.keys(mapa).forEach(function (numOrdem) {
                storeVistas.put({ numOrdem: numOrdem, vistoEm: mapa[numOrdem] });
              });
              dbc.deleteObjectStore("configuracoes");
            };
          }
          // "historico" era do fluxo antigo de upload de XML (removido) - nada
          // mais grava nela.
          if (dbc.objectStoreNames.contains("historico")) dbc.deleteObjectStore("historico");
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
          resolve(true);
        };
        tx.onerror = function () {
          reject(tx.error);
        };
      });
    } catch (e) {
      console.error('IndexedDB: falha ao gravar no store "' + store + '":', e);
      return false;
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
        resolve(true);
      };
      tx.onerror = function () {
        reject(tx.error || new Error("Erro ao substituir dados de " + store + "."));
      };
      tx.onabort = function () {
        reject(tx.error || new Error("Transacao cancelada ao substituir dados de " + store + "."));
      };
    });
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

  (async function () {
    for (var i = 0; i < STORES.length; i++) {
      try {
        var registros = await dbGetAll(STORES[i]);
        if (registros && registros.length) construirIndices(STORES[i], registros);
      } catch (e) {}
    }
  })();

  function fmtNum(v, casas) {
    // Formata numero pra exibicao (pt-BR): no maximo `casas` decimais (padrao 3),
    // sem zeros a direita forcados (5 -> "5", 12.3456 -> "12,346"). So exibicao:
    // calculos devem usar o valor bruto. null/undefined/NaN -> "—".
    if (v === null || v === undefined || v === "") return "—";
    var n = Number(v);
    if (!isFinite(n)) return "—";
    return n.toLocaleString("pt-BR", {
      maximumFractionDigits: casas === undefined ? 3 : casas,
    });
  }

  window.Mazi = {
    fetchComTimeout: fetchComTimeout,
    fmtNum: fmtNum,
    dbGet: dbGet,
    dbPut: dbPut,
    dbSubstituirStore: dbSubstituirStore,
    wDataBRparaTs: wDataBRparaTs,
    construirIndices: construirIndices,
    esc: function (s) {
      var div = document.createElement("div");
      div.textContent = s;
      return div.innerHTML;
    },
    exportarCSV: function (nome, colunas, linhas) {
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
    },
    showLoading: function (msg) {
      document.getElementById("loadingText").textContent = msg || "Processando...";
      document.getElementById("loadingOverlay").classList.add("show");
    },
    hideLoading: function () {
      document.getElementById("loadingOverlay").classList.remove("show");
    },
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

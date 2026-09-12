!(function () {
  var STORES = ["estoque", "estrutura", "ordens", "pedidosCompra", "pedidosVenda", "roteiros"];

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
        var req = indexedDB.open("MaziMRP", 3);
        req.onupgradeneeded = function (e) {
          var dbc = e.target.result;
          if (!dbc.objectStoreNames.contains("estoque")) dbc.createObjectStore("estoque", { keyPath: "chave" });
          if (!dbc.objectStoreNames.contains("estrutura")) dbc.createObjectStore("estrutura", { keyPath: "id", autoIncrement: true }).createIndex("codigo", "codigo", { unique: false });
          if (!dbc.objectStoreNames.contains("ordens")) dbc.createObjectStore("ordens", { keyPath: "numOrdem" });
          if (!dbc.objectStoreNames.contains("pedidosCompra")) dbc.createObjectStore("pedidosCompra", { keyPath: "numPedido" });
          if (!dbc.objectStoreNames.contains("pedidosVenda")) dbc.createObjectStore("pedidosVenda", { keyPath: "numPedido" });
          if (!dbc.objectStoreNames.contains("roteiros")) dbc.createObjectStore("roteiros", { keyPath: "codigo" });
          if (!dbc.objectStoreNames.contains("historico")) dbc.createObjectStore("historico", { keyPath: "hash" });
          if (!dbc.objectStoreNames.contains("configuracoes")) dbc.createObjectStore("configuracoes", { keyPath: "chave" });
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

  async function dbClear(store) {
    try {
      var dbc = await abrirDB();
      return await new Promise(function (resolve, reject) {
        var tx = dbc.transaction(store, "readwrite");
        tx.objectStore(store).clear();
        tx.oncomplete = function () {
          resolve(true);
        };
        tx.onerror = function () {
          reject(tx.error);
        };
      });
    } catch (e) {
      return false;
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

  (async function () {
    for (var i = 0; i < STORES.length; i++) {
      try {
        var registros = await dbGetAll(STORES[i]);
        if (registros && registros.length) construirIndices(STORES[i], registros);
      } catch (e) {}
    }
  })();

  window.Mazi = {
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
    getConfig: async function (chave, padrao) {
      var registro = await dbGet("configuracoes", chave);
      return registro && registro.valor !== undefined ? registro.valor : padrao;
    },
    salvarConfig: async function (chave, valor) {
      return await dbPut("configuracoes", { chave: chave, valor: valor, atualizadoEm: Date.now() });
    },
    limparTudo: async function () {
      for (var i = 0; i < STORES.length; i++) await dbClear(STORES[i]);
      await dbClear("historico");
      window.MaziIndex.ordensPorId.clear();
      window.MaziIndex.ordensPorItem.clear();
      window.MaziIndex.produtosPorCodigo.clear();
      window.MaziIndex.produtosPorCodigoMascara.clear();
      window.MaziIndex.estoquePorChave.clear();
      window.MaziIndex.pedidosCompraPorId.clear();
      window.MaziIndex.roteirosPorCodigo.clear();
      window.cacheDemandas.clear();
    },
    get MaziIndex() {
      return window.MaziIndex;
    },
    get cacheDemandas() {
      return window.cacheDemandas;
    },
  };
})();

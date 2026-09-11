!(function () {
  var e = {
    estoque: {
      label: "Estoque",
      icon: "fa-warehouse",
      corClass: "tb-estoque",
      store: "estoque",
    },
    estrutura: {
      label: "Estrutura",
      icon: "fa-sitemap",
      corClass: "tb-estrutura",
      store: "estrutura",
    },
    ordens: {
      label: "Ordens",
      icon: "fa-clipboard-list",
      corClass: "tb-ordens",
      store: "ordens",
    },
    pedidosCompra: {
      label: "Ped. Compra",
      icon: "fa-cart-shopping",
      corClass: "tb-compra",
      store: "pedidosCompra",
    },
    pedidosVenda: {
      label: "Ped. Venda",
      icon: "fa-file-invoice",
      corClass: "tb-pedido",
      store: "pedidosVenda",
    },
    roteiros: {
      label: "Roteiros",
      icon: "fa-route",
      corClass: "tb-estrutura",
      store: "roteiros",
    },
  };
  function r(e) {
    if (!e) return null;
    var r = e.split("/");
    if (3 !== r.length) return null;
    var o = 4 === r[2].length ? Number(r[2]) : Number("20" + r[2]),
      t = new Date(o, Number(r[1]) - 1, Number(r[0])).getTime();
    return isNaN(t) ? null : t;
  }
  function o(e) {
    var r = new Map(),
      o = new Map();
    return (
      e.forEach(function (e) {
        (r.has(e.codigo) || r.set(e.codigo, e), o.set(e.codigo + "|" + (e.mascaraItemIdP || ""), e));
      }),
      { porCodigo: r, porCodigoMascara: o }
    );
  }
  function t(e, r) {
    var t = window.MaziIndex;
    if ("ordens" === e)
      (t.ordensPorId.clear(),
        t.ordensPorItem.clear(),
        r.forEach(function (e) {
          "OFE" !== e.tipoOrdem && (t.ordensPorId.set(e.id, e), t.ordensPorItem.has(e.codItem) || t.ordensPorItem.set(e.codItem, []), t.ordensPorItem.get(e.codItem).push(e));
        }));
    else if ("estrutura" === e) {
      var a = o(r);
      ((t.produtosPorCodigo = a.porCodigo), (t.produtosPorCodigoMascara = a.porCodigoMascara));
    } else
      "estoque" === e
        ? (t.estoquePorChave.clear(),
          r.forEach(function (e) {
            t.estoquePorChave.set(e.chave, e);
          }))
        : "pedidosCompra" === e
          ? (t.pedidosCompraPorId.clear(),
            r.forEach(function (e) {
              t.pedidosCompraPorId.set(e.numPedido, e);
            }))
          : "roteiros" === e &&
            (t.roteirosPorCodigo.clear(),
            r.forEach(function (e) {
              t.roteirosPorCodigo.set(e.codigo, e);
            }));
    window.cacheDemandas.clear();
  }
  function a(e) {
    var r = window.MaziIndex;
    ("ordens" === e
      ? (r.ordensPorId.clear(), r.ordensPorItem.clear())
      : "estrutura" === e
        ? ((r.produtosPorCodigo = new Map()), (r.produtosPorCodigoMascara = new Map()))
        : "estoque" === e
          ? r.estoquePorChave.clear()
          : "pedidosCompra" === e
            ? r.pedidosCompraPorId.clear()
            : "roteiros" === e && r.roteirosPorCodigo.clear(),
      window.cacheDemandas.clear());
  }
  ((window.MaziIndex = {
    ordensPorId: new Map(),
    ordensPorItem: new Map(),
    produtosPorCodigo: new Map(),
    produtosPorCodigoMascara: new Map(),
    estoquePorChave: new Map(),
    pedidosCompraPorId: new Map(),
    roteirosPorCodigo: new Map(),
  }),
    (window.cacheDemandas = new Map()));
  var n = [
    { tipo: "roteiros", seletor: "RENG0360" },
    { tipo: "estoque", seletor: "G_COD_ALMOX" },
    { tipo: "estrutura", seletor: "LIST_G_QUEBRA" },
    { tipo: "ordens", seletor: "G_DT_INICIAL" },
    { tipo: "pedidosCompra", seletor: "LIST_G_COD_PEDC" },
    { tipo: "pedidosVenda", seletor: "LIST_G_PEDIDOS_VENDA" },
  ];
  function i(e) {
    for (var r = 0; r < n.length; r++) if (e.querySelector(n[r].seletor)) return n[r].tipo;
    return null;
  }
  var s = null;
  function c() {
    return (
      s ||
      (s = new Promise(function (e, r) {
        if ("indexedDB" in window) {
          var o = indexedDB.open("MaziMRP", 3);
          ((o.onupgradeneeded = function (e) {
            var r = e.target.result;
            (r.objectStoreNames.contains("estoque") || r.createObjectStore("estoque", { keyPath: "chave" }),
              r.objectStoreNames.contains("estrutura") ||
                r
                  .createObjectStore("estrutura", {
                    keyPath: "id",
                    autoIncrement: !0,
                  })
                  .createIndex("codigo", "codigo", { unique: !1 }),
              r.objectStoreNames.contains("ordens") || r.createObjectStore("ordens", { keyPath: "numOrdem" }),
              r.objectStoreNames.contains("pedidosCompra") ||
                r.createObjectStore("pedidosCompra", {
                  keyPath: "numPedido",
                }),
              r.objectStoreNames.contains("pedidosVenda") ||
                r.createObjectStore("pedidosVenda", {
                  keyPath: "numPedido",
                }),
              r.objectStoreNames.contains("roteiros") || r.createObjectStore("roteiros", { keyPath: "codigo" }),
              r.objectStoreNames.contains("historico") || r.createObjectStore("historico", { keyPath: "hash" }),
              r.objectStoreNames.contains("configuracoes") ||
                r.createObjectStore("configuracoes", {
                  keyPath: "chave",
                }));
          }),
            (o.onsuccess = function (r) {
              e(r.target.result);
            }),
            (o.onerror = function (e) {
              r(e.target.error);
            }));
        } else r(new Error("IndexedDB indisponivel."));
      }))
    );
  }
  async function d(e, r) {
    try {
      var o = await c();
      return await new Promise(function (t, a) {
        var n = o.transaction(e, "readonly").objectStore(e).get(r);
        ((n.onsuccess = function () {
          t(n.result || null);
        }),
          (n.onerror = function () {
            a(n.error);
          }));
      });
    } catch (e) {
      return null;
    }
  }
  async function u(e, r) {
    try {
      var o = await c();
      return await new Promise(function (t, a) {
        var n = o.transaction(e, "readwrite");
        (n.objectStore(e).put(r),
          (n.oncomplete = function () {
            t(!0);
          }),
          (n.onerror = function () {
            a(n.error);
          }));
      });
    } catch (r) {
      return (console.error('IndexedDB: falha ao gravar no store "' + e + '":', r), !1);
    }
  }
  async function l(e) {
    try {
      var r = await c();
      return await new Promise(function (o, t) {
        var a = r.transaction(e, "readonly").objectStore(e).getAll();
        ((a.onsuccess = function () {
          o(a.result || []);
        }),
          (a.onerror = function () {
            t(a.error);
          }));
      });
    } catch (e) {
      return [];
    }
  }
  async function I(e) {
    try {
      var r = await c();
      return await new Promise(function (o, t) {
        var a = r.transaction(e, "readonly").objectStore(e).count();
        ((a.onsuccess = function () {
          o(a.result || 0);
        }),
          (a.onerror = function () {
            t(a.error);
          }));
      });
    } catch (e) {
      return 0;
    }
  }
  async function _(e, r) {
    try {
      var o = await c();
      return await new Promise(function (t, a) {
        var n = o.transaction(e, "readwrite");
        (n.objectStore(e).delete(r),
          (n.oncomplete = function () {
            t(!0);
          }),
          (n.onerror = function () {
            a(n.error);
          }));
      });
    } catch (e) {
      return !1;
    }
  }
  async function f(e) {
    try {
      var r = await c();
      return await new Promise(function (o, t) {
        var a = r.transaction(e, "readwrite");
        (a.objectStore(e).clear(),
          (a.oncomplete = function () {
            o(!0);
          }),
          (a.onerror = function () {
            t(a.error);
          }));
      });
    } catch (e) {
      return !1;
    }
  }
  async function m(e, r) {
    var o = await c(),
      t = r || [];
    return await new Promise(function (r, a) {
      var n;
      try {
        var i = (n = o.transaction(e, "readwrite")).objectStore(e);
        (i.clear(),
          t.forEach(function (e) {
            i.put(e);
          }));
      } catch (e) {
        return (n && n.abort(), void a(e));
      }
      ((n.oncomplete = function () {
        r(!0);
      }),
        (n.onerror = function () {
          a(n.error || new Error("Erro ao substituir dados de " + e + "."));
        }),
        (n.onabort = function () {
          a(n.error || new Error("Transacao cancelada ao substituir dados de " + e + "."));
        }));
    });
  }
  async function E(e) {
    try {
      if (window.crypto && window.crypto.subtle) {
        var r = new TextEncoder().encode(e),
          o = await window.crypto.subtle.digest("SHA-256", r);
        return Array.from(new Uint8Array(o))
          .map(function (e) {
            return e.toString(16).padStart(2, "0");
          })
          .join("");
      }
    } catch (e) {}
    for (var t = 2166136261, a = 0; a < e.length; a++) ((t ^= e.charCodeAt(a)), (t = Math.imul(t, 16777619)));
    return "fnv1a_" + (t >>> 0).toString(16) + "_" + e.length;
  }
  function p(e, r) {
    var o = e.querySelector(r);
    return o ? (o.textContent || "").trim() : "";
  }
  function D(e, r) {
    var o = p(e, r);
    return "0" === o ? "" : o;
  }
  function h(e) {
    var r = Number(String(e).replace(",", "."));
    return isNaN(r) ? 0 : r;
  }
  function v(e) {
    return e
      .replace(/\.{3,}$/, "")
      .replace(/\.{2,}/g, "")
      .trim();
  }
  function C(e) {
    return String(e || "")
      .replace(/^\s*\d+\s*-\s*/, "")
      .trim();
  }
  function T(e) {
    var r = String(e || "")
      .trim()
      .match(/^\((\d+)\)\s*(.*)$/);
    return r ? r[2].trim() : String(e || "").trim();
  }
  var g = {
    estoque: function (e) {
      var r = [];
      e.querySelectorAll("LIST_G_LINHA G_LINHA").forEach(function (e) {
        var o = p(e, "LINHA");
        o && r.push(o);
      });
      var o = [];
      return (
        e.querySelectorAll("G_COD_ALMOX").forEach(function (e) {
          var r = p(e, "COD_ALMOX"),
            t = p(e, "DES_ALMOX");
          r &&
            t &&
            e.querySelectorAll("G_COD_ITEM").forEach(function (e) {
              var a = p(e, "COD_ITEM"),
                n = p(e, "DESC_TECNICA"),
                i = p(e, "COD_UNID_MED"),
                s = h(p(e, "CUSTO_MED")),
                c = h(p(e, "SLD_ATUAL")),
                d = Math.round(s * c * 100) / 100,
                u = D(e, "TMASC_ITEM_ID"),
                l = p(e, "CF_MASCARA");
              o.push({
                chave: a + "|" + r + "|" + u,
                cod: a,
                desc: n,
                unid: i,
                custo: s,
                sld: c,
                valor: d,
                almox: r,
                almoxD: t,
                mascaraId: u,
                mascaraDesc: l,
                _busca: (a + " " + n).toLowerCase(),
              });
            });
        }),
        {
          ok: !0,
          registros: o,
          meta: { reportInfo: r },
          totalRegistros: o.length,
        }
      );
    },
    estrutura: function (e) {
      var r = [];
      e.querySelectorAll("LIST_G_LINHA > G_LINHA").forEach(function (e) {
        var o = (e.querySelector("LINHA") ? e.querySelector("LINHA").textContent : "").trim();
        o && r.push(o);
      });
      var o = [];
      e.querySelectorAll("LIST_G_QUEBRA > G_QUEBRA > LIST_G_COD_ITEM > G_COD_ITEM").forEach(function (e) {
        var r = [];
        e.querySelectorAll("LIST_G_ITEM_ID1 > G_ITEM_ID1").forEach(function (e) {
          var o = p(e, "COD_ITEM1");
          r.push({
            id: p(e, "ID"),
            tabPaiId: p(e, "TAB_PAI_ID"),
            seqOrd: Number(p(e, "SEQ_ORD")) || 0,
            nivel: Number(p(e, "NIVEL")) || 0,
            codigo: v(o),
            codigoRaw: o,
            descricao: p(e, "DESC_TECNICA1"),
            unidade: p(e, "COD_UNID_MED1"),
            quantidade: h(p(e, "QTDE")),
            tipoItem: p(e, "TP_ITEM"),
            tipoEstrutura: p(e, "TP_ESTRU"),
            geraInsp: p(e, "GERA_INSP"),
            itemprIdFilho: p(e, "ITEMPR_ID_FILHO"),
            filhoId: p(e, "FILHO_ID"),
            mascaraFilho: p(e, "MASCARA3"),
            mascaraIdFilho: D(e, "TMASC_ITEM_ID_FILHO"),
            mascaraFilhoRet: T(p(e, "CF_RETORNA_MASCARA_FILHO")),
            formula: p(e, "DES_FORMULA"),
            qtdeFormula: p(e, "CP_QTDE_FORMULA"),
            qtdeRetorna: h(p(e, "CF_RETORNA_QTDE")),
            rotFil: p(e, "CS_ROT_FIL"),
            validacoes: p(e, "CS_VALIDACOES"),
            busca: (v(o) + " " + p(e, "DESC_TECNICA1")).toLowerCase(),
          });
        });
        var t = p(e, "COD_ITEM"),
          a = D(e, "TMASC_ITEM_ID_P");
        o.push({
          id: p(e, "ID1"),
          mascaraItemIdP: a,
          codigo: t,
          descricao: p(e, "DESC_TECNICA"),
          unidade: p(e, "COD_UNID_MED"),
          mascara: a ? p(e, "MASCARA") : "",
          mascara2: p(e, "MASCARA2"),
          mascara3: p(e, "MASCARA3"),
          nivel: Number(p(e, "NIVEL1")) || 0,
          itemId: p(e, "ITEM_ID"),
          itemPrPaiId: p(e, "ITEMPR_PAI_ID"),
          emprId: p(e, "EMPR_ID"),
          mascaraRetorna: T(p(e, "CF_RETORNA_MASCARA_PAI")),
          componentes: r,
          totalFabricados: r.filter(function (e) {
            return "F" === e.tipoItem;
          }).length,
          totalComprados: r.filter(function (e) {
            return "C" === e.tipoItem;
          }).length,
          totalFant: r.filter(function (e) {
            return "Fant" === e.tipoEstrutura;
          }).length,
          busca: (t + " " + p(e, "DESC_TECNICA")).toLowerCase(),
        });
      });
      var t = [];
      return (
        o.forEach(function (e) {
          e.componentes.forEach(function (r) {
            ((r.produtoPai = e.codigo), (r.produtoPaiId = e.id), t.push(r));
          });
        }),
        {
          ok: !0,
          registros: o,
          meta: {
            reportInfo: r,
            totalProdutos: o.length,
            totalComponentes: t.length,
            totalFabricados: t.filter(function (e) {
              return "F" === e.tipoItem;
            }).length,
            totalComprados: t.filter(function (e) {
              return "C" === e.tipoItem;
            }).length,
          },
          totalRegistros: t.length,
        }
      );
    },
    ordens: function (e) {
      var o = [];
      e.querySelectorAll("G_LINHA > LINHA").forEach(function (e) {
        var r = (e.textContent || "").trim();
        r && o.push(r);
      });
      var t = [];
      return (
        e.querySelectorAll("G_DT_INICIAL").forEach(function (e) {
          var o = [];
          e.querySelectorAll("OBS").forEach(function (e) {
            var r = (e.textContent || "").trim();
            r && o.push(r);
          });
          var a = {};
          e.querySelectorAll("G_WG_ORDENS_ID").forEach(function (e) {
            var r = p(e, "COD_ITEM1");
            if (r) {
              var o = D(e, "TMASC_ITEM_ID_DEM");
              a[r + "|" + o] = {
                descItem: p(e, "DESC_TECNICA"),
                unidMed: p(e, "COD_UNID_MED"),
                qtde: h(p(e, "QTDE1")),
                qtdeRequisitada: h(p(e, "QTDE_REQUIS")),
                qtdePendente: h(p(e, "QTDE_PENDENTE1")),
                mascaraId: o,
                mascaraDesc: p(e, "MASCARA_DEM"),
              };
            }
          });
          var n = [];
          e.querySelectorAll("G_SEQ").forEach(function (e) {
            var o = [];
            e.querySelectorAll("G_TORDENS_CON_ID").forEach(function (e) {
              var r = p(e, "CP_COD_ITEM"),
                t = p(e, "CP_TMASC_ITEM_ID"),
                n = a[r + "|" + t] || a[r + "|"];
              o.push({
                id: p(e, "TORDENS_CON_ID"),
                demandaId: p(e, "DEMANDA_ID1"),
                codItem: r,
                mascaraId: t,
                descItem: p(e, "CP_DESC_ITEM"),
                unidMed: p(e, "CP_COD_UNID_MED"),
                qtdeNecessaria: n ? n.qtde : void 0,
                qtdeRequisitada: n ? n.qtdeRequisitada : void 0,
                qtdePendenteNecessidade: n ? n.qtdePendente : void 0,
                mascaraDesc: n ? n.mascaraDesc : void 0,
              });
            });
            var t = [];
            (e.querySelectorAll("G_DT_APONT").forEach(function (e) {
              var o = [];
              (e.querySelectorAll("G_ID_REF").forEach(function (e) {
                o.push({
                  motivo: p(e, "MOTIVO"),
                  qtde: h(p(e, "QTDE1")),
                });
              }),
                t.push({
                  data: p(e, "DT_APONT"),
                  dataTs: r(p(e, "DT_APONT")),
                  quantidade: h(p(e, "QUANTIDADE")),
                  tempo: h(p(e, "TEMPO1")),
                  finalizado: p(e, "FINALIZADO"),
                  tipoApontamento: p(e, "TP_APONT"),
                  operador: p(e, "OPERADOR"),
                  usuario: p(e, "USUARIO"),
                  qtdeRefugo: h(p(e, "QTDE_REFUGO1")),
                  motivosRefugo: o,
                }));
            }),
              n.push({
                seq: p(e, "SEQ"),
                codOperacao: p(e, "COD_OPERACAO"),
                descOperacao: p(e, "DESC_OPERACAO"),
                codCentro: p(e, "COD_CENTRO"),
                descCentro: p(e, "DESC_CENTRO"),
                tempo: h(p(e, "TEMPO")),
                unidMed1: p(e, "UNID_MED1"),
                tempoPreparo: h(p(e, "TEMPO_PREPAR")),
                origem: p(e, "ORIGEM"),
                componentes: o,
                apontamentos: t,
              }));
          });
          var i = h(p(e, "QTDE")),
            s = h(p(e, "QTDE_ENTREGUE")),
            c = p(e, "COD_ITEM"),
            d = p(e, "DESCRICAO"),
            u = p(e, "NUM_ORDEM"),
            l = p(e, "ID") || u;
          t.push({
            id: l,
            numOrdem: u,
            tipoOrdem: p(e, "TIPO_ORDEM"),
            codItem: c,
            mascaraId: D(e, "TMASC_ITEM_ID"),
            descricao: d,
            unidMed: p(e, "UNID_MED"),
            qtde: i,
            qtdeEntregue: s,
            qtdeRefugo: h(p(e, "QTDE_REFUGO")),
            qtdePendente: h(p(e, "QTDE_PENDENTE")),
            situacao: p(e, "DECODE_SITUACAO_L_LIB_F_FIR_P_"),
            dtInicial: p(e, "TO_CHAR_DT_INICIAL_DD_MM_RR"),
            dtFinal: p(e, "TO_CHAR_DT_FINAL_DD_MM_RR"),
            dtInicialTs: r(p(e, "TO_CHAR_DT_INICIAL_DD_MM_RR")),
            dtFinalTs: r(p(e, "TO_CHAR_DT_FINAL_DD_MM_RR")),
            percentualConcluido: i > 0 ? Math.round((s / i) * 100) : 0,
            totalComponentes: n.reduce(function (e, r) {
              return e + r.componentes.length;
            }, 0),
            totalApontamentos: n.reduce(function (e, r) {
              return e + r.apontamentos.length;
            }, 0),
            roteiro: n,
            _busca: (c + " " + d + " " + u).toLowerCase(),
          });
        }),
        {
          ok: !0,
          registros: t,
          meta: { reportInfo: o, totalOrdens: t.length },
          totalRegistros: t.length,
        }
      );
    },
    pedidosCompra: function (e) {
      var o = [];
      e.querySelectorAll("LIST_G_LINHA > G_LINHA").forEach(function (e) {
        var r = (e.querySelector("LINHA") ? e.querySelector("LINHA").textContent : "").trim();
        r && o.push(r);
      });
      var t = [];
      e.querySelectorAll("LIST_G_COD_PEDC > G_COD_PEDC").forEach(function (e) {
        e.querySelectorAll("LIST_G_TPED_OBS > G_TPED_OBS").forEach(function (o) {
          var a = [];
          o.querySelectorAll("LIST_G_MASC_ITEM_ID > G_MASC_ITEM_ID").forEach(function (e) {
            var o = h(p(e, "QTDE")),
              t = h(p(e, "QTDE_ATENDIDA")),
              n = h(p(e, "QTDE_CANC"));
            o - t - n <= 0 ||
              a.push({
                numItem: Number(p(e, "SEQ_IT_PEDC")) || 0,
                codigo: p(e, "ITEM_COD").trim(),
                descricao: p(e, "ITEM_DESC_TECNICA").trim(),
                obs: p(e, "OBS"),
                qtde: o,
                dtEntrega: p(e, "DT_ENTREGA"),
                dtEntregaTs: r(p(e, "DT_ENTREGA")),
                precoUnit: h(p(e, "PRECO_UNITARIO")),
                vlrBrt: h(p(e, "TOT_BRUTO")),
                unidade: p(e, "UNID_MED"),
                vlrLiq: h(p(e, "TOT_LIQUIDO")),
                vlrLiqIpi: h(p(e, "TOT_LIQUIDO_IPI")),
                qtdAtendida: t,
                qtdCancelada: n,
                posicao: p(e, "POSICAO"),
                seqItem: p(e, "SEQ_IT_PEDC"),
                tpUtilizacao: p(e, "TP_UTILIZACAO"),
              });
          });
          var n = p(e, "COD_PEDC"),
            i = C(p(o, "FOR_DESCRICAO")),
            s = p(o, "OBSERVACAO1") || p(o, "OBSERVACAO"),
            c = p(o, "POSICAO1"),
            d = [n, i, p(o, "FOR_ENDERECO"), p(o, "FOR_UF"), s].concat(
              a.map(function (e) {
                return e.codigo + " " + e.descricao;
              }),
            );
          t.push({
            id: p(o, "ID2"),
            numPedido: n,
            dtEmissao: p(e, "DT_EMIS"),
            cliente: i,
            endForn: p(o, "FOR_ENDERECO"),
            bairroForn: p(o, "FOR_BAIRRO"),
            ufForn: p(o, "FOR_UF"),
            cidadeForn: p(o, "L_CID_DESC"),
            obs: s,
            sitPdv: c,
            posPdv: c,
            tipo: p(o, "TIPO"),
            vlrBruto: h(p(o, "TOT_BRUTO1")),
            vlrLiquido: h(p(o, "TOT_LIQUIDO1")),
            vlrLiqIpi: h(p(o, "TOT_LIQUIDO_IPI1")),
            cfVlrBrt: h(p(o, "TOT_BRUTO1")),
            cfVlrLiq: h(p(o, "TOT_LIQUIDO1")),
            cfSituacao: c,
            cfPosicao: c,
            itens: a,
            totalItens: a.length,
            busca: d.join(" ").toLowerCase(),
          });
        });
      });
      var a = 0,
        n = 0,
        i = 0,
        s = 0;
      return (
        t.forEach(function (e) {
          ((a += e.cfVlrBrt), (s += e.totalItens), "A" === e.sitPdv ? n++ : "P" === e.sitPdv && i++);
        }),
        {
          ok: !0,
          registros: t,
          meta: {
            reportInfo: o,
            totalPedidos: t.length,
            totalItens: s,
            totalBruto: a,
            totalAtendidos: n,
            totalPendentes: i,
          },
          totalRegistros: t.length,
        }
      );
    },
    pedidosVenda: function (e) {
      var r = [];
      e.querySelectorAll("LIST_G_LINHA > G_LINHA").forEach(function (e) {
        var o = (e.querySelector("LINHA") ? e.querySelector("LINHA").textContent : "").trim();
        o && r.push(o);
      });
      var o = [];
      e.querySelectorAll("LIST_G_PEDIDOS_VENDA > G_PEDIDOS_VENDA").forEach(function (e) {
        var r = [];
        e.querySelectorAll("LIST_G_ITENS_PDV > G_ITENS_PDV").forEach(function (e) {
          var o = (function (e) {
            for (var r = String(e || "").split("\n"), o = (r[0] || "").trim(), t = "", a = "", n = 1; n < r.length; n++) {
              var i = r[n].match(/^\s*\((\d+)\)\s*(.*)$/);
              if (i) {
                ((t = i[1]), (a = i[2].trim()));
                break;
              }
            }
            return { nome: o, mascaraId: t, mascaraDesc: a };
          })(p(e, "TITENS_PDV_DESCRICAO"));
          r.push({
            numItem: Number(p(e, "TITENS_PDV_NUM_ITEM")) || 0,
            codigo: p(e, "COD_ITEM").trim(),
            descricao: o.nome,
            mascaraId: o.mascaraId,
            mascaraDesc: o.mascaraDesc,
            qtde: h(p(e, "TITENS_PDV_QTDE")),
            dtEntrega: p(e, "TITENS_PDV_DT_ENTREGA"),
            precoUnit: h(p(e, "PRECO_UNITARIO_ITEM")),
            vlrBrt: h(p(e, "VLR_BRT")),
            unidade: p(e, "COD_UNID_MED"),
            vlrIpi: h(p(e, "VLR_IPI")),
            vlrLiqIpi: h(p(e, "VLR_LIQ_IPI")),
          });
        });
        var t = p(e, "NUM_PEDIDO"),
          a = C(p(e, "CLIENTE")),
          n = p(e, "OBS"),
          i = p(e, "OBS_CLI"),
          s = p(e, "DIVISAO_VENDA"),
          c = [t, a, s, p(e, "CID_FAT"), p(e, "ORDEM_CPR"), n, i].concat(
            r.map(function (e) {
              return e.codigo + " " + e.descricao + " " + e.mascaraDesc;
            }),
          );
        o.push({
          id: p(e, "ID"),
          numPedido: t,
          dtEmissao: p(e, "DT_EMISSAO"),
          cliente: a,
          obs: n,
          obsCli: i,
          sitPdv: p(e, "SIT_PDV"),
          posPdv: p(e, "POS_PDV"),
          endUfCid: p(e, "END_UF_CID"),
          divisaoVenda: s,
          cfSituacao: p(e, "CF_SITUACAO"),
          cfPosicao: p(e, "CF_POSICAO"),
          cfVlrBrt: h(p(e, "CF_TOT_VLR_BRT")),
          cfVlrLiq: h(p(e, "CF_TOT_VLR_LIQ")),
          cfVlrLiqIpi: h(p(e, "CF_VLR_LIQ_IPI")),
          cfVlrIpi: h(p(e, "CF_TOT_VLR_IPI")),
          csVlrDescPdv: h(p(e, "CS_TOT_VLR_DESC_PDV")),
          csVlrAcresPdv: h(p(e, "CS_TOT_VLR_ACRES_PDV")),
          itens: r,
          totalItens: r.length,
          busca: c.join(" ").toLowerCase(),
        });
      });
      var t = 0,
        a = 0,
        n = 0,
        i = 0;
      return (
        o.forEach(function (e) {
          ((t += e.cfVlrBrt), (i += e.totalItens), "BLQ" === e.sitPdv ? a++ : "LIB" === e.sitPdv && n++);
        }),
        {
          ok: !0,
          registros: o,
          meta: {
            reportInfo: r,
            totalPedidos: o.length,
            totalItens: i,
            totalBruto: t,
            totalBloqueados: a,
            totalLiberados: n,
          },
          totalRegistros: o.length,
        }
      );
    },
    roteiros: function (e) {
      var r = [];
      e.querySelectorAll("LIST_G_LINHA > G_LINHA").forEach(function (e) {
        var o = p(e, "LINHA");
        o && r.push(o);
      });
      var o = [];
      return (
        e.querySelectorAll("LIST_G_QUEBRA > G_QUEBRA > LIST_G_COD_ITEM > G_COD_ITEM").forEach(function (e) {
          var r = [];
          (e.querySelectorAll("LIST_G_ROT_PAI > G_ROT_PAI").forEach(function (e) {
            r.push({
              seq: Number(p(e, "SEQ1")) || 0,
              operacao: p(e, "OPERACAO"),
              centroTrabalho: p(e, "CT_TRAB"),
              tempo: h(p(e, "TEMPO_CORRIGIDO")),
              unidMed: p(e, "COD_UNID_MED2"),
              dtInicio: p(e, "DT_INICIO"),
              dtFim: p(e, "DT_FIM"),
              origem: p(e, "ORIGEM"),
            });
          }),
            r.sort(function (e, r) {
              return e.seq - r.seq;
            }));
          var t = p(e, "COD_ITEM"),
            a = p(e, "DESC_TECNICA");
          o.push({
            codigo: t,
            id: p(e, "ID1"),
            descricao: a,
            unidade: p(e, "COD_UNID_MED"),
            mascaraItemIdP: D(e, "TMASC_ITEM_ID_P"),
            operacoes: r,
            busca: (t + " " + a).toLowerCase(),
          });
        }),
        {
          ok: !0,
          registros: o,
          meta: { reportInfo: r, totalItens: o.length },
          totalRegistros: o.length,
        }
      );
    },
  };
  async function A(e, r, o, t, a, n, i) {
    var s = await d("historico", e);
    await u("historico", {
      hash: e,
      tipo: t,
      nomeArquivo: r,
      tamanho: o,
      totalRegistros: a,
      meta: n || {},
      registros: i || [],
      primeiroAcesso: s ? s.primeiroAcesso : Date.now(),
      ultimoAcesso: Date.now(),
      acessos: s ? (s.acessos || 0) + 1 : 1,
    });
  }
  async function S(e) {
    return (await l("historico"))
      .filter(function (r) {
        return r.tipo === e;
      })
      .sort(function (e, r) {
        return r.ultimoAcesso - e.ultimoAcesso;
      });
  }
  var O = ["estoque", "estrutura", "ordens", "pedidosCompra", "pedidosVenda", "roteiros", "historico"];
  (!(async function () {
    for (var r = Object.keys(e), o = 0; o < r.length; o++) {
      var a = r[o];
      try {
        var n = await l(e[a].store);
        n && n.length && t(a, n);
      } catch (e) {}
    }
  })(),
    (window.Mazi = {
      TIPO_MAP: e,
      DETECCAO_TIPO: n,
      detectarTipoXML: i,
      dbGet: d,
      dbPut: u,
      dbGetAll: l,
      dbCount: I,
      dbDelete: _,
      dbClear: f,
      dbBulkPut: async function (e, r) {
        try {
          var o = await c();
          return await new Promise(function (t, a) {
            var n = o.transaction(e, "readwrite"),
              i = n.objectStore(e);
            (r.forEach(function (e) {
              i.put(e);
            }),
              (n.oncomplete = function () {
                t(!0);
              }),
              (n.onerror = function () {
                a(n.error);
              }));
          });
        } catch (e) {
          return !1;
        }
      },
      dbSubstituirStore: m,
      calcularHash: E,
      wDataBRparaTs: r,
      CONVERTERS: g,
      construirIndices: t,
      indexarEstruturaPorCodigo: o,
      esc: function (e) {
        var r = document.createElement("div");
        return ((r.textContent = e), r.innerHTML);
      },
      exportarCSV: function (e, r, o) {
        var t = [
          r
            .map(function (e) {
              return '"' + e.titulo.replace(/"/g, '""') + '"';
            })
            .join(";"),
        ];
        o.forEach(function (e) {
          t.push(
            e
              .map(function (e, o) {
                return (function (e, r) {
                  return "numero" === r
                    ? Number(e || 0)
                        .toFixed(2)
                        .replace(".", ",")
                    : "cru" === r
                      ? null == e
                        ? ""
                        : String(e)
                      : '"' + String(null == e ? "" : e).replace(/"/g, '""') + '"';
                })(e, r[o] ? r[o].tipo : "texto");
              })
              .join(";"),
          );
        });
        var a = "\ufeff" + t.join("\r\n"),
          n = new Blob([a], { type: "text/csv;charset=utf-8;" }),
          i = new Date();
        function s(e) {
          return String(e).padStart(2, "0");
        }
        var c = i.getFullYear() + "-" + s(i.getMonth() + 1) + "-" + s(i.getDate()),
          d = s(i.getHours()) + s(i.getMinutes()) + s(i.getSeconds()),
          u = document.createElement("a");
        ((u.href = URL.createObjectURL(n)), (u.download = e + "_mazi_" + c + "-" + d + ".csv"), u.click(), URL.revokeObjectURL(u.href));
      },
      formatarTamanho: function (e) {
        return e || 0 === e ? (e < 1024 ? e + " B" : e < 1048576 ? (e / 1024).toFixed(1) + " KB" : (e / 1048576).toFixed(2) + " MB") : "";
      },
      showLoading: function (e) {
        ((document.getElementById("loadingText").textContent = e || "Processando..."), document.getElementById("loadingOverlay").classList.add("show"));
      },
      hideLoading: function () {
        document.getElementById("loadingOverlay").classList.remove("show");
      },
      registrarHistorico: A,
      listarHistoricoPorTipo: S,
      excluirHistorico: async function (r) {
        await _("historico", r);
      },
      excluirHistoricoTipo: async function (r) {
        for (var o = await S(r), t = 0; t < o.length; t++) await _("historico", o[t].hash);
        var n = e[r],
          i = n ? n.store : r;
        (await f(i), a(r));
      },
      limparIndicesTipo: a,
      storeTemDados: async function (r) {
        var o = e[r],
          t = o ? o.store : r;
        return (await I(t)) > 0;
      },
      getConfig: async function (e, r) {
        var o = await d("configuracoes", e);
        return o && void 0 !== o.valor ? o.valor : r;
      },
      salvarConfig: async function (e, r) {
        return await u("configuracoes", {
          chave: e,
          valor: r,
          atualizadoEm: Date.now(),
        });
      },
      limparTudo: async function () {
        for (var e = 0; e < O.length; e++) await f(O[e]);
        (window.MaziIndex.ordensPorId.clear(),
          window.MaziIndex.ordensPorItem.clear(),
          window.MaziIndex.produtosPorCodigo.clear(),
          window.MaziIndex.produtosPorCodigoMascara.clear(),
          window.MaziIndex.estoquePorChave.clear(),
          window.MaziIndex.pedidosCompraPorId.clear(),
          window.MaziIndex.roteirosPorCodigo.clear(),
          window.cacheDemandas.clear());
      },
      processarArquivoGenerico: async function (r, o, a, n, s, c) {
        function d(e, r) {
          s && s(e, r);
        }
        try {
          d(15, "Identificando tipo do XML...");
          var u = new DOMParser().parseFromString(r, "text/xml"),
            I = u.querySelector("parsererror");
          if (I)
            return {
              ok: !1,
              error: "Erro ao parsear XML: " + (I.textContent || "").substring(0, 300),
            };
          var _ = n || i(u);
          if (!_ || !e[_])
            return {
              ok: !1,
              error: "Nao foi possivel identificar o tipo deste XML.",
            };
          d(35, "Calculando hash...");
          var f = await E(r);
          d(55, "Convertendo dados...");
          var p = g[_](u);
          if (!p || !p.ok)
            return {
              ok: !1,
              error: "Erro ao processar XML: " + (p ? p.error : "desconhecido"),
            };
          d(85, "Salvando no banco MaziMRP...");
          var D = e[_].store,
            h = p.registros || [],
            v = p.totalRegistros || 0;
          if (c && c.mergeTombstone) {
            d(88, "Mesclando com registros existentes...");
            var C =
                !0 === c.mergeTombstone
                  ? {
                      chave: "numPedido",
                      campo: "sitPdv",
                      valor: "Atendido",
                    }
                  : c.mergeTombstone,
              T = C.camposPreservar || [],
              S = await l(D),
              O = {};
            S.forEach(function (e) {
              O[e[C.chave]] = e;
            });
            var P = {};
            h = h.map(function (e) {
              P[e[C.chave]] = !0;
              var r = O[e[C.chave]];
              if (!r || !T.length) return e;
              var o = Object.assign({}, e);
              return (
                T.forEach(function (e) {
                  void 0 !== r[e] && (o[e] = r[e]);
                }),
                o
              );
            });
            var w = [];
            (S.forEach(function (e) {
              if (!P[e[C.chave]]) {
                var r = Object.assign({}, e);
                ((r[C.campo] = C.valor), w.push(r));
              }
            }),
              (v = (h = w.concat(h)).length));
          }
          return (
            await m(D, h),
            t(_, h),
            await A(f, o, a, _, v, p.meta || {}, h),
            d(100, "Pronto!"),
            {
              ok: !0,
              tipo: _,
              hash: f,
              registros: h,
              totalRegistros: v,
              meta: p.meta || {},
            }
          );
        } catch (e) {
          return (
            console.error(e),
            {
              ok: !1,
              error: "Erro ao processar dados: " + (e && e.message ? e.message : String(e)),
            }
          );
        }
      },
      criarFluxoUpload: function (e) {
        var r = e.prefixo,
          o = e.tipo,
          t = e.unidade || "registros",
          a = e.labelProcessando || "Processando arquivo...",
          n = e.confirmLimpar || "Limpar todo o histórico e os dados salvos?",
          i = e.aplicarDados,
          s = e.renderizar,
          c = e.aoResetar,
          d = e.mergeTombstone;
        function u(e) {
          return document.getElementById(r + "-" + e);
        }
        function l(e, r) {
          ((u("uploadScreen").style.display = "none"),
            (u("dashboard").style.display = "block"),
            (u("headerDate").textContent = (e ? "Carregado do cache em: " : "Carregado em: ") + new Date(r || Date.now()).toLocaleString("pt-BR")));
          var o = u("btnReset");
          (o.classList.toggle("btn-back-cache", !!e), (o.innerHTML = (e ? '<i class="fa-solid fa-bolt"></i> ' : "") + "Carregar outro XML"), s && s());
        }
        function I() {
          ((u("dashboard").style.display = "none"), (u("uploadScreen").style.display = "flex"), (u("fileInput").value = ""), c && c(), m());
        }
        function _(e) {
          var r = window.Mazi;
          if (e.name.match(/\.xml$/i)) {
            var t = u("progressWrap"),
              n = u("progressFill"),
              s = u("progressText");
            ((t.style.display = "block"), (n.style.width = "10%"), (s.textContent = "Lendo arquivo..."), r.showLoading("Lendo arquivo XML..."));
            var c = new FileReader();
            ((c.onload = function (r) {
              !(async function (e, r, t, n, s, c) {
                var u = window.Mazi;
                try {
                  u.showLoading(a);
                  var I = await u.processarArquivoGenerico(
                    e,
                    r,
                    t,
                    o,
                    function (e, r) {
                      ((n.style.width = e + "%"), r && (s.textContent = r), u.showLoading(r));
                    },
                    { mergeTombstone: d },
                  );
                  if (!I.ok) return (alert(I.error || "Erro ao processar o arquivo."), (c.style.display = "none"), void u.hideLoading());
                  (i(I.registros, (I.meta && (I.meta.reportInfo || I.meta.linhas)) || [], I.hash),
                    setTimeout(function () {
                      (l(!1, Date.now()), (c.style.display = "none"), u.hideLoading(), m(), window.atualizarBadgesSidebar && window.atualizarBadgesSidebar());
                    }, 50));
                } catch (e) {
                  (console.error(e), alert("Erro: " + (e && e.message ? e.message : e)), (c.style.display = "none"), u.hideLoading());
                }
              })(r.target.result, e.name, e.size, n, s, t);
            }),
              (c.onerror = function () {
                (alert("Erro ao ler o arquivo"), (t.style.display = "none"), r.hideLoading());
              }),
              c.readAsText(e, "ISO-8859-1"));
          } else alert("Por favor, selecione um arquivo .XML");
        }
        async function f(e) {
          var r = window.Mazi;
          try {
            var o = await r.dbGet("historico", e);
            if (!o || !o.registros || !o.registros.length) return void alert("Não foi possível carregar este arquivo do histórico.");
            (i(o.registros, (o.meta && (o.meta.reportInfo || o.meta.linhas)) || [], e), l(!0, o.ultimoAcesso || Date.now()), m());
          } catch (e) {
            (console.error(e), alert("Erro ao carregar o histórico."));
          }
        }
        async function m() {
          var e = window.Mazi,
            r = await e.listarHistoricoPorTipo(o),
            a = u("recentesLista"),
            n = u("recentes");
          if (!r.length) return (n.classList.remove("tem-itens"), void (a.innerHTML = ""));
          r = r.slice(0, 8);
          var i = "";
          (r.forEach(function (r) {
            i +=
              '<div class="recente-item" data-hash="' +
              r.hash +
              '"><div class="recente-info"><div class="recente-nome"><i class="fa-regular fa-file-code"></i> ' +
              e.esc(r.nomeArquivo) +
              '</div><div class="recente-meta">' +
              (r.totalRegistros || 0) +
              " " +
              t +
              " &middot; " +
              e.formatarTamanho(r.tamanho) +
              " &middot; " +
              new Date(r.ultimoAcesso).toLocaleDateString("pt-BR") +
              '</div></div><button class="recente-del" data-hash-del="' +
              r.hash +
              '" title="Remover"><i class="fa-solid fa-trash"></i></button></div>';
          }),
            (a.innerHTML = i),
            n.classList.add("tem-itens"),
            a.querySelectorAll(".recente-item").forEach(function (r) {
              r.addEventListener("click", async function (o) {
                o.target.closest(".recente-del") || (e.showLoading("Carregando dados..."), await f(r.dataset.hash), e.hideLoading());
              });
            }),
            a.querySelectorAll(".recente-del").forEach(function (r) {
              r.addEventListener("click", async function (o) {
                (o.stopPropagation(), await e.excluirHistorico(r.dataset.hashDel), I(), window.atualizarBadgesSidebar && window.atualizarBadgesSidebar());
              });
            }));
        }
        return {
          handleFile: _,
          carregarDadosExistentes: async function () {
            var e = window.Mazi;
            try {
              var r = await e.dbGetAll(o);
              if (!r || !r.length) return;
              var t = await e.listarHistoricoPorTipo(o),
                a = (t.length && t[0].meta && (t[0].meta.reportInfo || t[0].meta.linhas)) || [],
                n = t.length ? t[0].hash : null;
              (i(r, a, n), l(!0, t.length ? t[0].ultimoAcesso : Date.now()));
            } catch (e) {
              console.error(e);
            }
          },
          carregarHistorico: f,
          popularRecentes: m,
          mostrarDashboard: l,
          resetDashboard: I,
          wireUpload: function () {
            var e = window.Mazi,
              r = u("dropZone"),
              t = u("fileInput");
            (u("btnBrowse").addEventListener("click", function (e) {
              (e.stopPropagation(), t.click());
            }),
              r.addEventListener("click", function () {
                t.click();
              }),
              r.addEventListener("dragover", function (e) {
                (e.preventDefault(), r.classList.add("dragover"));
              }),
              r.addEventListener("dragleave", function () {
                r.classList.remove("dragover");
              }),
              r.addEventListener("drop", function (e) {
                (e.preventDefault(), r.classList.remove("dragover"), e.dataTransfer.files.length && _(e.dataTransfer.files[0]));
              }),
              t.addEventListener("change", function () {
                t.files.length && _(t.files[0]);
              }),
              u("btnReset").addEventListener("click", I),
              u("btnLimparHistorico").addEventListener("click", async function () {
                confirm(n) && (await e.excluirHistoricoTipo(o), I(), window.atualizarBadgesSidebar && window.atualizarBadgesSidebar());
              }));
          },
        };
      },
      get MaziIndex() {
        return window.MaziIndex;
      },
      get cacheDemandas() {
        return window.cacheDemandas;
      },
    }));
})();

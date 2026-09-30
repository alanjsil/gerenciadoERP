// MAZI Mobile - Lista de Faltas (Compra) + Estoque (public/mobile.html).
// Autocontido de proposito: nao depende de main-logic.js / janelas/*.js,
// entao nada daqui muda a versao desktop. Usa as MESMAS rotas da versao
// desktop (/api/suprimentos/faltas-listar, /api/suprimentos/faltas-atualizar,
// /api/estoque/saldo) e a MESMA chave de empresa no localStorage
// (mazi_empresa_id) e de tema (mazi_tema).
(function () {
  "use strict";

  var EMPRESA_KEY = "mazi_empresa_id";
  var VIEW_KEY = "mazi_mobile_view";
  var EMPRESAS = [
    { id: 1, nome: "Mazi Máquinas" },
    { id: 3, nome: "Mazi Automotiva" },
    { id: 5, nome: "Castersul" },
  ];
  var LOTE = 40; // cards renderizados por vez (scroll infinito)
  var TIMEOUT_MS = 60000;

  function $(id) {
    return document.getElementById(id);
  }
  function lsGet(k) {
    try {
      return localStorage.getItem(k);
    } catch (e) {
      return null;
    }
  }
  function lsSet(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch (e) {}
  }
  function esc(s) {
    if (s === null || s === undefined) return "";
    return String(s).replace(/[&<>"']/g, function (c) {
      return {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      }[c];
    });
  }
  function fmtN(v, casas) {
    var n = Number(v || 0);
    if (casas === undefined) casas = n % 1 === 0 ? 0 : 2;
    return n.toLocaleString("pt-BR", {
      minimumFractionDigits: casas,
      maximumFractionDigits: Math.max(casas, 2),
    });
  }
  function fmtBRL(v) {
    return Number(v || 0).toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL",
    });
  }
  function isoParaData(iso) {
    var p = String(iso || "")
      .slice(0, 10)
      .split("-");
    if (p.length !== 3) return null;
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    return isNaN(d.getTime()) ? null : d;
  }
  function isoParaBr(iso) {
    var p = String(iso || "")
      .slice(0, 10)
      .split("-");
    return p.length === 3 ? p[2] + "/" + p[1] + "/" + p[0].slice(2) : "";
  }
  function dataParaIso(d) {
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var dd = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + m + "-" + dd;
  }
  function hoje0() {
    var h = new Date();
    h.setHours(0, 0, 0, 0);
    return h;
  }
  function debounce(fn, ms) {
    var t;
    return function () {
      clearTimeout(t);
      t = setTimeout(fn, ms);
    };
  }

  function empresaId() {
    var v = Number(lsGet(EMPRESA_KEY));
    return EMPRESAS.some(function (e) {
      return e.id === v;
    })
      ? v
      : 1;
  }

  async function api(url, opcoes) {
    opcoes = opcoes || {};
    var ctrl = new AbortController();
    var timer = setTimeout(function () {
      ctrl.abort();
    }, TIMEOUT_MS);
    opcoes.signal = ctrl.signal;
    try {
      var res = await fetch(url, opcoes);
      var data = null;
      try {
        data = await res.json();
      } catch (e) {}
      if (!res.ok)
        throw new Error((data && data.detail) || "Erro " + res.status);
      return data;
    } catch (e) {
      if (e && e.name === "AbortError")
        throw new Error("Tempo limite excedido (" + TIMEOUT_MS / 1000 + "s).");
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  // ------------------------------------------------------------------
  // Toast
  // ------------------------------------------------------------------
  var toastTimer;
  function toast(msg, erro) {
    var el = $("m-toast");
    el.textContent = msg;
    el.classList.toggle("erro", !!erro);
    el.classList.add("visivel");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(
      function () {
        el.classList.remove("visivel");
      },
      erro ? 4500 : 2500,
    );
  }

  // ------------------------------------------------------------------
  // Bottom sheet (com suporte ao botao/gesto "voltar" do Android)
  // ------------------------------------------------------------------
  var sheetAberto = false;
  function abrirSheet(titulo, corpoHtml, rodapeHtml) {
    $("m-sheetTitulo").innerHTML = titulo;
    $("m-sheetCorpo").innerHTML = corpoHtml;
    $("m-sheetRodape").innerHTML = rodapeHtml || "";
    $("m-sheetCorpo").scrollTop = 0;
    $("m-sheet").style.transform = "";
    $("m-sheet").classList.add("aberto");
    $("m-sheetScrim").classList.add("aberto");
    if (!sheetAberto) {
      sheetAberto = true;
      try {
        history.pushState({ mSheet: 1 }, "");
      } catch (e) {}
    }
  }
  function fecharSheet(viaHistorico) {
    if (!sheetAberto) return;
    sheetAberto = false;
    if (document.activeElement && document.activeElement.blur)
      document.activeElement.blur();
    $("m-sheet").classList.remove("aberto");
    $("m-sheet").style.transform = "";
    $("m-sheetScrim").classList.remove("aberto");
    if (!viaHistorico) {
      try {
        history.back();
      } catch (e) {}
    }
  }
  window.addEventListener("popstate", function () {
    if (sheetAberto) fecharSheet(true);
  });

  // arrastar pra baixo pela alca/cabecalho fecha o sheet
  (function () {
    var y0 = null,
      dy = 0;
    function ini(e) {
      y0 = e.touches[0].clientY;
      dy = 0;
      $("m-sheet").style.transition = "none";
    }
    function mov(e) {
      if (y0 === null) return;
      dy = Math.max(0, e.touches[0].clientY - y0);
      $("m-sheet").style.transform = "translateY(" + dy + "px)";
    }
    function fim() {
      if (y0 === null) return;
      $("m-sheet").style.transition = "";
      if (dy > 90) fecharSheet();
      else $("m-sheet").style.transform = "";
      y0 = null;
    }
    [
      document.querySelector(".m-sheet-alca"),
      document.querySelector(".m-sheet-cab"),
    ].forEach(function (el) {
      el.addEventListener("touchstart", ini, { passive: true });
      el.addEventListener("touchmove", mov, { passive: true });
      el.addEventListener("touchend", fim);
      el.addEventListener("touchcancel", fim);
    });
  })();

  // ------------------------------------------------------------------
  // Lista com scroll infinito
  // ------------------------------------------------------------------
  var render = { dados: [], mostrados: 0, alvo: null, fn: null };
  function iniciarLista(alvo, dados, fn) {
    render.alvo = alvo;
    render.dados = dados;
    render.fn = fn;
    render.mostrados = 0;
    alvo.innerHTML = "";
    maisCards();
  }
  function maisCards() {
    if (!render.alvo || render.mostrados >= render.dados.length) return;
    var fatia = render.dados.slice(render.mostrados, render.mostrados + LOTE);
    render.alvo.insertAdjacentHTML(
      "beforeend",
      fatia
        .map(function (d, i) {
          return render.fn(d, render.mostrados + i);
        })
        .join(""),
    );
    render.mostrados += fatia.length;
  }
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(
      function (ents) {
        if (ents[0].isIntersecting) maisCards();
      },
      { rootMargin: "600px" },
    ).observe($("m-sentinela"));
  }

  function estado(html) {
    $("m-estado").innerHTML = html || "";
  }
  function skeleton(alvo) {
    alvo.innerHTML =
      '<div class="m-skel"></div><div class="m-skel"></div><div class="m-skel"></div><div class="m-skel"></div>';
  }

  // ------------------------------------------------------------------
  // FALTAS
  // ------------------------------------------------------------------
  var STATUS_INFO = {
    enviado: { label: "Aguard. previsão", cls: "amarelo" },
    previsao_ok: { label: "Aguard. receb.", cls: "azul" },
    recebido: { label: "Recebido", cls: "verde" },
  };
  var faltas = {
    linhas: null,
    filtradas: [],
    status: "",
    previsao: "",
    carregando: false,
    atualizadoEm: null,
  };

  function faltasDeApi(data) {
    var c = data.columns;
    var ix = function (n) {
      return c.indexOf(n);
    };
    var H = hoje0();
    return data.rows.map(function (r) {
      var o = {
        id: r[ix("ID")],
        dataSol: r[ix("DATA_SOLICITACAO")] || "",
        cod: r[ix("COD_ITEM")] || "",
        desc: r[ix("DESC_ITEM")] || "",
        qtdFalta: r[ix("QTD_FALTA")],
        ordem: r[ix("NUM_ORDEM")],
        ordemDesc: r[ix("ORDEM_DESCRICAO")],
        qtdEstoque: r[ix("QTD_ESTOQUE")],
        obs: r[ix("SOLICITACAO")] || "",
        previsao: r[ix("PREVISAO_CHEGADA")] || "",
        chegou: r[ix("CHEGOU")] === "Sim",
        dataChegada: r[ix("DATA_CHEGADA")] || "",
        status: r[ix("STATUS")] || "",
      };
      var p = isoParaData(o.previsao);
      o.atrasada = !!(p && !o.chegou && p < H);
      o.semOrdem = o.ordemDesc === "-";
      o._busca = [o.cod, o.desc, o.ordem, o.ordemDesc, o.obs]
        .join(" ")
        .toLowerCase();
      return o;
    });
  }

  // Mesma regra dos filtros do relatorio desktop (relatorios.js,
  // suprimentosFaltas.filtrosCliente): status vazio = tudo que nao e'
  // "recebido"; previsao atrasada = tem previsao, nao chegou, previsao < hoje.
  function passaStatus(o, st) {
    return st ? o.status === st : o.status !== "recebido";
  }
  function passaPrevisao(o, pv) {
    if (pv === "com") return !!o.previsao;
    if (pv === "sem") return !o.previsao;
    if (pv === "atrasada") return o.atrasada;
    return true;
  }

  function filtrarFaltas() {
    if (!faltas.linhas) return;
    var q = $("f-busca").value.trim().toLowerCase();
    var base = faltas.linhas.filter(function (o) {
      return !q || o._busca.indexOf(q) !== -1;
    });
    // contagem nos chips de status (respeita busca + filtro de previsao)
    document.querySelectorAll("#f-chipsStatus .m-chip").forEach(function (b) {
      var st = b.dataset.status;
      var n = base.filter(function (o) {
        return passaStatus(o, st) && passaPrevisao(o, faltas.previsao);
      }).length;
      var lbl = b.dataset.label || (b.dataset.label = b.textContent);
      b.innerHTML = esc(lbl) + '<span class="m-chip-n">' + n + "</span>";
    });
    faltas.filtradas = base
      .filter(function (o) {
        return (
          passaStatus(o, faltas.status) && passaPrevisao(o, faltas.previsao)
        );
      })
      .sort(function (a, b) {
        // atrasadas primeiro, depois solicitacao mais recente
        if (a.atrasada !== b.atrasada) return a.atrasada ? -1 : 1;
        return String(b.dataSol).localeCompare(String(a.dataSol));
      });
    var nAtr = faltas.filtradas.filter(function (o) {
      return o.atrasada;
    }).length;
    $("m-resumo").innerHTML =
      "<b>" +
      faltas.filtradas.length +
      "</b> faltas" +
      (nAtr
        ? ' · <b style="color:var(--red-text)">' + nAtr + "</b> atrasadas"
        : "") +
      (faltas.atualizadoEm ? " · " + faltas.atualizadoEm : "");
    estado(
      faltas.filtradas.length
        ? ""
        : '<i class="fa-regular fa-circle-check" style="font-size:1.6rem;display:block;margin-bottom:8px"></i>Nenhuma falta com esses filtros.',
    );
    iniciarLista($("f-lista"), faltas.filtradas, cardFalta);
  }

  function cardFalta(o, i) {
    var st = STATUS_INFO[o.status];
    var cls = o.atrasada ? " atrasada" : o.semOrdem ? " sem-ordem" : "";
    var prev = o.previsao
      ? '<span class="' +
        (o.atrasada ? "alerta" : "") +
        '">Prev. <b>' +
        esc(isoParaBr(o.previsao)) +
        "</b>" +
        (o.atrasada ? " ⚠" : "") +
        "</span>"
      : "<span>Sem previsão</span>";
    return (
      '<button class="m-card' +
      cls +
      '" data-i="' +
      i +
      '">' +
      '<div class="m-card-topo"><span class="m-cod">' +
      esc(o.cod) +
      "</span>" +
      (st
        ? '<span class="m-badge ' + st.cls + '">' + st.label + "</span>"
        : "") +
      "</div>" +
      '<div class="m-desc">' +
      esc(o.desc) +
      "</div>" +
      '<div class="m-meta">' +
      "<span>Falta <b>" +
      esc(fmtN(o.qtdFalta)) +
      "</b></span>" +
      "<span>Estq. <b>" +
      esc(fmtN(o.qtdEstoque)) +
      "</b></span>" +
      (o.ordem
        ? "<span>OF <b>" +
          esc(o.ordem) +
          "</b>" +
          (o.semOrdem
            ? ' <span class="m-badge amarelo">não aberta</span>'
            : "") +
          "</span>"
        : "") +
      prev +
      (o.dataSol
        ? "<span>Sol. <b>" + esc(isoParaBr(o.dataSol)) + "</b></span>"
        : "") +
      "</div>" +
      (o.obs
        ? '<div class="m-obs"><i class="fa-regular fa-comment"></i> ' +
          esc(o.obs) +
          "</div>"
        : "") +
      "</button>"
    );
  }

  async function carregarFaltas() {
    if (faltas.carregando) return;
    faltas.carregando = true;
    girar(true);
    if (!faltas.linhas) {
      skeleton($("f-lista"));
      estado("");
    }
    try {
      var data = await api(
        "/api/suprimentos/faltas-listar?empresa_id=" + empresaId(),
      );
      faltas.linhas = faltasDeApi(data);
      faltas.atualizadoEm = new Date().toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
      });
      if (view === "faltas") filtrarFaltas();
    } catch (e) {
      if (!faltas.linhas) {
        $("f-lista").innerHTML = "";
        estado(
          "Erro ao carregar a Lista de Faltas:<br>" +
            esc(e.message) +
            '<br><button class="m-btn primario" data-acao="recarregar">Tentar novamente</button>',
        );
      } else toast("Erro: " + e.message, true);
    } finally {
      faltas.carregando = false;
      girar(false);
    }
  }

  function abrirFalta(o) {
    var st = STATUS_INFO[o.status];
    var corpo =
      '<div class="m-info-grid">' +
      '<div class="m-info largo"><span>Item</span><b>' +
      esc(o.desc) +
      "</b></div>" +
      '<div class="m-info"><span>Qtd. falta</span><b>' +
      esc(fmtN(o.qtdFalta)) +
      "</b></div>" +
      '<div class="m-info"><span>Qtd. estoque</span><b>' +
      esc(fmtN(o.qtdEstoque)) +
      "</b></div>" +
      '<div class="m-info"><span>Ordem</span><b>' +
      esc(o.ordem || "-") +
      "</b></div>" +
      '<div class="m-info"><span>Solicitada em</span><b>' +
      esc(isoParaBr(o.dataSol) || "-") +
      "</b></div>" +
      (o.ordem
        ? '<div class="m-info largo"><span>Descrição da ordem</span><b' +
          (o.semOrdem ? ' style="color:var(--yellow-text)"' : "") +
          ">" +
          esc(o.semOrdem ? "Ordem não está aberta no ERP" : o.ordemDesc) +
          "</b></div>"
        : "") +
      "</div>" +
      '<div class="m-campo"><label for="fs-prev">Previsão de chegada</label>' +
      '<input type="date" id="fs-prev" value="' +
      esc(String(o.previsao).slice(0, 10)) +
      '" />' +
      '<div class="m-atalhos">' +
      '<button class="m-chip m-chip-sm" data-dias="0">Hoje</button>' +
      '<button class="m-chip m-chip-sm" data-dias="1">Amanhã</button>' +
      '<button class="m-chip m-chip-sm" data-dias="3">+3 dias</button>' +
      '<button class="m-chip m-chip-sm" data-dias="7">+7 dias</button>' +
      '<button class="m-chip m-chip-sm" data-dias="15">+15 dias</button>' +
      "</div></div>" +
      '<div class="m-campo"><label for="fs-obs">Observação</label><textarea id="fs-obs" enterkeyhint="done">' +
      esc(o.obs) +
      "</textarea></div>" +
      (o.chegou
        ? '<div class="m-nota"><i class="fa-solid fa-circle-check" style="color:var(--green)"></i> Já marcado como chegado' +
          (o.dataChegada ? " em " + esc(isoParaBr(o.dataChegada)) : "") +
          ".</div>"
        : '<label class="m-switch" for="fs-chegou"><span><i class="fa-solid fa-box-open" style="color:var(--green);margin-right:8px"></i>Marcar como chegou hoje</span><input type="checkbox" id="fs-chegou" /></label>') +
      '<p class="m-erro" id="fs-erro"></p>';
    abrirSheet(
      esc(o.cod) +
        (st
          ? ' <span class="m-badge ' +
            st.cls +
            '" style="vertical-align:2px">' +
            st.label +
            "</span>"
          : ""),
      corpo,
      '<button class="m-btn" data-acao="fechar">Cancelar</button><button class="m-btn primario" id="fs-salvar">Salvar</button>',
    );
    $("m-sheetCorpo")
      .querySelectorAll("[data-dias]")
      .forEach(function (b) {
        b.addEventListener("click", function () {
          var d = hoje0();
          d.setDate(d.getDate() + Number(b.dataset.dias));
          $("fs-prev").value = dataParaIso(d);
        });
      });
    $("fs-salvar").addEventListener("click", function () {
      salvarFalta(o, this);
    });
  }

  async function salvarFalta(o, btn) {
    var params = new URLSearchParams();
    params.set("id", o.id);
    var prev = $("fs-prev").value;
    if (prev) params.set("previsao_chegada", isoParaBr(prev));
    params.set("solicitacao", $("fs-obs").value.trim());
    var chk = $("fs-chegou");
    if (chk && chk.checked) params.set("chegou", "true");
    btn.disabled = true;
    btn.textContent = "Salvando...";
    try {
      await api("/api/suprimentos/faltas-atualizar?" + params.toString(), {
        method: "POST",
      });
      fecharSheet();
      toast("Falta " + o.cod + " atualizada");
      carregarFaltas();
    } catch (e) {
      $("fs-erro").textContent = "Erro: " + e.message;
      btn.disabled = false;
      btn.textContent = "Salvar";
    }
  }

  // ------------------------------------------------------------------
  // ESTOQUE
  // ------------------------------------------------------------------
  var estoque = {
    itens: null,
    almoxes: [],
    exibidos: [],
    soCodigo: false,
    carregando: false,
    atualizadoEm: null,
  };

  // mesma regra de categoria da janela Estoque desktop (getAlmoxCategory)
  function catAlmox(cod) {
    var n = parseInt(cod, 10);
    if (isNaN(n)) return "outros";
    if (n === 900) return "inativo";
    if (n >= 902) return "externo";
    return "interno";
  }

  function estoqueDeApi(data) {
    var ix = {};
    data.columns.forEach(function (c, i) {
      ix[c] = i;
    });
    return data.rows.map(function (r) {
      var custo = Number(r[ix.CUSTO_MED] || 0);
      var sld = Number(r[ix.SLD_ATUAL] || 0);
      var cod = r[ix.COD_ITEM];
      var desc = r[ix.DESC_TECNICA] || "";
      return {
        cod: cod,
        desc: desc,
        unid: r[ix.COD_UNID_MED] || "",
        custo: custo,
        sld: sld,
        valor: Math.round(custo * sld * 100) / 100,
        almox: r[ix.COD_ALMOX],
        almoxD: r[ix.DES_ALMOX] || "",
        mascara: r[ix.MASCARA] || "",
        cat: catAlmox(r[ix.COD_ALMOX]),
        _cod: String(cod).toLowerCase(),
        _busca: (cod + " " + desc).toLowerCase(),
      };
    });
  }

  function montarFiltrosEstoque() {
    var mapa = {};
    estoque.itens.forEach(function (i) {
      var g =
        mapa[i.almox] ||
        (mapa[i.almox] = {
          cod: i.almox,
          desc: i.almoxD,
          valor: 0,
          cat: i.cat,
        });
      g.valor += i.valor;
    });
    estoque.almoxes = Object.keys(mapa)
      .map(function (k) {
        return mapa[k];
      })
      .sort(function (a, b) {
        return b.valor - a.valor;
      });
    var cats = {
      interno: "Internos",
      externo: "Externos",
      inativo: "Inativos",
    };
    var selCat = $("e-cat");
    var catAtual = selCat.value;
    selCat.innerHTML =
      '<option value="">Todas categorias</option>' +
      Object.keys(cats)
        .filter(function (k) {
          return estoque.almoxes.some(function (a) {
            return a.cat === k;
          });
        })
        .map(function (k) {
          return '<option value="' + k + '">' + cats[k] + "</option>";
        })
        .join("");
    selCat.value = catAtual;
    montarSelectAlmox();
  }
  function montarSelectAlmox() {
    var cat = $("e-cat").value;
    var sel = $("e-almox");
    var atual = sel.value;
    sel.innerHTML =
      '<option value="">Todos almoxarifados</option>' +
      estoque.almoxes
        .filter(function (a) {
          return !cat || a.cat === cat;
        })
        .map(function (a) {
          return (
            '<option value="' +
            esc(a.cod) +
            '">' +
            esc(a.desc || a.cod) +
            "</option>"
          );
        })
        .join("");
    sel.value = atual;
    if (sel.value !== atual) sel.value = "";
  }

  // agrupa por codigo quando nenhum almoxarifado esta selecionado (igual
  // desktop: agruparPorCod), com custo medio ponderado pelo saldo
  function agruparPorCod(itens) {
    var g = {},
      ordem = [];
    itens.forEach(function (i) {
      var x = g[i.cod];
      if (!x) {
        x = g[i.cod] = {
          cod: i.cod,
          desc: i.desc,
          unid: i.unid,
          sld: 0,
          valor: 0,
          _cp: 0,
          linhas: [],
        };
        ordem.push(i.cod);
      }
      x.sld += i.sld;
      x.valor += i.valor;
      x._cp += i.sld * i.custo;
      x.linhas.push(i);
    });
    return ordem.map(function (k) {
      var x = g[k];
      x.sld = Math.round(x.sld * 10000) / 10000;
      x.valor = Math.round(x.valor * 100) / 100;
      x.custo =
        x.sld > 0
          ? x._cp / x.sld
          : x.linhas.reduce(function (s, l) {
              return s + l.custo;
            }, 0) / x.linhas.length;
      return x;
    });
  }

  function filtrarEstoque() {
    if (!estoque.itens) return;
    var q = $("e-busca").value.trim().toLowerCase();
    var cat = $("e-cat").value;
    var almox = $("e-almox").value;
    var fil = estoque.itens.filter(function (i) {
      if (cat && i.cat !== cat) return false;
      if (almox && String(i.almox) !== almox) return false;
      if (q && (estoque.soCodigo ? i._cod : i._busca).indexOf(q) === -1)
        return false;
      return true;
    });
    estoque.exibidos = agruparPorCod(fil);
    var totalValor = estoque.exibidos.reduce(function (s, x) {
      return s + x.valor;
    }, 0);
    $("m-resumo").innerHTML =
      "<b>" +
      estoque.exibidos.length.toLocaleString("pt-BR") +
      "</b> itens · <b>" +
      fmtBRL(totalValor) +
      "</b>" +
      (estoque.atualizadoEm ? " · " + estoque.atualizadoEm : "");
    estado(estoque.exibidos.length ? "" : "Nenhum item encontrado.");
    iniciarLista($("e-lista"), estoque.exibidos, cardEstoque);
  }

  function cardEstoque(x, i) {
    var nAlm = x.linhas.length;
    return (
      '<button class="m-card" data-i="' +
      i +
      '">' +
      '<div class="m-card-topo"><span class="m-cod">' +
      esc(x.cod) +
      "</span>" +
      (nAlm > 1
        ? '<span class="m-badge azul">' + nAlm + " almox.</span>"
        : '<span class="m-badge" style="color:var(--text2)">' +
          esc(x.linhas[0].almoxD) +
          "</span>") +
      "</div>" +
      '<div class="m-desc">' +
      esc(x.desc) +
      "</div>" +
      '<div class="m-est-linha">' +
      '<div class="m-saldo' +
      (x.sld < 0 ? " neg" : "") +
      '">' +
      fmtN(x.sld) +
      "<small>" +
      esc(x.unid) +
      "</small></div>" +
      '<div class="m-valor"><b>' +
      fmtBRL(x.valor) +
      "</b>CM " +
      fmtBRL(x.custo) +
      "</div>" +
      "</div></button>"
    );
  }

  function abrirItemEstoque(x) {
    var linhas = x.linhas.slice().sort(function (a, b) {
      return b.valor - a.valor;
    });
    var corpo =
      '<div class="m-info-grid">' +
      '<div class="m-info largo"><span>Descrição</span><b>' +
      esc(x.desc) +
      "</b></div>" +
      '<div class="m-info"><span>Saldo total</span><b style="color:' +
      (x.sld <= 0 ? "var(--red-text)" : "var(--green)") +
      '">' +
      fmtN(x.sld) +
      " " +
      esc(x.unid) +
      "</b></div>" +
      '<div class="m-info"><span>Valor total</span><b>' +
      fmtBRL(x.valor) +
      "</b></div>" +
      '<div class="m-info largo"><span>Custo médio</span><b>' +
      fmtBRL(x.custo) +
      "</b></div>" +
      "</div>" +
      '<div class="m-campo"><label>Por almoxarifado</label><div class="m-almox-lista">' +
      linhas
        .map(function (l) {
          return (
            '<div class="m-almox"><div class="m-almox-nome">' +
            esc(l.almoxD || l.almox) +
            (l.mascara
              ? "<small>Máscara: " + esc(l.mascara) + "</small>"
              : "") +
            '</div><div class="m-almox-val"><b' +
            (l.sld < 0 ? ' style="color:var(--red-text)"' : "") +
            ">" +
            fmtN(l.sld) +
            "</b><small>" +
            fmtBRL(l.valor) +
            "</small></div></div>"
          );
        })
        .join("") +
      "</div></div>";
    abrirSheet(
      '<i class="fa-solid fa-box" style="color:var(--accent)"></i> ' +
        esc(x.cod),
      corpo,
      "",
    );
  }

  async function carregarEstoque() {
    if (estoque.carregando) return;
    estoque.carregando = true;
    girar(true);
    if (!estoque.itens) {
      skeleton($("e-lista"));
      estado("");
    }
    try {
      var data = await api("/api/estoque/saldo?empresa_id=" + empresaId());
      estoque.itens = estoqueDeApi(data);
      estoque.atualizadoEm = new Date().toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
      });
      montarFiltrosEstoque();
      if (view === "estoque") filtrarEstoque();
    } catch (e) {
      if (!estoque.itens) {
        $("e-lista").innerHTML = "";
        estado(
          "Erro ao consultar o estoque:<br>" +
            esc(e.message) +
            '<br><button class="m-btn primario" data-acao="recarregar">Tentar novamente</button>',
        );
      } else toast("Erro: " + e.message, true);
    } finally {
      estoque.carregando = false;
      girar(false);
    }
  }

  // ------------------------------------------------------------------
  // Navegacao / shell
  // ------------------------------------------------------------------
  var view = lsGet(VIEW_KEY) === "estoque" ? "estoque" : "faltas";

  function girar(on) {
    $("m-btnAtualizar").classList.toggle(
      "girando",
      on || faltas.carregando || estoque.carregando,
    );
  }

  function ativarView(v) {
    view = v;
    lsSet(VIEW_KEY, v);
    document.querySelectorAll(".m-aba").forEach(function (b) {
      b.classList.toggle("ativo", b.dataset.view === v);
    });
    var ehF = v === "faltas";
    $("m-viewFaltas").hidden = !ehF;
    $("m-viewEstoque").hidden = ehF;
    $("m-filtrosFaltas").hidden = !ehF;
    $("m-filtrosEstoque").hidden = ehF;
    $("m-titulo").innerHTML = ehF
      ? '<i class="fa-solid fa-truck-field"></i> Faltas'
      : '<i class="fa-solid fa-boxes-stacked"></i> Estoque';
    $("f-lista").innerHTML = "";
    $("e-lista").innerHTML = "";
    $("m-resumo").innerHTML = "";
    estado("");
    window.scrollTo(0, 0);
    if (ehF) {
      if (faltas.linhas) filtrarFaltas();
      else carregarFaltas();
    } else {
      if (estoque.itens) filtrarEstoque();
      else carregarEstoque();
    }
  }

  function recarregarAtual() {
    if (view === "faltas") carregarFaltas();
    else carregarEstoque();
  }

  function abrirMenu() {
    var claro = document.documentElement.getAttribute("data-theme") === "light";
    abrirSheet(
      "Opções",
      '<button class="m-menu-item" data-acao="tema"><i class="fa-solid ' +
        (claro ? "fa-moon" : "fa-sun") +
        '"></i>Tema ' +
        (claro ? "escuro" : "claro") +
        "</button>" +
        '<a class="m-menu-item" href="/?desktop=1"><i class="fa-solid fa-desktop"></i>Abrir versão desktop</a>' +
        '<div class="m-menu-item" style="color:var(--text2);font-size:.85rem"><i class="fa-solid fa-circle-info"></i>Gerenciador MAZI · ' +
        esc(
          EMPRESAS.filter(function (e) {
            return e.id === empresaId();
          })[0].nome,
        ) +
        "</div>",
      "",
    );
  }

  function aplicarThemeColor() {
    var claro = document.documentElement.getAttribute("data-theme") === "light";
    document
      .querySelector('meta[name="theme-color"]')
      .setAttribute("content", claro ? "#f4f5f8" : "#0f1117");
  }

  function iniciar() {
    aplicarThemeColor();
    var selEmp = $("m-empresa");
    selEmp.innerHTML = EMPRESAS.map(function (e) {
      return '<option value="' + e.id + '">' + esc(e.nome) + "</option>";
    }).join("");
    selEmp.value = String(empresaId());
    selEmp.addEventListener("change", function () {
      lsSet(EMPRESA_KEY, selEmp.value);
      faltas.linhas = null;
      estoque.itens = null;
      $("e-cat").value = "";
      $("e-almox").value = "";
      ativarView(view);
    });

    document.querySelectorAll(".m-aba").forEach(function (b) {
      b.addEventListener("click", function () {
        if (b.dataset.view !== view) ativarView(b.dataset.view);
        else window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });
    $("m-btnAtualizar").addEventListener("click", recarregarAtual);
    $("m-btnMenu").addEventListener("click", abrirMenu);

    // Faltas
    $("f-busca").addEventListener("input", debounce(filtrarFaltas, 250));
    $("f-chipsStatus").addEventListener("click", function (e) {
      var b = e.target.closest(".m-chip");
      if (!b) return;
      faltas.status = b.dataset.status;
      this.querySelectorAll(".m-chip").forEach(function (c) {
        c.classList.toggle("ativo", c === b);
      });
      b.scrollIntoView({ inline: "nearest", block: "nearest" });
      filtrarFaltas();
    });
    $("f-chipsPrevisao").addEventListener("click", function (e) {
      var b = e.target.closest(".m-chip");
      if (!b) return;
      faltas.previsao = b.dataset.previsao;
      this.querySelectorAll(".m-chip").forEach(function (c) {
        c.classList.toggle("ativo", c === b);
      });
      filtrarFaltas();
    });
    $("f-lista").addEventListener("click", function (e) {
      var c = e.target.closest(".m-card");
      if (c) abrirFalta(faltas.filtradas[Number(c.dataset.i)]);
    });

    // Estoque
    $("e-busca").addEventListener("input", debounce(filtrarEstoque, 250));
    $("e-soCodigo").addEventListener("click", function () {
      estoque.soCodigo = !estoque.soCodigo;
      this.setAttribute("aria-pressed", String(estoque.soCodigo));
      $("e-busca").placeholder = estoque.soCodigo
        ? "Buscar só no código..."
        : "Código ou descrição...";
      filtrarEstoque();
    });
    $("e-cat").addEventListener("change", function () {
      montarSelectAlmox();
      filtrarEstoque();
    });
    $("e-almox").addEventListener("change", filtrarEstoque);
    $("e-lista").addEventListener("click", function (e) {
      var c = e.target.closest(".m-card");
      if (c) abrirItemEstoque(estoque.exibidos[Number(c.dataset.i)]);
    });

    // Enter no teclado fecha o teclado virtual
    ["f-busca", "e-busca"].forEach(function (id) {
      $(id).addEventListener("keydown", function (e) {
        if (e.key === "Enter") this.blur();
      });
    });

    // Sheet / acoes genericas
    $("m-sheetScrim").addEventListener("click", function () {
      fecharSheet();
    });
    $("m-sheetFechar").addEventListener("click", function () {
      fecharSheet();
    });
    document.addEventListener("click", function (e) {
      var a = e.target.closest("[data-acao]");
      if (!a) return;
      var acao = a.dataset.acao;
      if (acao === "fechar") fecharSheet();
      else if (acao === "recarregar") recarregarAtual();
      else if (acao === "tema") {
        var claro =
          document.documentElement.getAttribute("data-theme") === "light";
        var novo = claro ? "dark" : "light";
        document.documentElement.setAttribute("data-theme", novo);
        lsSet("mazi_tema", novo);
        aplicarThemeColor();
        fecharSheet();
      }
    });

    // Voltando pro app depois de um tempo em segundo plano: atualiza sozinho
    var escondidoEm = 0;
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) escondidoEm = Date.now();
      else if (escondidoEm && Date.now() - escondidoEm > 5 * 60 * 1000)
        recarregarAtual();
    });

    ativarView(view);
  }

  iniciar();
})();

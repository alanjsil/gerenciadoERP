// MAZI Mobile - Ordens de Producao (OF) + Pedidos de Compra + Estoque +
// Estrutura + Faltas (public/mobile.html).
// Autocontido de proposito: nao depende de main-logic.js / janelas/*.js,
// entao nada daqui muda a versao desktop. Usa as MESMAS rotas da versao
// desktop (/api/ordens-producao/listar, /api/ordens-producao/detalhe,
// /api/suprimentos/faltas-listar, /api/suprimentos/faltas-atualizar,
// /api/estoque/saldo, /api/pedidos-compra/listar, /api/estrutura/listar) e a
// MESMA chave de empresa no localStorage (mazi_empresa_id) e de tema
// (mazi_tema).
//
// Cada aba e' um "modulo" com o mesmo desenho: um objeto de estado com os
// dados crus (null = ainda nao carregado), uma funcao <x>DeApi que normaliza
// a resposta, uma filtrar<X>() que aplica os filtros do topo e chama
// iniciarLista(), e uma carregar<X>() que bate no endpoint. O array VIEWS no
// fim do arquivo amarra tudo na navegacao.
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
  // "DD/MM/YYYY" (formato que o backend manda em dtEmissao/dtEntrega) ->
  // "DD/MM/AA", que e' o que cabe num card de celular.
  function brCurto(br) {
    var p = String(br || "").split("/");
    return p.length === 3
      ? p[0] + "/" + p[1] + "/" + p[2].slice(2)
      : String(br || "");
  }
  function arred(v, casas) {
    var f = Math.pow(10, casas);
    return Math.round(Number(v || 0) * f) / f;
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
        throw new Error("Tempo limite excedido (" + TIMEOUT_MS / 1000 + "s).", {
          cause: e,
        });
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
  // Navegacao dentro do sheet (Compras: item -> pedido; Estrutura: produto ->
  // componente -> pai ...). Cada "abrir*" recebe um callback `voltar` que
  // redesenha a tela anterior; htmlVoltar() emite o botao quando ha um. O
  // botao/gesto "voltar" do Android continua fechando o sheet inteiro.
  var voltarSheet = null;
  function htmlVoltar() {
    return voltarSheet
      ? '<button class="m-voltar" data-acao="voltar"><i class="fa-solid fa-arrow-left"></i>Voltar</button>'
      : "";
  }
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
    voltarSheet = null;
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
  function resetLista() {
    render.alvo = null;
    render.dados = [];
    render.mostrados = 0;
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
    voltarSheet = null;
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
    voltarSheet = null;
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

  // Rotulos de POSICAO/TIPO do cabecalho do pedido de compra (na base sao
  // codigos de 1-3 letras; o backend manda cru).
  var POSICAO_COMPRA = {
    P: "Pendente",
    A: "Atendido",
    C: "Cancelado",
    E: "Encerrado",
  };
  var TIPO_COMPRA = { OCL: "Ordem de compra", OCS: "Ordem de serviço" };

  // ------------------------------------------------------------------
  // PEDIDOS DE COMPRA
  // ------------------------------------------------------------------
  // /api/pedidos-compra/listar ja devolve SO item com saldo em aberto
  // (QTDE - ATENDIDA - CANCELADA > 0), um objeto por pedido com itens[]
  // dentro. Aqui o payload e' achatado em uma linha por item de pedido e
  // reagrupado na hora de exibir: "por item" (todo pedido aberto de um mesmo
  // codigo junto - a pergunta do PPCP: "quanto desse item esta comprado e pra
  // quando") ou "por pedido" (a visao do comprador).
  var compras = {
    linhas: null, // uma por item de pedido em aberto
    exibidos: [], // grupos (por item) ou pedidos, conforme compras.agrupar
    agrupar: "item",
    soCodigo: false,
    carregando: false,
    atualizadoEm: null,
  };

  function comprasDeApi(data) {
    var H = hoje0().getTime();
    var linhas = [];
    (data.pedidos || []).forEach(function (p) {
      var ped = {
        num: p.numPedido,
        forn: p.cliente || "",
        dtEmis: p.dtEmissao || "",
        posicao: p.sitPdv || "",
        tipo: p.tipo || "",
        cidade: p.cidadeForn || "",
        uf: p.ufForn || "",
        obs: p.obs || "",
        vlrLiquido: Number(p.vlrLiquido || 0),
        vlrLiqIpi: Number(p.vlrLiqIpi || 0),
        linhas: [],
      };
      (p.itens || []).forEach(function (it) {
        var qtde = Number(it.qtde || 0);
        var atend = Number(it.qtdAtendida || 0);
        var canc = Number(it.qtdCancelada || 0);
        var pend = Math.max(0, arred(qtde - atend - canc, 4));
        var preco = Number(it.precoUnit || 0);
        var ts = it.dtEntregaTs || 0;
        var l = {
          ped: ped,
          seq: it.numItem,
          cod: it.codigo,
          desc: it.descricao || "",
          unid: it.unidade || "",
          qtde: qtde,
          atend: atend,
          canc: canc,
          pend: pend,
          preco: preco,
          valorPend: arred(pend * preco, 2),
          dtEntrega: it.dtEntrega || "",
          ts: ts,
          obs: it.obs || "",
          atrasado: !!(ts && ts < H),
          // dias ate a entrega; negativo = atrasado, null = sem data
          dias: ts ? Math.round((ts - H) / 86400000) : null,
        };
        l._cod = String(l.cod).toLowerCase();
        l._busca = [l.cod, l.desc, ped.num, ped.forn, l.obs]
          .join(" ")
          .toLowerCase();
        ped.linhas.push(l);
        linhas.push(l);
      });
    });
    return linhas;
  }

  function maisCritica(linhas) {
    return linhas.reduce(function (m, l) {
      if (!l.ts) return m;
      return !m || l.ts < m.ts ? l : m;
    }, null);
  }

  function agruparComprasPorCod(linhas) {
    var g = {};
    var ordem = [];
    linhas.forEach(function (l) {
      var x = g[l.cod];
      if (!x) {
        x = g[l.cod] = {
          tipo: "item",
          cod: l.cod,
          desc: l.desc,
          unid: l.unid,
          pend: 0,
          valor: 0,
          linhas: [],
        };
        ordem.push(l.cod);
      }
      x.pend += l.pend;
      x.valor += l.valorPend;
      x.linhas.push(l);
    });
    return ordem.map(function (k) {
      var x = g[k];
      x.pend = arred(x.pend, 4);
      x.valor = arred(x.valor, 2);
      x.critica = maisCritica(x.linhas);
      x.atrasados = x.linhas.filter(function (l) {
        return l.atrasado;
      }).length;
      var fs = {};
      x.linhas.forEach(function (l) {
        fs[l.ped.forn] = true;
      });
      x.fornecedores = Object.keys(fs);
      return x;
    });
  }

  function agruparComprasPorPedido(linhas) {
    var g = new Map();
    var ordem = [];
    linhas.forEach(function (l) {
      var x = g.get(l.ped);
      if (!x) {
        x = { tipo: "pedido", ped: l.ped, linhas: [], pend: 0, valor: 0 };
        g.set(l.ped, x);
        ordem.push(x);
      }
      x.linhas.push(l);
      x.pend += l.pend;
      x.valor += l.valorPend;
    });
    ordem.forEach(function (x) {
      x.pend = arred(x.pend, 4);
      x.valor = arred(x.valor, 2);
      x.critica = maisCritica(x.linhas);
      x.atrasados = x.linhas.filter(function (l) {
        return l.atrasado;
      }).length;
    });
    return ordem;
  }

  // Ordena pela entrega mais critica (sem data vai pro fim) e, em empate, pelo
  // maior valor pendente - a ordem em que o comprador cobra.
  function ordenarPorCritica(grupos) {
    return grupos.sort(function (a, b) {
      var ta = a.critica ? a.critica.ts : Infinity;
      var tb = b.critica ? b.critica.ts : Infinity;
      if (ta !== tb) return ta - tb;
      return b.valor - a.valor;
    });
  }

  function filtrarCompras() {
    if (!compras.linhas) return;
    var q = $("c-busca").value.trim().toLowerCase();
    var linhas = q
      ? compras.linhas.filter(function (l) {
          return (compras.soCodigo ? l._cod : l._busca).indexOf(q) !== -1;
        })
      : compras.linhas;
    compras.exibidos = ordenarPorCritica(
      compras.agrupar === "pedido"
        ? agruparComprasPorPedido(linhas)
        : agruparComprasPorCod(linhas),
    );
    var valor = linhas.reduce(function (t, l) {
      return t + l.valorPend;
    }, 0);
    var atrasados = compras.exibidos.filter(function (x) {
      return x.atrasados > 0;
    }).length;
    $("m-resumo").innerHTML =
      "<b>" +
      compras.exibidos.length.toLocaleString("pt-BR") +
      "</b> " +
      (compras.agrupar === "pedido" ? "pedidos" : "itens") +
      " · <b>" +
      fmtBRL(valor) +
      "</b> em aberto" +
      (atrasados
        ? ' · <b style="color:var(--red-text)">' + atrasados + "</b> atrasados"
        : "") +
      (compras.atualizadoEm ? " · " + compras.atualizadoEm : "");
    estado(
      compras.exibidos.length
        ? ""
        : '<i class="fa-regular fa-face-smile" style="font-size:1.6rem;display:block;margin-bottom:8px"></i>Nenhum item de compra em aberto com esses filtros.',
    );
    iniciarLista($("c-lista"), compras.exibidos, cardCompra);
  }

  // Entrega no canto direito do card, vermelha quando vencida.
  function htmlEntrega(critica, atrasados) {
    if (!critica) return "Sem data de entrega";
    var txt = "Entrega " + esc(brCurto(critica.dtEntrega));
    if (!critica.atrasado) return txt;
    return (
      '<span class="alerta">' +
      txt +
      " ⚠" +
      (atrasados > 1 ? " (" + atrasados + ")" : "") +
      "</span>"
    );
  }

  function classeUrgencia(critica) {
    if (!critica) return "";
    if (critica.atrasado) return " critico";
    return critica.dias !== null && critica.dias <= 7 ? " proximo" : "";
  }

  function cardCompra(x, i) {
    return x.tipo === "pedido" ? cardCompraPedido(x, i) : cardCompraItem(x, i);
  }

  function cardCompraItem(x, i) {
    var nPed = x.linhas.length;
    return (
      '<button class="m-card' +
      classeUrgencia(x.critica) +
      '" data-i="' +
      i +
      '">' +
      '<div class="m-card-topo"><span class="m-cod">' +
      esc(x.cod) +
      "</span>" +
      '<span class="m-badge ' +
      (x.atrasados ? "vermelho" : "azul") +
      '">' +
      nPed +
      (nPed > 1 ? " pedidos" : " pedido") +
      "</span></div>" +
      '<div class="m-desc">' +
      esc(x.desc) +
      "</div>" +
      '<div class="m-est-linha">' +
      '<div class="m-saldo">' +
      fmtN(x.pend) +
      "<small>" +
      esc(x.unid) +
      "</small></div>" +
      '<div class="m-valor"><b>' +
      fmtBRL(x.valor) +
      "</b>" +
      htmlEntrega(x.critica, x.atrasados) +
      "</div>" +
      "</div>" +
      '<div class="m-meta"><span><i class="fa-solid fa-truck-fast"></i> ' +
      esc(
        x.fornecedores.length > 1
          ? x.fornecedores.length + " fornecedores"
          : x.fornecedores[0] || "-",
      ) +
      "</span></div>" +
      "</button>"
    );
  }

  function cardCompraPedido(x, i) {
    var p = x.ped;
    var local = [p.cidade, p.uf].filter(Boolean).join("/");
    return (
      '<button class="m-card' +
      classeUrgencia(x.critica) +
      '" data-i="' +
      i +
      '">' +
      '<div class="m-card-topo"><span class="m-cod">' +
      esc(p.num) +
      "</span>" +
      (p.tipo
        ? '<span class="m-badge neutro">' + esc(p.tipo) + "</span>"
        : "") +
      "</div>" +
      '<div class="m-desc">' +
      esc(p.forn) +
      "</div>" +
      '<div class="m-sub">' +
      esc(local || "—") +
      (p.dtEmis ? " · emitido " + esc(brCurto(p.dtEmis)) : "") +
      "</div>" +
      '<div class="m-est-linha">' +
      '<div class="m-saldo" style="font-size:1.05rem">' +
      x.linhas.length +
      "<small>" +
      (x.linhas.length > 1 ? "itens" : "item") +
      "</small></div>" +
      '<div class="m-valor"><b>' +
      fmtBRL(x.valor) +
      "</b>" +
      htmlEntrega(x.critica, x.atrasados) +
      "</div>" +
      "</div></button>"
    );
  }

  async function carregarCompras() {
    if (compras.carregando) return;
    compras.carregando = true;
    girar(true);
    if (!compras.linhas) {
      skeleton($("c-lista"));
      estado("");
    }
    try {
      var data = await api(
        "/api/pedidos-compra/listar?empresa_id=" + empresaId(),
      );
      compras.linhas = comprasDeApi(data);
      compras.atualizadoEm = new Date().toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
      });
      if (view === "compras") filtrarCompras();
    } catch (e) {
      if (!compras.linhas) {
        $("c-lista").innerHTML = "";
        estado(
          "Erro ao consultar os pedidos de compra:<br>" +
            esc(e.message) +
            '<br><button class="m-btn primario" data-acao="recarregar">Tentar novamente</button>',
        );
      } else toast("Erro: " + e.message, true);
    } finally {
      compras.carregando = false;
      girar(false);
    }
  }

  function abrirItemCompra(x, voltar) {
    voltarSheet = voltar || null;
    var linhas = x.linhas.slice().sort(function (a, b) {
      return (a.ts || Infinity) - (b.ts || Infinity);
    });
    var corpo =
      htmlVoltar() +
      '<div class="m-info-grid">' +
      '<div class="m-info largo"><span>Item</span><b>' +
      esc(x.desc) +
      "</b></div>" +
      '<div class="m-info"><span>Qtd. pendente</span><b>' +
      fmtN(x.pend) +
      " " +
      esc(x.unid) +
      "</b></div>" +
      '<div class="m-info"><span>Valor pendente</span><b>' +
      fmtBRL(x.valor) +
      "</b></div>" +
      '<div class="m-info"><span>Entrega + próxima</span><b' +
      (x.critica && x.critica.atrasado
        ? ' style="color:var(--red-text)"'
        : "") +
      ">" +
      esc(x.critica ? x.critica.dtEntrega : "—") +
      "</b></div>" +
      '<div class="m-info"><span>Atrasados</span><b' +
      (x.atrasados ? ' style="color:var(--red-text)"' : "") +
      ">" +
      x.atrasados +
      " de " +
      x.linhas.length +
      "</b></div>" +
      "</div>" +
      '<div class="m-campo"><label>Pedidos em aberto (' +
      linhas.length +
      ')</label><div class="m-linhas" id="ci-linhas">' +
      linhas
        .map(function (l, i) {
          return (
            '<button class="m-lin" data-lin="' +
            i +
            '"><div class="m-lin-esq"><div class="m-lin-tit">' +
            esc(l.ped.num) +
            (l.atrasado
              ? '<span class="m-badge vermelho">atrasado</span>'
              : "") +
            '</div><small class="m-lin-sub">' +
            esc(l.ped.forn) +
            "</small></div>" +
            '<div class="m-lin-dir"><b>' +
            fmtN(l.pend) +
            " " +
            esc(l.unid) +
            "</b><small" +
            (l.atrasado ? ' class="alerta"' : "") +
            ">" +
            esc(l.dtEntrega ? brCurto(l.dtEntrega) : "sem data") +
            "</small></div>" +
            '<i class="fa-solid fa-chevron-right m-lin-seta"></i></button>'
          );
        })
        .join("") +
      "</div></div>";
    abrirSheet(
      '<i class="fa-solid fa-cart-shopping" style="color:var(--accent)"></i> ' +
        esc(x.cod),
      corpo,
      "",
    );
    $("ci-linhas").addEventListener("click", function (e) {
      var b = e.target.closest("[data-lin]");
      if (!b) return;
      var l = linhas[Number(b.dataset.lin)];
      abrirPedidoCompra(l.ped, l.cod, function () {
        abrirItemCompra(x, voltar);
      });
    });
  }

  function abrirPedidoCompra(ped, destacarCod, voltar) {
    voltarSheet = voltar || null;
    var linhas = ped.linhas.slice().sort(function (a, b) {
      return Number(a.seq || 0) - Number(b.seq || 0);
    });
    var pendTotal = arred(
      linhas.reduce(function (t, l) {
        return t + l.valorPend;
      }, 0),
      2,
    );
    var local = [ped.cidade, ped.uf].filter(Boolean).join("/");
    var corpo =
      htmlVoltar() +
      '<div class="m-info-grid">' +
      '<div class="m-info largo"><span>Fornecedor</span><b>' +
      esc(ped.forn) +
      "</b></div>" +
      '<div class="m-info"><span>Cidade/UF</span><b>' +
      esc(local || "—") +
      "</b></div>" +
      '<div class="m-info"><span>Emissão</span><b>' +
      esc(ped.dtEmis || "—") +
      "</b></div>" +
      '<div class="m-info"><span>Posição</span><b>' +
      esc(POSICAO_COMPRA[ped.posicao] || ped.posicao || "—") +
      "</b></div>" +
      '<div class="m-info"><span>Tipo</span><b>' +
      esc(TIPO_COMPRA[ped.tipo] || ped.tipo || "—") +
      "</b></div>" +
      '<div class="m-info"><span>Total líquido</span><b>' +
      fmtBRL(ped.vlrLiquido) +
      "</b></div>" +
      '<div class="m-info"><span>Em aberto</span><b>' +
      fmtBRL(pendTotal) +
      "</b></div>" +
      "</div>" +
      (ped.obs
        ? '<div class="m-obs"><i class="fa-regular fa-comment"></i> ' +
          esc(ped.obs) +
          "</div>"
        : "") +
      '<div class="m-campo" style="margin-top:14px"><label>Itens em aberto (' +
      linhas.length +
      ')</label><div class="m-linhas">' +
      linhas
        .map(function (l) {
          var destaque = destacarCod && l.cod === destacarCod;
          return (
            '<div class="m-lin"><div class="m-lin-esq"><div class="m-lin-tit"' +
            (destaque ? ' style="color:var(--accent)"' : "") +
            ">" +
            esc(l.cod) +
            '</div><small class="m-lin-sub">' +
            esc(l.desc) +
            (l.obs ? " · " + esc(l.obs) : "") +
            "</small></div>" +
            '<div class="m-lin-dir"><b>' +
            fmtN(l.pend) +
            " " +
            esc(l.unid) +
            "</b><small" +
            (l.atrasado ? ' class="alerta"' : "") +
            ">" +
            esc(l.dtEntrega ? brCurto(l.dtEntrega) : "sem data") +
            "</small><small>" +
            fmtBRL(l.preco) +
            "/un</small></div></div>"
          );
        })
        .join("") +
      "</div></div>" +
      '<div class="m-total"><span>Valor em aberto</span><b>' +
      fmtBRL(pendTotal) +
      "</b></div>";
    abrirSheet(
      '<i class="fa-solid fa-file-invoice" style="color:var(--accent)"></i> ' +
        esc(ped.num),
      corpo,
      "",
    );
  }

  // ------------------------------------------------------------------
  // ESTRUTURA (BOM)
  // ------------------------------------------------------------------
  // /api/estrutura/listar devolve um produto por (item base, mascara) com os
  // componentes de UM nivel. A explosao multinivel e' feita aqui no cliente,
  // descendo de componente em componente pela propria lista (mesma logica da
  // versao desktop) - de proposito nao usa CLI_AUX_EP_PR: esta tela e' pra
  // conferir a estrutura cadastrada, nao pra nettar necessidade.
  var EXP_MAX_LINHAS = 1500; // teto da arvore, pra nao travar o celular
  var estrutura = {
    produtos: null,
    porCodigo: null, // Map cod -> primeiro produto com aquele codigo
    porCodMasc: null, // Map "cod|mascaraId" -> produto
    paisPorComp: null, // Map cod (minusculo) -> produtos que usam o item
    exibidos: [],
    soCodigo: false,
    carregando: false,
    atualizadoEm: null,
  };

  function montarIndicesEstrutura() {
    var porCodigo = new Map();
    var porCodMasc = new Map();
    var pais = new Map();
    estrutura.produtos.forEach(function (p) {
      if (!porCodigo.has(p.codigo)) porCodigo.set(p.codigo, p);
      porCodMasc.set(p.codigo + "|" + (p.mascaraItemIdP || ""), p);
    });
    // Indice de "onde e' usado": uma passada por item BASE, nao por variante
    // de mascara - TCAD_EST_ITE nao guarda mascara, entao as variantes do
    // mesmo codigo repetem exatamente a mesma lista de componentes.
    var vistos = new Set();
    estrutura.produtos.forEach(function (p) {
      if (vistos.has(p.codigo)) return;
      vistos.add(p.codigo);
      p.componentes.forEach(function (c) {
        var k = String(c.codigo).toLowerCase();
        var arr = pais.get(k);
        if (!arr) pais.set(k, (arr = []));
        arr.push(p);
      });
    });
    estrutura.porCodigo = porCodigo;
    estrutura.porCodMasc = porCodMasc;
    estrutura.paisPorComp = pais;
  }

  function paisDe(cod) {
    return (
      (estrutura.paisPorComp &&
        estrutura.paisPorComp.get(String(cod).toLowerCase())) ||
      []
    );
  }

  function filtrarEstrutura() {
    if (!estrutura.produtos) return;
    var q = $("s-busca").value.trim().toLowerCase();
    var comps = 0;
    estrutura.exibidos = estrutura.produtos.filter(function (p) {
      if (!q) return true;
      if (estrutura.soCodigo) return p.codigo.toLowerCase().indexOf(q) !== -1;
      if (p.busca.indexOf(q) !== -1) return true;
      // busca tambem DENTRO dos componentes: achar "que produto usa a peca X"
      // e' metade do uso dessa tela
      return p.componentes.some(function (c) {
        return (
          c.codigo.toLowerCase().indexOf(q) !== -1 ||
          String(c.descricao).toLowerCase().indexOf(q) !== -1
        );
      });
    });
    estrutura.exibidos.forEach(function (p) {
      comps += p.componentes.length;
    });
    $("m-resumo").innerHTML =
      "<b>" +
      estrutura.exibidos.length.toLocaleString("pt-BR") +
      "</b> produtos · <b>" +
      comps.toLocaleString("pt-BR") +
      "</b> componentes" +
      (estrutura.atualizadoEm ? " · " + estrutura.atualizadoEm : "");
    estado(
      estrutura.exibidos.length
        ? ""
        : "Nenhum produto com estrutura para esses filtros.",
    );
    iniciarLista($("s-lista"), estrutura.exibidos, cardEstrutura);
  }

  function badgeTipoComp(tipoItem) {
    if (tipoItem === "F")
      return '<span class="m-badge roxo"><i class="fa-solid fa-industry"></i> Fab.</span>';
    if (tipoItem === "C")
      return '<span class="m-badge azul"><i class="fa-solid fa-cart-shopping"></i> Comp.</span>';
    return tipoItem
      ? '<span class="m-badge neutro">' + esc(tipoItem) + "</span>"
      : "";
  }

  // Fantasma e' do vinculo pai->filho (TCAD_EST_ITE.TP_ESTRUTURA = 'F'), nao do item.
  function badgeFantasma(fantasma) {
    return fantasma
      ? '<span class="m-badge amarelo"><i class="fa-solid fa-ghost"></i> Fantasma</span>'
      : "";
  }

  function cardEstrutura(p, i) {
    // quando o termo casou por componente (e nao pelo produto), mostra qual -
    // senao o card parece nao ter nada a ver com o que foi digitado
    var q = $("s-busca").value.trim().toLowerCase();
    var achado = null;
    if (q && !estrutura.soCodigo && p.busca.indexOf(q) === -1) {
      achado = p.componentes.filter(function (c) {
        return (
          c.codigo.toLowerCase().indexOf(q) !== -1 ||
          String(c.descricao).toLowerCase().indexOf(q) !== -1
        );
      })[0];
    }
    return (
      '<button class="m-card" data-i="' +
      i +
      '">' +
      '<div class="m-card-topo"><span class="m-cod">' +
      esc(p.codigo) +
      "</span>" +
      (p.mascara
        ? '<span class="m-badge neutro">' + esc(p.mascara) + "</span>"
        : "") +
      "</div>" +
      '<div class="m-desc">' +
      esc(p.descricao) +
      "</div>" +
      '<div class="m-badges">' +
      '<span class="m-badge azul">' +
      p.componentes.length +
      (p.componentes.length > 1 ? " componentes" : " componente") +
      "</span>" +
      (p.totalFabricados
        ? '<span class="m-badge roxo"><i class="fa-solid fa-industry"></i> ' +
          p.totalFabricados +
          "</span>"
        : "") +
      (p.totalComprados
        ? '<span class="m-badge azul"><i class="fa-solid fa-cart-shopping"></i> ' +
          p.totalComprados +
          "</span>"
        : "") +
      (p.unidade
        ? '<span class="m-badge neutro">' + esc(p.unidade) + "</span>"
        : "") +
      "</div>" +
      (achado
        ? '<div class="m-hint"><i class="fa-solid fa-link"></i><span>Usa ' +
          esc(achado.codigo) +
          " — " +
          esc(achado.descricao) +
          "</span></div>"
        : "") +
      "</button>"
    );
  }

  async function carregarEstrutura() {
    if (estrutura.carregando) return;
    estrutura.carregando = true;
    girar(true);
    if (!estrutura.produtos) {
      skeleton($("s-lista"));
      estado("");
    }
    try {
      var data = await api("/api/estrutura/listar?empresa_id=" + empresaId());
      estrutura.produtos = data.produtos || [];
      montarIndicesEstrutura();
      estrutura.atualizadoEm = new Date().toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
      });
      if (view === "estrutura") filtrarEstrutura();
    } catch (e) {
      if (!estrutura.produtos) {
        $("s-lista").innerHTML = "";
        estado(
          "Erro ao consultar a estrutura:<br>" +
            esc(e.message) +
            '<br><button class="m-btn primario" data-acao="recarregar">Tentar novamente</button>',
        );
      } else toast("Erro: " + e.message, true);
    } finally {
      estrutura.carregando = false;
      girar(false);
    }
  }

  // Explosao multinivel: cada linha leva a quantidade unitaria (por unidade do
  // pai) e a acumulada (por unidade do produto raiz). Corta em ciclo
  // (estrutura circular cadastrada errado) e em EXP_MAX_LINHAS.
  function explodirEstrutura(prod) {
    var linhas = [];
    var ciclos = [];
    var truncou = false;
    function resolver(cod, mascId) {
      return (
        estrutura.porCodMasc.get(cod + "|" + (mascId || "")) ||
        estrutura.porCodigo.get(cod)
      );
    }
    function descer(c, nivel, fator, caminho) {
      if (linhas.length >= EXP_MAX_LINHAS) {
        truncou = true;
        return;
      }
      var filho = resolver(c.codigo, c.mascaraId);
      var acum = arred(fator * Number(c.quantidade || 0), 4);
      var ciclo = caminho.has(c.codigo);
      linhas.push({
        nivel: nivel,
        cod: c.codigo,
        desc: c.descricao || (filho && filho.descricao) || "",
        unid: c.unidade || (filho && filho.unidade) || "",
        qtdUnit: Number(c.quantidade || 0),
        qtdAcum: acum,
        tipoItem: c.tipoItem || (filho ? "F" : "C"),
        fantasma: !!c.fantasma,
        ciclo: ciclo,
      });
      if (ciclo) {
        ciclos.push(c.codigo);
        return;
      }
      if (!filho || !filho.componentes.length) return;
      var novo = new Set(caminho);
      novo.add(c.codigo);
      filho.componentes.forEach(function (f) {
        descer(
          {
            codigo: f.codigo,
            mascaraId: f.mascaraIdFilho,
            descricao: f.descricao,
            unidade: f.unidade,
            quantidade: f.quantidade,
            tipoItem: f.tipoItem,
            fantasma: f.fantasma,
          },
          nivel + 1,
          acum,
          novo,
        );
      });
    }
    descer(
      {
        codigo: prod.codigo,
        mascaraId: prod.mascaraItemIdP,
        descricao: prod.descricao,
        unidade: prod.unidade,
        quantidade: 1,
        tipoItem: "F",
      },
      0,
      1,
      new Set(),
    );
    return { linhas: linhas, ciclos: ciclos, truncou: truncou };
  }

  function painelComponentes(prod) {
    if (!prod.componentes.length)
      return '<div class="m-nota">Nenhum componente cadastrado.</div>';
    return (
      '<div class="m-linhas">' +
      prod.componentes
        .map(function (c, i) {
          var temEstrutura = estrutura.porCodigo.has(c.codigo);
          return (
            '<button class="m-lin" data-comp="' +
            i +
            '"><div class="m-lin-esq"><div class="m-lin-tit">' +
            esc(c.codigo) +
            badgeTipoComp(c.tipoItem) +
            badgeFantasma(c.fantasma) +
            '</div><small class="m-lin-sub">' +
            esc(c.descricao) +
            "</small></div>" +
            '<div class="m-lin-dir"><b>' +
            fmtN(c.quantidade) +
            " " +
            esc(c.unidade) +
            "</b><small>" +
            (temEstrutura ? "abrir estrutura" : "onde é usado") +
            "</small></div>" +
            '<i class="fa-solid fa-chevron-right m-lin-seta"></i></button>'
          );
        })
        .join("") +
      "</div>"
    );
  }

  function painelExplosao(prod) {
    var r = explodirEstrutura(prod);
    var html =
      '<div class="m-arv">' +
      r.linhas
        .map(function (l) {
          return (
            '<div class="m-arv-lin n' +
            Math.min(l.nivel, 9) +
            (l.ciclo ? " ciclo" : "") +
            '"><div class="m-arv-esq">' +
            (l.nivel
              ? '<span class="m-arv-recuo" style="padding-left:' +
                Math.min(l.nivel - 1, 7) * 11 +
                'px">↳</span>'
              : "") +
            '<div class="m-arv-txt"><span class="m-arv-cod">' +
            esc(l.cod) +
            "</span>" +
            (l.ciclo ? " (estrutura circular)" : "") +
            (l.fantasma ? " " + badgeFantasma(true) : "") +
            '<small class="m-arv-desc">' +
            esc(l.desc) +
            "</small></div></div>" +
            '<div class="m-arv-qtd"><b>' +
            fmtN(l.qtdAcum) +
            "</b><small>" +
            (l.nivel ? fmtN(l.qtdUnit) + "/un " : "") +
            esc(l.unid) +
            "</small></div></div>"
          );
        })
        .join("") +
      "</div>";
    if (r.ciclos.length)
      html +=
        '<div class="m-nota" style="margin-top:10px;color:var(--red-text)">Estrutura circular detectada em ' +
        esc(r.ciclos.slice(0, 3).join(", ")) +
        (r.ciclos.length > 3 ? " e outros" : "") +
        " — a descida foi interrompida nesses pontos.</div>";
    if (r.truncou)
      html +=
        '<div class="m-nota" style="margin-top:10px">Árvore grande: mostrando as primeiras ' +
        EXP_MAX_LINHAS +
        " linhas. Use a versão desktop para a explosão completa.</div>";
    html +=
      '<div class="m-total"><span>Linhas na explosão</span><b>' +
      r.linhas.length +
      "</b></div>";
    return html;
  }

  function painelPais(cod) {
    var pais = paisDe(cod);
    if (!pais.length)
      return '<div class="m-nota">Este item não é componente de nenhum produto com estrutura cadastrada.</div>';
    return (
      '<div class="m-linhas">' +
      pais
        .map(function (p, i) {
          var c = p.componentes.filter(function (x) {
            return String(x.codigo).toLowerCase() === String(cod).toLowerCase();
          })[0];
          return (
            '<button class="m-lin" data-pai="' +
            i +
            '"><div class="m-lin-esq"><div class="m-lin-tit">' +
            esc(p.codigo) +
            '</div><small class="m-lin-sub">' +
            esc(p.descricao) +
            "</small></div>" +
            '<div class="m-lin-dir"><b>' +
            (c ? fmtN(c.quantidade) + " " + esc(c.unidade) : "—") +
            "</b><small>por unidade</small></div>" +
            '<i class="fa-solid fa-chevron-right m-lin-seta"></i></button>'
          );
        })
        .join("") +
      "</div>"
    );
  }

  function abrirProdutoEstrutura(prod, voltar) {
    voltarSheet = voltar || null;
    var nPais = paisDe(prod.codigo).length;
    var voltarAqui = function () {
      abrirProdutoEstrutura(prod, voltar);
    };
    var corpo =
      htmlVoltar() +
      '<div class="m-info-grid">' +
      '<div class="m-info largo"><span>Descrição</span><b>' +
      esc(prod.descricao) +
      "</b></div>" +
      '<div class="m-info"><span>Unidade</span><b>' +
      esc(prod.unidade || "—") +
      "</b></div>" +
      '<div class="m-info"><span>Máscara</span><b>' +
      esc(prod.mascara || "—") +
      "</b></div>" +
      "</div>" +
      '<div class="m-tabs" id="s-tabs">' +
      '<button class="m-tab ativo" data-painel="comp">Componentes<span class="m-chip-n">' +
      prod.componentes.length +
      "</span></button>" +
      '<button class="m-tab" data-painel="exp">Explosão</button>' +
      '<button class="m-tab" data-painel="pais">Onde é usado<span class="m-chip-n">' +
      nPais +
      "</span></button>" +
      "</div>" +
      '<div class="m-painel" id="s-p-comp"></div>' +
      '<div class="m-painel" id="s-p-exp" hidden></div>' +
      '<div class="m-painel" id="s-p-pais" hidden></div>';
    abrirSheet(
      '<i class="fa-solid fa-sitemap" style="color:var(--accent)"></i> ' +
        esc(prod.codigo),
      corpo,
      "",
    );

    // paineis montados por demanda: a explosao multinivel e' o calculo caro
    var montados = {};
    function mostrar(qual) {
      ["comp", "exp", "pais"].forEach(function (k) {
        $("s-p-" + k).hidden = k !== qual;
      });
      document.querySelectorAll("#s-tabs .m-tab").forEach(function (t) {
        t.classList.toggle("ativo", t.dataset.painel === qual);
      });
      if (montados[qual]) return;
      montados[qual] = true;
      if (qual === "comp") $("s-p-comp").innerHTML = painelComponentes(prod);
      else if (qual === "exp") $("s-p-exp").innerHTML = painelExplosao(prod);
      else $("s-p-pais").innerHTML = painelPais(prod.codigo);
    }
    mostrar("comp");
    $("s-tabs").addEventListener("click", function (e) {
      var t = e.target.closest(".m-tab");
      if (t) mostrar(t.dataset.painel);
    });
    $("s-p-comp").addEventListener("click", function (e) {
      var b = e.target.closest("[data-comp]");
      if (!b) return;
      var c = prod.componentes[Number(b.dataset.comp)];
      var filho = estrutura.porCodigo.get(c.codigo);
      if (filho) abrirProdutoEstrutura(filho, voltarAqui);
      else abrirComponenteEstrutura(c, voltarAqui);
    });
    $("s-p-pais").addEventListener("click", function (e) {
      var b = e.target.closest("[data-pai]");
      if (!b) return;
      abrirProdutoEstrutura(
        paisDe(prod.codigo)[Number(b.dataset.pai)],
        voltarAqui,
      );
    });
  }

  // Componente sem estrutura propria (ultimo nivel): so faz sentido mostrar
  // onde ele e' usado.
  function abrirComponenteEstrutura(c, voltar) {
    voltarSheet = voltar || null;
    var voltarAqui = function () {
      abrirComponenteEstrutura(c, voltar);
    };
    var tipoLabel =
      c.tipoItem === "F"
        ? "Fabricado"
        : c.tipoItem === "C"
          ? "Comprado"
          : c.tipoItem || "—";
    var corpo =
      htmlVoltar() +
      '<div class="m-info-grid">' +
      '<div class="m-info largo"><span>Descrição</span><b>' +
      esc(c.descricao) +
      "</b></div>" +
      '<div class="m-info"><span>Unidade</span><b>' +
      esc(c.unidade || "—") +
      "</b></div>" +
      '<div class="m-info"><span>Tipo</span><b>' +
      esc(tipoLabel) +
      "</b></div>" +
      "</div>" +
      '<div class="m-campo"><label>Onde é usado</label><div id="s-c-pais">' +
      painelPais(c.codigo) +
      "</div></div>" +
      '<div class="m-nota">Sem estrutura própria cadastrada — item de último nível.</div>';
    abrirSheet(
      '<i class="fa-solid fa-cube" style="color:var(--accent)"></i> ' +
        esc(c.codigo),
      corpo,
      "",
    );
    $("s-c-pais").addEventListener("click", function (e) {
      var b = e.target.closest("[data-pai]");
      if (!b) return;
      abrirProdutoEstrutura(
        paisDe(c.codigo)[Number(b.dataset.pai)],
        voltarAqui,
      );
    });
  }

  // ------------------------------------------------------------------
  // ORDENS DE PRODUCAO (OF)
  // ------------------------------------------------------------------
  // /api/ordens-producao/listar devolve so as ordens ABERTAS (sem OFE), em
  // formato enxuto; roteiro/apontamentos/componentes vem sob demanda de
  // /api/ordens-producao/detalhe ao abrir o sheet (mesma divisao da desktop).
  // O risco usa a mesma regra de classificarRisco da janela Ordens: so conta
  // quem ainda tem pendente; "atrasada" = prazo (DT_FINAL) antes de hoje;
  // "vence em breve" = ate 3 dias uteis.
  var ordens = {
    itens: null,
    exibidos: [],
    soCodigo: false,
    carregando: false,
    atualizadoEm: null,
  };

  function riscoOrdem(o) {
    if (!o.qtdePendente || o.qtdePendente <= 0 || !o.dtFinalTs) return "";
    var h = hoje0();
    var alvo = new Date(o.dtFinalTs);
    alvo.setHours(0, 0, 0, 0);
    var dias = Math.round((alvo.getTime() - h.getTime()) / 86400000);
    if (dias < 0) return "atrasada";
    if (dias <= 10) {
      var uteis = 0;
      var cur = new Date(h);
      while (cur.getTime() < alvo.getTime()) {
        cur.setDate(cur.getDate() + 1);
        var dow = cur.getDay();
        if (dow !== 0 && dow !== 6) uteis++;
      }
      if (uteis <= 3) return "atencao";
    }
    return "emdia";
  }

  function ordensDeApi(data) {
    return (data.ordens || []).map(function (o) {
      o.pct =
        o.qtde > 0
          ? Math.max(0, Math.min(100, Math.round((o.qtdeEntregue / o.qtde) * 100)))
          : 0;
      o.risco = riscoOrdem(o);
      o.centros = o.centrosTrabalho || [];
      o._cod = String(o.codItem).toLowerCase();
      o._busca = [o.numOrdem, o.codItem, o.descricao].join(" ").toLowerCase();
      return o;
    });
  }

  function montarSelectCentros() {
    var mapa = {};
    ordens.itens.forEach(function (o) {
      o.centros.forEach(function (c) {
        mapa[c.cod] = c.desc || "";
      });
    });
    var sel = $("o-centro");
    var atual = sel.value;
    sel.innerHTML =
      '<option value="">Todos os centros</option>' +
      Object.keys(mapa)
        .sort()
        .map(function (k) {
          return (
            '<option value="' +
            esc(k) +
            '">' +
            esc(k + (mapa[k] ? " — " + mapa[k] : "")) +
            "</option>"
          );
        })
        .join("");
    sel.value = atual;
    if (sel.value !== atual) sel.value = "";
  }

  function filtrarOrdens() {
    if (!ordens.itens) return;
    var q = $("o-busca").value.trim().toLowerCase();
    var centro = $("o-centro").value;
    var base = ordens.itens.filter(function (o) {
      if (
        centro &&
        !o.centros.some(function (c) {
          return c.cod === centro;
        })
      )
        return false;
      if (q && (ordens.soCodigo ? o._cod : o._busca).indexOf(q) === -1)
        return false;
      return true;
    });
    // atrasadas primeiro, depois vence em breve, depois pelo prazo mais proximo
    var peso = { atrasada: 0, atencao: 1, emdia: 2, "": 3 };
    ordens.exibidos = base.sort(function (a, b) {
      if (peso[a.risco] !== peso[b.risco]) return peso[a.risco] - peso[b.risco];
      return (a.dtFinalTs || Infinity) - (b.dtFinalTs || Infinity);
    });
    var nAtr = ordens.exibidos.filter(function (o) {
      return o.risco === "atrasada";
    }).length;
    $("m-resumo").innerHTML =
      "<b>" +
      ordens.exibidos.length.toLocaleString("pt-BR") +
      "</b> ordens" +
      (nAtr
        ? ' · <b style="color:var(--red-text)">' + nAtr + "</b> atrasadas"
        : "") +
      (ordens.atualizadoEm ? " · " + ordens.atualizadoEm : "");
    estado(
      ordens.exibidos.length
        ? ""
        : '<i class="fa-regular fa-circle-check" style="font-size:1.6rem;display:block;margin-bottom:8px"></i>Nenhuma ordem com esses filtros.',
    );
    iniciarLista($("o-lista"), ordens.exibidos, cardOrdem);
  }

  function badgeRiscoOrdem(r) {
    if (r === "atrasada")
      return '<span class="m-badge vermelho"><i class="fa-solid fa-triangle-exclamation"></i> Atrasada</span>';
    if (r === "atencao")
      return '<span class="m-badge amarelo"><i class="fa-solid fa-clock"></i> Vence em breve</span>';
    return "";
  }

  function cardOrdem(o, i) {
    var cls =
      o.risco === "atrasada" ? " critico" : o.risco === "atencao" ? " proximo" : "";
    var centros = o.centros
      .map(function (c) {
        return c.cod;
      })
      .join(", ");
    return (
      '<button class="m-card' +
      cls +
      '" data-i="' +
      i +
      '">' +
      '<div class="m-card-topo"><span class="m-cod">' +
      esc(o.numOrdem) +
      "</span>" +
      '<span class="m-badge neutro">' +
      esc(o.tipoOrdem) +
      "</span>" +
      badgeRiscoOrdem(o.risco) +
      "</div>" +
      '<div class="m-desc"><b>' +
      esc(o.codItem) +
      "</b> — " +
      esc(o.descricao) +
      "</div>" +
      '<div class="m-meta">' +
      "<span>Qtd. <b>" +
      esc(fmtN(o.qtde)) +
      "</b> " +
      esc(o.unidMed) +
      "</span>" +
      "<span>Entreg. <b>" +
      esc(fmtN(o.qtdeEntregue)) +
      "</b></span>" +
      "<span>Pend. <b>" +
      esc(fmtN(o.qtdePendente)) +
      "</b></span>" +
      '<span class="' +
      (o.risco === "atrasada" ? "alerta" : "") +
      '">Prazo <b>' +
      esc(o.dtFinal ? brCurto(o.dtFinal) : "—") +
      "</b></span>" +
      "</div>" +
      '<div class="m-prog"><i style="width:' +
      o.pct +
      '%"></i></div>' +
      (centros
        ? '<div class="m-sub" style="margin-top:6px"><i class="fa-solid fa-gears"></i> ' +
          esc(centros) +
          "</div>"
        : "") +
      (o.mensagemMrp
        ? '<div class="m-hint"><i class="fa-solid fa-wand-magic-sparkles"></i><span>MRP: ' +
          esc(o.mensagemMrp.replace(/\.$/, "")) +
          "</span></div>"
        : "") +
      "</button>"
    );
  }

  async function carregarOrdens() {
    if (ordens.carregando) return;
    ordens.carregando = true;
    girar(true);
    if (!ordens.itens) {
      skeleton($("o-lista"));
      estado("");
    }
    try {
      var data = await api(
        "/api/ordens-producao/listar?empresa_id=" + empresaId(),
      );
      ordens.itens = ordensDeApi(data);
      ordens.atualizadoEm = new Date().toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
      });
      montarSelectCentros();
      if (view === "ordens") filtrarOrdens();
    } catch (e) {
      if (!ordens.itens) {
        $("o-lista").innerHTML = "";
        estado(
          "Erro ao consultar as ordens de produção:<br>" +
            esc(e.message) +
            '<br><button class="m-btn primario" data-acao="recarregar">Tentar novamente</button>',
        );
      } else toast("Erro: " + e.message, true);
    } finally {
      ordens.carregando = false;
      girar(false);
    }
  }

  function painelRoteiroOrdem(det) {
    var ops = (det.roteiro || []).filter(function (op) {
      return op.seq !== null && op.seq !== undefined;
    });
    if (!ops.length)
      return '<div class="m-nota">Ordem sem roteiro cadastrado.</div>';
    return (
      '<div class="m-linhas">' +
      ops
        .map(function (op) {
          var aps = op.apontamentos || [];
          var concluida = aps.some(function (a) {
            return a.finalizado === "S";
          });
          var qtdApont = aps.reduce(function (s, a) {
            return s + Number(a.quantidade || 0);
          }, 0);
          var ultimo = aps.length ? aps[aps.length - 1].data : "";
          return (
            '<div class="m-lin"><div class="m-lin-esq"><div class="m-lin-tit">' +
            esc(op.seq) +
            " · " +
            esc(op.descOperacao) +
            (concluida
              ? '<span class="m-badge verde">concluída</span>'
              : "") +
            '</div><small class="m-lin-sub">' +
            esc(
              (op.descCentro || "") +
                (op.codCentro ? " (" + op.codCentro + ")" : ""),
            ) +
            "</small></div>" +
            '<div class="m-lin-dir"><b>' +
            (aps.length ? fmtN(qtdApont) + " apont." : "sem apont.") +
            "</b><small>" +
            esc(ultimo ? "últ. " + brCurto(ultimo) : "") +
            "</small></div></div>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  function painelComponentesOrdem(det) {
    var comps = [];
    (det.roteiro || []).forEach(function (op) {
      (op.componentes || []).forEach(function (c) {
        comps.push(c);
      });
    });
    if (!comps.length)
      return '<div class="m-nota">Nenhum componente na ordem.</div>';
    return (
      '<div class="m-linhas">' +
      comps
        .map(function (c) {
          var pend = Number(c.qtdePendenteNecessidade || 0);
          return (
            '<div class="m-lin"><div class="m-lin-esq"><div class="m-lin-tit">' +
            esc(c.codItem) +
            (c.mascaraDesc
              ? '<span class="m-badge neutro">' + esc(c.mascaraDesc) + "</span>"
              : "") +
            '</div><small class="m-lin-sub">' +
            esc(c.descItem) +
            "</small></div>" +
            '<div class="m-lin-dir"><b>' +
            fmtN(c.qtdeNecessaria) +
            " " +
            esc(c.unidMed) +
            "</b><small" +
            (pend > 0 ? ' style="color:var(--yellow-text)"' : "") +
            ">req. " +
            fmtN(c.qtdeRequisitada) +
            (pend > 0 ? " · falta " + fmtN(pend) : "") +
            "</small></div></div>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  var ordemTok = 0; // descarta resposta de uma ordem que ja foi trocada/fechada
  async function abrirOrdem(o) {
    voltarSheet = null;
    var tok = ++ordemTok;
    var corpo =
      '<div class="m-info-grid">' +
      '<div class="m-info largo"><span>Item</span><b>' +
      esc(o.codItem) +
      " — " +
      esc(o.descricao) +
      "</b></div>" +
      '<div class="m-info"><span>Situação</span><b>' +
      esc(o.situacao || "—") +
      "</b></div>" +
      '<div class="m-info"><span>Tipo</span><b>' +
      esc(o.tipoOrdem || "—") +
      "</b></div>" +
      '<div class="m-info"><span>Início</span><b>' +
      esc(o.dtInicial || "—") +
      "</b></div>" +
      '<div class="m-info"><span>Prazo</span><b' +
      (o.risco === "atrasada" ? ' style="color:var(--red-text)"' : "") +
      ">" +
      esc(o.dtFinal || "—") +
      "</b></div>" +
      '<div class="m-info"><span>Quantidade</span><b>' +
      fmtN(o.qtde) +
      " " +
      esc(o.unidMed) +
      "</b></div>" +
      '<div class="m-info"><span>Entregue</span><b style="color:var(--green)">' +
      fmtN(o.qtdeEntregue) +
      " (" +
      o.pct +
      "%)</b></div>" +
      '<div class="m-info"><span>Pendente</span><b>' +
      fmtN(o.qtdePendente) +
      "</b></div>" +
      '<div class="m-info"><span>Refugo</span><b' +
      (o.qtdeRefugo ? ' style="color:var(--yellow-text)"' : "") +
      ">" +
      fmtN(o.qtdeRefugo) +
      "</b></div>" +
      "</div>" +
      '<div class="m-prog" style="margin:0 0 12px"><i style="width:' +
      o.pct +
      '%"></i></div>' +
      (o.mensagemMrp
        ? '<div class="m-hint" style="margin:0 0 12px"><i class="fa-solid fa-wand-magic-sparkles"></i><span>MRP: ' +
          esc(o.mensagemMrp.replace(/\.$/, "")) +
          "</span></div>"
        : "") +
      '<div id="o-det"><div class="m-skel"></div><div class="m-skel"></div></div>';
    abrirSheet(
      '<i class="fa-solid fa-industry" style="color:var(--accent)"></i> OF ' +
        esc(o.numOrdem) +
        " " +
        badgeRiscoOrdem(o.risco),
      corpo,
      "",
    );
    var det;
    try {
      var data = await api(
        "/api/ordens-producao/detalhe?num_ordem=" +
          encodeURIComponent(o.numOrdem) +
          "&empresa_id=" +
          empresaId(),
      );
      det = data.ordem;
    } catch (e) {
      if (tok === ordemTok && $("o-det"))
        $("o-det").innerHTML =
          '<div class="m-nota" style="color:var(--red-text)">Erro ao carregar o detalhe: ' +
          esc(e.message) +
          "</div>";
      return;
    }
    if (tok !== ordemTok || !$("o-det")) return;
    var nOps = (det.roteiro || []).filter(function (op) {
      return op.seq !== null && op.seq !== undefined;
    }).length;
    $("o-det").innerHTML =
      '<div class="m-info-grid">' +
      '<div class="m-info"><span>Emissão</span><b>' +
      esc(det.dtEmissao || "—") +
      "</b></div>" +
      '<div class="m-info"><span>Liberação</span><b>' +
      esc(det.dtLiberacao || "Não liberada") +
      "</b></div></div>" +
      '<div class="m-tabs" id="o-tabs">' +
      '<button class="m-tab ativo" data-painel="rot">Roteiro<span class="m-chip-n">' +
      nOps +
      "</span></button>" +
      '<button class="m-tab" data-painel="comp">Componentes<span class="m-chip-n">' +
      (det.totalComponentes || 0) +
      "</span></button>" +
      "</div>" +
      '<div class="m-painel" id="o-p-rot"></div>' +
      '<div class="m-painel" id="o-p-comp" hidden></div>';
    $("o-p-rot").innerHTML = painelRoteiroOrdem(det);
    var compMontado = false;
    $("o-tabs").addEventListener("click", function (e) {
      var t = e.target.closest(".m-tab");
      if (!t) return;
      var qual = t.dataset.painel;
      $("o-p-rot").hidden = qual !== "rot";
      $("o-p-comp").hidden = qual !== "comp";
      document.querySelectorAll("#o-tabs .m-tab").forEach(function (b) {
        b.classList.toggle("ativo", b === t);
      });
      if (qual === "comp" && !compMontado) {
        compMontado = true;
        $("o-p-comp").innerHTML = painelComponentesOrdem(det);
      }
    });
  }

  // ------------------------------------------------------------------
  // Navegacao / shell
  // ------------------------------------------------------------------
  // Uma entrada por aba, na ordem em que aparecem na barra de baixo. Toda a
  // navegacao (trocar de aba, botao atualizar, trocar de empresa) trabalha em
  // cima dessa tabela - aba nova e' uma entrada aqui, nada de if/else por view.
  var VIEWS = {
    ordens: {
      titulo: '<i class="fa-solid fa-industry"></i> OF',
      secao: "m-viewOrdens",
      filtros: "m-filtrosOrdens",
      lista: "o-lista",
      st: ordens,
      carregar: carregarOrdens,
      filtrar: filtrarOrdens,
      temDados: function () {
        return !!ordens.itens;
      },
      limpar: function () {
        ordens.itens = null;
        $("o-centro").value = "";
      },
    },
    compras: {
      titulo: '<i class="fa-solid fa-cart-shopping"></i> Compras',
      secao: "m-viewCompras",
      filtros: "m-filtrosCompras",
      lista: "c-lista",
      st: compras,
      carregar: carregarCompras,
      filtrar: filtrarCompras,
      temDados: function () {
        return !!compras.linhas;
      },
      limpar: function () {
        compras.linhas = null;
      },
    },
    estoque: {
      titulo: '<i class="fa-solid fa-boxes-stacked"></i> Estoque',
      secao: "m-viewEstoque",
      filtros: "m-filtrosEstoque",
      lista: "e-lista",
      st: estoque,
      carregar: carregarEstoque,
      filtrar: filtrarEstoque,
      temDados: function () {
        return !!estoque.itens;
      },
      limpar: function () {
        estoque.itens = null;
        $("e-cat").value = "";
        $("e-almox").value = "";
      },
    },
    estrutura: {
      titulo: '<i class="fa-solid fa-sitemap"></i> Estrutura',
      secao: "m-viewEstrutura",
      filtros: "m-filtrosEstrutura",
      lista: "s-lista",
      st: estrutura,
      carregar: carregarEstrutura,
      filtrar: filtrarEstrutura,
      temDados: function () {
        return !!estrutura.produtos;
      },
      limpar: function () {
        estrutura.produtos = null;
        estrutura.porCodigo = null;
        estrutura.porCodMasc = null;
        estrutura.paisPorComp = null;
      },
    },
    faltas: {
      titulo: '<i class="fa-solid fa-truck-field"></i> Faltas',
      secao: "m-viewFaltas",
      filtros: "m-filtrosFaltas",
      lista: "f-lista",
      st: faltas,
      carregar: carregarFaltas,
      filtrar: filtrarFaltas,
      temDados: function () {
        return !!faltas.linhas;
      },
      limpar: function () {
        faltas.linhas = null;
      },
    },
  };
  var NOMES_VIEW = Object.keys(VIEWS);
  var view = VIEWS[lsGet(VIEW_KEY)] ? lsGet(VIEW_KEY) : "faltas";

  function girar(on) {
    var algum = NOMES_VIEW.some(function (k) {
      return VIEWS[k].st.carregando;
    });
    $("m-btnAtualizar").classList.toggle("girando", !!on || algum);
  }

  function ativarView(v) {
    view = v;
    lsSet(VIEW_KEY, v);
    document.querySelectorAll(".m-aba").forEach(function (b) {
      b.classList.toggle("ativo", b.dataset.view === v);
    });
    NOMES_VIEW.forEach(function (k) {
      var cfg = VIEWS[k];
      $(cfg.secao).hidden = k !== v;
      $(cfg.filtros).hidden = k !== v;
      $(cfg.lista).innerHTML = "";
    });
    resetLista();
    var cfg = VIEWS[v];
    $("m-titulo").innerHTML = cfg.titulo;
    $("m-resumo").innerHTML = "";
    estado("");
    window.scrollTo(0, 0);
    if (cfg.temDados()) cfg.filtrar();
    else cfg.carregar();
  }

  function recarregarAtual() {
    VIEWS[view].carregar();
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
      // toda aba perde o dado da empresa anterior; a que estiver na tela
      // recarrega na hora, as outras na proxima vez que forem abertas
      NOMES_VIEW.forEach(function (k) {
        VIEWS[k].limpar();
      });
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

    // Compras
    $("c-busca").addEventListener("input", debounce(filtrarCompras, 250));
    $("c-soCodigo").addEventListener("click", function () {
      compras.soCodigo = !compras.soCodigo;
      this.setAttribute("aria-pressed", String(compras.soCodigo));
      $("c-busca").placeholder = compras.soCodigo
        ? "Buscar só no código do item..."
        : "Item, pedido, fornecedor...";
      filtrarCompras();
    });
    $("c-seg").addEventListener("click", function (e) {
      var b = e.target.closest(".m-seg-btn");
      if (!b || b.dataset.agrupar === compras.agrupar) return;
      compras.agrupar = b.dataset.agrupar;
      this.querySelectorAll(".m-seg-btn").forEach(function (c) {
        c.classList.toggle("ativo", c === b);
      });
      window.scrollTo(0, 0);
      filtrarCompras();
    });
    $("c-lista").addEventListener("click", function (e) {
      var c = e.target.closest(".m-card");
      if (!c) return;
      var x = compras.exibidos[Number(c.dataset.i)];
      if (x.tipo === "pedido") abrirPedidoCompra(x.ped, null, null);
      else abrirItemCompra(x, null);
    });

    // Estrutura
    $("s-busca").addEventListener("input", debounce(filtrarEstrutura, 300));
    $("s-soCodigo").addEventListener("click", function () {
      estrutura.soCodigo = !estrutura.soCodigo;
      this.setAttribute("aria-pressed", String(estrutura.soCodigo));
      $("s-busca").placeholder = estrutura.soCodigo
        ? "Buscar só no código do produto..."
        : "Código, descrição, componente...";
      filtrarEstrutura();
    });
    $("s-lista").addEventListener("click", function (e) {
      var c = e.target.closest(".m-card");
      if (c)
        abrirProdutoEstrutura(estrutura.exibidos[Number(c.dataset.i)], null);
    });

    // Ordens de Produção (OF)
    $("o-busca").addEventListener("input", debounce(filtrarOrdens, 250));
    $("o-soCodigo").addEventListener("click", function () {
      ordens.soCodigo = !ordens.soCodigo;
      this.setAttribute("aria-pressed", String(ordens.soCodigo));
      $("o-busca").placeholder = ordens.soCodigo
        ? "Buscar só no código do item..."
        : "Ordem, código ou descrição...";
      filtrarOrdens();
    });
    $("o-centro").addEventListener("change", filtrarOrdens);
    $("o-lista").addEventListener("click", function (e) {
      var c = e.target.closest(".m-card");
      if (c) abrirOrdem(ordens.exibidos[Number(c.dataset.i)]);
    });

    // Enter no teclado fecha o teclado virtual
    ["o-busca", "f-busca", "e-busca", "c-busca", "s-busca"].forEach(function (id) {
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
      else if (acao === "voltar") {
        if (voltarSheet) voltarSheet();
      } else if (acao === "recarregar") recarregarAtual();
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

window.Janelas = window.Janelas || {};

window.Janelas.pdcompra = (function () {
  var M = null;
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var EMPRESA_ID = window.Mazi.empresaId();
  var carregando = !1;
  var tsDados = null;
  var dadosDoBanco = !1;
  var state = {
    pedidos: [],
    itens: [],
    itensFiltrados: [],
    gruposPagina: [],
    pedidosPorId: new Map(),
    paginaAtual: 1,
    itensPorPagina: 20,
    filtroStatus: "todos",
    filtroAtrasado: !1,
    processando: !1,
    grupoExpandido: null,
    totalGrupos: 0,
    sortCol: "codigo",
    sortAsc: !0,
    buscaSoCodigo: !1,
  };
  function $(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    return M.esc(s);
  }
  function debounce(fn, delay) {
    var t;
    return function () {
      var args = arguments;
      clearTimeout(t);
      t = setTimeout(function () {
        fn.apply(null, args);
      }, delay);
    };
  }
  function fmtBRL(v) {
    return "R$ " + Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  // Bolinha amarela "?" quando a quantidade do pedido (ex.: KG) difere da de estoque (ex.: UN).
  // `it` precisa de qtde/qtdeEstq/unidade/unidadeEstq (e, se houver, qtdePendente ou qtdAtendida/qtdCancelada).
  function marcadorConversaoHtml(it) {
    var q = Number(it.qtde);
    if (it.qtdeEstq === null || it.qtdeEstq === undefined || !q) return "";
    var estq = Number(it.qtdeEstq);
    if (Math.abs(estq - q) < 0.0005) return "";
    var fator = estq / q;
    var fmt = function (n) {
      return n.toLocaleString("pt-BR", { maximumFractionDigits: 4 });
    };
    var uPed = it.unidade || "";
    var uEst = it.unidadeEstq || "";
    var pend = it.qtdePendente != null ? Number(it.qtdePendente) : Math.max(0, q - Number(it.qtdAtendida || 0) - Number(it.qtdCancelada || 0));
    var dica = ["Quantidade do pedido em unidade diferente do estoque.", "No pedido: " + fmt(q) + " " + uPed, "Em estoque: " + fmt(estq) + " " + uEst];
    if (pend > 0 && pend !== q) dica.push("Pendente: " + fmt(pend) + " " + uPed + " ≈ " + fmt(pend * fator) + " " + uEst);
    if (uPed && uEst) dica.push("Fator: 1 " + uPed + " = " + fmt(fator) + " " + uEst + " (1 " + uEst + " ≈ " + fmt(1 / fator) + " " + uPed + ")");
    return M.marcadorInfoHtml(dica.join("\n"));
  }
  function achatarItens(pedidos) {
    var itens = [];
    pedidos.forEach(function (p) {
      var pid = p.id || p.numPedido;
      (p.itens || []).forEach(function (it) {
        var pendente = Math.max(0, Math.round((Number(it.qtde || 0) - Number(it.qtdAtendida || 0) - Number(it.qtdCancelada || 0)) * 10000) / 10000);
        itens.push({
          pedidoId: pid,
          numPedido: p.numPedido,
          cliente: p.cliente,
          sitPdv: p.sitPdv,
          dtEmissao: p.dtEmissao,
          codigo: it.codigo,
          descricao: it.descricao,
          qtde: it.qtde,
          qtdeEstq: it.qtdeEstq,
          unidade: it.unidade,
          unidadeEstq: it.unidadeEstq,
          qtdAtendida: it.qtdAtendida,
          qtdePendente: pendente,
          dtEntrega: it.dtEntrega,
          dtEntregaTs: it.dtEntregaTs,
          mensagemMrp: it.mensagemMrp || "",
          busca: (p.numPedido + " " + p.cliente + " " + it.codigo + " " + it.descricao).toLowerCase(),
        });
      });
    });
    return itens;
  }
  function aplicarPedidosCarregados(registros) {
    state.pedidos = registros || [];
    state.itens = achatarItens(state.pedidos);
    state.pedidosPorId = new Map();
    state.pedidos.forEach(function (p) {
      state.pedidosPorId.set(p.id || p.numPedido, p);
    });
    state.paginaAtual = 1;
    state.grupoExpandido = null;
  }
  function mostrarStatus(msg, erro) {
    $("pdcompra-dashboard").style.display = "none";
    $("pdcompra-uploadScreen").style.display = "flex";
    $("pdcompra-statusMsg").textContent = msg;
    $("pdcompra-progressWrap").style.display = erro ? "none" : "flex";
    $("pdcompra-btnTentarNovamente").style.display = erro ? "inline-block" : "none";
  }
  function exibirPedidos(registros, ts) {
    aplicarPedidosCarregados(registros);
    tsDados = ts;
    $("pdcompra-uploadScreen").style.display = "none";
    $("pdcompra-dashboard").style.display = "block";
    filtrar();
    window.atualizarBadgesSidebar && window.atualizarBadgesSidebar();
  }
  async function carregarDoCache() {
    var c = await window.Mazi.cacheLer("pedidosCompra");
    if (!c || dadosDoBanco || state.pedidos.length) return;
    exibirPedidos(c.registros, c.ts);
    window.Mazi.cacheStatus("pdcompra-headerDate", c.ts, carregando ? "atualizando" : "ok");
  }
  async function carregarDoBanco() {
    if (carregando) return;
    carregando = !0;
    if (state.pedidos.length) window.Mazi.cacheStatus("pdcompra-headerDate", tsDados, "atualizando");
    else mostrarStatus("Consultando pedidos de compra no banco...", !1);
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/pedidos-compra/listar?empresa_id=" + EMPRESA_ID);
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Erro ao consultar o banco.");
      var registros = data.pedidos || [];
      var agora = Date.now();
      dadosDoBanco = !0;
      exibirPedidos(registros, agora);
      window.Mazi.cacheStatus("pdcompra-headerDate", agora, "ok");
      if (window.Mazi) {
        try {
          await window.Mazi.dbSubstituirStore("pedidosCompra", registros);
          window.Mazi.cacheMarcar("pedidosCompra", agora);
        } catch (e) {}
        window.Mazi.construirIndices("pedidosCompra", registros);
      }
    } catch (e) {
      console.error(e);
      var msg = e && e.message ? e.message : String(e);
      if (state.pedidos.length) window.Mazi.cacheStatus("pdcompra-headerDate", tsDados, "erro", msg);
      else mostrarStatus("Erro ao consultar o banco: " + msg, !0);
    } finally {
      carregando = !1;
    }
  }
  function agruparPorCodigo(lista) {
    var mapa = new Map();
    var ordemCodigos = [];
    lista.forEach(function (it) {
      if (!mapa.has(it.codigo)) {
        mapa.set(it.codigo, { codigo: it.codigo, descricao: it.descricao, itens: [] });
        ordemCodigos.push(it.codigo);
      }
      mapa.get(it.codigo).itens.push(it);
    });
    return ordemCodigos.map(function (cod) {
      var g = mapa.get(cod);
      g.itens.sort(function (a, b) {
        return (a.dtEntregaTs || 0) - (b.dtEntregaTs || 0);
      });
      return g;
    });
  }
  function ordenarGrupos(grupos) {
    var campo = state.sortCol;
    var dir = state.sortAsc ? 1 : -1;
    grupos.sort(function (a, b) {
      var va, vb;
      switch (campo) {
        case "codigo":
          va = a.codigo.toLowerCase();
          vb = b.codigo.toLowerCase();
          break;
        case "descricao":
          va = (a.descricao || "").toLowerCase();
          vb = (b.descricao || "").toLowerCase();
          break;
        case "pedidos":
          va = a.itens.length;
          vb = b.itens.length;
          break;
        case "pendente":
          va = totalPendenteGrupo(a.itens);
          vb = totalPendenteGrupo(b.itens);
          break;
        case "critica": {
          var ca = dataCriticaGrupo(a.itens);
          var cb = dataCriticaGrupo(b.itens);
          va = ca ? ca.dtEntregaTs : Infinity;
          vb = cb ? cb.dtEntregaTs : Infinity;
          break;
        }
      }
      if (typeof va === "string") return dir * va.localeCompare(vb, "pt-BR");
      return dir * (va - vb);
    });
  }
  function totalPendenteGrupo(itens) {
    return itens.reduce(function (s, it) {
      return s + Number(it.qtdePendente || 0);
    }, 0);
  }
  function dataCriticaGrupo(itens) {
    var comData = itens.filter(function (it) {
      return it.dtEntregaTs;
    });
    if (!comData.length) return null;
    return comData.reduce(function (menor, it) {
      return it.dtEntregaTs < menor.dtEntregaTs ? it : menor;
    });
  }
  function itemAtrasado(it) {
    if (!it.dtEntregaTs) return !1;
    var hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    return it.dtEntregaTs < hoje.getTime();
  }
  function filtrar() {
    if (!state.itens.length) {
      state.gruposPagina = [];
      state.totalGrupos = 0;
      renderTabelaGrupos([]);
      renderPaginacao(0);
      return;
    }
    var busca = $("pdcompra-busca").value.trim().toLowerCase();
    var filtrados = state.itens.filter(function (it) {
      if (busca) {
        if (state.buscaSoCodigo) {
          if (String(it.codigo).toLowerCase().indexOf(busca) === -1) return !1;
        } else if (it.busca.indexOf(busca) === -1) {
          return !1;
        }
      }
      if (state.filtroStatus === "A" && it.sitPdv !== "A") return !1;
      if (state.filtroStatus === "P" && it.sitPdv !== "P") return !1;
      if (state.filtroAtrasado && !itemAtrasado(it)) return !1;
      return !0;
    });
    state.itensFiltrados = filtrados;
    var grupos = agruparPorCodigo(filtrados);
    ordenarGrupos(grupos);
    state.totalGrupos = grupos.length;
    var totalPaginasG = Math.max(1, Math.ceil(grupos.length / state.itensPorPagina));
    if (state.paginaAtual < 1) state.paginaAtual = 1;
    if (state.paginaAtual > totalPaginasG) state.paginaAtual = totalPaginasG;
    var inicioG = (state.paginaAtual - 1) * state.itensPorPagina;
    var paginaGrupos = grupos.slice(inicioG, inicioG + state.itensPorPagina);
    state.gruposPagina = paginaGrupos;
    renderTabelaGrupos(paginaGrupos);
    renderPaginacao(grupos.length);
  }
  function limparFiltros() {
    $("pdcompra-busca").value = "";
    $("pdcompra-busca").placeholder = "";
    state.buscaSoCodigo = !1;
    $("pdcompra-toggleSoCodigo").classList.remove("ativo");
    state.filtroStatus = "todos";
    state.filtroAtrasado = !1;
    $("pdcompra-toggleAtrasado").classList.remove("ativo");
    state.paginaAtual = 1;
    filtrar();
  }
  function badgeMensagemMrpHtml(msg) {
    if (!msg) return "&mdash;";
    var texto = String(msg).replace(/\.$/, "");
    var tipo = texto.split(" ")[0].toLowerCase();
    var classe = { cancelar: "cancelar", antecipar: "antecipar", postergar: "postergar" }[tipo] || "outra";
    return '<span class="badge-mrp badge-mrp-' + classe + '" title="Sugestão do MRP (plano oficial): ' + esc(msg) + '">' + esc(texto) + "</span>";
  }
  function renderDrillHtml(g) {
    var html =
      '<div class="drill-lista">' +
      '<div class="drill-cols drill-cabecalho">' +
      '<span>Pedido</span><span>Fornecedor</span><span>Emissão</span><span class="drill-col-num">Total</span><span class="drill-col-num">Pendente</span><span>Entrega</span><span>MRP</span>' +
      "</div>";
    g.itens.forEach(function (it) {
      html +=
        '<div class="drill-cols drill-item" data-pedido="' +
        esc(it.pedidoId) +
        '">' +
        '<span class="drill-num">' +
        esc(it.numPedido) +
        "</span>" +
        '<span class="drill-desc">' +
        esc(it.cliente) +
        "</span>" +
        '<span class="drill-periodo">' +
        (it.dtEmissao ? esc(it.dtEmissao) : "&mdash;") +
        "</span>" +
        '<span class="drill-total">' +
        it.qtde +
        marcadorConversaoHtml(it) +
        "</span>" +
        '<span class="drill-total" style="color:var(--red);font-weight:700">' +
        it.qtdePendente +
        "</span>" +
        '<span class="drill-periodo">' +
        (it.dtEntrega ? esc(it.dtEntrega) : "&mdash;") +
        "</span>" +
        '<span class="drill-msg">' +
        badgeMensagemMrpHtml(it.mensagemMrp) +
        "</span>" +
        "</div>";
    });
    html += "</div>";
    return html;
  }
  function renderTabelaGrupos(grupos) {
    var tbody = $("pdcompra-tbodyGrupos");
    var autoExp = M.autoExpandirGrupos("pdcompra", state.totalGrupos);
    if (!grupos.length) {
      tbody.innerHTML =
        '<tr><td colspan="6" class="sem-resultado"><i class="fa-solid fa-inbox" style="font-size:28px;opacity:.5"></i><p style="margin-top:10px">Nenhum item encontrado com os filtros atuais.</p></td></tr>';
      return;
    }
    var html = "";
    grupos.forEach(function (g) {
      var critica = dataCriticaGrupo(g.itens);
      var expandida = autoExp || state.grupoExpandido === g.codigo;
      html +=
        '<tr class="linha-grupo' +
        (expandida ? " expandida" : "") +
        '" data-codigo="' +
        esc(g.codigo) +
        '">' +
        '<td><i class="fa-solid fa-chevron-right grupo-toggle"></i></td>' +
        '<td class="grupo-codigo">' +
        esc(g.codigo) +
        "</td>" +
        "<td>" +
        esc(g.descricao) +
        "</td>" +
        '<td class="text-right"><span class="contagem-chip">' +
        g.itens.length +
        "</span></td>" +
        '<td class="text-right" style="font-family:Consolas,monospace">' +
        totalPendenteGrupo(g.itens) +
        "</td>" +
        "<td>" +
        (critica ? esc(critica.dtEntrega) : "—") +
        "</td>" +
        "</tr>";
      if (expandida) {
        html += '<tr class="linha-drill"><td colspan="6">' + renderDrillHtml(g) + "</td></tr>";
      }
    });
    tbody.innerHTML = html;
    document.querySelectorAll("#pdcompra-resultadoTabela thead th[data-campo]").forEach(function (th) {
      th.classList.remove("sorted-asc", "sorted-desc");
      if (th.dataset.campo === state.sortCol) th.classList.add(state.sortAsc ? "sorted-asc" : "sorted-desc");
    });
  }
  function renderPaginacao(totalFiltradas) {
    var totalPaginas = Math.max(1, Math.ceil(totalFiltradas / state.itensPorPagina));
    $("pdcompra-pagInfo").textContent = "Página " + state.paginaAtual + " de " + totalPaginas + " (" + totalFiltradas + " códigos)";
    $("pdcompra-btnPagAnterior").disabled = state.paginaAtual <= 1;
    $("pdcompra-btnPagProxima").disabled = state.paginaAtual >= totalPaginas;
  }
  function campoModal(label, valor) {
    return '<div class="det-campo"><div class="det-label">' + esc(label) + '</div><div class="det-valor">' + esc(valor) + "</div></div>";
  }
  function abrirModalDetalhe(id) {
    var ped = state.pedidosPorId.get(id);
    if (!ped) return;
    $("pdcompra-modalDetalheTitulo").innerHTML = '<i class="fa-solid fa-file-invoice" style="color:var(--accent)"></i> Pedido #' + esc(ped.numPedido) + " &mdash; " + esc(ped.cliente);
    var h = "";
    h += '<div class="modal-section-title"><i class="fa-solid fa-boxes-stacked"></i> Itens do Pedido (' + ped.totalItens + ")</div>";
    h += '<div class="tabela-grupos-wrap"><table class="comp-tabela" style="border:none;border-radius:0;margin:0">';
    h += "<thead><tr><th>#</th><th>Código</th><th>Descrição</th><th>Qtde</th><th>Atendida</th><th>Unit.</th><th>Bruto</th><th>Unid.</th><th>Entrega</th></tr></thead><tbody>";
    if (!ped.itens || !ped.itens.length) {
      h += '<tr><td colspan="9" style="text-align:center;color:var(--text2);padding:20px">Nenhum item</td></tr>';
    } else {
      ped.itens.forEach(function (it) {
        h +=
          "<tr>" +
          "<td>" +
          it.numItem +
          "</td>" +
          "<td>" +
          esc(it.codigo) +
          "</td>" +
          "<td>" +
          esc(it.descricao) +
          "</td>" +
          "<td>" +
          it.qtde +
          marcadorConversaoHtml(it) +
          "</td>" +
          "<td>" +
          it.qtdAtendida +
          "</td>" +
          "<td>" +
          fmtBRL(it.precoUnit) +
          "</td>" +
          "<td>" +
          fmtBRL(it.vlrBrt) +
          "</td>" +
          "<td>" +
          esc(it.unidade) +
          "</td>" +
          "<td>" +
          esc(it.dtEntrega) +
          "</td>" +
          "</tr>";
      });
    }
    h += "</tbody></table></div>";
    h += '<div class="modal-section-title"><i class="fa-solid fa-file-lines"></i> Dados do Pedido</div>';
    h += campoModal("Código Pedido", ped.numPedido);
    h += campoModal("Emissão", ped.dtEmissao);
    // Industrialização: item do pedido -> ordem de terceiro -> OF (so itens que tem vinculo)
    (ped.itens || []).forEach(function (it) {
      var ot = it.ordemTerceiro;
      if (!ot) return;
      var txt = "Ordem de terceiro " + ot.numOrdem + " → OF " + ot.ofNum + (ot.ofTipo ? " (" + ot.ofTipo + ")" : "") + (ot.ofCodItem ? " · " + ot.ofCodItem : "");
      h += campoModal("Item " + it.numItem + " — Industrialização", txt);
    });
    h += '<div class="modal-section-title"><i class="fa-solid fa-building"></i> Dados do Fornecedor</div>';
    h += campoModal("Fornecedor", ped.cliente);
    if (ped.endForn) h += campoModal("Endereço", ped.endForn);
    if (ped.bairroForn) h += campoModal("Bairro", ped.bairroForn);
    h += campoModal("Cidade/UF", (ped.cidadeForn || "") + " - " + (ped.ufForn || ""));
    h += '<div class="modal-section-title"><i class="fa-solid fa-dollar-sign"></i> Valores</div>';
    h += campoModal("Valor Bruto", fmtBRL(ped.cfVlrBrt));
    h += campoModal("Valor Liquido", fmtBRL(ped.cfVlrLiq));
    h += campoModal("Valor Liquido c/ IPI", fmtBRL(ped.vlrLiqIpi));
    if (ped.tipo) {
      h += '<div class="modal-section-title"><i class="fa-solid fa-flag"></i> Status</div>';
      h += campoModal("Tipo", ped.tipo);
    }
    if (ped.obs) {
      h += '<div class="modal-section-title"><i class="fa-solid fa-sticky-note"></i> Observações</div>';
      h += '<div class="det-campo"><div class="det-valor" style="white-space:pre-wrap;width:100%">' + esc(ped.obs) + "</div></div>";
    }
    $("pdcompra-modalDetalheBody").innerHTML = h;
    $("pdcompra-modalDetalhe").classList.add("aberto");
  }
  function montar() {
    M = window.Mazi;
    $("pdcompra-btnReset").addEventListener("click", carregarDoBanco);
    $("pdcompra-btnTentarNovamente").addEventListener("click", carregarDoBanco);
    $("pdcompra-busca").addEventListener(
      "input",
      debounce(function () {
        state.paginaAtual = 1;
        filtrar();
      }, 300),
    );
    $("pdcompra-toggleSoCodigo").addEventListener("click", function () {
      state.buscaSoCodigo = !state.buscaSoCodigo;
      this.classList.toggle("ativo", state.buscaSoCodigo);
      $("pdcompra-busca").placeholder = state.buscaSoCodigo ? "Buscar só no código..." : "";
      state.paginaAtual = 1;
      filtrar();
    });
    $("pdcompra-toggleAtrasado").addEventListener("click", function () {
      state.filtroAtrasado = !state.filtroAtrasado;
      this.classList.toggle("ativo", state.filtroAtrasado);
      state.paginaAtual = 1;
      filtrar();
    });
    $("pdcompra-btnLimpar").addEventListener("click", limparFiltros);
    $("pdcompra-btnPagAnterior").addEventListener("click", function () {
      state.paginaAtual--;
      filtrar();
      $("pdcompra-resultadoTabela").scrollIntoView({ behavior: "smooth", block: "start" });
    });
    $("pdcompra-btnPagProxima").addEventListener("click", function () {
      state.paginaAtual++;
      filtrar();
      $("pdcompra-resultadoTabela").scrollIntoView({ behavior: "smooth", block: "start" });
    });
    $("pdcompra-selectItensPorPagina").addEventListener("change", function (e) {
      state.itensPorPagina = Number(e.target.value);
      state.paginaAtual = 1;
      filtrar();
    });
    $("pdcompra-tbodyGrupos").addEventListener("click", function (e) {
      var drillItem = e.target.closest(".drill-item");
      if (drillItem) {
        abrirModalDetalhe(drillItem.dataset.pedido);
        return;
      }
      var linha = e.target.closest("tr.linha-grupo");
      if (!linha) return;
      var cod = linha.dataset.codigo;
      if (M.autoExpandirGrupos("pdcompra", state.totalGrupos)) {
        // grupos abertos pela busca: o clique recolhe todos (e passa a valer o controle manual)
        M.suprimirAutoExpandir("pdcompra");
        state.grupoExpandido = null;
      } else {
        state.grupoExpandido = state.grupoExpandido === cod ? null : cod;
      }
      renderTabelaGrupos(state.gruposPagina);
    });
    document.querySelectorAll("#pdcompra-resultadoTabela thead th[data-campo]").forEach(function (th) {
      th.addEventListener("click", function () {
        var campo = th.dataset.campo;
        if (state.sortCol === campo) {
          state.sortAsc = !state.sortAsc;
        } else {
          state.sortCol = campo;
          state.sortAsc = !0;
        }
        state.paginaAtual = 1;
        filtrar();
      });
    });
    $("pdcompra-fecharModalDetalhe").addEventListener("click", function () {
      $("pdcompra-modalDetalhe").classList.remove("aberto");
    });
    $("pdcompra-modalDetalhe").addEventListener("click", function (e) {
      if (e.target === e.currentTarget) e.currentTarget.classList.remove("aberto");
    });
    carregarDoBanco();
    carregarDoCache();
  }
  function ativar() {}
  function desativar() {
    $("pdcompra-modalDetalhe").classList.remove("aberto");
    $("pdcompra-modalInfo").classList.remove("aberto");
  }
  return { montar: montar, ativar: ativar, desativar: desativar, recarregar: carregarDoBanco };
})();

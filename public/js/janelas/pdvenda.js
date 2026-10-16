window.Janelas = window.Janelas || {};

window.Janelas.pdvenda = (function () {
  var M = null;
  var API_BASE =
    window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var EMPRESA_ID = window.Mazi.empresaId();
  var carregando = false;
  var PRIORIDADE_STATUS = { BLQ: 0, LIB: 1 };

  var state = {
    pedidos: [],
    itens: [],
    itensFiltrados: [],
    gruposPagina: [],
    linhas: [],
    pedidosPorId: new Map(),
    paginaAtual: 1,
    itensPorPagina: 20,
    filtroStatus: "todos",
    busca: "",
    processando: false,
    grupoExpandido: null,
    sortCol: "codigo",
    sortAsc: true,
    buscaSoCodigo: false,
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
    return (
      "R$ " +
      Number(v).toLocaleString("pt-BR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    );
  }

  function achatarItens(pedidos) {
    var itens = [];
    pedidos.forEach(function (p) {
      var pid = p.id || p.numPedido;
      (p.itens || []).forEach(function (it) {
        itens.push({
          pedidoId: pid,
          numPedido: p.numPedido,
          cliente: p.cliente,
          sitPdv: p.sitPdv,
          divisaoVenda: p.divisaoVenda,
          codigo: it.codigo,
          descricao: it.descricao,
          mascaraId: it.mascaraId,
          mascaraDesc: it.mascaraDesc,
          qtde: it.qtde,
          dtEntrega: it.dtEntrega,
          dtEntregaTs: M.wDataBRparaTs(it.dtEntrega),
          vlrBrt: it.vlrBrt,
          unidade: it.unidade,
          busca: (
            p.numPedido +
            " " +
            p.cliente +
            " " +
            it.codigo +
            " " +
            it.descricao +
            " " +
            (it.mascaraDesc || "")
          ).toLowerCase(),
        });
      });
    });
    return itens;
  }

  function aplicarPedidosCarregados(registros, meta) {
    state.pedidos = registros || [];
    state.itens = achatarItens(state.pedidos);
    state.linhas = meta || [];
    state.pedidosPorId = new Map();
    state.pedidos.forEach(function (p) {
      state.pedidosPorId.set(p.id || p.numPedido, p);
    });
    state.paginaAtual = 1;
    state.grupoExpandido = null;
  }

  function mostrarStatus(msg, erro) {
    $("pdvenda-dashboard").style.display = "none";
    $("pdvenda-uploadScreen").style.display = "flex";
    $("pdvenda-statusMsg").textContent = msg;
    $("pdvenda-progressWrap").style.display = erro ? "none" : "flex";
    $("pdvenda-btnTentarNovamente").style.display = erro
      ? "inline-block"
      : "none";
  }

  // Cache primeiro: ver o comentario equivalente em estoque.js.
  var tsDados = null;
  var dadosDoBanco = false;

  function exibirPedidos(registros, ts) {
    aplicarPedidosCarregados(registros, [
      "Empresa: " + window.Mazi.empresaNome(),
      "Pedidos carregados: " + registros.length,
      "Escopo: somente pedidos com saldo em aberto (atendidos nao aparecem)",
      "Atualizado em: " +
        (ts ? new Date(ts).toLocaleString("pt-BR") : "(cache local)"),
    ]);
    tsDados = ts;
    $("pdvenda-uploadScreen").style.display = "none";
    $("pdvenda-dashboard").style.display = "block";
    filtrar();
    window.atualizarBadgesSidebar && window.atualizarBadgesSidebar();
  }

  async function carregarDoCache() {
    var c = await window.Mazi.cacheLer("pedidosVenda");
    if (!c || dadosDoBanco || state.pedidos.length) return;
    exibirPedidos(c.registros, c.ts);
    window.Mazi.cacheStatus(
      "pdvenda-headerDate",
      c.ts,
      carregando ? "atualizando" : "ok",
    );
  }

  async function carregarDoBanco() {
    if (carregando) return;
    carregando = true;
    if (state.pedidos.length)
      window.Mazi.cacheStatus("pdvenda-headerDate", tsDados, "atualizando");
    else mostrarStatus("Consultando pedidos de venda no banco...", false);
    try {
      var res = await window.Mazi.fetchComTimeout(
        API_BASE + "/api/pedidos-venda/listar?empresa_id=" + EMPRESA_ID,
      );
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Erro ao consultar o banco.");
      var registros = data.pedidos || [];
      var agora = Date.now();
      dadosDoBanco = true;
      exibirPedidos(registros, agora);
      window.Mazi.cacheStatus("pdvenda-headerDate", agora, "ok");
      if (window.Mazi) {
        try {
          await window.Mazi.dbSubstituirStore("pedidosVenda", registros);
          window.Mazi.cacheMarcar("pedidosVenda", agora);
        } catch (e) {}
        window.Mazi.construirIndices("pedidosVenda", registros);
      }
    } catch (e) {
      console.error(e);
      var msg = e && e.message ? e.message : String(e);
      if (state.pedidos.length)
        window.Mazi.cacheStatus("pdvenda-headerDate", tsDados, "erro", msg);
      else mostrarStatus("Erro ao consultar o banco: " + msg, true);
    } finally {
      carregando = false;
    }
  }

  function agruparPorCodigo(lista) {
    var mapa = new Map();
    var ordemChaves = [];
    lista.forEach(function (it) {
      var chave = it.codigo + "|" + (it.mascaraId || "");
      if (!mapa.has(chave)) {
        mapa.set(chave, {
          chave: chave,
          codigo: it.codigo,
          descricao: it.descricao,
          mascaraDesc: it.mascaraDesc,
          itens: [],
        });
        ordemChaves.push(chave);
      }
      mapa.get(chave).itens.push(it);
    });
    return ordemChaves.map(function (chave) {
      var g = mapa.get(chave);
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
        case "quantidade":
          va = quantidadeGrupo(a.itens);
          vb = quantidadeGrupo(b.itens);
          break;
        case "critica": {
          var ca = dataCriticaGrupo(a.itens);
          var cb = dataCriticaGrupo(b.itens);
          va = ca ? ca.dtEntregaTs : Infinity;
          vb = cb ? cb.dtEntregaTs : Infinity;
          break;
        }
        case "status": {
          var pa = piorStatusGrupo(a.itens);
          var pb = piorStatusGrupo(b.itens);
          va = pa ? PRIORIDADE_STATUS[pa] : Infinity;
          vb = pb ? PRIORIDADE_STATUS[pb] : Infinity;
          if (va === undefined) va = Infinity;
          if (vb === undefined) vb = Infinity;
          break;
        }
      }
      if (typeof va === "string") return dir * va.localeCompare(vb, "pt-BR");
      return dir * (va - vb);
    });
  }

  function quantidadeGrupo(itens) {
    return itens.reduce(function (s, it) {
      return s + Number(it.qtde || 0);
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

  function piorStatusGrupo(itens) {
    var pior = null;
    itens.forEach(function (it) {
      var prio = PRIORIDADE_STATUS[it.sitPdv];
      if (prio === undefined) prio = 2;
      var prioPior =
        pior === null
          ? 99
          : PRIORIDADE_STATUS[pior] === undefined
            ? 2
            : PRIORIDADE_STATUS[pior];
      if (pior === null || prio < prioPior) pior = it.sitPdv;
    });
    return pior;
  }

  function ehExportacao(divisaoVenda) {
    return !!divisaoVenda && divisaoVenda.indexOf("EXPORTACAO") !== -1;
  }

  function grupoTemExportacao(itens) {
    return itens.some(function (it) {
      return ehExportacao(it.divisaoVenda);
    });
  }

  function filtrar() {
    if (!state.itens.length) {
      state.gruposPagina = [];
      renderTabelaGrupos([]);
      renderPaginacao(0);
      return;
    }
    var busca = $("pdvenda-busca").value.trim().toLowerCase();
    var filtrados = state.itens.filter(function (it) {
      if (busca) {
        if (state.buscaSoCodigo) {
          if (String(it.codigo).toLowerCase().indexOf(busca) === -1)
            return false;
        } else if (it.busca.indexOf(busca) === -1) {
          return false;
        }
      }
      if (state.filtroStatus === "LIB" && it.sitPdv !== "LIB") return false;
      if (state.filtroStatus === "BLQ" && it.sitPdv !== "BLQ") return false;
      if (state.filtroStatus === "EXP" && !ehExportacao(it.divisaoVenda))
        return false;
      return true;
    });
    state.itensFiltrados = filtrados;
    var grupos = agruparPorCodigo(filtrados);
    ordenarGrupos(grupos);
    var totalPaginasG = Math.max(
      1,
      Math.ceil(grupos.length / state.itensPorPagina),
    );
    if (state.paginaAtual < 1) state.paginaAtual = 1;
    if (state.paginaAtual > totalPaginasG) state.paginaAtual = totalPaginasG;
    var inicioG = (state.paginaAtual - 1) * state.itensPorPagina;
    var paginaGrupos = grupos.slice(inicioG, inicioG + state.itensPorPagina);
    state.gruposPagina = paginaGrupos;
    renderTabelaGrupos(paginaGrupos);
    renderPaginacao(grupos.length);
  }

  function badgeStatusHtml(sitPdv, exportacao) {
    if (sitPdv === "BLQ")
      return '<span class="badge badge-blq"><i class="fa-solid fa-lock"></i> Bloqueado</span>';
    if (sitPdv === "Atendido")
      return '<span class="badge badge-atd"><i class="fa-solid fa-check"></i> Atendido</span>';
    if (exportacao)
      return '<span class="badge badge-exp"><i class="fa-solid fa-plane-departure"></i> Exportação</span>';
    if (sitPdv === "LIB")
      return '<span class="badge badge-lib"><i class="fa-solid fa-check"></i> Liberado</span>';
    return (
      '<span class="badge" style="background:var(--bg);color:var(--text2);border:1px solid var(--border)">' +
      esc(sitPdv) +
      "</span>"
    );
  }

  function renderDrillHtml(g) {
    var html =
      '<div class="drill-lista">' +
      '<div class="drill-cols drill-cabecalho">' +
      '<span>Pedido</span><span>Cliente</span><span class="drill-col-num">Qtde</span><span>Entrega</span><span>Status</span>' +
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
        '<span class="drill-total">' +
        it.qtde +
        "</span>" +
        '<span class="drill-periodo">' +
        (it.dtEntrega ? esc(it.dtEntrega) : "&mdash;") +
        "</span>" +
        badgeStatusHtml(it.sitPdv, ehExportacao(it.divisaoVenda)) +
        "</div>";
    });
    html += "</div>";
    return html;
  }

  function renderTabelaGrupos(grupos) {
    var tbody = $("pdvenda-tbodyGrupos");
    if (!grupos.length) {
      tbody.innerHTML =
        '<tr><td colspan="7" class="sem-resultado"><i class="fa-solid fa-inbox" style="font-size:28px;opacity:.5"></i><p style="margin-top:10px">Nenhum item encontrado com os filtros atuais.</p></td></tr>';
      return;
    }
    var html = "";
    grupos.forEach(function (g) {
      var critica = dataCriticaGrupo(g.itens);
      var pior = piorStatusGrupo(g.itens);
      var expandida = state.grupoExpandido === g.chave;
      html +=
        '<tr class="linha-grupo' +
        (expandida ? " expandida" : "") +
        '" data-chave="' +
        esc(g.chave) +
        '">' +
        '<td><i class="fa-solid fa-chevron-right grupo-toggle"></i></td>' +
        '<td class="grupo-codigo">' +
        esc(g.codigo) +
        "</td>" +
        "<td>" +
        esc(g.descricao) +
        (g.mascaraDesc
          ? ' <span class="badge" title="Máscara/configuração" style="background:var(--bg);color:var(--text2);border:1px solid var(--border)">' +
            esc(g.mascaraDesc) +
            "</span>"
          : "") +
        "</td>" +
        '<td class="text-right"><span class="contagem-chip">' +
        g.itens.length +
        "</span></td>" +
        '<td class="text-right" style="font-family:Consolas,monospace">' +
        quantidadeGrupo(g.itens) +
        "</td>" +
        "<td>" +
        (critica ? esc(critica.dtEntrega) : "—") +
        "</td>" +
        "<td>" +
        (pior ? badgeStatusHtml(pior, grupoTemExportacao(g.itens)) : "—") +
        "</td>" +
        "</tr>";
      if (expandida) {
        html +=
          '<tr class="linha-drill"><td colspan="7">' +
          renderDrillHtml(g) +
          "</td></tr>";
      }
    });
    tbody.innerHTML = html;
    document
      .querySelectorAll("#pdvenda-resultadoTabela thead th[data-campo]")
      .forEach(function (th) {
        th.classList.remove("sorted-asc", "sorted-desc");
        if (th.dataset.campo === state.sortCol)
          th.classList.add(state.sortAsc ? "sorted-asc" : "sorted-desc");
      });
  }

  function renderPaginacao(totalFiltradas) {
    var totalPaginas = Math.max(
      1,
      Math.ceil(totalFiltradas / state.itensPorPagina),
    );
    $("pdvenda-pagInfo").textContent =
      "Página " +
      state.paginaAtual +
      " de " +
      totalPaginas +
      " (" +
      totalFiltradas +
      " códigos)";
    $("pdvenda-btnPagAnterior").disabled = state.paginaAtual <= 1;
    $("pdvenda-btnPagProxima").disabled = state.paginaAtual >= totalPaginas;
  }

  function campoModal(label, valor) {
    return (
      '<div class="det-campo"><div class="det-label">' +
      esc(label) +
      '</div><div class="det-valor">' +
      esc(valor) +
      "</div></div>"
    );
  }

  async function abrirModalDetalhe(id) {
    var ped = state.pedidosPorId.get(id);
    if (!ped) return;
    $("pdvenda-modalDetalheTitulo").innerHTML =
      '<i class="fa-solid fa-file-invoice" style="color:var(--accent)"></i> Pedido #' +
      esc(ped.numPedido) +
      " &mdash; " +
      esc(ped.cliente);
    var h = "";
    h +=
      '<div class="modal-section-title"><i class="fa-solid fa-boxes-stacked"></i> Itens do Pedido (' +
      ped.totalItens +
      ")</div>";
    h +=
      '<div class="tabela-grupos-wrap"><table class="comp-tabela" style="border:none;border-radius:0;margin:0">';
    h +=
      "<thead><tr><th>#</th><th>Codigo</th><th>Descricao</th><th>Qtde</th><th>Unit.</th><th>Bruto</th><th>Unid.</th></tr></thead><tbody>";
    if (!ped.itens || !ped.itens.length) {
      h +=
        '<tr><td colspan="7" style="text-align:center;color:var(--text2);padding:20px">Nenhum item</td></tr>';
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
          "</tr>";
      });
    }
    h += "</tbody></table></div>";
    h +=
      '<div class="modal-section-title"><i class="fa-solid fa-dollar-sign"></i> Valores</div>';
    h += campoModal("Valor Bruto", fmtBRL(ped.cfVlrBrt));
    h += campoModal("Valor Liquido", fmtBRL(ped.cfVlrLiq));
    h += campoModal("Valor IPI", fmtBRL(ped.cfVlrIpi));
    h += campoModal("Valor Liquido c/ IPI", fmtBRL(ped.cfVlrLiqIpi));
    if (ped.csVlrDescPdv > 0)
      h += campoModal("Descontos", fmtBRL(ped.csVlrDescPdv));
    if (ped.csVlrAcresPdv > 0)
      h += campoModal("Acrescimos", fmtBRL(ped.csVlrAcresPdv));
    h +=
      '<div class="modal-section-title"><i class="fa-solid fa-flag"></i> Status</div>';
    h += campoModal(
      "Situacao",
      ped.sitPdv === "LIB"
        ? "Liberado"
        : ped.sitPdv === "BLQ"
          ? "Bloqueado"
          : ped.sitPdv,
    );
    h += campoModal("Posicao", ped.cfPosicao || ped.posPdv);
    h += campoModal("Situacao Com./Fin.", ped.cfSituacao);
    if (ped.obs) {
      h +=
        '<div class="modal-section-title"><i class="fa-solid fa-sticky-note"></i> Observacoes</div>';
      h +=
        '<div class="det-campo"><div class="det-valor" style="white-space:pre-wrap;width:100%">' +
        esc(ped.obs) +
        "</div></div>";
    }
    if (ped.obsCli) {
      h +=
        '<div class="modal-section-title"><i class="fa-solid fa-sticky-note"></i> Observacoes Cliente</div>';
      h +=
        '<div class="det-campo"><div class="det-valor" style="white-space:pre-wrap;width:100%">' +
        esc(ped.obsCli) +
        "</div></div>";
    }
    $("pdvenda-modalDetalheBody").innerHTML = h;
    $("pdvenda-modalDetalhe").classList.add("aberto");
  }

  function montar() {
    M = window.Mazi;
    $("pdvenda-btnReset").addEventListener("click", carregarDoBanco);
    $("pdvenda-btnTentarNovamente").addEventListener("click", carregarDoBanco);
    $("pdvenda-busca").addEventListener(
      "input",
      debounce(function () {
        state.paginaAtual = 1;
        filtrar();
      }, 300),
    );
    $("pdvenda-toggleSoCodigo").addEventListener("click", function () {
      state.buscaSoCodigo = !state.buscaSoCodigo;
      this.classList.toggle("ativo", state.buscaSoCodigo);
      $("pdvenda-busca").placeholder = state.buscaSoCodigo
        ? "Buscar só no código..."
        : "";
      state.paginaAtual = 1;
      filtrar();
    });
    document
      .querySelectorAll("#janela-pdvenda .atalhos .atalho")
      .forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.filtroStatus = btn.dataset.status;
          document
            .querySelectorAll("#janela-pdvenda .atalhos .atalho")
            .forEach(function (b) {
              b.classList.remove("ativo");
            });
          btn.classList.add("ativo");
          state.paginaAtual = 1;
          filtrar();
        });
      });
    $("pdvenda-btnPagAnterior").addEventListener("click", function () {
      state.paginaAtual--;
      filtrar();
      $("pdvenda-resultadoTabela").scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
    $("pdvenda-btnPagProxima").addEventListener("click", function () {
      state.paginaAtual++;
      filtrar();
      $("pdvenda-resultadoTabela").scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
    $("pdvenda-selectItensPorPagina").addEventListener("change", function (e) {
      state.itensPorPagina = Number(e.target.value);
      state.paginaAtual = 1;
      filtrar();
    });
    $("pdvenda-tbodyGrupos").addEventListener("click", function (e) {
      var drillItem = e.target.closest(".drill-item");
      if (drillItem) {
        abrirModalDetalhe(drillItem.dataset.pedido);
        return;
      }
      var linha = e.target.closest("tr.linha-grupo");
      if (!linha) return;
      var chave = linha.dataset.chave;
      state.grupoExpandido = state.grupoExpandido === chave ? null : chave;
      renderTabelaGrupos(state.gruposPagina);
    });
    document
      .querySelectorAll("#pdvenda-resultadoTabela thead th[data-campo]")
      .forEach(function (th) {
        th.addEventListener("click", function () {
          var campo = th.dataset.campo;
          if (state.sortCol === campo) {
            state.sortAsc = !state.sortAsc;
          } else {
            state.sortCol = campo;
            state.sortAsc = true;
          }
          state.paginaAtual = 1;
          filtrar();
        });
      });
    $("pdvenda-fecharModalDetalhe").addEventListener("click", function () {
      $("pdvenda-modalDetalhe").classList.remove("aberto");
    });
    $("pdvenda-modalDetalhe").addEventListener("click", function (e) {
      if (e.target === e.currentTarget)
        e.currentTarget.classList.remove("aberto");
    });
    $("pdvenda-btnInfo").addEventListener("click", function () {
      var linhas = state.linhas || [];
      if (!linhas.length) {
        $("pdvenda-modalInfoBody").innerHTML =
          '<p style="color:var(--text2)">Nenhuma informacao disponivel.</p>';
      } else {
        var html = "";
        linhas.forEach(function (t) {
          html += '<div class="info-linha">' + esc(t) + "</div>";
        });
        $("pdvenda-modalInfoBody").innerHTML = html;
      }
      $("pdvenda-modalInfo").classList.add("aberto");
    });
    $("pdvenda-fecharModalInfo").addEventListener("click", function () {
      $("pdvenda-modalInfo").classList.remove("aberto");
    });
    $("pdvenda-modalInfo").addEventListener("click", function (e) {
      if (e.target === e.currentTarget)
        e.currentTarget.classList.remove("aberto");
    });
    carregarDoBanco();
    carregarDoCache();
  }
  function ativar() {}
  function desativar() {
    $("pdvenda-modalDetalhe").classList.remove("aberto");
    $("pdvenda-modalInfo").classList.remove("aberto");
  }

  return {
    montar: montar,
    ativar: ativar,
    desativar: desativar,
    recarregar: carregarDoBanco,
  };
})();

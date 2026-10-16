window.Janelas = window.Janelas || {};

window.Janelas.estoque = (function () {
  var M = null;
  var API_BASE =
    window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var EMPRESA_ID = window.Mazi.empresaId();
  var carregando = false;
  var debouncedFilter = debounce(filterTable, 300);

  var state = {
    allItems: [],
    warehouseData: [],
    reportInfo: [],
    filteredData: [],
    displayRows: [],
    grouped: true,
    currentPage: 1,
    itensPorPagina: 20,
    sortCol: -1,
    sortAsc: true,
    itemsByCod: new Map(),
    itemsByAlmox: new Map(),
    buscaSoCodigo: false,
  };

  function $(id) {
    return document.getElementById(id);
  }

  function fmtBRL(v) {
    return (
      "R$ " +
      v.toLocaleString("pt-BR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    );
  }

  function fmtN(v) {
    return Number(v || 0).toLocaleString("pt-BR", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function debounce(fn, ms) {
    var t;
    return function () {
      var c = this,
        a = arguments;
      clearTimeout(t);
      t = setTimeout(function () {
        fn.apply(c, a);
      }, ms);
    };
  }

  function agruparPorAlmox(items) {
    var groups = {};
    items.forEach(function (i) {
      if (!groups[i.almox])
        groups[i.almox] = {
          cod: i.almox,
          desc: i.almoxD,
          count: 0,
          qtd: 0,
          valor: 0,
        };
      groups[i.almox].count++;
      groups[i.almox].qtd += i.sld;
      groups[i.almox].valor += i.valor;
    });
    var lista = Object.keys(groups).map(function (k) {
      var g = groups[k];
      g.qtd = Math.round(g.qtd * 100) / 100;
      g.valor = Math.round(g.valor * 100) / 100;
      return g;
    });
    lista.sort(function (a, b) {
      return b.valor - a.valor;
    });
    return lista;
  }

  function agruparPorCod(items) {
    var groups = {};
    items.forEach(function (i) {
      var g = groups[i.cod];
      if (!g) {
        g = groups[i.cod] = {
          cod: i.cod,
          desc: i.desc,
          unid: i.unid,
          custo: 0,
          sld: 0,
          valor: 0,
          almoxes: [],
          _custoPeso: 0,
        };
      }
      g.sld += Number(i.sld || 0);
      g.valor += Number(i.valor || 0);
      g._custoPeso += Number(i.sld || 0) * Number(i.custo || 0);
      g.almoxes.push({
        almox: i.almox,
        almoxD: i.almoxD,
        sld: i.sld,
        custo: i.custo,
        valor: i.valor,
        mascaraDesc: i.mascaraDesc,
      });
    });
    var lista = Object.keys(groups).map(function (k) {
      var g = groups[k];
      g.sld = Math.round(g.sld * 10000) / 10000;
      g.valor = Math.round(g.valor * 100) / 100;
      g.custo =
        g.sld > 0
          ? g._custoPeso / (g.sld || 1)
          : g.almoxes.reduce(function (s, a) {
              return s + Number(a.custo || 0);
            }, 0) / g.almoxes.length;
      delete g._custoPeso;
      g.almoxes.sort(function (a, b) {
        return b.valor - a.valor;
      });
      return g;
    });
    return lista;
  }

  function buildIndices() {
    state.itemsByCod.clear();
    state.itemsByAlmox.clear();
    state.allItems.forEach(function (item) {
      state.itemsByCod.set(item.cod, item);
      var lst = state.itemsByAlmox.get(item.almox);
      if (!lst) {
        lst = [];
        state.itemsByAlmox.set(item.almox, lst);
      }
      lst.push(item);
    });
  }

  function getAlmoxCategory(cod) {
    var n = parseInt(cod, 10);
    if (isNaN(n)) return "outros";
    if (n === 900) return "inativo";
    if (n >= 902) return "externo";
    return "interno";
  }

  function aplicarItensCarregados(items, repInfo) {
    state.allItems = items;
    state.reportInfo = repInfo || [];
    state.warehouseData = agruparPorAlmox(state.allItems);
    buildIndices();
  }

  function itemsFromApi(columns, rows) {
    var idx = {};
    columns.forEach(function (c, i) {
      idx[c] = i;
    });
    return rows.map(function (row) {
      var cod = row[idx.COD_ITEM];
      var desc = row[idx.DESC_TECNICA];
      var custo = Number(row[idx.CUSTO_MED] || 0);
      var sld = Number(row[idx.SLD_ATUAL] || 0);
      var almox = row[idx.COD_ALMOX];
      var mascaraId = row[idx.TMASC_ITEM_ID] || "";
      return {
        chave: cod + "|" + almox + "|" + mascaraId,
        cod: cod,
        desc: desc,
        unid: row[idx.COD_UNID_MED],
        custo: custo,
        sld: sld,
        valor: Math.round(custo * sld * 100) / 100,
        almox: almox,
        almoxD: row[idx.DES_ALMOX],
        mascaraId: mascaraId,
        mascaraDesc: row[idx.MASCARA],
        _busca: (cod + " " + desc).toLowerCase(),
      };
    });
  }

  function mostrarStatus(msg, erro) {
    $("estoque-dashboard").style.display = "none";
    $("estoque-uploadScreen").style.display = "flex";
    $("estoque-statusMsg").textContent = msg;
    $("estoque-progressWrap").style.display = erro ? "none" : "flex";
    $("estoque-btnTentarNovamente").style.display = erro
      ? "inline-block"
      : "none";
  }

  // Cache primeiro: montar() dispara a consulta ao banco e, em paralelo,
  // desenha o que estiver no IndexedDB. Quando o banco responde, a tela e
  // redesenhada. "tsDados" e o horario dos dados que estao na tela;
  // "dadosDoBanco" impede o cache (mais lento que o esperado) de sobrescrever
  // um resultado novo que ja chegou.
  var tsDados = null;
  var dadosDoBanco = false;

  function exibirItens(items, ts) {
    var repInfo = [
      "Empresa: " + window.Mazi.empresaNome(),
      "Itens carregados: " + items.length,
      "Atualizado em: " +
        (ts ? new Date(ts).toLocaleString("pt-BR") : "(cache local)"),
    ];
    aplicarItensCarregados(items, repInfo);
    tsDados = ts;
    $("estoque-uploadScreen").style.display = "none";
    $("estoque-dashboard").style.display = "block";
    renderDashboard();
    window.atualizarBadgesSidebar && window.atualizarBadgesSidebar();
  }

  async function carregarDoCache() {
    var c = await window.Mazi.cacheLer("estoque");
    if (!c || dadosDoBanco || state.allItems.length) return;
    exibirItens(c.registros, c.ts);
    window.Mazi.cacheStatus(
      "estoque-headerDate",
      c.ts,
      carregando ? "atualizando" : "ok",
    );
  }

  async function carregarDoBanco() {
    if (carregando) return;
    carregando = true;
    if (state.allItems.length)
      window.Mazi.cacheStatus("estoque-headerDate", tsDados, "atualizando");
    else mostrarStatus("Consultando saldo de estoque no banco...", false);
    try {
      var res = await window.Mazi.fetchComTimeout(
        API_BASE + "/api/estoque/saldo?empresa_id=" + EMPRESA_ID,
      );
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Erro ao consultar o banco.");
      var items = itemsFromApi(data.columns, data.rows);
      var agora = Date.now();
      dadosDoBanco = true;
      exibirItens(items, agora);
      window.Mazi.cacheStatus("estoque-headerDate", agora, "ok");
      if (window.Mazi) {
        try {
          await window.Mazi.dbSubstituirStore("estoque", items);
          window.Mazi.cacheMarcar("estoque", agora);
        } catch (e) {}
        window.Mazi.construirIndices("estoque", items);
      }
    } catch (e) {
      console.error(e);
      var msg = e && e.message ? e.message : String(e);
      if (state.allItems.length)
        window.Mazi.cacheStatus("estoque-headerDate", tsDados, "erro", msg);
      else mostrarStatus("Erro ao consultar o banco: " + msg, true);
    } finally {
      carregando = false;
    }
  }

  function atualizarDisplayRows() {
    var almoxSelecionado = $("estoque-almoxFilter").value;
    state.grouped = !almoxSelecionado;
    state.displayRows = state.grouped
      ? agruparPorCod(state.filteredData)
      : state.filteredData;
  }

  async function renderDashboard() {
    buildCatFilter();
    buildAlmoxFilter("");
    state.filteredData = state.allItems.slice();
    atualizarDisplayRows();
    state.currentPage = 1;
    state.sortCol = -1;
    state.sortAsc = true;
    renderMainTable();
  }

  function buildCatFilter() {
    var sel = $("estoque-catFilter");
    sel.innerHTML = '<option value="">Todas as Categorias</option>';
    var cats = {
      interno: "Internos",
      externo: "Externos",
      inativo: "Inativos",
    };
    var catCounts = {};
    state.warehouseData.forEach(function (w) {
      var c = getAlmoxCategory(w.cod);
      catCounts[c] = (catCounts[c] || 0) + w.count;
    });
    Object.keys(cats).forEach(function (k) {
      if (catCounts[k]) {
        var opt = document.createElement("option");
        opt.value = k;
        opt.textContent = cats[k];
        sel.appendChild(opt);
      }
    });
  }

  function buildAlmoxFilter(catFilter) {
    var sel = $("estoque-almoxFilter");
    sel.innerHTML = '<option value="">Todos os Almoxarifados</option>';
    state.warehouseData.forEach(function (w) {
      if (catFilter && getAlmoxCategory(w.cod) !== catFilter) return;
      var opt = document.createElement("option");
      opt.value = w.cod;
      opt.textContent = w.desc;
      sel.appendChild(opt);
    });
  }

  function onCategoryChange() {
    var cat = $("estoque-catFilter").value;
    buildAlmoxFilter(cat);
    filterTable();
  }

  function filterTable() {
    var q = $("estoque-searchInput").value.toLowerCase().trim();
    var a = $("estoque-almoxFilter").value;
    var cat = $("estoque-catFilter").value;
    var soCod = state.buscaSoCodigo;
    state.filteredData = state.allItems.filter(function (i) {
      if (cat && getAlmoxCategory(i.almox) !== cat) return false;
      if (a && i.almox !== a) return false;
      if (q) {
        if (soCod) {
          if (String(i.cod).toLowerCase().indexOf(q) === -1) return false;
        } else if (i._busca.indexOf(q) === -1) {
          return false;
        }
      }
      return true;
    });
    atualizarDisplayRows();
    state.currentPage = 1;
    document
      .querySelectorAll("#estoque-mainTable thead th")
      .forEach(function (h) {
        h.classList.remove("sorted-asc", "sorted-desc");
      });
    state.sortCol = -1;
    state.sortAsc = true;
    renderMainTable();
  }

  function sortTable(col) {
    if (state.sortCol === col) {
      state.sortAsc = !state.sortAsc;
    } else {
      state.sortCol = col;
      state.sortAsc = true;
    }
    document
      .querySelectorAll("#estoque-mainTable thead th")
      .forEach(function (h) {
        h.classList.remove("sorted-asc", "sorted-desc");
      });
    var th = document.querySelector(
      '#estoque-mainTable thead th[data-col="' + col + '"]',
    );
    th.classList.add(state.sortAsc ? "sorted-asc" : "sorted-desc");
    var keys = ["cod", "desc", "unid", "custo", "sld", "sld", "valor"];
    var key = keys[col];
    state.displayRows.sort(function (a, b) {
      var va = a[key],
        vb = b[key];
      if (typeof va === "string")
        return state.sortAsc
          ? va.localeCompare(vb, "pt-BR")
          : vb.localeCompare(va, "pt-BR");
      return state.sortAsc ? va - vb : vb - va;
    });
    renderMainTable();
  }

  function iconeTipoHtml(cod) {
    if (!M.MaziIndex.produtosPorCodigo.size) return "";
    return M.MaziIndex.produtosPorCodigo.has(cod)
      ? '<i class="fa-solid fa-industry icone-tipo icone-tipo-f" title="Fabricado"></i> '
      : '<i class="fa-solid fa-cart-shopping icone-tipo icone-tipo-c" title="Comprado"></i> ';
  }

  function renderRow(item) {
    var disponivel = Math.round(Number(item.sld || 0) * 10000) / 10000;
    var disponivelCls = disponivel < 0 ? " disponivel-negativo" : "";
    return (
      '<tr class="linha-clicavel" data-cod="' +
      M.esc(item.cod) +
      '">' +
      '<td class="cod-cell">' +
      iconeTipoHtml(item.cod) +
      M.esc(item.cod) +
      "</td><td>" +
      M.esc(item.desc) +
      '</td><td class="text-center">' +
      M.esc(item.unid) +
      '</td><td class="val-cell">' +
      fmtBRL(item.custo) +
      '</td><td class="val-cell">' +
      fmtN(item.sld) +
      '</td><td class="val-cell text-right' +
      disponivelCls +
      '" style="font-weight:600">' +
      fmtN(disponivel) +
      '</td><td class="val-cell" style="font-weight:600">' +
      fmtBRL(item.valor) +
      "</td></tr>"
    );
  }

  function renderMainTable() {
    var tb = $("estoque-tbodyMain");
    var total = state.displayRows.length;
    var totalPages = Math.ceil(total / state.itensPorPagina);
    var start = (state.currentPage - 1) * state.itensPorPagina;
    var page = state.displayRows.slice(start, start + state.itensPorPagina);
    var html = "";
    page.forEach(function (item) {
      html += renderRow(item);
    });
    tb.innerHTML = html;
    renderPaginacao(total, totalPages);
  }

  function renderPaginacao(total, totalPages) {
    $("estoque-pagInfo").textContent =
      "Página " +
      state.currentPage +
      " de " +
      totalPages +
      " (" +
      total +
      " itens)";
    $("estoque-btnPagAnterior").disabled = state.currentPage <= 1;
    $("estoque-btnPagProxima").disabled = state.currentPage >= totalPages;
  }

  function openModal() {
    var c = $("estoque-modalContent");
    if (!state.reportInfo.length) {
      c.innerHTML =
        '<p style="color:var(--text2)">Nenhuma informação disponível. Atualize os dados primeiro.</p>';
    } else {
      var h = "";
      state.reportInfo.forEach(function (line) {
        h +=
          '<div class="modal-row"><span class="mr-value">' +
          M.esc(line) +
          "</span></div>";
      });
      c.innerHTML = h;
    }
    $("estoque-infoModal").classList.add("show");
  }

  function closeModal() {
    $("estoque-infoModal").classList.remove("show");
  }

  function fecharModalItem() {
    $("estoque-modalItem").classList.remove("aberto");
  }

  function abrirModalItem(cod) {
    var linhasItem = state.allItems.filter(function (i) {
      return i.cod === cod;
    });
    if (!linhasItem.length) return;
    var grupo = agruparPorCod(linhasItem)[0];
    $("estoque-modalItemTitulo").innerHTML =
      '<i class="fa-solid fa-box" style="color:var(--accent)"></i> ' +
      M.esc(cod) +
      " — " +
      M.esc(grupo.desc);
    var htmlAlmox =
      '<div class="resumo-grid">' +
      '<div class="box"><div>Saldo Total</div><h2>' +
      fmtN(grupo.sld) +
      "</h2></div>" +
      '<div class="box"><div>Disponível</div><h2 style="color:' +
      (grupo.sld <= 0 ? "#ef4444" : "#22c55e") +
      '">' +
      fmtN(grupo.sld) +
      "</h2></div>" +
      '<div class="box"><div>Valor Total</div><h2>' +
      fmtBRL(grupo.valor) +
      "</h2></div>" +
      "</div>" +
      '<div class="tabela-grupos-wrap"><table class="comp-tabela" style="border:none;border-radius:0;margin:0"><thead><tr><th>Almoxarifado</th><th class="text-right">Saldo</th><th class="text-right">Custo Médio</th><th class="text-right">Valor</th></tr></thead><tbody>';
    grupo.almoxes.forEach(function (a) {
      htmlAlmox +=
        "<tr><td>" +
        M.esc(a.almoxD) +
        (a.mascaraDesc
          ? ' <span class="badge" title="Máscara/configuração" style="background:var(--bg);color:var(--text2);border:1px solid var(--border)">' +
            M.esc(a.mascaraDesc) +
            "</span>"
          : "") +
        '</td><td class="text-right">' +
        fmtN(a.sld) +
        '</td><td class="text-right">' +
        fmtBRL(a.custo) +
        '</td><td class="text-right" style="font-weight:600">' +
        fmtBRL(a.valor) +
        "</td></tr>";
    });
    htmlAlmox += "</tbody></table></div>";
    $("estoque-painelAlmox").innerHTML = htmlAlmox;
    var ordensItem = (M.MaziIndex.ordensPorItem.get(cod) || [])
      .slice()
      .sort(function (a, b) {
        return (b.dtFinalTs || 0) - (a.dtFinalTs || 0);
      });
    var htmlOps = "";
    if (!ordensItem.length) {
      htmlOps =
        '<div class="vazio-aviso">Nenhuma ordem de produção em aberto para este item.</div>';
    } else {
      htmlOps =
        '<div class="tabela-grupos-wrap"><table class="comp-tabela" style="border:none;border-radius:0;margin:0"><thead><tr><th>Nº Ordem</th><th>Situação</th><th class="text-right">Qtd. Pendente</th><th>Previsão</th></tr></thead><tbody>';
      ordensItem.forEach(function (o) {
        htmlOps +=
          "<tr><td>" +
          M.esc(o.numOrdem) +
          "</td><td>" +
          M.esc(o.situacao) +
          '</td><td class="text-right">' +
          fmtN(o.qtdePendente) +
          "</td><td>" +
          M.esc(o.dtFinal) +
          "</td></tr>";
      });
      htmlOps += "</tbody></table></div>";
    }
    $("estoque-painelOps").innerHTML = htmlOps;
    var comprasAbertas = [];
    M.MaziIndex.pedidosCompraPorId.forEach(function (pedido) {
      (pedido.itens || []).forEach(function (it) {
        if (it.codigo !== cod) return;
        comprasAbertas.push({
          numPedido: pedido.numPedido,
          fornecedor: pedido.cliente,
          dtEntrega: it.dtEntrega,
          pendente:
            Math.round(
              (Number(it.qtde || 0) -
                Number(it.qtdAtendida || 0) -
                Number(it.qtdCancelada || 0)) *
                10000,
            ) / 10000,
        });
      });
    });
    var htmlCompras = "";
    if (!comprasAbertas.length) {
      htmlCompras =
        '<div class="vazio-aviso">Nenhum pedido de compra em aberto para este item.</div>';
    } else {
      htmlCompras =
        '<div class="tabela-grupos-wrap"><table class="comp-tabela" style="border:none;border-radius:0;margin:0"><thead><tr><th>Nº Pedido</th><th>Fornecedor</th><th class="text-right">Qtd. Pendente</th><th>Entrega</th></tr></thead><tbody>';
      comprasAbertas.forEach(function (c) {
        htmlCompras +=
          "<tr><td>" +
          M.esc(c.numPedido) +
          "</td><td>" +
          M.esc(c.fornecedor) +
          '</td><td class="text-right">' +
          fmtN(c.pendente) +
          "</td><td>" +
          M.esc(c.dtEntrega) +
          "</td></tr>";
      });
      htmlCompras += "</tbody></table></div>";
    }
    $("estoque-painelCompras").innerHTML = htmlCompras;
    document
      .querySelectorAll("#estoque-modalItemTabs .modal-tab")
      .forEach(function (t) {
        t.classList.remove("ativo");
      });
    document
      .querySelector(
        '#estoque-modalItemTabs .modal-tab[data-painel="estoque-painelAlmox"]',
      )
      .classList.add("ativo");
    document
      .querySelectorAll("#estoque-modalItem .modal-painel")
      .forEach(function (p) {
        p.classList.remove("ativo");
      });
    $("estoque-painelAlmox").classList.add("ativo");
    $("estoque-modalItem").classList.add("aberto");
  }

  function montar() {
    M = window.Mazi;
    $("estoque-infoModal").addEventListener("click", function (e) {
      if (e.target === this) closeModal();
    });
    $("estoque-btnCloseModal").addEventListener("click", closeModal);
    $("estoque-btnInfo").addEventListener("click", openModal);
    $("estoque-btnReset").addEventListener("click", carregarDoBanco);
    $("estoque-btnTentarNovamente").addEventListener("click", carregarDoBanco);
    $("estoque-searchInput").addEventListener("input", debouncedFilter);
    $("estoque-toggleCodExato").addEventListener("click", function () {
      state.buscaSoCodigo = !state.buscaSoCodigo;
      this.classList.toggle("ativo", state.buscaSoCodigo);
      $("estoque-searchInput").placeholder = state.buscaSoCodigo
        ? "Buscar só no código..."
        : "";
      filterTable();
    });
    $("estoque-catFilter").addEventListener("change", onCategoryChange);
    $("estoque-almoxFilter").addEventListener("change", filterTable);
    $("estoque-btnPagAnterior").addEventListener("click", function () {
      state.currentPage--;
      renderMainTable();
      $("estoque-mainTable").scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
    $("estoque-btnPagProxima").addEventListener("click", function () {
      state.currentPage++;
      renderMainTable();
      $("estoque-mainTable").scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
    $("estoque-selectItensPorPagina").addEventListener("change", function (e) {
      state.itensPorPagina = Number(e.target.value);
      state.currentPage = 1;
      renderMainTable();
    });
    document
      .querySelectorAll("#janela-estoque thead th[data-col]")
      .forEach(function (th) {
        th.addEventListener("click", function () {
          sortTable(Number(th.dataset.col));
        });
      });
    $("estoque-tbodyMain").addEventListener("click", function (e) {
      var tr = e.target.closest("tr[data-cod]");
      if (tr) abrirModalItem(tr.dataset.cod);
    });
    document
      .querySelectorAll("#estoque-modalItemTabs .modal-tab")
      .forEach(function (tab) {
        tab.addEventListener("click", function () {
          document
            .querySelectorAll("#estoque-modalItemTabs .modal-tab")
            .forEach(function (t) {
              t.classList.remove("ativo");
            });
          tab.classList.add("ativo");
          document
            .querySelectorAll("#estoque-modalItem .modal-painel")
            .forEach(function (p) {
              p.classList.remove("ativo");
            });
          $(tab.dataset.painel).classList.add("ativo");
        });
      });
    $("estoque-fecharModalItem").addEventListener("click", fecharModalItem);
    $("estoque-modalItem").addEventListener("click", function (e) {
      if (e.target === e.currentTarget) fecharModalItem();
    });
    carregarDoBanco();
    carregarDoCache();
  }

  function ativar() {
    if (state.allItems.length) {
      renderDashboard();
    }
  }

  function desativar() {
    closeModal();
    fecharModalItem();
  }

  return {
    montar: montar,
    ativar: ativar,
    desativar: desativar,
    recarregar: carregarDoBanco,
  };
})();

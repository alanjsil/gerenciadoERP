window.Janelas = window.Janelas || {};
window.Janelas.relatorios = (function () {
  // Se a pagina foi aberta via http(s) (servida pelo proprio oracle_server.py em "/"),
  // usa caminho relativo - assim funciona em qualquer porta/maquina (TESTE=3000, PROD=1666).
  // So cai no fallback fixo se o arquivo for aberto direto (file://); ajuste a porta abaixo
  // se abrir assim e o servidor nao estiver em 8000.
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  function hojeISO() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function primeiroDiaMesISO() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-01";
  }
  function primeiroDiaMesesAtrasISO(quantidade) {
    var hoje = new Date();
    var d = new Date(hoje.getFullYear(), hoje.getMonth() - quantidade, 1);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-01";
  }
  var RELATORIOS = [
    {
      id: "ppcpAnalisePlanejamentoPrincipal",
      grupo: "PPCP",
      label: "Análise de Planejamento (Principal)",
      endpoint: "/api/ppcp/analise-planejamento-principal",
      colunasLabels: {
        COD_ITEM: "Código",
        ITEM_DESC_TECNICA: "Descrição",
        MASCARA: "Máscara",
        ESTQ_PROJ_INI: "Estq Inicial",
        ITEG_TP_ITEM: "Procedência",
        COD_UNID_MED: "UM.",
      },
      filtroSoCodigo: true,
    },
    {
      id: "ppcpOrdensAnalisePlanejador",
      grupo: "PPCP",
      label: "Ordens em Aberto (Análise do Planejador)",
      endpoint: "/api/ppcp/ordens-analise-planejador",
      params: [
        { nome: "data_fim", label: "Entrega até", tipo: "date", padrao: hojeISO(), obrigatorio: true },
        {
          nome: "planejador",
          label: "Planejador",
          tipo: "select",
          padrao: "",
          carregarOpcoes: async function () {
            var res = await fetch(API_BASE + "/api/ppcp/planejadores?empresa_id=1");
            var data = await res.json();
            var opcoes = [{ value: "", label: "Todos" }];
            (data.rows || []).forEach(function (r) {
              opcoes.push({ value: r[0], label: r[0] + " - " + r[1] });
            });
            return opcoes;
          },
        },
      ],
      colunasLabels: {
        COD_ITEM: "Código",
        ITEM_DESC_TECNICA: "Descrição",
        NUM_ORDEM: "Ordem",
        ITPL_COD_FUNC: "Planejador",
        MASCARA: "Máscara",
      },
      filtroSoCodigo: true,
    },
    {
      id: "ppcpDadosPlanejamento",
      grupo: "PPCP",
      label: "Dados de Planejamento (Listagem de Itens)",
      endpoint: "/api/ppcp/dados-planejamento",
      colunasLabels: {
        COD_ITEM: "Código",
        DESC_TECNICA: "Descrição",
        COD_UNID_MED: "UM.",
        COD_GRP_ITE: "Cód. Grupo",
        DESCRICAO: "Desc. do Grupo",
      },
    },
    {
      id: "fiscalNotasEntrada",
      grupo: "Fiscal",
      label: "Notas Fiscais de Entrada",
      endpoint: "/api/fiscal/notas-entrada",
      params: [
        { nome: "cod_item", label: "Buscar por código do item...", tipo: "busca" },
        { nome: "dt_ini", label: "De", tipo: "date", padrao: "1900-01-01" },
        { nome: "dt_fim", label: "Até", tipo: "date" },
      ],
      buscarAoAbrir: false,
      ocultarBuscaGeral: true,
      colunasLabels: {
        COD_ITEM: "Código",
        ITEM_DESC: "Descrição",
      },
    },
    {
      id: "fiscalNotasSaida",
      grupo: "Fiscal",
      label: "Notas Fiscais de Saída",
      endpoint: "/api/fiscal/notas-saida",
      params: [
        { nome: "cod_item", label: "Buscar por código do item...", tipo: "busca" },
        { nome: "dt_ini", label: "De", tipo: "date", padrao: "1900-01-01" },
        { nome: "dt_fim", label: "Até", tipo: "date" },
      ],
      buscarAoAbrir: false,
      ocultarBuscaGeral: true,
      colunasLabels: {
        COD_ITEM: "Código",
        ITEM_DESC: "Descrição",
      },
    },
    {
      id: "fiscalFaturamento",
      grupo: "Fiscal",
      label: "Faturamento",
      dashboard: true,
    },
    {
      id: "perfilItemListar",
      grupo: "Perfil do Item",
      label: "Perfil do Item (por Plano)",
      endpoint: "/api/perfil-item/listar",
      params: [
        {
          nome: "plano",
          label: "Plano",
          tipo: "select",
          obrigatorio: true,
          carregarOpcoes: async function () {
            var res = await fetch(API_BASE + "/api/perfil-item/planos?empresa_id=1");
            var data = await res.json();
            return (data.rows || []).map(function (r) {
              return { value: r[0], label: r[1] + " - " + r[2] };
            });
          },
        },
      ],
      colunasLabels: {
        COD_ITEM: "Código",
        DESC_ITEM: "Descrição",
        MASCARA: "Máscara",
      },
    },
  ];
  var M = null;
  function $(id) {
    return document.getElementById(id);
  }
  function feedback(texto) {
    $("relatorios-feedback").textContent = texto || "";
  }
  var GRUPOS_ICONE = {
    PPCP: "fa-industry",
    Fiscal: "fa-file-invoice-dollar",
    Financeiro: "fa-sack-dollar",
    Suprimentos: "fa-truck-field",
    "Perfil do Item": "fa-id-card",
  };
  function montarHub() {
    var hub = $("relatorios-hub");
    hub.innerHTML = "";
    var porGrupo = {};
    var ordemGrupos = [];
    RELATORIOS.forEach(function (rel) {
      var grupo = rel.grupo || "Outros";
      if (!porGrupo[grupo]) {
        porGrupo[grupo] = [];
        ordemGrupos.push(grupo);
      }
      porGrupo[grupo].push(rel);
    });
    ordemGrupos.forEach(function (grupo) {
      var secao = document.createElement("div");
      secao.className = "config-secao";
      var titulo = document.createElement("div");
      titulo.className = "config-secao-titulo";
      titulo.innerHTML = '<i class="fa-solid ' + (GRUPOS_ICONE[grupo] || "fa-table") + '"></i> ' + grupo;
      secao.appendChild(titulo);
      var lista = document.createElement("div");
      lista.className = "config-export-lista";
      porGrupo[grupo].forEach(function (rel) {
        var btn = document.createElement("button");
        btn.className = "btn-secundario";
        btn.type = "button";
        btn.title = rel.aviso || "";
        btn.innerHTML = '<i class="fa-solid ' + (rel.dashboard ? "fa-chart-column" : "fa-table") + '"></i> ' + rel.label;
        btn.addEventListener("click", function () {
          if (rel.dashboard) {
            abrirFaturamento();
          } else {
            abrirRelatorio(rel);
          }
        });
        lista.appendChild(btn);
      });
      secao.appendChild(lista);
      hub.appendChild(secao);
    });
  }
  var dadosAtuais = { colunas: [], linhas: [] };
  var ordenacao = { col: -1, asc: true };
  var relatorioAtual = null;
  var buscaSoCodigo = false;
  function ehColunaIdentificadora(nomeCol) {
    var n = nomeCol || "";
    return /(^|_)ID$/i.test(n) || /^NUM_/i.test(n) || /COD_/i.test(n);
  }
  function ehColunaMonetaria(nomeCol) {
    return /^(VLR|BASE)_/i.test(nomeCol || "");
  }
  function valorNumericoBruto(val) {
    if (val === null || val === undefined || val === "") return null;
    if (typeof val === "number") return val;
    var texto = String(val).trim();
    if (!/^-?\d+([.,]\d+)?$/.test(texto)) return null;
    return Number(texto.replace(",", "."));
  }
  function formatarValor(val, nomeCol) {
    if (val === null || val === undefined) return "";
    if (typeof val === "string") {
      var m = val.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T]\d{2}:\d{2}:\d{2})?$/);
      if (m) return m[3] + "/" + m[2] + "/" + m[1];
    }
    if (!ehColunaIdentificadora(nomeCol)) {
      var n = valorNumericoBruto(val);
      if (n !== null) {
        var formatado = n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        return ehColunaMonetaria(nomeCol) ? "R$ " + formatado : formatado;
      }
    }
    return val;
  }
  function renderTabela(colunas, linhas) {
    var theadRow = $("relatorios-theadRow");
    var tbody = $("relatorios-tbody");
    theadRow.innerHTML = "";
    tbody.innerHTML = "";
    var labels = (relatorioAtual && relatorioAtual.colunasLabels) || {};
    (colunas || []).forEach(function (col, idx) {
      var th = document.createElement("th");
      th.textContent = labels[col] || col;
      if (ordenacao.col === idx) th.classList.add(ordenacao.asc ? "sorted-asc" : "sorted-desc");
      th.addEventListener("click", function () {
        alternarOrdenacao(idx);
      });
      theadRow.appendChild(th);
    });
    (linhas || []).forEach(function (linha) {
      var tr = document.createElement("tr");
      linha.forEach(function (val, idx) {
        var td = document.createElement("td");
        td.textContent = formatarValor(val, colunas[idx]);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
  }
  function linhasFiltradas() {
    var termo = $("relatorios-busca").value.trim().toLowerCase();
    if (!termo) return dadosAtuais.linhas;
    var idxCodigo = buscaSoCodigo ? dadosAtuais.colunas.indexOf("COD_ITEM") : -1;
    if (idxCodigo !== -1) {
      return dadosAtuais.linhas.filter(function (linha) {
        var val = linha[idxCodigo];
        return val !== null && val !== undefined && String(val).toLowerCase().indexOf(termo) !== -1;
      });
    }
    return dadosAtuais.linhas.filter(function (linha) {
      return linha.some(function (val) {
        return val !== null && val !== undefined && String(val).toLowerCase().indexOf(termo) !== -1;
      });
    });
  }
  function linhasOrdenadas(linhas) {
    if (ordenacao.col === -1) return linhas;
    var col = ordenacao.col;
    var asc = ordenacao.asc;
    var copia = linhas.slice();
    copia.sort(function (a, b) {
      var va = valorNumericoBruto(a[col]);
      var vb = valorNumericoBruto(b[col]);
      if (va !== null && vb !== null) return asc ? va - vb : vb - va;
      var ta = a[col] === null || a[col] === undefined ? "" : String(a[col]);
      var tb = b[col] === null || b[col] === undefined ? "" : String(b[col]);
      return asc ? ta.localeCompare(tb, "pt-BR") : tb.localeCompare(ta, "pt-BR");
    });
    return copia;
  }
  function renderizarComFiltroEOrdenacao() {
    var termo = $("relatorios-busca").value.trim();
    var filtradas = linhasFiltradas();
    renderTabela(dadosAtuais.colunas, linhasOrdenadas(filtradas));
    if (!dadosAtuais.linhas.length) feedback("Nenhum registro encontrado.");
    else if (termo) feedback(filtradas.length + " de " + dadosAtuais.linhas.length + " registro(s).");
    else feedback(dadosAtuais.linhas.length + " registro(s).");
  }
  function alternarOrdenacao(col) {
    if (ordenacao.col === col) {
      ordenacao.asc = !ordenacao.asc;
    } else {
      ordenacao.col = col;
      ordenacao.asc = true;
    }
    renderizarComFiltroEOrdenacao();
  }
  function aplicarFiltroBusca() {
    renderizarComFiltroEOrdenacao();
  }
  function valoresParametros(rel) {
    var valores = {};
    (rel.params || []).forEach(function (p) {
      var el = $("relatorios-param-" + p.nome);
      if (!el) {
        valores[p.nome] = p.padrao;
      } else if (p.tipo === "checkbox") {
        valores[p.nome] = el.checked ? "true" : "false";
      } else {
        valores[p.nome] = el.value;
      }
    });
    return valores;
  }
  async function montarParametros(rel) {
    var wrap = $("relatorios-parametros");
    wrap.innerHTML = "";
    if (!rel.params || !rel.params.length) return;
    for (var i = 0; i < rel.params.length; i++) {
      var p = rel.params[i];
      if (p.tipo === "busca") {
        var buscaWrap = document.createElement("div");
        buscaWrap.className = "filtros-busca";
        var icone = document.createElement("i");
        icone.className = "fa-solid fa-magnifying-glass";
        var campoBusca = document.createElement("input");
        campoBusca.type = "text";
        campoBusca.placeholder = p.label;
        campoBusca.value = p.padrao || "";
        campoBusca.id = "relatorios-param-" + p.nome;
        buscaWrap.appendChild(icone);
        buscaWrap.appendChild(campoBusca);
        wrap.appendChild(buscaWrap);
        continue;
      }
      var label = document.createElement("label");
      label.textContent = p.label;
      wrap.appendChild(label);
      var campo;
      if (p.tipo === "select") {
        campo = document.createElement("select");
        var opcoes = p.opcoes;
        if (!opcoes && typeof p.carregarOpcoes === "function") {
          try {
            opcoes = await p.carregarOpcoes();
          } catch (e) {
            opcoes = [];
          }
        }
        (opcoes || []).forEach(function (op) {
          var opt = document.createElement("option");
          opt.value = op.value;
          opt.textContent = op.label;
          campo.appendChild(opt);
        });
        if (p.padrao !== undefined) campo.value = p.padrao;
      } else if (p.tipo === "checkbox") {
        campo = document.createElement("input");
        campo.type = "checkbox";
        campo.checked = !!p.padrao;
      } else {
        campo = document.createElement("input");
        campo.type = p.tipo;
        campo.value = p.padrao || "";
      }
      campo.id = "relatorios-param-" + p.nome;
      wrap.appendChild(campo);
    }
    var btnBuscar = document.createElement("button");
    btnBuscar.type = "button";
    btnBuscar.className = "btn-limpar";
    btnBuscar.innerHTML = '<i class="fa-solid fa-magnifying-glass"></i> Buscar';
    btnBuscar.addEventListener("click", function () {
      buscar(rel);
    });
    wrap.appendChild(btnBuscar);
  }
  async function buscar(rel) {
    var valores = valoresParametros(rel);
    for (var i = 0; i < (rel.params || []).length; i++) {
      var p = rel.params[i];
      if (p.obrigatorio && !valores[p.nome]) {
        feedback('Preencha o campo "' + p.label + '".');
        return;
      }
    }
    feedback("");
    M.showLoading("Consultando " + rel.label + "...");
    try {
      var qs = new URLSearchParams(valores).toString();
      var res = await fetch(API_BASE + rel.endpoint + (qs ? "?" + qs : ""));
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Falha ao consultar.");
      dadosAtuais = { colunas: data.columns, linhas: data.rows };
      ordenacao = { col: -1, asc: true };
      $("relatorios-busca").value = "";
      renderizarComFiltroEOrdenacao();
    } catch (e) {
      feedback("Erro: " + e.message);
    } finally {
      M.hideLoading();
    }
  }
  async function abrirRelatorio(rel) {
    $("relatorios-hub").style.display = "none";
    $("relatorios-visualizacao").style.display = "block";
    $("relatorios-tituloRelatorio").textContent = rel.label;
    relatorioAtual = rel;
    dadosAtuais = { colunas: [], linhas: [] };
    ordenacao = { col: -1, asc: true };
    $("relatorios-busca").value = "";
    buscaSoCodigo = false;
    $("relatorios-busca").placeholder = "Buscar em qualquer coluna...";
    var toggleSoCodigo = $("relatorios-toggleSoCodigo");
    toggleSoCodigo.classList.remove("ativo");
    toggleSoCodigo.style.display = rel.filtroSoCodigo ? "" : "none";
    $("relatorios-buscaWrap").style.display = rel.ocultarBuscaGeral ? "none" : "";
    $("relatorios-btnLimpar").style.display = rel.ocultarBuscaGeral ? "none" : "";
    renderTabela([], []);
    feedback("");
    $("relatorios-aviso").style.display = rel.aviso ? "flex" : "none";
    $("relatorios-aviso").textContent = rel.aviso || "";
    await montarParametros(rel);
    if (rel.buscarAoAbrir === false) {
      feedback("Informe os filtros desejados e clique em Buscar.");
    } else {
      buscar(rel);
    }
  }
  function voltar() {
    $("relatorios-visualizacao").style.display = "none";
    $("relatorios-hub").style.display = "block";
  }
  var graficoMensal = null;
  var graficosBarra = {};
  function corGrafico() {
    return getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#3b82f6";
  }
  function faturamentoFeedback(texto) {
    $("faturamento-feedback").textContent = texto || "";
  }
  async function carregarFaturamentoMensal() {
    var res = await fetch(API_BASE + "/api/fiscal/faturamento-mensal?empresa_id=1");
    var data = await res.json();
    var porMes = {};
    (data.rows || []).forEach(function (r) {
      porMes[r[0]] = r[1];
    });
    var labels = [];
    var valores = [];
    var hoje = new Date();
    for (var i = 11; i >= 0; i--) {
      var d = new Date(hoje.getFullYear(), hoje.getMonth() - i, 1);
      var chave = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      labels.push(chave);
      valores.push(porMes[chave] || 0);
    }
    return { labels: labels, valores: valores };
  }
  async function carregarFaturamentoAgrupado(endpoint, ordem, dtIni, dtFim) {
    var qs = new URLSearchParams({ empresa_id: "1", order_by: ordem, limit: "15" });
    if (dtIni) qs.set("dt_ini", dtIni);
    if (dtFim) qs.set("dt_fim", dtFim);
    var res = await fetch(API_BASE + endpoint + "?" + qs.toString());
    var data = await res.json();
    return data.rows || [];
  }
  function renderizarGraficoMensal(dados) {
    if (graficoMensal) graficoMensal.destroy();
    graficoMensal = new Chart($("faturamento-chartMensal").getContext("2d"), {
      type: "bar",
      data: { labels: dados.labels, datasets: [{ label: "Faturamento", data: dados.valores, backgroundColor: corGrafico() }] },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false }, title: { display: true, text: "Faturamento - últimos 12 meses" } },
        scales: { y: { beginAtZero: true } },
      },
    });
  }
  function renderizarGraficoBarra(canvasId, rows, valorIdx, titulo) {
    if (graficosBarra[canvasId]) graficosBarra[canvasId].destroy();
    graficosBarra[canvasId] = new Chart($(canvasId).getContext("2d"), {
      type: "bar",
      data: {
        labels: rows.map(function (r) {
          return r[0];
        }),
        datasets: [
          {
            label: titulo,
            data: rows.map(function (r) {
              return r[valorIdx];
            }),
            backgroundColor: corGrafico(),
          },
        ],
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false }, title: { display: true, text: titulo } },
        scales: { x: { beginAtZero: true } },
      },
    });
  }
  async function atualizarFaturamento() {
    faturamentoFeedback("Carregando...");
    try {
      var dtIni = $("faturamento-dtIni").value;
      var dtFim = $("faturamento-dtFim").value;
      var mensal = await carregarFaturamentoMensal();
      renderizarGraficoMensal(mensal);
      var porValor = await carregarFaturamentoAgrupado("/api/fiscal/faturamento-por-produto", "valor", dtIni, dtFim);
      renderizarGraficoBarra("faturamento-chartValor", porValor, 2, "Top produtos por valor faturado");
      var porQtde = await carregarFaturamentoAgrupado("/api/fiscal/faturamento-por-produto", "qtde", dtIni, dtFim);
      renderizarGraficoBarra("faturamento-chartQtde", porQtde, 3, "Top produtos por quantidade faturada");
      var mascaraPorValor = await carregarFaturamentoAgrupado("/api/fiscal/faturamento-por-mascara", "valor", dtIni, dtFim);
      renderizarGraficoBarra("faturamento-chartMascaraValor", mascaraPorValor, 1, "Top item + máscara por valor faturado");
      var mascaraPorQtde = await carregarFaturamentoAgrupado("/api/fiscal/faturamento-por-mascara", "qtde", dtIni, dtFim);
      renderizarGraficoBarra("faturamento-chartMascaraQtde", mascaraPorQtde, 2, "Top item + máscara por quantidade faturada");
      faturamentoFeedback("");
    } catch (e) {
      faturamentoFeedback("Erro: " + e.message);
    }
  }
  function abrirFaturamento() {
    $("relatorios-hub").style.display = "none";
    $("relatorios-faturamento").style.display = "block";
    $("faturamento-dtIni").value = primeiroDiaMesesAtrasISO(11);
    $("faturamento-dtFim").value = hojeISO();
    atualizarFaturamento();
  }
  function voltarFaturamento() {
    $("relatorios-faturamento").style.display = "none";
    $("relatorios-hub").style.display = "block";
  }
  function montar() {
    M = window.Mazi;
    montarHub();
    $("relatorios-btnVoltar").addEventListener("click", voltar);
    $("relatorios-busca").addEventListener("input", aplicarFiltroBusca);
    $("relatorios-btnLimpar").addEventListener("click", function () {
      $("relatorios-busca").value = "";
      aplicarFiltroBusca();
    });
    $("relatorios-toggleSoCodigo").addEventListener("click", function () {
      buscaSoCodigo = !buscaSoCodigo;
      this.classList.toggle("ativo", buscaSoCodigo);
      $("relatorios-busca").placeholder = buscaSoCodigo ? "Buscar só no código..." : "Buscar em qualquer coluna...";
      aplicarFiltroBusca();
    });
    $("faturamento-btnVoltar").addEventListener("click", voltarFaturamento);
    $("faturamento-btnAtualizar").addEventListener("click", atualizarFaturamento);
  }
  function ativar() {}
  function desativar() {}
  return { montar: montar, ativar: ativar, desativar: desativar };
})();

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
  var TIPOS_DRILL_PLANEJAMENTO = ["PV", "PDV_LIB", "PDV_BLQ", "DEM", "ORD", "ORD_ENT", "PDC", "NFS_MED3M", "NFS_MES"];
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
      id: "ppcpAnalisePlanejamentoDrill",
      grupo: "PPCP",
      label: "Detalhe da Análise de Planejamento (Drill)",
      endpoint: "/api/ppcp/analise-planejamento-drill",
      params: [
        { nome: "itempr_id", label: "ITEMPR_ID", tipo: "text", obrigatorio: true },
        {
          nome: "tipo",
          label: "Tipo",
          tipo: "select",
          obrigatorio: true,
          padrao: TIPOS_DRILL_PLANEJAMENTO[0],
          opcoes: TIPOS_DRILL_PLANEJAMENTO.map(function (t) {
            return { value: t, label: t };
          }),
        },
        { nome: "tmasc_item_id", label: "Máscara (opcional)", tipo: "text" },
      ],
    },
    {
      id: "ppcpOrdensDemandasDiferentesEstrutura",
      grupo: "PPCP",
      label: "Ordens com Demandas Diferentes da Estrutura ⚠",
      endpoint: "/api/ppcp/ordens-demandas-diferentes-estrutura",
      aviso: "Bloqueado no banco atual: FOCCO3I.FOCCO3I_UTIL (pacote do próprio ERP, fora do nosso alcance) está INVALID e a consulta tende a falhar com ORA-04063/ORA-06508.",
      params: [
        { nome: "dt_ini", label: "De", tipo: "date", padrao: primeiroDiaMesISO(), obrigatorio: true },
        { nome: "dt_fim", label: "Até", tipo: "date", padrao: hojeISO(), obrigatorio: true },
      ],
    },
    {
      id: "fiscalNotasEntrada",
      grupo: "Fiscal",
      label: "Notas Fiscais de Entrada",
      endpoint: "/api/fiscal/notas-entrada",
      params: [
        { nome: "dt_ini", label: "De", tipo: "date", padrao: primeiroDiaMesISO(), obrigatorio: true },
        { nome: "dt_fim", label: "Até", tipo: "date", padrao: hojeISO(), obrigatorio: true },
      ],
    },
    {
      id: "contabilRelatorioNf",
      grupo: "Contábil",
      label: "Notas Fiscais (Entrada/Saída)",
      endpoint: "/api/contabil/relatorio-nf",
      params: [
        {
          nome: "tipo",
          label: "Tipo",
          tipo: "select",
          obrigatorio: true,
          padrao: "entrada",
          opcoes: [
            { value: "entrada", label: "Entrada" },
            { value: "saida", label: "Saída" },
          ],
        },
        { nome: "dt_ini", label: "De", tipo: "date", padrao: primeiroDiaMesISO(), obrigatorio: true },
        { nome: "dt_fim", label: "Até", tipo: "date", padrao: hojeISO(), obrigatorio: true },
      ],
    },
    {
      id: "financeiroNfEntradaSemEstoque",
      grupo: "Financeiro",
      label: "NF de Entrada sem Estoque",
      endpoint: "/api/financeiro/nf-entrada-sem-estoque",
      params: [
        { nome: "dt_ini", label: "De", tipo: "date", padrao: primeiroDiaMesISO(), obrigatorio: true },
        { nome: "dt_fim", label: "Até", tipo: "date", padrao: hojeISO(), obrigatorio: true },
      ],
    },
    {
      id: "suprimentosContratos",
      grupo: "Suprimentos",
      label: "Contratos",
      endpoint: "/api/suprimentos/contratos",
      params: [{ nome: "exibir_encerrados", label: "Exibir encerrados", tipo: "checkbox", padrao: false }],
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
    Contábil: "fa-calculator",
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
        btn.innerHTML = '<i class="fa-solid fa-table"></i> ' + rel.label;
        btn.addEventListener("click", function () {
          abrirRelatorio(rel);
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
    btnBuscar.className = "btn-secundario";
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
    renderTabela([], []);
    feedback("");
    $("relatorios-aviso").style.display = rel.aviso ? "flex" : "none";
    $("relatorios-aviso").textContent = rel.aviso || "";
    await montarParametros(rel);
    buscar(rel);
  }
  function voltar() {
    $("relatorios-visualizacao").style.display = "none";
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
  }
  function ativar() {}
  function desativar() {}
  return { montar: montar, ativar: ativar, desativar: desativar };
})();

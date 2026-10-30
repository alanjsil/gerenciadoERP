window.Janelas = window.Janelas || {};

window.Janelas.config = (function () {
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var EMPRESA_ID = window.Mazi.empresaId();
  var M = null;
  var TEMA_KEY = "mazi_tema";
  function $(id) {
    return document.getElementById(id);
  }
  function feedback(id, texto) {
    var el = $(id);
    el.textContent = texto;
    clearTimeout(el._t);
    el._t = setTimeout(function () {
      el.textContent = "";
    }, 3000);
  }
  function exportarComFeedback(nomeTipo, fn) {
    return async function (ev) {
      var botao = ev && ev.currentTarget;
      if (botao && botao.disabled) return;
      if (botao) botao.disabled = !0;
      try {
        var gerou = await fn();
        feedback("config-feedbackExportar", gerou ? "Exportado: " + nomeTipo + "." : "Nenhum dado de " + nomeTipo + " carregado para exportar.");
      } catch (e) {
        console.error(e);
        feedback("config-feedbackExportar", e && e.amigavel ? e.message : "Erro ao exportar " + nomeTipo + ".");
      } finally {
        if (botao) botao.disabled = !1;
      }
    };
  }
  function lerPeriodo() {
    var ini = $("config-exportDtIni").value || "";
    var fim = $("config-exportDtFim").value || "";
    if (ini && fim && ini > fim) {
      var erro = new Error("Período inválido: a data inicial é maior que a final.");
      erro.amigavel = !0;
      throw erro;
    }
    return { ini: ini, fim: fim, ativo: !!(ini || fim) };
  }
  function qsComPeriodo(periodo) {
    var qs = new URLSearchParams({ empresa_id: String(EMPRESA_ID) });
    if (periodo.ini) qs.set("dt_ini", periodo.ini);
    if (periodo.fim) qs.set("dt_fim", periodo.fim);
    return qs.toString();
  }
  function dentroDoPeriodo(dataBr, periodo) {
    if (!periodo.ativo) return !0;
    var m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(dataBr || "");
    if (!m) return !1;
    var iso = m[3] + "-" + m[2] + "-" + m[1];
    if (periodo.ini && iso < periodo.ini) return !1;
    if (periodo.fim && iso > periodo.fim) return !1;
    return !0;
  }
  async function exportarEstoque() {
    var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/estoque/saldo?empresa_id=" + EMPRESA_ID);
    var data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Erro ao consultar o banco.");
    var idx = {};
    (data.columns || []).forEach(function (c, i) {
      idx[c] = i;
    });
    var registros = (data.rows || []).map(function (row) {
      var custo = Number(row[idx.CUSTO_MED] || 0);
      var sld = Number(row[idx.SLD_ATUAL] || 0);
      return {
        cod: row[idx.COD_ITEM],
        desc: row[idx.DESC_TECNICA],
        unid: row[idx.COD_UNID_MED],
        custo: custo,
        sld: sld,
        almox: row[idx.COD_ALMOX],
        almoxD: row[idx.DES_ALMOX],
        mascaraId: row[idx.TMASC_ITEM_ID] || "",
        mascaraDesc: row[idx.MASCARA],
      };
    });
    if (!registros.length) return !1;
    var colunas = [
      { titulo: "Código", tipo: "cru" },
      { titulo: "Descrição", tipo: "texto" },
      { titulo: "Unidade", tipo: "cru" },
      { titulo: "Custo Médio", tipo: "numero" },
      { titulo: "Saldo", tipo: "numero" },
      { titulo: "Cód. Almox.", tipo: "cru" },
      { titulo: "Almoxarifado", tipo: "texto" },
      { titulo: "Cód. Máscara", tipo: "cru" },
      { titulo: "Máscara", tipo: "texto" },
    ];
    var linhas = registros.map(function (r) {
      return [r.cod, r.desc, r.unid, r.custo, r.sld, r.almox, r.almoxD, r.mascaraId, r.mascaraDesc];
    });
    M.exportarCSV("estoque", colunas, linhas);
    return !0;
  }
  async function exportarOrdens() {
    var periodo = lerPeriodo();
    var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/ordens-producao/listar?empresa_id=" + EMPRESA_ID);
    var data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Erro ao consultar o banco.");
    var registros = (data.ordens || []).filter(function (r) {
      return dentroDoPeriodo(r.dtInicial, periodo);
    });
    if (!registros.length) return !1;
    var colunas = [
      { titulo: "N. Ordem", tipo: "cru" },
      { titulo: "Codigo", tipo: "cru" },
      { titulo: "Descricao", tipo: "texto" },
      { titulo: "Tipo", tipo: "texto" },
      { titulo: "Unidade", tipo: "cru" },
      { titulo: "Quantidade", tipo: "numero" },
      { titulo: "Entregue", tipo: "numero" },
      { titulo: "Pendente", tipo: "numero" },
      { titulo: "Data Inicio", tipo: "cru" },
      { titulo: "Data Fim", tipo: "cru" },
    ];
    var linhas = registros.map(function (r) {
      return [r.numOrdem, r.codItem, r.descricao, r.tipoOrdem, r.unidMed, r.qtde, r.qtdeEntregue, r.qtdePendente, r.dtInicial, r.dtFinal];
    });
    M.exportarCSV("ordens", colunas, linhas);
    return !0;
  }
  async function exportarEstrutura() {
    var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/estrutura/listar?empresa_id=" + EMPRESA_ID);
    var data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Erro ao consultar o banco.");
    var produtos = data.produtos || [];
    if (!produtos.length) return !1;
    var colunas = [
      { titulo: "Produto Pai", tipo: "cru" },
      { titulo: "Descrição Produto", tipo: "texto" },
      { titulo: "Máscara Produto", tipo: "cru" },
      { titulo: "Código Componente", tipo: "cru" },
      { titulo: "Descrição Componente", tipo: "texto" },
      { titulo: "Nível", tipo: "cru" },
      { titulo: "Quantidade", tipo: "numero" },
      { titulo: "Unidade", tipo: "cru" },
      { titulo: "Tipo", tipo: "texto" },
      { titulo: "Fantasma", tipo: "texto" },
      { titulo: "Sequência", tipo: "cru" },
    ];
    var linhas = [];
    produtos.forEach(function (p) {
      (p.componentes || []).forEach(function (c) {
        linhas.push([
          p.codigo,
          p.descricao,
          p.mascaraItemIdP,
          c.codigo,
          c.descricao,
          c.nivel,
          c.quantidade,
          c.unidade,
          c.tipoItem === "F" ? "Fabricado" : c.tipoItem === "C" ? "Comprado" : c.tipoItem,
          c.fantasma ? "Sim" : "",
          c.seqOrd,
        ]);
      });
    });
    if (!linhas.length) return !1;
    M.exportarCSV("estrutura", colunas, linhas);
    return !0;
  }
  async function exportarPdvenda() {
    var periodo = lerPeriodo();
    var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/pedidos-venda/listar?empresa_id=" + EMPRESA_ID);
    var data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Erro ao consultar o banco.");
    var pedidos = (data.pedidos || []).filter(function (p) {
      return dentroDoPeriodo(p.dtEmissao, periodo);
    });
    if (!pedidos.length) return !1;
    var colunas = [
      { titulo: "N. Pedido", tipo: "cru" },
      { titulo: "Emissão", tipo: "cru" },
      { titulo: "Cliente", tipo: "texto" },
      { titulo: "Situação", tipo: "texto" },
      { titulo: "UF/Cidade", tipo: "texto" },
      { titulo: "Item", tipo: "cru" },
      { titulo: "Código", tipo: "cru" },
      { titulo: "Descrição", tipo: "texto" },
      { titulo: "Unidade", tipo: "cru" },
      { titulo: "Qtde", tipo: "numero" },
      { titulo: "Preço Unit.", tipo: "numero" },
      { titulo: "Vlr. Bruto", tipo: "numero" },
      { titulo: "Vlr. IPI", tipo: "numero" },
      { titulo: "Vlr. Líq. c/IPI", tipo: "numero" },
      { titulo: "Data Entrega", tipo: "cru" },
    ];
    var linhas = [];
    pedidos.forEach(function (p) {
      var situacao = p.sitPdv === "LIB" ? "Liberado" : p.sitPdv === "BLQ" ? "Bloqueado" : p.sitPdv;
      (p.itens || []).forEach(function (it) {
        linhas.push([
          p.numPedido,
          p.dtEmissao,
          p.cliente,
          situacao,
          p.endUfCid,
          it.numItem,
          it.codigo,
          it.descricao,
          it.unidade,
          it.qtde,
          it.precoUnit,
          it.vlrBrt,
          it.vlrIpi,
          it.vlrLiqIpi,
          it.dtEntrega,
        ]);
      });
    });
    if (!linhas.length) return !1;
    M.exportarCSV("pedidosVenda", colunas, linhas);
    return !0;
  }
  async function exportarPdcompra() {
    var periodo = lerPeriodo();
    var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/pedidos-compra/listar?empresa_id=" + EMPRESA_ID);
    var data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Erro ao consultar o banco.");
    var pedidos = (data.pedidos || []).filter(function (p) {
      return dentroDoPeriodo(p.dtEmissao, periodo);
    });
    if (!pedidos.length) return !1;
    var colunas = [
      { titulo: "N. Pedido", tipo: "cru" },
      { titulo: "Emissão", tipo: "cru" },
      { titulo: "Fornecedor", tipo: "texto" },
      { titulo: "Situação", tipo: "texto" },
      { titulo: "UF", tipo: "cru" },
      { titulo: "Cidade", tipo: "texto" },
      { titulo: "Item", tipo: "cru" },
      { titulo: "Código", tipo: "cru" },
      { titulo: "Descrição", tipo: "texto" },
      { titulo: "Unidade", tipo: "cru" },
      { titulo: "Qtde", tipo: "numero" },
      { titulo: "Qtde Atendida", tipo: "numero" },
      { titulo: "Preço Unit.", tipo: "numero" },
      { titulo: "Vlr. Bruto", tipo: "numero" },
      { titulo: "Vlr. Líq. c/IPI", tipo: "numero" },
      { titulo: "Data Entrega", tipo: "cru" },
    ];
    var linhas = [];
    pedidos.forEach(function (p) {
      var situacao = p.sitPdv === "A" ? "Atendido" : p.sitPdv === "P" ? "Pendente" : p.sitPdv;
      (p.itens || []).forEach(function (it) {
        linhas.push([
          p.numPedido,
          p.dtEmissao,
          p.cliente,
          situacao,
          p.ufForn,
          p.cidadeForn,
          it.numItem,
          it.codigo,
          it.descricao,
          it.unidade,
          it.qtde,
          it.qtdAtendida,
          it.precoUnit,
          it.vlrBrt,
          it.vlrLiqIpi,
          it.dtEntrega,
        ]);
      });
    });
    if (!linhas.length) return !1;
    M.exportarCSV("pedidosCompra", colunas, linhas);
    return !0;
  }
  async function exportarFaturamento() {
    var periodo = lerPeriodo();
    M.showLoading("Consultando faturamento...");
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/fiscal/faturamento-detalhado?" + qsComPeriodo(periodo));
      var data = await res.json();
      var linhas = data.rows || [];
      if (!linhas.length) return !1;
      var colunas = [
        { titulo: "N. NF", tipo: "cru" },
        { titulo: "Data", tipo: "cru" },
        { titulo: "Cód. Cliente", tipo: "cru" },
        { titulo: "Cliente", tipo: "texto" },
        { titulo: "Código", tipo: "cru" },
        { titulo: "Descrição", tipo: "texto" },
        { titulo: "Máscara", tipo: "texto" },
        { titulo: "Qtde", tipo: "numero" },
        { titulo: "Preço Unit.", tipo: "numero" },
        { titulo: "Vlr. Bruto", tipo: "numero" },
        { titulo: "Vlr. Desconto", tipo: "numero" },
        { titulo: "Vlr. Líquido", tipo: "numero" },
        { titulo: "Vlr. ICMS", tipo: "numero" },
        { titulo: "Vlr. IPI", tipo: "numero" },
        { titulo: "Vlr. PIS", tipo: "numero" },
        { titulo: "Vlr. COFINS", tipo: "numero" },
        { titulo: "Vlr. Contábil", tipo: "numero" },
        { titulo: "Faturamento (oficial)", tipo: "numero" },
      ];
      M.exportarCSV("faturamento", colunas, linhas);
      return !0;
    } finally {
      M.hideLoading();
    }
  }
  async function exportarNfEntrada() {
    var periodo = lerPeriodo();
    M.showLoading("Consultando notas de entrada...");
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/fiscal/notas-entrada?" + qsComPeriodo(periodo));
      var data = await res.json();
      var linhas = data.rows || [];
      if (!linhas.length) return !1;
      var colunas = [
        { titulo: "Código", tipo: "cru" },
        { titulo: "Descrição", tipo: "texto" },
        { titulo: "Data Entrada", tipo: "cru" },
        { titulo: "N. NF", tipo: "cru" },
        { titulo: "Fornecedor", tipo: "texto" },
        { titulo: "Qtde", tipo: "numero" },
        { titulo: "Emissão", tipo: "cru" },
        { titulo: "Valor Total", tipo: "numero" },
      ];
      M.exportarCSV("nfEntrada", colunas, linhas);
      return !0;
    } finally {
      M.hideLoading();
    }
  }
  async function exportarNfSaida() {
    var periodo = lerPeriodo();
    M.showLoading("Consultando notas de saída...");
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/fiscal/notas-saida?" + qsComPeriodo(periodo));
      var data = await res.json();
      var linhas = data.rows || [];
      if (!linhas.length) return !1;
      var colunas = [
        { titulo: "Código", tipo: "cru" },
        { titulo: "Descrição", tipo: "texto" },
        { titulo: "Máscara", tipo: "texto" },
        { titulo: "Emissão", tipo: "cru" },
        { titulo: "N. NF", tipo: "cru" },
        { titulo: "Cliente", tipo: "texto" },
        { titulo: "Qtde", tipo: "numero" },
        { titulo: "Vlr. Contábil", tipo: "numero" },
      ];
      M.exportarCSV("nfSaida", colunas, linhas);
      return !0;
    } finally {
      M.hideLoading();
    }
  }
  async function exportarMps() {
    M.showLoading("Consultando MPS...");
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/ppcp/mps?empresa_id=" + EMPRESA_ID);
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Erro ao consultar o banco.");
      var idx = {};
      (data.columns || []).forEach(function (c, i) {
        idx[c] = i;
      });
      if (!(data.rows || []).length) return !1;
      var mapaColunas = [
        ["COD_ITEM", "Código", "cru"],
        ["ITEM_DESC_TECNICA", "Descrição", "texto"],
        ["ESTOQUE", "Estoque", "numero"],
        ["ORDENS", "Ordens", "numero"],
        ["PEDIDOS_VENDA", "Demandas", "numero"],
        ["PREVISAO", "Previsão", "numero"],
        ["MED_VENDA", "Cons. Médio", "numero"],
        ["TR", "TR", "numero"],
        ["L_MIN", "L Min", "numero"],
        ["L_ECON", "Lt. múltiplo", "numero"],
        ["DIAS_POLITICA", "Dias de segurança", "numero"],
        ["ESTOQUE_POLITICA", "Estq. Segurança", "numero"],
        ["ESTOQUE_SEG_EFETIVO", "Estq. Seg. Efetivo", "numero"],
        ["PROJ_QTDE", "Projeção Estoque", "numero"],
        ["COBERTURA_MES", "Cobertura Mês", "numero"],
        ["NEC_PRODUCAO", "Nec. Produção", "numero"],
        ["NEC_PROD_POLITICA", "Nec. Prod. Política", "numero"],
        ["LP_SUGERIDO", "Data Sugerida", "cru"],
        ["NFS_MED3M", "Méd. NFS 3M", "numero"],
      ].filter(function (m) {
        return idx[m[0]] !== undefined;
      });
      var colunas = mapaColunas.map(function (m) {
        return { titulo: m[1], tipo: m[2] };
      });
      var linhas = (data.rows || []).map(function (row) {
        return mapaColunas.map(function (m) {
          return row[idx[m[0]]];
        });
      });
      M.exportarCSV("mps", colunas, linhas);
      return !0;
    } finally {
      M.hideLoading();
    }
  }
  function aplicarTema(tema) {
    document.documentElement.setAttribute("data-theme", tema);
    localStorage.setItem(TEMA_KEY, tema);
    var toggle = $("config-temaToggle");
    var rotulo = $("config-temaRotulo");
    var icone = document.querySelector("#config-temaToggle ~ .bolinha i");
    if (toggle) toggle.checked = tema === "light";
    if (icone) icone.className = tema === "light" ? "fa-solid fa-sun" : "fa-solid fa-moon";
    if (rotulo) {
      rotulo.innerHTML = (tema === "light" ? "Claro" : "Escuro") + "<small>Ativa o tema claro para uma leitura mais clara em ambientes bem iluminados.</small>";
    }
    if (window.Janelas.cargamaquina && window.Janelas.cargamaquina.recolorirGrafico) window.Janelas.cargamaquina.recolorirGrafico();
  }
  function montarTema() {
    var salvo = localStorage.getItem(TEMA_KEY) || "dark";
    aplicarTema(salvo);
    $("config-temaToggle").addEventListener("change", function (e) {
      aplicarTema(e.target.checked ? "light" : "dark");
    });
  }
  async function montarSeletorEmpresa() {
    var select = $("config-empresaSelect");
    var empresas = M.listarEmpresas();
    try {
      var res = await M.fetchComTimeout(API_BASE + "/api/empresas");
      if (res.ok) empresas = await res.json();
    } catch (e) {}
    empresas.forEach(function (empresa) {
      var opt = document.createElement("option");
      opt.value = empresa.id;
      opt.textContent = empresa.nome;
      select.appendChild(opt);
    });
    select.value = String(EMPRESA_ID);
    select.addEventListener("change", function () {
      var novoId = Number(select.value);
      var nome = select.options[select.selectedIndex].textContent;
      if (!confirm('Trocar para "' + nome + '"? A página será recarregada e os dados carregados localmente serão limpos.')) {
        select.value = String(EMPRESA_ID);
        return;
      }
      feedback("config-feedbackEmpresa", "Trocando empresa...");
      M.setEmpresaId(novoId);
    });
  }
  function montar() {
    M = window.Mazi;
    montarSeletorEmpresa();
    montarTema();
    document.querySelectorAll("#config-tabs .modal-tab").forEach(function (tab) {
      tab.addEventListener("click", function () {
        document.querySelectorAll("#config-tabs .modal-tab").forEach(function (t) {
          t.classList.remove("ativo");
        });
        tab.classList.add("ativo");
        document.querySelectorAll("#janela-config .modal-painel").forEach(function (p) {
          p.classList.remove("ativo");
        });
        $(tab.dataset.painel).classList.add("ativo");
        if (tab.dataset.painel === "config-painelCargaMaquina" && window.Janelas.cargamaquina) {
          window.Janelas.cargamaquina.prepararConfigTurnos();
          window.Janelas.cargamaquina.prepararConfigRecursosCentros();
          window.Janelas.cargamaquina.prepararConfigFeriados();
        }
        if (tab.dataset.painel === "config-painelMaquinas" && window.RelatorioMaquinas) {
          window.RelatorioMaquinas.montarConfig();
        }
      });
    });
    $("config-btnExportarOrdens").addEventListener("click", exportarComFeedback("Ordens", exportarOrdens));
    $("config-btnExportarEstoque").addEventListener("click", exportarComFeedback("Estoque", exportarEstoque));
    $("config-btnExportarEstrutura").addEventListener("click", exportarComFeedback("Estrutura", exportarEstrutura));
    $("config-btnExportarPdvenda").addEventListener("click", exportarComFeedback("Pedidos de Venda", exportarPdvenda));
    $("config-btnExportarPdcompra").addEventListener("click", exportarComFeedback("Pedidos de Compra", exportarPdcompra));
    $("config-btnExportarFaturamento").addEventListener("click", exportarComFeedback("Faturamento", exportarFaturamento));
    $("config-btnExportarNfEntrada").addEventListener("click", exportarComFeedback("NF de Entrada", exportarNfEntrada));
    $("config-btnExportarNfSaida").addEventListener("click", exportarComFeedback("NF de Saída", exportarNfSaida));
    $("config-btnExportarMps").addEventListener("click", exportarComFeedback("MPS", exportarMps));
    $("config-btnLimparPeriodo").addEventListener("click", function () {
      $("config-exportDtIni").value = "";
      $("config-exportDtFim").value = "";
    });
  }
  function ativar() {}
  function desativar() {}
  return { montar: montar, ativar: ativar, desativar: desativar };
})();

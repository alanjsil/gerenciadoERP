window.Janelas = window.Janelas || {};
window.Janelas.config = (function () {
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var M = null;
  var CHAVE_MRP = "mrp";
  var PADRAO_MRP = {
    depositos: null,
    considerarBloqueados: true,
    considerarPrevisaoVenda: true,
  };
  var depositosDisponiveis = [];
  function $(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    return M.esc(s);
  }
  function feedback(id, texto) {
    var el = $(id);
    el.textContent = texto;
    clearTimeout(el._t);
    el._t = setTimeout(function () {
      el.textContent = "";
    }, 3000);
  }
  async function limparTudo() {
    if (!confirm("Isso vai apagar TODOS os dados carregados (estoque, estrutura, ordens, pedidos de venda/compra e historico) deste navegador. Essa acao nao pode ser desfeita.\n\nDeseja continuar?"))
      return;
    M.showLoading("Limpando dados...");
    await M.limparTudo();
    location.reload();
  }
  function exportarComFeedback(nomeTipo, fn) {
    return async function () {
      try {
        var gerou = await fn();
        feedback("config-feedbackExportar", gerou ? "Exportado: " + nomeTipo + "." : "Nenhum dado de " + nomeTipo + " carregado para exportar.");
      } catch (e) {
        console.error(e);
        feedback("config-feedbackExportar", "Erro ao exportar " + nomeTipo + ".");
      }
    };
  }
  async function exportarEstoque() {
    var registros = await M.dbGetAll("estoque");
    if (!registros.length) return false;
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
    return true;
  }
  async function exportarOrdens() {
    var registros = await M.dbGetAll("ordens");
    if (!registros.length) return false;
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
    return true;
  }
  async function exportarEstrutura() {
    var produtos = await M.dbGetAll("estrutura");
    if (!produtos.length) return false;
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
          c.tipoEstrutura === "Fant" ? "Sim" : "Não",
          c.seqOrd,
        ]);
      });
    });
    if (!linhas.length) return false;
    M.exportarCSV("estrutura", colunas, linhas);
    return true;
  }
  async function exportarPdvenda() {
    var pedidos = await M.dbGetAll("pedidosVenda");
    if (!pedidos.length) return false;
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
    if (!linhas.length) return false;
    M.exportarCSV("pedidosVenda", colunas, linhas);
    return true;
  }
  async function exportarPdcompra() {
    var pedidos = await M.dbGetAll("pedidosCompra");
    if (!pedidos.length) return false;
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
    if (!linhas.length) return false;
    M.exportarCSV("pedidosCompra", colunas, linhas);
    return true;
  }
  async function exportarFaturamento() {
    M.showLoading("Consultando faturamento...");
    try {
      var dtIni = $("config-faturamentoDtIni").value;
      var dtFim = $("config-faturamentoDtFim").value;
      var qs = new URLSearchParams({ empresa_id: "1" });
      if (dtIni) qs.set("dt_ini", dtIni);
      if (dtFim) qs.set("dt_fim", dtFim);
      var res = await fetch(API_BASE + "/api/fiscal/faturamento-detalhado?" + qs.toString());
      var data = await res.json();
      var linhas = data.rows || [];
      if (!linhas.length) return false;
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
      return true;
    } finally {
      M.hideLoading();
    }
  }
  async function exportarNfEntrada() {
    M.showLoading("Consultando notas de entrada...");
    try {
      var res = await fetch(API_BASE + "/api/fiscal/notas-entrada?empresa_id=1");
      var data = await res.json();
      var linhas = data.rows || [];
      if (!linhas.length) return false;
      var colunas = [
        { titulo: "Código", tipo: "cru" },
        { titulo: "Descrição", tipo: "texto" },
        { titulo: "Data Entrada", tipo: "cru" },
        { titulo: "N. NF", tipo: "cru" },
        { titulo: "Fornecedor", tipo: "texto" },
        { titulo: "Item NF", tipo: "cru" },
        { titulo: "Qtde", tipo: "numero" },
        { titulo: "Emissão", tipo: "cru" },
        { titulo: "Valor Total", tipo: "numero" },
      ];
      M.exportarCSV("nfEntrada", colunas, linhas);
      return true;
    } finally {
      M.hideLoading();
    }
  }
  async function exportarNfSaida() {
    M.showLoading("Consultando notas de saída...");
    try {
      var res = await fetch(API_BASE + "/api/fiscal/notas-saida?empresa_id=1");
      var data = await res.json();
      var linhas = data.rows || [];
      if (!linhas.length) return false;
      var colunas = [
        { titulo: "Código", tipo: "cru" },
        { titulo: "Descrição", tipo: "texto" },
        { titulo: "Emissão", tipo: "cru" },
        { titulo: "N. NF", tipo: "cru" },
        { titulo: "Vlr. Contábil", tipo: "numero" },
        { titulo: "Base ICMS", tipo: "numero" },
        { titulo: "Vlr. ICMS", tipo: "numero" },
        { titulo: "Base PIS", tipo: "numero" },
        { titulo: "Vlr. PIS", tipo: "numero" },
        { titulo: "Vlr. COFINS", tipo: "numero" },
      ];
      M.exportarCSV("nfSaida", colunas, linhas);
      return true;
    } finally {
      M.hideLoading();
    }
  }
  function montar() {
    M = window.Mazi;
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
      });
    });
    $("config-btnLimparTudo").addEventListener("click", limparTudo);
    $("config-btnExportarOrdens").addEventListener("click", exportarComFeedback("Ordens", exportarOrdens));
    $("config-btnExportarEstoque").addEventListener("click", exportarComFeedback("Estoque", exportarEstoque));
    $("config-btnExportarEstrutura").addEventListener("click", exportarComFeedback("Estrutura", exportarEstrutura));
    $("config-btnExportarPdvenda").addEventListener("click", exportarComFeedback("Pedidos de Venda", exportarPdvenda));
    $("config-btnExportarPdcompra").addEventListener("click", exportarComFeedback("Pedidos de Compra", exportarPdcompra));
    $("config-btnExportarFaturamento").addEventListener("click", exportarComFeedback("Faturamento", exportarFaturamento));
    $("config-btnExportarNfEntrada").addEventListener("click", exportarComFeedback("NF de Entrada", exportarNfEntrada));
    $("config-btnExportarNfSaida").addEventListener("click", exportarComFeedback("NF de Saída", exportarNfSaida));
  }
  function ativar() {}
  function desativar() {}
  return { montar: montar, ativar: ativar, desativar: desativar };
})();

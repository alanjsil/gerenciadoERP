window.Janelas = window.Janelas || {};

window.Janelas.relatorios = (function () {
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var dadosAtuais = { colunas: [], linhas: [] };
  var buscaToken = 0;
  var itemOrigemToken = 0;
  var modalDemandasToken = 0;
  var ordenacao = { col: -1, asc: !0 };
  var arvoreRecolhidos = {};
  var arvoreSoAncestral = {};
  var relatorioAtual = null;
  var buscaSoCodigo = !1;
  var filtrosClienteValores = {};
  var filtrosInline = [];
  var mascaraEstado = { obrigatoria: !1, itemVerificado: null, token: 0 };
  var itensAcumulados = [];
  var graficoMensal = null;
  var graficosBarra = {};
  var faturamentoToken = 0;
  var senhaFaturamentoMensal = null;
  var EMPRESA_ID = window.Mazi.empresaId();
  var GRUPOS_ICONE = {
    PPCP: "fa-industry",
    Fiscal: "fa-file-invoice-dollar",
    "Almox/Produção": "fa-boxes-stacked",
    Financeiro: "fa-sack-dollar",
    Suprimentos: "fa-truck-field",
    "Perfil do Item": "fa-id-card",
  };

  function hojeISO() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function primeiroDiaMesesAtrasISO(quantidade) {
    var hoje = new Date();
    var d = new Date(hoje.getFullYear(), hoje.getMonth() - quantidade, 1);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-01";
  }

  async function carregarOpcoesAlmoxarifados(codItem) {
    var opcoes = [{ value: "", label: "Todos" }];
    if (!codItem) return opcoes;
    var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/estoque/almoxarifados?empresa_id=" + window.Mazi.empresaId() + "&cod_item=" + encodeURIComponent(codItem));
    var data = await res.json();
    ((res.ok && data.almoxarifados) || []).forEach(function (a) {
      opcoes.push({ value: String(a.id), label: a.cod + " - " + a.descricao });
    });
    return opcoes;
  }

  var RELATORIOS = [
    {
      id: "ppcpMps",
      grupo: "PPCP",
      label: "MPS - Plano Mestre de Produção",
      endpoint: "/api/ppcp/mps",
      semMoldura: !0,
      colunasDrillOrigem: ["ORDENS", "PEDIDOS_VENDA"],
      colunasLabels: {
        COD_ITEM: "Código",
        ITEM_DESC_TECNICA: "Descrição",
        MASCARA: "Variação",
        ESTOQUE: "Estoque",
        ORDENS: "Ordens",
        PEDIDOS_VENDA: "Demandas",
        PREVISAO: "Previsão",
        MED_VENDA: "Cons. Médio",
        TR: "TR",
        L_MIN: "L Min",
        L_ECON: "Lt. múltiplo",
        DIAS_POLITICA: "Dias de segurança",
        ESTOQUE_POLITICA: "Estq. Segurança",
        ESTOQUE_SEG_EFETIVO: "Estq. Seg. Efetivo",
        PROJ_QTDE: "Projeção Estoque",
        COBERTURA_MES: "Cobertura Mês",
        NEC_PRODUCAO: "Nec. Produção",
        NEC_PROD_POLITICA: "Nec. Prod. Política",
        LP_SUGERIDO: "Data Sugerida",
        NFS_MED3M: "Méd. NFS 3M",
      },
      colunasGrupos: {
        COD_ITEM: "Identificação",
        ITEM_DESC_TECNICA: "Identificação",
        ESTOQUE: "Posição de Estoque",
        ORDENS: "Posição de Estoque",
        PEDIDOS_VENDA: "Posição de Estoque",
        PREVISAO: "Posição de Estoque",
        MED_VENDA: "Posição de Estoque",
        TR: "Política",
        L_MIN: "Política",
        L_ECON: "Política",
        DIAS_POLITICA: "Política",
        ESTOQUE_POLITICA: "Política",
        ESTOQUE_SEG_EFETIVO: "Política",
        PROJ_QTDE: "Projeção de Estoque",
        COBERTURA_MES: "Projeção de Estoque",
        NEC_PRODUCAO: "Necessidade",
        NEC_PROD_POLITICA: "Necessidade",
        LP_SUGERIDO: "Plano de Produção",
        NFS_MED3M: "Média 3M",
      },
      nota: "O MPS exibe apenas itens com movimentação (estoque, ordens ou demandas) registrada na view MAZ_PLANEJAMENTO_PRODUCAO_VW. Itens sem nenhuma movimentação não aparecem aqui — use 'Dados de Planejamento' para ver o cadastro completo de todos os itens.",
      colunasOcultas: ["PROCEDENCIA", "MASCARA"],
      badgeInlineDescricao: ["MASCARA"],
      statusFn: statusMps,
      statusColunas: {
        critico: ["PROJ_QTDE", "COBERTURA_MES"],
        atencao: ["ORDENS", "NEC_PROD_POLITICA"],
        excedente: ["ORDENS", "COBERTURA_MES"],
        "sem-parametro": ["MED_VENDA", "COBERTURA_MES"],
      },
      filtrosCliente: [
        {
          nome: "status",
          tipo: "select",
          label: "Status",
          opcoes: [
            { value: "", label: "Todos os status" },
            { value: "critico", label: "🔴 Crítico" },
            { value: "atencao", label: "🟡 Atenção" },
            { value: "excedente", label: "🔵 Excedente" },
            { value: "sem-parametro", label: "⚪ Sem parâmetro" },
          ],
          aplicar: function (linha, colunas, valor) {
            return !valor || statusMps(linha, colunas) === valor;
          },
        },
        {
          nome: "procedencia",
          tipo: "select",
          label: "Procedência",
          opcoes: [
            { value: "", label: "Todas as procedências" },
            { value: "C", label: "Comprado" },
            { value: "F", label: "Fabricado" },
            { value: "T", label: "Terceirizado" },
          ],
          aplicar: function (linha, colunas, valor) {
            return !valor || linha[colunas.indexOf("PROCEDENCIA")] === valor;
          },
        },
      ],
      filtroSoCodigo: !0,
    },
    {
      id: "ppcpOrdensAnalisePlanejador",
      grupo: "PPCP",
      label: "Ordens em Aberto (Planejador)",
      endpoint: "/api/ppcp/ordens-analise-planejador",
      params: [
        {
          nome: "planejador",
          label: "Planejador",
          tipo: "select",
          padrao: "",
          carregarOpcoes: async function () {
            var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/ppcp/planejadores?empresa_id=" + EMPRESA_ID);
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
      },
      colunasOcultas: ["MASCARA"],
      badgeInlineDescricao: ["MASCARA"],
      filtroSoCodigo: !0,
      linhaClicavel: !0,
    },
    {
      id: "ppcpPosicaoEstrutura",
      grupo: "PPCP",
      label: "Posição de Planejamento por Estrutura",
      endpoint: "/api/ppcp/posicao-estrutura",
      params: [
        {
          nome: "cod_item",
          label: "Buscar item para explodir a estrutura.",
          tipo: "itemMascara",
          obrigatorio: !0,
        },
        {
          nome: "quantidade",
          label: "Quantidade desejada",
          tipo: "number",
          obrigatorio: !0,
          padrao: 1,
          inteiro: !0,
        },
      ],
      buscarAoAbrir: !1,
      ocultarBuscaGeral: !0,
      semMoldura: !0,
      imprimivelComoEstrutura: !0,
      relatorioFinanceiro: !0,
      colunaIndentacao: "NUM_LLC",
      arvoreEstrutura: !0,
      permiteMultiplosItens: !0,
      endpointMultiplosItens: "/api/ppcp/posicao-itens",
      colunasLabels: {
        NUM_LLC: "LLC",
        COD_ITEM: "Código",
        DESCRICAO: "Descrição",
        MASCARA: "Máscara",
        NECESSIDADE: "Necessidade",
        ESTOQUE: "Estoque",
        OF: "OF",
        OC: "OC",
        SALDO: "Saldo",
      },
      colunasOcultas: ["TIPO_ITEM", "NUM_NIVEL", "ID_LINHA", "ID_PAI"],
      statusFn: statusPosicaoEstrutura,
      statusColunas: { critico: ["SALDO"], atencao: ["ESTOQUE", "OF", "OC"] },
      filtrosCliente: [
        {
          nome: "classificar",
          tipo: "toggle",
          label: "Classificar",
          titulo: "Mostra a estrutura em árvore: ▸/▾ recolhe ou expande cada item; use 'Níveis' para abrir até um nível.",
          aplicar: function () {
            return !0;
          },
        },
        {
          nome: "nivelMax",
          tipo: "select",
          label: "Níveis",
          opcoes: [{ value: "", label: "Todos" }],
          opcoesDosDados: function (linhas, colunas) {
            var i = colunas.indexOf("NUM_NIVEL");
            if (i === -1) return [];
            var max = 0;
            (linhas || []).forEach(function (l) {
              if (Number(l[i]) > max) max = Number(l[i]);
            });
            var ops = [];
            for (var n = 0; n < max; n++) ops.push({ value: String(n), label: "Até nível " + n });
            return ops;
          },
          aplicar: function () {
            return !0;
          },
        },
        {
          nome: "faltas",
          tipo: "select",
          label: "Situação",
          opcoes: [
            { value: "", label: "Todos" },
            { value: "critico", label: "Com faltas" },
            { value: "atencao", label: "Em atenção (cobre só com OF/OC)" },
            {
              value: "critico,atencao",
              label: "Faltas + Atenção (precisa de ação)",
            },
          ],
          aplicar: function (linha, colunas, valor) {
            if (!valor) return !0;
            var status = statusPosicaoEstrutura(linha, colunas);
            return valor.split(",").indexOf(status) !== -1;
          },
        },
        {
          nome: "semOfOc",
          tipo: "select",
          label: "OF/OC",
          opcoes: [
            { value: "", label: "Todos" },
            { value: "semOf", label: "Sem OF" },
            { value: "semOc", label: "Sem OC" },
          ],
          aplicar: function (linha, colunas, valor) {
            if (!valor) return !0;
            var col = valor === "semOf" ? "OF" : "OC";
            var qtde = valorNumericoBruto(linha[colunas.indexOf(col)]);
            return qtde === null || qtde === 0;
          },
        },
        {
          nome: "tipoItem",
          tipo: "select",
          label: "Tipo",
          opcoes: [
            { value: "", label: "Todos" },
            { value: "F", label: "Fabricados" },
            { value: "C", label: "Comprados" },
          ],
          aplicar: function (linha, colunas, valor) {
            return !valor || linha[colunas.indexOf("TIPO_ITEM")] === valor;
          },
        },
      ],
    },
    {
      id: "ppcpDadosPlanejamento",
      grupo: "PPCP",
      label: "Dados de Planejamento",
      nota: "Mantido pois contém colunas exclusivas não presentes no MPS: Unidade de Medida, Tipo (Comprado/Fabricado/Terceirizado), Configurável, Situação, Grupo de Classificação, Lote Máximo e Agrupamento. Use este relatório para consultar o cadastro completo de todos os itens, incluindo aqueles sem movimentação no período.",
      endpoint: "/api/ppcp/dados-planejamento",
      colunasLabels: {
        COD_ITEM: "Código",
        DESC_TECNICA: "Descrição",
        COD_UNID_MED: "UM.",
        COD_GRP_ITE: "Cód. Grupo",
        DESCRICAO: "Desc. do Grupo",
      },
      filtroSoCodigo: !0,
    },
    {
      id: "ppcpCalendarioMaquinas",
      grupo: "Almox/Produção",
      label: "Calendário de Máquinas",
      dashboard: "calendarioMaquinas",
    },
    {
      id: "ppcpPosicaoMaquinas",
      grupo: "Almox/Produção",
      label: "Posição das Máquinas",
      dashboard: "posicaoMaquinas",
    },
    {
      id: "ppcpConsumo",
      grupo: "Almox/Produção", // provisório: grupo definitivo a decidir
      label: "Consumo de Componentes",
      dashboard: "consumo",
    },
    {
      id: "ppcpApontamento",
      grupo: "Almox/Produção", // provisório: junto do Consumo de Componentes
      label: "Apontamento de Ordens",
      dashboard: "apontamento",
    },
    {
      id: "fiscalNotasEntrada",
      grupo: "Fiscal",
      label: "Notas Fiscais de Entrada",
      endpoint: "/api/fiscal/notas-entrada",
      params: [
        {
          nome: "cod_item",
          label: "Buscar por código do item...",
          tipo: "busca",
        },
        {
          nome: "fornecedor",
          label: "Buscar por nome do fornecedor...",
          tipo: "busca",
        },
        { nome: "num_nf", label: "Buscar por número da NF...", tipo: "busca" },
        { nome: "dt_ini", label: "De", tipo: "date", padrao: "1900-01-01" },
        { nome: "dt_fim", label: "Até", tipo: "date" },
      ],
      buscarAoAbrir: !1,
      ocultarBuscaGeral: !0,
      // Colunas de apoio ao marcador de conversão: vêm da rota, mas não aparecem na tabela.
      colunasOcultas: ["QTDE_ESTQ", "FATOR_CONVERSAO", "UNID_NF", "UNID_ESTQ"],
      marcadorCelulaFn: function (linha, colunas, col) {
        if (col !== "QTDE") return null;
        var qtde = valorNumericoBruto(linha[colunas.indexOf("QTDE")]);
        var estq = valorNumericoBruto(linha[colunas.indexOf("QTDE_ESTQ")]);
        if (qtde === null || estq === null || Math.abs(estq - qtde) < 0.0005) return null;
        var fator = valorNumericoBruto(linha[colunas.indexOf("FATOR_CONVERSAO")]);
        var uNf = linha[colunas.indexOf("UNID_NF")] || "";
        var uEst = linha[colunas.indexOf("UNID_ESTQ")] || "";
        var fmt = function (n) {
          return n.toLocaleString("pt-BR", { maximumFractionDigits: 4 });
        };
        var linhasDica = ["Houve conversão de unidade na entrada.", "Na NF: " + fmt(qtde) + " " + uNf, "No estoque (o que o ERP mostra): " + fmt(estq) + " " + uEst];
        if (fator && uNf && uEst) {
          linhasDica.push("Fator: 1 " + uNf + " = " + fmt(fator) + " " + uEst + " (1 " + uEst + " ≈ " + fmt(1 / fator) + " " + uNf + ")");
        }
        return linhasDica.join("\n");
      },
      colunasLabels: {
        COD_ITEM: "Código",
        ITEM_DESC: "Descrição",
        NUM_NF: "Nº NF",
        FORNECEDOR: "Fornecedor",
      },
    },
    {
      id: "fiscalNotasSaida",
      grupo: "Fiscal",
      label: "Notas Fiscais de Saída",
      endpoint: "/api/fiscal/notas-saida",
      params: [
        {
          nome: "cod_item",
          label: "Buscar por código do item...",
          tipo: "busca",
        },
        {
          nome: "cliente",
          label: "Buscar por nome do cliente...",
          tipo: "busca",
        },
        { nome: "num_nf", label: "Buscar por número da NF...", tipo: "busca" },
        { nome: "dt_ini", label: "De", tipo: "date", padrao: "1900-01-01" },
        { nome: "dt_fim", label: "Até", tipo: "date" },
      ],
      buscarAoAbrir: !1,
      ocultarBuscaGeral: !0,
      colunasLabels: {
        COD_ITEM: "Código",
        ITEM_DESC: "Descrição",
        MASCARA: "Máscara",
        NUM_NF: "Nº NF",
        CLIENTE: "Cliente",
        QTDE: "Qtde",
      },
    },
    {
      id: "fiscalFaturamento",
      grupo: "Fiscal",
      label: "Faturamento",
      dashboard: !0,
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
          obrigatorio: !0,
          carregarOpcoes: async function () {
            var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/perfil-item/planos?empresa_id=" + EMPRESA_ID);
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
        MASCARA: "Conf",
        CLASSE: "Class",
      },
      colunasOcultas: ["ITEMPR_ID", "TMASC_ITEM_ID"],
      linhaClicavelPerfilItem: !0,
    },
    {
      id: "perfilItemOrigemMrp",
      grupo: "Perfil do Item",
      label: "Origem das Demandas do MRP",
      dashboard: "origemMrp",
    },
    {
      id: "suprimentosExtratoItem",
      grupo: "Perfil do Item",
      label: "Extrato de Item",
      endpoint: "/api/estoque/extrato-item",
      params: [
        {
          nome: "cod_item",
          label: "Buscar item para ver o extrato.",
          tipo: "itemMascara",
          obrigatorio: !0,
          endpointSugestoes: "/api/estoque/itens-sugestao",
        },
        { nome: "dt_ini", label: "De", tipo: "date" },
        { nome: "dt_fim", label: "Até", tipo: "date" },
        {
          nome: "almox_id",
          label: "Depósito",
          tipo: "select",
          dependeDe: "cod_item",
          carregarOpcoes: carregarOpcoesAlmoxarifados,
        },
      ],
      buscarAoAbrir: !1,
      ocultarBuscaGeral: !0,
      colunasLabels: {
        DT: "Data",
        ESP: "Esp",
        DOCUMENTO: "Documento",
        ENT_SAI: "E/S",
        QTDE: "Quantidade",
        VLR_UNIT: "Valor Unitário",
        CUSTO_MED: "Custo Médio",
        SALDO_QTDE: "Saldo Qtde.",
        SALDO_VLR: "Saldo Valor",
      },
      colunasOcultas: ["TIPO_MOV", "MOV_ESTQ_ID", "NF_QTDE", "NF_QTDE_ESTQ", "NF_FATOR", "UNID_NF", "UNID_ESTQ", "ESP_DESC"],
      // Filtro do lado do cliente, ao lado do Depósito: as opções vêm dos tipos de movimento (ESP) que
      // existem no resultado carregado (o saldo já vem calculado do servidor, então filtrar aqui não o altera).
      filtrosCliente: [
        {
          nome: "esp",
          tipo: "select",
          label: "Movimento",
          depoisDe: "almox_id",
          opcoes: [{ value: "", label: "Todos os movimentos" }],
          opcoesDosDados: function (linhas, colunas) {
            var iEsp = colunas.indexOf("ESP");
            var iDesc = colunas.indexOf("ESP_DESC");
            var vistos = {};
            linhas.forEach(function (l) {
              var esp = l[iEsp];
              if (esp == null || esp === "" || vistos[esp]) return;
              vistos[esp] = l[iDesc] ? esp + " - " + l[iDesc] : String(esp);
            });
            return Object.keys(vistos)
              .sort()
              .map(function (k) {
                return { value: k, label: vistos[k] };
              });
          },
          aplicar: function (linha, colunas, valor) {
            return !valor || linha[colunas.indexOf("ESP")] === valor;
          },
        },
      ],
      // Entrada vinda de NF em outra unidade: o extrato mostra a unidade do sistema (estoque),
      // então a dica diz o que veio na NF.
      marcadorCelulaFn: function (linha, colunas, col) {
        if (col !== "QTDE") return null;
        var nf = valorNumericoBruto(linha[colunas.indexOf("NF_QTDE")]);
        var estq = valorNumericoBruto(linha[colunas.indexOf("NF_QTDE_ESTQ")]);
        if (nf === null || estq === null || Math.abs(estq - nf) < 0.0005) return null;
        var fator = valorNumericoBruto(linha[colunas.indexOf("NF_FATOR")]);
        var uNf = linha[colunas.indexOf("UNID_NF")] || "";
        var uEst = linha[colunas.indexOf("UNID_ESTQ")] || "";
        var fmt = function (n) {
          return n.toLocaleString("pt-BR", { maximumFractionDigits: 4 });
        };
        var dica = ["Entrada com conversão de unidade.", "No estoque (o que o extrato mostra): " + fmt(estq) + " " + uEst, "Na NF: " + fmt(nf) + " " + uNf];
        if (fator && uNf && uEst) dica.push("Fator: 1 " + uNf + " = " + fmt(fator) + " " + uEst + " (1 " + uEst + " ≈ " + fmt(1 / fator) + " " + uNf + ")");
        return dica.join("\n");
      },
      colunasTexto: ["DOCUMENTO"],
      colunasMoeda: ["CUSTO_MED", "SALDO_VLR"],
      linhaDuploCliqueDica: "Duplo clique para ver os dados do movimento",
      linhaDuploClique: function (linha, colunas) {
        var id = linha[colunas.indexOf("MOV_ESTQ_ID")];
        if (id != null) abrirModalMovimento(id, linha[colunas.indexOf("DOCUMENTO")], linha[colunas.indexOf("ESP")]);
      },
      linhaClasseFn: function (linha, colunas) {
        var tipo = linha[colunas.indexOf("TIPO_MOV")];
        if (tipo === "E") return "linha-mov-entrada";
        if (tipo === "S") return "linha-mov-saida";
        if (tipo === "T") return "linha-mov-transf";
        return null;
      },
    },
    {
      id: "suprimentosEstoqueAnalise",
      grupo: "Suprimentos",
      label: "Análise de Estoque",
      dashboard: "estoqueAnalise",
    },
    {
      id: "suprimentosRecebimento",
      grupo: "Suprimentos",
      label: "Recebimento de Material",
      dashboard: "recebimento",
    },
  ];

  var M = null;

  function $(id) {
    return document.getElementById(id);
  }

  function esc(s) {
    return M ? M.esc(s) : s === null || s === undefined ? "" : String(s);
  }

  function feedback(texto) {
    $("relatorios-feedback").textContent = texto || "";
  }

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
    var ORDEM = ["PPCP", "Almox/Produção", "Perfil do Item", "Suprimentos", "Fiscal"];
    ordemGrupos.sort(function (a, b) {
      var ia = ORDEM.indexOf(a),
        ib = ORDEM.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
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
        btn.innerHTML =
          '<i class="fa-solid ' +
          (rel.dashboard === "calendarioMaquinas"
            ? "fa-calendar-days"
            : rel.dashboard === "posicaoMaquinas"
              ? "fa-warehouse"
              : rel.dashboard === "origemMrp"
                ? "fa-sitemap"
                : rel.dashboard === "recebimento"
                  ? "fa-truck-ramp-box"
                  : rel.dashboard === "consumo"
                    ? "fa-dolly"
                    : rel.dashboard === "apontamento"
                      ? "fa-clipboard-check"
                      : rel.dashboard
                        ? "fa-chart-column"
                        : "fa-table") +
          '"></i> ' +
          rel.label;
        btn.addEventListener("click", function () {
          if (rel.dashboard === "calendarioMaquinas") {
            window.RelatorioMaquinas.abrir();
          } else if (rel.dashboard === "posicaoMaquinas") {
            window.RelatorioPosicaoMaquinas.abrir();
          } else if (rel.dashboard === "estoqueAnalise") {
            window.RelatorioEstoque.abrir();
          } else if (rel.dashboard === "recebimento") {
            window.RelatorioRecebimento.abrir();
          } else if (rel.dashboard === "consumo") {
            window.LoginFocco.abrirTela(
              function () {
                window.RelatorioConsumo.abrir();
              },
              { titulo: "Consumo de Componentes", texto: "Entre com seu usuário e senha do FoccoERP para consumir componentes." },
            );
          } else if (rel.dashboard === "apontamento") {
            window.LoginFocco.abrirTela(
              function () {
                window.RelatorioApontamento.abrir();
              },
              { titulo: "Apontamento de Ordens", texto: "Entre com seu usuário e senha do FoccoERP para apontar a produção." },
            );
          } else if (rel.dashboard === "origemMrp") {
            window.RelatorioOrigemMrp.abrir();
          } else if (rel.dashboard) {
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

  // Bolinha amarela com "?" (helper compartilhado em Mazi.marcadorInfo, main-logic.js).
  function criarMarcadorInfo(dica) {
    return M.marcadorInfo(dica);
  }

  function formatarValor(val, nomeCol) {
    if (val === null || val === undefined) return "";
    if (typeof val === "string") {
      var m = val.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T]\d{2}:\d{2}:\d{2})?$/);
      if (m) return m[3] + "/" + m[2] + "/" + m[1];
    }
    var relCfg = relatorioAtual || {};
    if ((relCfg.colunasTexto || []).indexOf(nomeCol) !== -1) return val;
    if (!ehColunaIdentificadora(nomeCol)) {
      var n = valorNumericoBruto(val);
      if (n !== null) {
        var formatado = n.toLocaleString("pt-BR", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
        return ehColunaMonetaria(nomeCol) || (relCfg.colunasMoeda || []).indexOf(nomeCol) !== -1 ? "R$ " + formatado : formatado;
      }
    }
    return val;
  }

  function statusMps(linha, colunas) {
    var proj = valorNumericoBruto(linha[colunas.indexOf("PROJ_QTDE")]);
    var cobertura = valorNumericoBruto(linha[colunas.indexOf("COBERTURA_MES")]);
    var medVenda = valorNumericoBruto(linha[colunas.indexOf("MED_VENDA")]);
    var ordens = valorNumericoBruto(linha[colunas.indexOf("ORDENS")]) || 0;
    var necProdPolitica = valorNumericoBruto(linha[colunas.indexOf("NEC_PROD_POLITICA")]) || 0;
    if ((proj !== null && proj < 0) || (cobertura !== null && cobertura < 0.5)) return "critico";
    if (necProdPolitica > 0 && ordens === 0) return "atencao";
    if (cobertura !== null && cobertura > 5 && ordens > 0) return "excedente";
    if (medVenda === null || medVenda === 0) return "sem-parametro";
    return null;
  }

  function statusPosicaoEstrutura(linha, colunas) {
    var necessidade = valorNumericoBruto(linha[colunas.indexOf("NECESSIDADE")]) || 0;
    var estoque = valorNumericoBruto(linha[colunas.indexOf("ESTOQUE")]) || 0;
    var saldo = valorNumericoBruto(linha[colunas.indexOf("SALDO")]);
    if (saldo !== null && saldo < 0) return "critico";
    if (saldo !== null && estoque < necessidade) return "atencao";
    return null;
  }

  function indicesDivisorGrupo(colunas, grupos) {
    var indices = [];
    if (!grupos || !colunas) return indices;
    for (var i = 1; i < colunas.length; i++) {
      if ((grupos[colunas[i]] || "") !== (grupos[colunas[i - 1]] || "")) indices.push(i);
    }
    return indices;
  }

  function renderTabelaGrupos(colunas, grupos) {
    var theadGroupRow = $("relatorios-theadGroupRow");
    theadGroupRow.innerHTML = "";
    if (!grupos || !colunas || !colunas.length) {
      theadGroupRow.style.display = "none";
      return;
    }
    var temAlgumGrupo = colunas.some(function (col) {
      return !!grupos[col];
    });
    if (!temAlgumGrupo) {
      theadGroupRow.style.display = "none";
      return;
    }
    theadGroupRow.style.display = "";
    var i = 0;
    while (i < colunas.length) {
      var nomeGrupo = grupos[colunas[i]] || "";
      var span = 1;
      while (i + span < colunas.length && (grupos[colunas[i + span]] || "") === nomeGrupo) {
        span++;
      }
      var th = document.createElement("th");
      th.textContent = nomeGrupo;
      if (span > 1) th.colSpan = span;
      if (!nomeGrupo) th.classList.add("thead-grupo-vazio");
      if (i > 0) th.classList.add("grupo-divisor");
      theadGroupRow.appendChild(th);
      i += span;
    }
  }

  var barraHLigada = false;

  function sincronizarBarraH() {
    var wrap = $("relatorios-resultadoWrap");
    var barra = $("relatorios-barraH");
    if (!wrap || !barra) return;
    if (!barraHLigada) {
      barraHLigada = true;
      var travado = false;
      wrap.addEventListener("scroll", function () {
        if (travado) return (travado = false);
        if (barra.scrollLeft !== wrap.scrollLeft) {
          travado = true;
          barra.scrollLeft = wrap.scrollLeft;
        }
      });
      barra.addEventListener("scroll", function () {
        if (travado) return (travado = false);
        if (wrap.scrollLeft !== barra.scrollLeft) {
          travado = true;
          wrap.scrollLeft = barra.scrollLeft;
        }
      });
      window.addEventListener("resize", sincronizarBarraH);
    }
    var transborda = wrap.scrollWidth > wrap.clientWidth + 1;
    barra.style.display = transborda ? "" : "none";
    barra.firstElementChild.style.width = wrap.scrollWidth + "px";
    barra.scrollLeft = wrap.scrollLeft;
  }

  function renderTabela(colunasOriginais, linhas) {
    var theadRow = $("relatorios-theadRow");
    var tbody = $("relatorios-tbody");
    theadRow.innerHTML = "";
    tbody.innerHTML = "";
    colunasOriginais = colunasOriginais || [];
    var escondidas = (relatorioAtual && relatorioAtual.colunasOcultas) || [];
    var colunas = colunasOriginais.filter(function (c) {
      return escondidas.indexOf(c) === -1;
    });
    var grupos = relatorioAtual && relatorioAtual.colunasGrupos;
    renderTabelaGrupos(colunas, grupos);
    var divisores = indicesDivisorGrupo(colunas, grupos);
    var labels = (relatorioAtual && relatorioAtual.colunasLabels) || {};
    colunas.forEach(function (col, idx) {
      var th = document.createElement("th");
      th.textContent = labels[col] || col;
      var idxOriginal = colunasOriginais.indexOf(col);
      if (ordenacao.col === idxOriginal) th.classList.add(ordenacao.asc ? "sorted-asc" : "sorted-desc");
      if (divisores.indexOf(idx) !== -1) th.classList.add("grupo-divisor");
      th.addEventListener("click", function () {
        alternarOrdenacao(idxOriginal);
      });
      theadRow.appendChild(th);
    });
    var idxNumOrdemClique = relatorioAtual && relatorioAtual.linhaClicavel ? colunasOriginais.indexOf("NUM_ORDEM") : -1;
    var idxPerfilItemPr = relatorioAtual && relatorioAtual.linhaClicavelPerfilItem ? colunasOriginais.indexOf("ITEMPR_ID") : -1;
    var idxPerfilItemTmasc = colunasOriginais.indexOf("TMASC_ITEM_ID");
    var idxPerfilItemDesc = colunasOriginais.indexOf("DESC_ITEM");
    var colunasDrillOrigem = (relatorioAtual && relatorioAtual.colunasDrillOrigem) || [];
    var idxCodItem = colunasOriginais.indexOf("COD_ITEM");
    var idxItemDesc = colunasOriginais.indexOf("ITEM_DESC_TECNICA");
    var idxProcedencia = colunasOriginais.indexOf("PROCEDENCIA");
    var badgeInlineCols = ((relatorioAtual && relatorioAtual.badgeInlineDescricao) || [])
      .map(function (c) {
        return colunasOriginais.indexOf(c);
      })
      .filter(function (i) {
        return i !== -1;
      });
    var statusFn = relatorioAtual && relatorioAtual.statusFn;
    var statusColunasMap = (relatorioAtual && relatorioAtual.statusColunas) || {};
    var arvoreCtx = null;
    if (modoArvore(colunasOriginais)) {
      arvoreCtx = {
        iNiv: colunasOriginais.indexOf("NUM_NIVEL"),
        iId: colunasOriginais.indexOf("ID_LINHA"),
        pais: {},
      };
      var iPaiCtx = colunasOriginais.indexOf("ID_PAI");
      (dadosAtuais.linhas || []).forEach(function (l) {
        if (l[iPaiCtx] !== null && l[iPaiCtx] !== undefined) arvoreCtx.pais[l[iPaiCtx]] = !0;
      });
    }
    (linhas || []).forEach(function (linha) {
      var tr = document.createElement("tr");
      if (arvoreCtx && arvoreSoAncestral[linha[arvoreCtx.iId]]) tr.style.opacity = "0.55";
      var classeLinha = relatorioAtual && typeof relatorioAtual.linhaClasseFn === "function" ? relatorioAtual.linhaClasseFn(linha, colunasOriginais) : null;
      if (classeLinha) tr.classList.add(classeLinha);
      if (relatorioAtual && typeof relatorioAtual.linhaDuploClique === "function") {
        tr.classList.add("linha-duplo-clique");
        if (relatorioAtual.linhaDuploCliqueDica) tr.title = relatorioAtual.linhaDuploCliqueDica;
        tr.addEventListener("dblclick", function () {
          relatorioAtual.linhaDuploClique(linha, colunasOriginais);
        });
      }
      var status = typeof statusFn === "function" ? statusFn(linha, colunasOriginais) : null;
      var colunasDestaque = status ? statusColunasMap[status] || [] : [];
      colunas.forEach(function (col, idx) {
        var idxOriginal = colunasOriginais.indexOf(col);
        var val = linha[idxOriginal];
        var td = document.createElement("td");
        if (idxOriginal === idxItemDesc && badgeInlineCols.length) {
          td.textContent = formatarValor(val, col);
          badgeInlineCols.forEach(function (bIdx) {
            var badgeVal = linha[bIdx];
            if (!badgeVal) return;
            var badge = document.createElement("span");
            badge.className = "badge";
            badge.title = "Máscara/configuração";
            badge.style.cssText = "background:var(--bg);color:var(--text2);border:1px solid var(--border);margin-left:4px";
            badge.textContent = badgeVal;
            td.appendChild(badge);
          });
        } else {
          td.textContent = formatarValor(val, col);
        }
        if (arvoreCtx && idxOriginal === idxCodItem) {
          var idLinha = linha[arvoreCtx.iId];
          var seta = document.createElement("span");
          seta.style.cssText = "display:inline-block;width:16px;cursor:pointer;user-select:none";
          if (arvoreCtx.pais[idLinha]) {
            seta.textContent = arvoreRecolhidos[idLinha] ? "▸" : "▾";
            seta.title = "Recolher/expandir";
            seta.addEventListener("click", function () {
              arvoreRecolhidos[idLinha] = !arvoreRecolhidos[idLinha];
              renderizarComFiltroEOrdenacao();
            });
          }
          td.textContent = "";
          td.style.paddingLeft = 8 + 16 * (Number(linha[arvoreCtx.iNiv]) || 0) + "px";
          td.appendChild(seta);
          td.appendChild(document.createTextNode(String(val)));
        }
        var numBruto = valorNumericoBruto(val);
        if (numBruto !== null && numBruto < 0 && !ehColunaIdentificadora(col)) {
          td.classList.add("valor-negativo");
        }
        if (colunasDestaque.indexOf(col) !== -1) td.classList.add("celula-status-" + status);
        if (relatorioAtual && typeof relatorioAtual.marcadorCelulaFn === "function") {
          var dicaMarcador = relatorioAtual.marcadorCelulaFn(linha, colunasOriginais, col);
          if (dicaMarcador) td.appendChild(criarMarcadorInfo(dicaMarcador));
        }
        if (divisores.indexOf(idx) !== -1) td.classList.add("grupo-divisor");
        if (colunasDrillOrigem.indexOf(col) !== -1 && idxCodItem !== -1) {
          td.classList.add("celula-clicavel");
          td.title =
            col === "ORDENS"
              ? "Duplo clique para ver as ordens/pedidos de compra em aberto deste item"
              : "Duplo clique para ver quem está demandando este item (pedidos de venda e ordens de outros itens)";
          td.addEventListener("dblclick", function () {
            abrirModalItemOrigem(linha[idxCodItem], idxItemDesc !== -1 ? linha[idxItemDesc] : "", idxProcedencia !== -1 ? linha[idxProcedencia] : null, col);
          });
        }
        tr.appendChild(td);
      });
      if (idxNumOrdemClique !== -1) {
        tr.classList.add("linha-grupo");
        tr.title = "Clique para ver as demandas desta ordem";
        tr.addEventListener("click", function () {
          abrirModalDemandas(linha[idxNumOrdemClique]);
        });
      }
      if (idxPerfilItemPr !== -1 && linha[idxPerfilItemPr] != null) {
        tr.classList.add("linha-grupo");
        tr.title = "Clique para ver o perfil do item";
        tr.addEventListener("click", function () {
          abrirModalPerfilItem(
            linha[idxPerfilItemPr],
            idxPerfilItemTmasc !== -1 ? linha[idxPerfilItemTmasc] : 0,
            idxCodItem !== -1 ? linha[idxCodItem] : "",
            idxPerfilItemDesc !== -1 ? linha[idxPerfilItemDesc] : "",
          );
        });
      }
      tbody.appendChild(tr);
    });
    sincronizarBarraH();
  }

  function tipoItemLabel(tp) {
    return tp === "C" ? "Comprado" : tp === "T" ? "Terceirizado" : tp === "F" ? "Fabricado" : tp || "—";
  }

  async function abrirModalMovimento(movEstqId, documento, esp) {
    // "Dados do Movimento" do Extrato de Item (duplo clique na linha). Reaproveita o modal de demandas.
    $("relatorios-modalDemandasTitulo").innerHTML =
      '<i class="fa-solid fa-circle-info" style="color:var(--accent)"></i> Dados do Movimento' + (esp ? " — " + esc(esp) : "") + (documento ? " " + esc(documento) : "");
    $("relatorios-modalDemandasBody").innerHTML = "<p>Carregando...</p>";
    $("relatorios-modalDemandas").classList.add("aberto");
    var minhaChamada = ++modalDemandasToken;
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/estoque/extrato-item/movimento?mov_estq_id=" + encodeURIComponent(movEstqId) + "&empresa_id=" + EMPRESA_ID);
      var data = await res.json();
      if (minhaChamada !== modalDemandasToken) return;
      if (!res.ok) throw new Error(data.detail || "Falha ao consultar.");
      $("relatorios-modalDemandasBody").innerHTML = renderModalMovimento(data.movimento || {});
    } catch (e) {
      if (minhaChamada !== modalDemandasToken) return;
      $("relatorios-modalDemandasBody").innerHTML = "<p>Erro: " + esc(e.message) + "</p>";
    }
  }

  function renderModalMovimento(m) {
    // Valores com 2 casas (padrão do Gerenciador); o ERP mostra 8.
    var num = function (v, moeda) {
      if (v === null || v === undefined || v === "") return "";
      var t = Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return moeda ? "R$ " + t : t;
    };

    var vazio = function (v) {
      return v === null || v === undefined || v === "";
    };

    var campo = function (rotulo, valor, titulo) {
      if (vazio(valor)) return "";
      return '<div class="mov-campo"><span>' + esc(rotulo) + "</span><b" + (titulo ? ' title="' + esc(titulo) + '"' : "") + ">" + esc(valor) + "</b></div>";
    };

    var valor = function (rotulo, v) {
      return '<div class="mov-valor"><span>' + esc(rotulo) + "</span><b>" + esc(v) + "</b></div>";
    };
    var html = '<div class="mov-dados">';
    if (m.especie) html += '<div class="mov-especie">' + esc(m.especie) + "</div>";
    html += '<div class="mov-valores">' + valor("Qtde do Movto", num(m.qtde)) + valor("Custo do Movto", num(m.custo_movto, true)) + valor("Custo Médio", num(m.custo_medio, true)) + "</div>";
    html +=
      '<div class="mov-rota"><div class="mov-ponta"><span>Origem</span><b>' +
      esc(m.origem || "—") +
      '</b></div><i class="fa-solid fa-arrow-right"></i><div class="mov-ponta"><span>Destino</span><b>' +
      esc(m.destino || "—") +
      "</b></div></div>";
    html +=
      '<div class="mov-campos">' +
      campo("Data Movto", m.data_movto) +
      campo("Data Sistema", m.data_sistema) +
      campo("Usuário", m.usuario, m.usuario_completo) +
      campo("Empresa", m.empresa) +
      campo("Lançamento", m.lancamento) +
      campo("Lote", m.lote) +
      campo("Observação", m.obs) +
      "</div></div>";
    return html;
  }

  async function abrirModalDemandas(numOrdem) {
    $("relatorios-modalDemandasTitulo").innerHTML = '<i class="fa-solid fa-diagram-project" style="color:var(--accent)"></i> Demandas da Ordem ' + esc(numOrdem);
    $("relatorios-modalDemandasBody").innerHTML = "<p>Carregando...</p>";
    $("relatorios-modalDemandas").classList.add("aberto");
    var minhaChamada = ++modalDemandasToken;
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/ppcp/ordem-demandas?num_ordem=" + encodeURIComponent(numOrdem) + "&empresa_id=" + EMPRESA_ID);
      var data = await res.json();
      if (minhaChamada !== modalDemandasToken) return;
      if (!res.ok) throw new Error(data.detail || "Falha ao consultar.");
      renderModalDemandas(data);
    } catch (e) {
      if (minhaChamada !== modalDemandasToken) return;
      $("relatorios-modalDemandasBody").innerHTML = "<p>Erro: " + esc(e.message) + "</p>";
    }
  }

  function renderModalDemandas(data) {
    var cab = data.cabecalho || {};
    var html =
      '<div class="linha"><b>Item:</b> ' +
      esc(cab.cod_item) +
      " — " +
      esc(cab.item_desc_tecnica) +
      (cab.mascara ? " (" + esc(cab.mascara) + ")" : "") +
      "</div>" +
      '<div class="linha"><b>Período:</b> ' +
      esc(formatarValor(cab.dt_inicial)) +
      " &rarr; " +
      esc(formatarValor(cab.dt_final)) +
      "</div>" +
      '<div class="linha"><b>Quantidade:</b> ' +
      formatarValor(cab.qtde) +
      " (pendente: " +
      formatarValor(cab.qtde_pendente) +
      ")</div>";
    var colunas = data.columns || [];
    var linhas = data.rows || [];
    var idx = {
      codItem: colunas.indexOf("COD_ITEM"),
      config: colunas.indexOf("TMASC_ITEM_ID"),
      desc: colunas.indexOf("DESC_TECNICA"),
      tipo: colunas.indexOf("TP_ITEM"),
      qtde: colunas.indexOf("QTDE"),
      qtdePendente: colunas.indexOf("QTDE_PENDENTE"),
      situacaoEstoque: colunas.indexOf("SITUACAO_ESTOQUE"),
      estoqueAtual: colunas.indexOf("ESTOQUE_ATUAL"),
      um: colunas.indexOf("UM"),
      mensagem: colunas.indexOf("MENSAGEM"),
    };
    if (!linhas.length) {
      html += '<div class="vazio-aviso">Nenhuma demanda/componente encontrado para esta ordem.</div>';
    } else {
      html +=
        '<div class="tabela-grupos-wrap" style="margin-top:10px"><table class="comp-tabela" style="border:none;border-radius:0;margin:0">' +
        '<thead><tr><th>Código</th><th>Descrição</th><th>Tipo</th><th class="text-right">Qtd. Total</th><th class="text-right">Qtd. Pendente</th>' +
        '<th class="text-right">Estoque</th><th>Situação</th></tr></thead><tbody>';
      linhas.forEach(function (linha) {
        var faltando = linha[idx.situacaoEstoque] === "INSUFICIENTE";
        var estoqueTxt = formatarValor(linha[idx.estoqueAtual]) + (linha[idx.um] ? " " + linha[idx.um] : "");
        var codigo = esc(linha[idx.codItem]) + (linha[idx.config] ? "." + esc(linha[idx.config]) : "");
        html +=
          "<tr><td>" +
          codigo +
          "</td><td>" +
          esc(linha[idx.desc]) +
          "</td><td>" +
          esc(tipoItemLabel(linha[idx.tipo])) +
          '</td><td class="text-right">' +
          formatarValor(linha[idx.qtde]) +
          '</td><td class="text-right">' +
          formatarValor(linha[idx.qtdePendente]) +
          '</td><td class="text-right"' +
          (faltando ? ' style="color:var(--red);font-weight:700"' : "") +
          ">" +
          estoqueTxt +
          "</td><td>" +
          esc(linha[idx.mensagem] || "—") +
          "</td></tr>";
      });
      html += "</tbody></table></div>";
    }
    $("relatorios-modalDemandasBody").innerHTML = html;
  }

  var PERFIL_ITEM_PARAM_LABELS = [
    { col: "TP_PLAN", label: "Tipo Planejamento" },
    { col: "TEMPO_REP", label: "Tempo Reposição", sufixo: " dias" },
    { col: "TEMPO_SEG", label: "Tempo Segurança", sufixo: " dias" },
    { col: "AGRUPAMENTO", label: "Agrup Demandas", sufixo: " dias" },
    { col: "COB_SEG", label: "Cobertura Segurança", sufixo: " dias" },
    { col: "CONSUMO_MEDIO", label: "Consumo Médio (mensal)", comUnidade: !0 },
    { col: "ESTQ_SEG", label: "Estoque Segurança", comUnidade: !0 },
    { col: "LOTE_MIN", label: "Lote Mínimo", comUnidade: !0 },
    { col: "LOTE_MULT", label: "Lote Múltiplo", comUnidade: !0 },
  ];

  async function ligarOrigemDemandasPerfilItem(plano, chamada) {
    var linhas = Array.prototype.slice.call(document.querySelectorAll("#relatorios-modalDemandasBody tr.perfil-dd"));
    if (!linhas.length) return;
    var refs = linhas.map(function (tr) {
      return tr.getAttribute("data-ref");
    });
    try {
      var res = await window.Mazi.fetchComTimeout(
        API_BASE + "/api/perfil-item/origem-demandas?refs=" + encodeURIComponent(refs.join(",")) + "&plano=" + encodeURIComponent(plano) + "&empresa_id=" + EMPRESA_ID,
      );
      var data = await res.json();
      if (!res.ok || chamada !== modalDemandasToken) return;
      linhas.forEach(function (tr) {
        var it = (data.itens || {})[tr.getAttribute("data-ref")];
        if (!it) return;
        tr.style.cursor = "pointer";
        tr.title = it.cod_item + " — " + (it.descricao || "") + "\n(duplo clique para abrir o Perfil do Item)";
        tr.addEventListener("dblclick", function () {
          abrirModalPerfilItem(it.itempr_id, it.tmasc_item_id, it.cod_item, it.descricao);
        });
      });
    } catch (e) {
      /* tooltip e' opcional: falha silenciosa */
    }
  }

  async function abrirModalPerfilItem(itemprId, tmascItemId, codItem, descItem) {
    var plano = valoresParametros(relatorioAtual).plano;
    $("relatorios-modalDemandasTitulo").innerHTML = '<i class="fa-solid fa-id-card" style="color:var(--accent)"></i> Perfil do Item — ' + esc(codItem);
    $("relatorios-modalDemandasBody").innerHTML = "<p>Carregando...</p>";
    $("relatorios-modalDemandas").classList.add("aberto");
    var minhaChamada = ++modalDemandasToken;
    try {
      var url =
        API_BASE +
        "/api/perfil-item/detalhe?itempr_id=" +
        encodeURIComponent(itemprId) +
        "&tmasc_item_id=" +
        encodeURIComponent(tmascItemId || 0) +
        "&plano=" +
        encodeURIComponent(plano) +
        "&empresa_id=" +
        EMPRESA_ID;
      var res = await window.Mazi.fetchComTimeout(url);
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Falha ao consultar.");
      if (minhaChamada !== modalDemandasToken) return;
      $("relatorios-modalDemandasBody").innerHTML = renderModalPerfilItem(data, codItem, descItem);
      ligarOrigemDemandasPerfilItem(plano, minhaChamada);
      var toggleParamResumo = $("perfilItemToggleParamResumo");
      if (toggleParamResumo) {
        toggleParamResumo.addEventListener("click", function () {
          toggleParamResumo.classList.toggle("recolhido");
          var conteudo = $("perfilItemConteudoParamResumo");
          if (conteudo) conteudo.classList.toggle("recolhido");
        });
      }
    } catch (e) {
      if (minhaChamada !== modalDemandasToken) return;
      $("relatorios-modalDemandasBody").innerHTML = "<p>Erro: " + esc(e.message) + "</p>";
    }
  }

  function renderModalPerfilItem(data, codItem, descItem) {
    var param = (data.parametros && data.parametros.row) || null;
    var paramCol = (data.parametros && data.parametros.columns) || [];
    var unidMed = param ? param[paramCol.indexOf("UNID_MED")] || "" : "";
    var html = '<div class="linha"><b>Item:</b> ' + esc(codItem) + " — " + esc(descItem) + "</div>";
    html += '<div class="perfil-item-secao">';
    html += '<button type="button" class="perfil-item-toggle recolhido" id="perfilItemToggleParamResumo">' + '<i class="fa-solid fa-chevron-down"></i> Parâmetros e Resumo</button>';
    html += '<div class="perfil-item-conteudo recolhido" id="perfilItemConteudoParamResumo">';
    html += '<div style="display:flex;gap:20px;flex-wrap:wrap;margin-top:10px">';
    html += '<div style="flex:1;min-width:260px">';
    html += '<div class="filtros-titulo" style="margin-bottom:6px"><i class="fa-solid fa-sliders"></i> Parâmetros</div>';
    if (!param) {
      html += '<div class="vazio-aviso">Item não encontrado neste plano.</div>';
    } else {
      html += '<table class="comp-tabela" style="border:none;border-radius:0;margin:0;width:100%">';
      PERFIL_ITEM_PARAM_LABELS.forEach(function (p) {
        var val = param[paramCol.indexOf(p.col)];
        var texto;
        if (p.sufixo) {
          texto = Math.round(Number(val) || 0).toLocaleString("pt-BR") + p.sufixo;
        } else if (p.comUnidade) {
          texto =
            (Number(val) || 0).toLocaleString("pt-BR", {
              minimumFractionDigits: 4,
              maximumFractionDigits: 4,
            }) + (unidMed ? " " + unidMed : "");
        } else {
          texto = esc(val);
        }
        html += "<tr><td>" + esc(p.label) + '</td><td class="text-right">' + texto + "</td></tr>";
      });
      html += "</table>";
    }
    html += "</div>";
    html += '<div style="flex:1;min-width:260px">';
    html += '<div class="filtros-titulo" style="margin-bottom:6px"><i class="fa-solid fa-layer-group"></i> Resumo</div>';
    var resumoRows = (data.resumo && data.resumo.rows) || [];
    if (!resumoRows.length) {
      html += '<div class="vazio-aviso">Sem demandas/ordens em aberto.</div>';
    } else {
      html += '<table class="comp-tabela" style="border:none;border-radius:0;margin:0;width:100%">';
      resumoRows.forEach(function (r) {
        html += "<tr><td>" + esc(r[0]) + '</td><td class="text-right">' + formatarValor(r[1]) + "</td></tr>";
      });
      html += "</table>";
    }
    var estoqueRows = (data.estoque && data.estoque.rows) || [];
    if (estoqueRows.length) {
      html += '<div class="filtros-titulo" style="margin:14px 0 6px"><i class="fa-solid fa-warehouse"></i> Estoque por Almoxarifado</div>';
      html += '<table class="comp-tabela" style="border:none;border-radius:0;margin:0;width:100%">';
      estoqueRows.forEach(function (r) {
        html += "<tr><td>" + esc(r[0]) + " - " + esc(r[1]) + '</td><td class="text-right">' + formatarValor(r[2]) + "</td></tr>";
      });
      html += "</table>";
    }
    html += "</div>";
    html += "</div>";
    html += "</div>";
    html += "</div>";
    var dadosRows = (data.dados && data.dados.rows) || [];
    html += '<div class="filtros-titulo" style="margin:16px 0 6px"><i class="fa-solid fa-chart-line"></i> Linha do Tempo</div>';
    if (!dadosRows.length) {
      html += '<div class="vazio-aviso">Sem eventos no horizonte.</div>';
    } else {
      html +=
        '<div class="tabela-grupos-wrap" style="margin-top:0"><table class="comp-tabela" style="border:none;border-radius:0;margin:0">' +
        "<thead><tr><th>Tipo</th><th>Referência</th><th>Início</th><th>Fim</th>" +
        '<th class="text-right">Quantidade</th><th class="text-right">Estq Proj</th><th>Mensagem</th></tr></thead><tbody>';
      dadosRows.forEach(function (r) {
        var tipo = r[0],
          referencia = r[1],
          dtIni = r[2],
          dtFim = r[3],
          qtde = r[4],
          estqProj = r[5],
          mensagem = r[6];
        var ehDemanda = tipo && String(tipo).charAt(0) === "D";
        var estiloLinha = ehDemanda ? ' style="color:var(--red)"' : "";
        var estqProjNeg = valorNumericoBruto(estqProj) !== null && valorNumericoBruto(estqProj) < 0;
        var attrDD = tipo === "DD" && referencia ? ' class="perfil-dd" data-ref="' + esc(referencia) + '"' : "";
        html +=
          "<tr" +
          estiloLinha +
          attrDD +
          "><td>" +
          esc(tipo || "—") +
          "</td><td>" +
          esc(referencia) +
          "</td><td>" +
          esc(formatarValor(dtIni)) +
          "</td><td>" +
          esc(formatarValor(dtFim)) +
          '</td><td class="text-right">' +
          (qtde !== null ? formatarValor(qtde) : "") +
          '</td><td class="text-right' +
          (estqProjNeg ? " valor-negativo" : "") +
          '">' +
          formatarValor(estqProj) +
          "</td><td>" +
          esc(mensagem || "") +
          "</td></tr>";
      });
      html += "</tbody></table></div>";
    }
    return html;
  }

  var TIPO_PLANEJAMENTO_LABEL = {
    ORD: "Ordem de Fabricação",
    PDC: "Pedido de Compra",
    PDV_LIB: "Pedido de Venda (Liberado)",
    PDV_BLQ: "Pedido de Venda (Bloqueado)",
    DEM: "Demanda de Componente (ordem de outro item)",
  };

  async function abrirModalItemOrigem(codItem, itemDesc, procedencia, coluna) {
    var comprado = procedencia === "C";
    var ehDemanda = coluna === "PEDIDOS_VENDA";
    var modalId = comprado ? "pdcompra-modalInfo" : "ordens-modalInfo";
    var bodyId = comprado ? "pdcompra-modalInfoBody" : "ordens-modalBody";
    var tituloId = comprado ? "pdcompra-modalInfoTitulo" : "ordens-modalInfoTitulo";
    var tipos = ehDemanda ? ["PDV_LIB", "PDV_BLQ", "DEM"] : comprado ? ["PDC"] : ["ORD"];
    var tituloTipo = ehDemanda ? "Demandas do Item" : comprado ? "Pedidos de Compra em Aberto" : "Ordens de Fabricação Abertas";
    var iconeTitulo = ehDemanda ? "fa-diagram-project" : comprado ? "fa-cart-shopping" : "fa-clipboard-list";
    var minhaChamada = ++itemOrigemToken;
    $(tituloId).innerHTML = '<i class="fa-solid ' + iconeTitulo + '" style="color:var(--accent)"></i> ' + esc(tituloTipo) + " — " + esc(codItem);
    $(bodyId).innerHTML = "<p>Carregando...</p>";
    $(modalId).classList.add("aberto");
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/ppcp/item-linhas-planejamento?cod_item=" + encodeURIComponent(codItem) + "&tipos=" + tipos.join(",") + "&empresa_id=" + EMPRESA_ID);
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Falha ao consultar.");
      if (minhaChamada !== itemOrigemToken) return;
      $(bodyId).innerHTML = renderListaItemOrigem(data, itemDesc);
    } catch (e) {
      if (minhaChamada !== itemOrigemToken) return;
      $(bodyId).innerHTML = "<p>Erro: " + esc(e.message) + "</p>";
    }
  }

  function renderListaItemOrigem(data, itemDesc) {
    var linhas = data.rows || [];
    var cabecalho = itemDesc ? '<div style="margin:0 0 6px;color:var(--text2)">' + esc(itemDesc) + "</div>" : "";
    if (!linhas.length) {
      return cabecalho + '<div class="vazio-aviso">Nada em aberto encontrado para este item.</div>';
    }
    var html =
      cabecalho +
      '<div class="tabela-grupos-wrap" style="margin-top:10px"><table class="comp-tabela" style="border:none;border-radius:0;margin:0">' +
      '<thead><tr><th>Origem</th><th>Detalhe</th><th class="text-right">Qtde</th><th>Data</th></tr></thead><tbody>';
    linhas.forEach(function (linha) {
      var tipo = linha[0],
        qtde = linha[1],
        data_ = linha[2],
        detalhe1 = linha[3],
        detalhe2 = linha[4];
      html +=
        "<tr><td>" +
        esc(TIPO_PLANEJAMENTO_LABEL[tipo] || tipo) +
        "</td><td>" +
        esc(detalhe1 || "—") +
        (detalhe2 ? '<br><span style="color:var(--text2);font-size:11px">' + esc(detalhe2) + "</span>" : "") +
        '</td><td class="text-right">' +
        formatarValor(qtde) +
        "</td><td>" +
        esc(formatarValor(data_)) +
        "</td></tr>";
    });
    html += "</tbody></table></div>";
    return html;
  }

  function linhasFiltradas() {
    var termo = $("relatorios-busca").value.trim().toLowerCase();
    var colunas = dadosAtuais.colunas;
    var escondidas = (relatorioAtual && relatorioAtual.colunasOcultas) || [];
    var base = dadosAtuais.linhas;
    if (termo) {
      var idxCodigo = buscaSoCodigo ? colunas.indexOf("COD_ITEM") : -1;
      if (idxCodigo !== -1) {
        base = base.filter(function (linha) {
          var val = linha[idxCodigo];
          return val !== null && val !== undefined && String(val).toLowerCase().indexOf(termo) !== -1;
        });
      } else {
        base = base.filter(function (linha) {
          return linha.some(function (val, i) {
            if (escondidas.indexOf(colunas[i]) !== -1) return !1;
            return val !== null && val !== undefined && String(val).toLowerCase().indexOf(termo) !== -1;
          });
        });
      }
    }
    var filtrosCliente = (relatorioAtual && relatorioAtual.filtrosCliente) || [];
    if (filtrosCliente.length) {
      base = base.filter(function (linha) {
        return filtrosCliente.every(function (f) {
          return f.aplicar(linha, colunas, filtrosClienteValores[f.nome]);
        });
      });
    }
    return base;
  }

  function modoArvore(colunas) {
    return !!(relatorioAtual && relatorioAtual.arvoreEstrutura && filtrosClienteValores.classificar && (colunas || []).indexOf("ID_LINHA") !== -1);
  }

  // Árvore: mantém a ordem da explosão, acrescenta os ancestrais das linhas filtradas (esmaecidos)
  // e esconde descendentes de nós recolhidos e níveis acima do limite escolhido.
  function linhasDaArvore(filtradas) {
    var cols = dadosAtuais.colunas;
    var iId = cols.indexOf("ID_LINHA");
    var iPai = cols.indexOf("ID_PAI");
    var iNiv = cols.indexOf("NUM_NIVEL");
    var todas = dadosAtuais.linhas;
    var porId = {};
    todas.forEach(function (l) {
      porId[l[iId]] = l;
    });
    var casados = {};
    filtradas.forEach(function (l) {
      casados[l[iId]] = !0;
    });
    var manter = {};
    var visitado = {};
    arvoreSoAncestral = {};
    filtradas.forEach(function (l) {
      manter[l[iId]] = !0;
      var p = l[iPai];
      while (p !== null && p !== undefined && !visitado[p]) {
        visitado[p] = !0;
        manter[p] = !0;
        if (!casados[p]) arvoreSoAncestral[p] = !0;
        p = porId[p] ? porId[p][iPai] : null;
      }
    });
    var limite = filtrosClienteValores.nivelMax;
    var max = limite === "" || limite === undefined ? null : Number(limite);
    return todas.filter(function (l) {
      if (!manter[l[iId]]) return !1;
      if (max !== null && Number(l[iNiv]) > max) return !1;
      var p = l[iPai];
      var guarda = 0;
      while (p !== null && p !== undefined && guarda++ < 200) {
        if (arvoreRecolhidos[p]) return !1;
        p = porId[p] ? porId[p][iPai] : null;
      }
      return !0;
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
    var filtradas = linhasFiltradas();
    renderTabela(dadosAtuais.colunas, modoArvore(dadosAtuais.colunas) ? linhasDaArvore(filtradas) : linhasOrdenadas(filtradas));
    if (!dadosAtuais.linhas.length) feedback("Nenhum registro encontrado.");
    else if (filtradas.length !== dadosAtuais.linhas.length) feedback(filtradas.length + " de " + dadosAtuais.linhas.length + " registro(s).");
    else feedback(dadosAtuais.linhas.length + " registro(s).");
    atualizarVisibilidadeFinanceiro();
  }

  function alternarOrdenacao(col) {
    if (modoArvore(dadosAtuais.colunas)) return; // na árvore a ordem é a da estrutura
    if (ordenacao.col === col) {
      ordenacao.asc = !ordenacao.asc;
    } else {
      ordenacao.col = col;
      ordenacao.asc = !0;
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

  // Filtros de cliente com `depoisDe` não ficam na linha própria: são encaixados logo depois do
  // parâmetro indicado (chamado depois de montarParametros, que recria os campos).
  function posicionarFiltrosInline() {
    var wrap = $("relatorios-filtrosCliente");
    filtrosInline.forEach(function (f) {
      var ref = $("relatorios-param-" + f.depoisDe);
      if (ref && ref.parentNode) {
        ref.after(f.label, f.sel);
      } else {
        wrap.appendChild(f.label);
        wrap.appendChild(f.sel);
      }
    });
    wrap.style.display = wrap.children.length ? "" : "none";
  }

  // Refaz as opções dos filtros de cliente que dependem do resultado carregado (`opcoesDosDados`),
  // mantendo a escolha atual quando ela ainda existe.
  function atualizarOpcoesFiltrosCliente() {
    var rel = relatorioAtual;
    if (!rel || !rel.filtrosCliente) return;
    rel.filtrosCliente.forEach(function (f) {
      if (typeof f.opcoesDosDados !== "function") return;
      var sel = $("relatorios-filtroCliente-" + f.nome);
      if (!sel) return;
      var ops = (f.opcoes || []).concat(f.opcoesDosDados(dadosAtuais.linhas, dadosAtuais.colunas));
      var atual = filtrosClienteValores[f.nome] || "";
      if (
        !ops.some(function (op) {
          return op.value === atual;
        })
      ) {
        atual = "";
        filtrosClienteValores[f.nome] = "";
      }
      sel.innerHTML = "";
      ops.forEach(function (op) {
        var opt = document.createElement("option");
        opt.value = op.value;
        opt.textContent = op.label;
        sel.appendChild(opt);
      });
      sel.value = atual;
    });
  }

  function montarFiltrosCliente(rel) {
    var wrap = $("relatorios-filtrosCliente");
    wrap.innerHTML = "";
    filtrosClienteValores = {};
    filtrosInline = [];
    var filtros = rel.filtrosCliente || [];
    if (!filtros.length) {
      wrap.style.display = "none";
      return;
    }
    wrap.style.display = "";
    filtros.forEach(function (f) {
      if (f.tipo === "toggle") {
        filtrosClienteValores[f.nome] = !1;
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "atalho";
        btn.textContent = f.label;
        if (f.titulo) btn.title = f.titulo;
        btn.addEventListener("click", function () {
          filtrosClienteValores[f.nome] = !filtrosClienteValores[f.nome];
          btn.classList.toggle("ativo", filtrosClienteValores[f.nome]);
          aplicarFiltroBusca();
        });
        wrap.appendChild(btn);
      } else if (f.tipo === "select") {
        filtrosClienteValores[f.nome] = "";
        var label = document.createElement("label");
        label.textContent = f.label;
        var sel = document.createElement("select");
        sel.id = "relatorios-filtroCliente-" + f.nome;
        if (f.depoisDe) {
          label.htmlFor = sel.id;
          filtrosInline.push({ depoisDe: f.depoisDe, label: label, sel: sel });
        } else {
          wrap.appendChild(label);
        }
        (f.opcoes || []).forEach(function (op) {
          var opt = document.createElement("option");
          opt.value = op.value;
          opt.textContent = op.label;
          sel.appendChild(opt);
        });
        sel.addEventListener("change", function () {
          filtrosClienteValores[f.nome] = sel.value;
          aplicarFiltroBusca();
        });
        if (!f.depoisDe) wrap.appendChild(sel);
      } else if (f.tipo === "number") {
        filtrosClienteValores[f.nome] = "";
        var label2 = document.createElement("label");
        label2.textContent = f.label;
        wrap.appendChild(label2);
        var inp = document.createElement("input");
        inp.type = "number";
        inp.min = "0";
        if (f.placeholder) inp.placeholder = f.placeholder;
        inp.addEventListener("input", function () {
          filtrosClienteValores[f.nome] = inp.value;
          aplicarFiltroBusca();
        });
        wrap.appendChild(inp);
      } else if (f.tipo === "texto") {
        filtrosClienteValores[f.nome] = "";
        var label3 = document.createElement("label");
        label3.textContent = f.label;
        wrap.appendChild(label3);
        var inpTexto = document.createElement("input");
        inpTexto.type = "text";
        inpTexto.autocomplete = "off";
        if (f.placeholder) inpTexto.placeholder = f.placeholder;
        inpTexto.addEventListener("input", function () {
          filtrosClienteValores[f.nome] = inpTexto.value;
          aplicarFiltroBusca();
        });
        wrap.appendChild(inpTexto);
      }
    });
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
      if (p.tipo === "itemMascara") {
        var wrapperIM = document.createElement("div");
        wrapperIM.className = "param-im-wrap";
        var iconeIM = document.createElement("i");
        iconeIM.className = "fa-solid fa-magnifying-glass param-im-icon";
        var campoItemIM = document.createElement("input");
        campoItemIM.type = "text";
        campoItemIM.placeholder = p.label;
        campoItemIM.id = "relatorios-param-" + p.nome;
        campoItemIM.autocomplete = "off";
        campoItemIM.className = "param-im-input";
        wrapperIM.appendChild(iconeIM);
        wrapperIM.appendChild(campoItemIM);
        var listaSugestoesIM = document.createElement("div");
        listaSugestoesIM.style.cssText =
          "display:none;position:absolute;top:100%;left:0;right:0;z-index:20;background:var(--card);" +
          "border:1px solid var(--border);border-radius:6px;margin-top:4px;max-height:220px;overflow-y:auto;" +
          "box-shadow:0 4px 12px rgba(0,0,0,.35)";
        wrapperIM.appendChild(listaSugestoesIM);
        wrap.appendChild(wrapperIM);
        var selectMascaraIM = document.createElement("select");
        selectMascaraIM.id = "relatorios-param-" + p.nome + "_mascara";
        selectMascaraIM.style.display = "none";
        wrap.appendChild(selectMascaraIM);
        var avisoMascaraIM = document.createElement("span");
        avisoMascaraIM.style.cssText = "display:none;color:var(--text2);font-size:12px";
        wrap.appendChild(avisoMascaraIM);
        var timerMascaraIM = null;
        var timerSugestoesIM = null;
        var resetarMascaraIM = function () {
          mascaraEstado.obrigatoria = !1;
          mascaraEstado.itemVerificado = null;
          selectMascaraIM.style.display = "none";
          selectMascaraIM.innerHTML = "";
          avisoMascaraIM.style.display = "none";
        };
        var esconderSugestoesIM = function () {
          listaSugestoesIM.style.display = "none";
          listaSugestoesIM.innerHTML = "";
        };
        var verificarMascaraIM = async function () {
          var codigo = campoItemIM.value.trim();
          campoItemIM.dispatchEvent(new CustomEvent("item-definido", { detail: codigo }));
          if (!codigo) {
            resetarMascaraIM();
            return;
          }
          var minhaChamada = ++mascaraEstado.token;
          avisoMascaraIM.textContent = "Verificando variações do item...";
          avisoMascaraIM.style.display = "";
          selectMascaraIM.style.display = "none";
          try {
            var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/estrutura/mascaras-item?cod_item=" + encodeURIComponent(codigo) + "&empresa_id=" + EMPRESA_ID);
            var data = await res.json();
            if (minhaChamada !== mascaraEstado.token) return;
            if (!res.ok) {
              resetarMascaraIM();
              return;
            }
            var mascaras = data.mascaras || [];
            if (mascaras.length) {
              mascaraEstado.obrigatoria = !0;
              mascaraEstado.itemVerificado = codigo;
              selectMascaraIM.innerHTML = "";
              var optVazia = document.createElement("option");
              optVazia.value = "";
              optVazia.textContent = "Selecione a máscara...";
              selectMascaraIM.appendChild(optVazia);
              mascaras.forEach(function (m) {
                var opt = document.createElement("option");
                opt.value = m.id;
                opt.textContent = m.mascara;
                selectMascaraIM.appendChild(opt);
              });
              selectMascaraIM.style.display = "";
              avisoMascaraIM.textContent = "Máscara.";
              avisoMascaraIM.style.display = "";
            } else {
              mascaraEstado.obrigatoria = !1;
              mascaraEstado.itemVerificado = codigo;
              avisoMascaraIM.style.display = "none";
            }
          } catch (e) {
            if (minhaChamada !== mascaraEstado.token) return;
            resetarMascaraIM();
          }
        };
        var buscarSugestoesIM = async function () {
          var termo = campoItemIM.value.trim();
          if (termo.length < 2) {
            esconderSugestoesIM();
            return;
          }
          try {
            var res = await window.Mazi.fetchComTimeout(API_BASE + (p.endpointSugestoes || "/api/estrutura/itens-sugestao") + "?termo=" + encodeURIComponent(termo) + "&empresa_id=" + EMPRESA_ID);
            var data = await res.json();
            if (campoItemIM.value.trim() !== termo) return;
            var itens = (res.ok && data.itens) || [];
            if (!itens.length) {
              esconderSugestoesIM();
              return;
            }
            listaSugestoesIM.innerHTML = "";
            itens.forEach(function (it) {
              var opcao = document.createElement("div");
              opcao.style.cssText = "padding:8px 10px;cursor:pointer;border-bottom:1px solid var(--border)";
              opcao.innerHTML = "<b>" + esc(it.cod_item) + "</b>" + (it.descricao ? ' <span style="color:var(--text2)"> — ' + esc(it.descricao) + "</span>" : "");
              opcao.addEventListener("mouseenter", function () {
                opcao.style.background = "var(--overlay)";
              });
              opcao.addEventListener("mouseleave", function () {
                opcao.style.background = "";
              });
              opcao.addEventListener("mousedown", function (e) {
                e.preventDefault();
                campoItemIM.value = it.cod_item;
                esconderSugestoesIM();
                verificarMascaraIM();
              });
              listaSugestoesIM.appendChild(opcao);
            });
            listaSugestoesIM.style.display = "";
          } catch (e) {
            esconderSugestoesIM();
          }
        };
        campoItemIM.addEventListener("input", function () {
          clearTimeout(timerMascaraIM);
          clearTimeout(timerSugestoesIM);
          resetarMascaraIM();
          timerMascaraIM = setTimeout(verificarMascaraIM, 400);
          timerSugestoesIM = setTimeout(buscarSugestoesIM, 200);
        });
        campoItemIM.addEventListener("focus", function () {
          if (campoItemIM.value.trim().length >= 2) buscarSugestoesIM();
        });
        campoItemIM.addEventListener("blur", function () {
          setTimeout(esconderSugestoesIM, 150);
        });
        continue;
      }
      var label = document.createElement("label");
      label.textContent = p.label;
      wrap.appendChild(label);
      var campo;
      if (p.tipo === "select") {
        campo = document.createElement("select");
        var preencherSelect = function (opcoes) {
          campo.innerHTML = "";
          (opcoes || []).forEach(function (op) {
            var opt = document.createElement("option");
            opt.value = op.value;
            opt.textContent = op.label;
            campo.appendChild(opt);
          });
        };
        var opcoes = p.opcoes;
        if (!opcoes && typeof p.carregarOpcoes === "function") {
          var campoPai = p.dependeDe ? $("relatorios-param-" + p.dependeDe) : null;
          var carregarDoPai = async function (valorPai) {
            try {
              return await p.carregarOpcoes(valorPai);
            } catch (e) {
              return [];
            }
          };
          opcoes = await carregarDoPai(campoPai ? campoPai.value.trim() : undefined);
          if (campoPai) {
            var tokenPai = 0;
            campoPai.addEventListener("item-definido", async function (ev) {
              var meuToken = ++tokenPai;
              var novas = await carregarDoPai(ev.detail);
              if (meuToken !== tokenPai) return;
              preencherSelect(novas);
            });
          }
        }
        preencherSelect(opcoes);
        if (p.padrao !== undefined) campo.value = p.padrao;
      } else if (p.tipo === "checkbox") {
        campo = document.createElement("input");
        campo.type = "checkbox";
        campo.checked = !!p.padrao;
      } else {
        campo = document.createElement("input");
        campo.type = p.tipo;
        campo.value = p.padrao || "";
        if (p.tipo === "number") {
          if (p.inteiro) {
            campo.min = "1";
            campo.step = "1";
          } else {
            campo.min = "0.0001";
          }
        }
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
    if (rel.permiteMultiplosItens) {
      var btnAdicionar = document.createElement("button");
      btnAdicionar.type = "button";
      btnAdicionar.className = "btn-secundario";
      btnAdicionar.innerHTML = '<i class="fa-solid fa-plus"></i> Adicionar';
      btnAdicionar.addEventListener("click", function () {
        adicionarItemAcumulado(rel);
      });
      wrap.appendChild(btnAdicionar);
      var btnCalcular = document.createElement("button");
      btnCalcular.type = "button";
      btnCalcular.className = "btn-limpar";
      btnCalcular.innerHTML = '<i class="fa-solid fa-calculator"></i> Calcular (<span id="relatorios-qtdAcumulados">0</span>)';
      btnCalcular.addEventListener("click", function () {
        calcularItensAcumulados(rel);
      });
      wrap.appendChild(btnCalcular);
      var listaAcumulados = document.createElement("div");
      listaAcumulados.id = "relatorios-itensAcumulados";
      listaAcumulados.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;width:100%";
      wrap.appendChild(listaAcumulados);
      renderizarChipsAcumulados();
    }
  }

  function adicionarItemAcumulado(rel) {
    var paramItem = (rel.params || []).find(function (p) {
      return p.tipo === "itemMascara";
    });
    var paramQtde = (rel.params || []).find(function (p) {
      return p.nome === "quantidade";
    });
    if (!paramItem || !paramQtde) return;
    var campoItem = $("relatorios-param-" + paramItem.nome);
    var campoQtde = $("relatorios-param-" + paramQtde.nome);
    var codigo = campoItem.value.trim();
    if (!codigo) {
      feedback("Informe o código do item antes de adicionar.");
      return;
    }
    var quantidade = Number(campoQtde.value);
    if (!quantidade || quantidade <= 0) {
      feedback("Informe uma quantidade válida antes de adicionar.");
      return;
    }
    var tmascItemId = null;
    var mascaraLabel = "-";
    if (mascaraEstado.obrigatoria) {
      var selectMascaraEl = $("relatorios-param-" + paramItem.nome + "_mascara");
      if (!selectMascaraEl || !selectMascaraEl.value) {
        feedback("Este item possui variações de máscara — selecione uma antes de adicionar.");
        return;
      }
      tmascItemId = Number(selectMascaraEl.value);
      mascaraLabel = selectMascaraEl.options[selectMascaraEl.selectedIndex].textContent;
    }
    itensAcumulados.push({
      cod_item: codigo,
      quantidade: quantidade,
      tmasc_item_id: tmascItemId,
      mascaraLabel: mascaraLabel,
    });
    feedback("");
    campoItem.value = "";
    campoQtde.value = paramQtde.padrao || 1;
    mascaraEstado = {
      obrigatoria: !1,
      itemVerificado: null,
      token: mascaraEstado.token,
    };
    var selectMascaraLimpar = $("relatorios-param-" + paramItem.nome + "_mascara");
    if (selectMascaraLimpar) {
      selectMascaraLimpar.style.display = "none";
      selectMascaraLimpar.innerHTML = "";
    }
    renderizarChipsAcumulados();
    campoItem.focus();
  }

  function renderizarChipsAcumulados() {
    var cont = $("relatorios-itensAcumulados");
    if (!cont) return;
    cont.innerHTML = "";
    itensAcumulados.forEach(function (item, idx) {
      var chip = document.createElement("span");
      chip.style.cssText = "display:inline-flex;align-items:center;gap:6px;background:var(--card);border:1px solid var(--border);border-radius:14px;padding:4px 6px 4px 12px;font-size:12px";
      chip.innerHTML = "<b>" + esc(item.cod_item) + "</b> × " + item.quantidade + (item.mascaraLabel && item.mascaraLabel !== "-" ? " (" + esc(item.mascaraLabel) + ")" : "");
      var btnRemover = document.createElement("i");
      btnRemover.className = "fa-solid fa-xmark";
      btnRemover.style.cssText = "cursor:pointer;color:var(--text2);padding:2px";
      btnRemover.title = "Remover";
      btnRemover.addEventListener("click", function () {
        itensAcumulados.splice(idx, 1);
        renderizarChipsAcumulados();
      });
      chip.appendChild(btnRemover);
      cont.appendChild(chip);
    });
    var contadorEl = $("relatorios-qtdAcumulados");
    if (contadorEl) contadorEl.textContent = String(itensAcumulados.length);
  }

  async function calcularItensAcumulados(rel) {
    if (!itensAcumulados.length) {
      feedback("Adicione pelo menos um item antes de calcular.");
      return;
    }
    feedback("");
    M.showLoading("Calculando posição dos itens...");
    var minhaBusca = ++buscaToken;
    try {
      var qs = new URLSearchParams({
        empresa_id: String(EMPRESA_ID),
        itens: JSON.stringify(itensAcumulados),
      });
      var res = await window.Mazi.fetchComTimeout(API_BASE + rel.endpointMultiplosItens + "?" + qs.toString());
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Falha ao consultar.");
      if (minhaBusca !== buscaToken) return;
      dadosAtuais = { colunas: data.columns, linhas: data.rows };
      ordenacao = { col: -1, asc: !0 };
      arvoreRecolhidos = {};
      renderizarComFiltroEOrdenacao();
      if (data.avisos && data.avisos.length) {
        feedback($("relatorios-feedback").textContent + " " + data.avisos.join(" "));
      }
    } catch (e) {
      if (minhaBusca !== buscaToken) return;
      feedback("Erro: " + e.message);
    } finally {
      if (minhaBusca === buscaToken) M.hideLoading();
    }
  }

  async function buscar(rel) {
    var valores = valoresParametros(rel);
    for (var i = 0; i < (rel.params || []).length; i++) {
      var p = rel.params[i];
      if (p.obrigatorio && !valores[p.nome]) {
        feedback('Preencha o campo "' + p.label + '".');
        return;
      }
      if (p.tipo === "itemMascara" && mascaraEstado.obrigatoria) {
        var selectMascaraEl = $("relatorios-param-" + p.nome + "_mascara");
        if (!selectMascaraEl || !selectMascaraEl.value) {
          feedback("Este item possui variações de máscara — selecione uma antes de buscar.");
          return;
        }
        valores.tmasc_item_id = selectMascaraEl.value;
      }
    }
    feedback("");
    M.showLoading("Consultando " + rel.label + "...");
    var minhaBusca = ++buscaToken;
    try {
      var qsParams = new URLSearchParams(/** @type {any} */ (valores));
      qsParams.set("empresa_id", String(EMPRESA_ID));
      var qs = qsParams.toString();
      var res = await window.Mazi.fetchComTimeout(API_BASE + rel.endpoint + (qs ? "?" + qs : ""));
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Falha ao consultar.");
      if (minhaBusca !== buscaToken) return;
      dadosAtuais = { colunas: data.columns, linhas: data.rows };
      ordenacao = { col: -1, asc: !0 };
      arvoreRecolhidos = {};
      $("relatorios-busca").value = "";
      atualizarOpcoesFiltrosCliente();
      renderizarComFiltroEOrdenacao();
    } catch (e) {
      if (minhaBusca !== buscaToken) return;
      feedback("Erro: " + e.message);
    } finally {
      if (minhaBusca === buscaToken) M.hideLoading();
    }
  }

  async function abrirRelatorio(rel) {
    $("relatorios-hub").style.display = "none";
    $("relatorios-visualizacao").style.display = "block";
    $("relatorios-tituloRelatorio").textContent = rel.label;
    relatorioAtual = rel;
    dadosAtuais = { colunas: [], linhas: [] };
    ordenacao = { col: -1, asc: !0 };
    arvoreRecolhidos = {};
    mascaraEstado = { obrigatoria: !1, itemVerificado: null, token: 0 };
    itensAcumulados = [];
    $("relatorios-busca").value = "";
    buscaSoCodigo = !1;
    $("relatorios-busca").placeholder = "Buscar em qualquer coluna...";
    var toggleSoCodigo = $("relatorios-toggleSoCodigo");
    toggleSoCodigo.classList.remove("ativo");
    toggleSoCodigo.style.display = rel.filtroSoCodigo ? "" : "none";
    $("relatorios-buscaWrap").style.display = rel.ocultarBuscaGeral ? "none" : "";
    $("relatorios-btnLimpar").style.display = rel.ocultarBuscaGeral ? "none" : "";
    renderTabela([], []);
    feedback("");
    $("relatorios-resultadoWrap").classList.toggle("sem-moldura", !!rel.semMoldura);
    $("relatorios-container").classList.toggle("largo", !!rel.semMoldura);
    $("relatorios-btnImprimir").style.display = rel.imprimivelComoEstrutura ? "" : "none";
    var btnNota = $("relatorios-btnNota");
    var notaPanel = $("relatorios-notaPanel");
    notaPanel.style.display = "none";
    if (rel.nota) {
      btnNota.style.display = "";
      btnNota.onclick = function () {
        var visivel = notaPanel.style.display !== "none";
        notaPanel.style.display = visivel ? "none" : "flex";
        if (!visivel) notaPanel.innerHTML = '<i class="fa-solid fa-circle-info"></i><span>' + esc(rel.nota) + "</span>";
      };
    } else {
      btnNota.style.display = "none";
      btnNota.onclick = null;
    }
    atualizarVisibilidadeFinanceiro();
    montarFiltrosCliente(rel);
    await montarParametros(rel);
    posicionarFiltrosInline();
    if (rel.buscarAoAbrir === !1) {
      feedback("Informe os filtros desejados e clique em Buscar.");
    } else {
      buscar(rel);
    }
  }

  function voltar() {
    $("relatorios-visualizacao").style.display = "none";
    $("relatorios-hub").style.display = "block";
    $("relatorios-container").classList.remove("largo");
  }

  function corGrafico() {
    return getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#3b82f6";
  }

  function faturamentoFeedback(texto) {
    $("faturamento-feedback").textContent = texto || "";
  }

  function formatarMoedaBR(valor) {
    return (
      "R$ " +
      (Number(valor) || 0).toLocaleString("pt-BR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    );
  }

  function formatarDataBR(iso) {
    if (!iso) return "";
    var partes = String(iso).split("-");
    return partes.length === 3 ? partes[2] + "/" + partes[1] + "/" + partes[0] : iso;
  }

  async function carregarFaturamentoResumoMes(senha) {
    var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/fiscal/faturamento-resumo-mes?empresa_id=" + EMPRESA_ID, { headers: { "X-Senha-Faturamento": senha || "" } });
    if (res.status === 401) {
      var erroSenha = new Error("Senha incorreta.");
      erroSenha.senhaInvalida = !0;
      throw erroSenha;
    }
    if (!res.ok) throw new Error("HTTP " + res.status);
    return res.json();
  }

  function renderizarCardsFaturamento(dados) {
    $("faturamento-resumoProdutos").textContent = formatarMoedaBR(dados.produtos);
    $("faturamento-resumoImpostos").textContent = formatarMoedaBR(dados.impostos);
    $("faturamento-resumoFrete").textContent = formatarMoedaBR(dados.frete);
    $("faturamento-resumoOutras").textContent = formatarMoedaBR(dados.outras_despesas);
    $("faturamento-resumoTotal").textContent = formatarMoedaBR(dados.total);
    $("faturamento-resumoPeriodo").textContent = "Período: " + formatarDataBR(dados.dt_ini) + " a " + formatarDataBR(dados.dt_fim);
  }

  async function carregarFaturamentoMensal(senha) {
    var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/fiscal/faturamento-mensal?empresa_id=" + EMPRESA_ID, { headers: { "X-Senha-Faturamento": senha || "" } });
    if (res.status === 401) {
      var erroSenha = new Error("Senha incorreta.");
      erroSenha.senhaInvalida = !0;
      throw erroSenha;
    }
    if (!res.ok) throw new Error("HTTP " + res.status);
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
    var qs = new URLSearchParams({
      empresa_id: String(EMPRESA_ID),
      order_by: ordem,
      limit: "15",
    });
    if (dtIni) qs.set("dt_ini", dtIni);
    if (dtFim) qs.set("dt_fim", dtFim);
    var res = await window.Mazi.fetchComTimeout(API_BASE + endpoint + "?" + qs.toString());
    var data = await res.json();
    return data.rows || [];
  }

  function comChart(fn) {
    if (window.Chart) return !0;
    window.Mazi.carregarScript(window.Mazi.LIBS.chart).then(fn, function (e) {
      console.error(e);
    });
    return !1;
  }

  function renderizarGraficoMensal(dados) {
    if (
      !comChart(function () {
        renderizarGraficoMensal(dados);
      })
    )
      return;
    if (graficoMensal) graficoMensal.destroy();
    graficoMensal = new Chart($("faturamento-chartMensal").getContext("2d"), {
      type: "bar",
      data: {
        labels: dados.labels,
        datasets: [
          {
            label: "Faturamento",
            data: dados.valores,
            backgroundColor: corGrafico(),
          },
        ],
      },
      options: {
        responsive: !0,
        maintainAspectRatio: !1,
        plugins: {
          legend: { display: !1 },
          title: { display: !0, text: "Faturamento - últimos 12 meses" },
        },
        scales: { y: { beginAtZero: !0 } },
      },
    });
  }

  function renderizarGraficoBarra(canvasId, rows, valorIdx, titulo) {
    if (
      !comChart(function () {
        renderizarGraficoBarra(canvasId, rows, valorIdx, titulo);
      })
    )
      return;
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
        responsive: !0,
        maintainAspectRatio: !1,
        plugins: {
          legend: { display: !1 },
          title: { display: !0, text: titulo },
        },
        scales: { x: { beginAtZero: !0 } },
      },
    });
  }

  async function atualizarFaturamento() {
    faturamentoFeedback("Carregando...");
    var minhaExec = ++faturamentoToken;
    function aindaValido() {
      return minhaExec === faturamentoToken;
    }
    try {
      var dtIni = $("faturamento-dtIni").value;
      var dtFim = $("faturamento-dtFim").value;
      if (senhaFaturamentoMensal) {
        try {
          var resumoMes = await carregarFaturamentoResumoMes(senhaFaturamentoMensal);
          if (!aindaValido()) return;
          renderizarCardsFaturamento(resumoMes);
          var mensal = await carregarFaturamentoMensal(senhaFaturamentoMensal);
          if (!aindaValido()) return;
          renderizarGraficoMensal(mensal);
        } catch (eMensal) {
          if (!eMensal.senhaInvalida) throw eMensal;
          bloquearGraficoMensal("Senha incorreta.");
        }
      }
      var porValor = await carregarFaturamentoAgrupado("/api/fiscal/faturamento-por-produto", "valor", dtIni, dtFim);
      if (!aindaValido()) return;
      renderizarGraficoBarra("faturamento-chartValor", porValor, 2, "Top produtos por valor faturado");
      var porQtde = await carregarFaturamentoAgrupado("/api/fiscal/faturamento-por-produto", "qtde", dtIni, dtFim);
      if (!aindaValido()) return;
      renderizarGraficoBarra("faturamento-chartQtde", porQtde, 3, "Top produtos por quantidade faturada");
      var mascaraPorValor = await carregarFaturamentoAgrupado("/api/fiscal/faturamento-por-mascara", "valor", dtIni, dtFim);
      if (!aindaValido()) return;
      renderizarGraficoBarra("faturamento-chartMascaraValor", mascaraPorValor, 1, "Top item + máscara por valor faturado");
      var mascaraPorQtde = await carregarFaturamentoAgrupado("/api/fiscal/faturamento-por-mascara", "qtde", dtIni, dtFim);
      if (!aindaValido()) return;
      renderizarGraficoBarra("faturamento-chartMascaraQtde", mascaraPorQtde, 2, "Top item + máscara por quantidade faturada");
      faturamentoFeedback("");
    } catch (e) {
      if (!aindaValido()) return;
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
    bloquearGraficoMensal("");
  }

  function bloquearGraficoMensal(mensagemErro) {
    senhaFaturamentoMensal = null;
    if (graficoMensal) {
      graficoMensal.destroy();
      graficoMensal = null;
    }
    $("faturamento-chartMensal").style.display = "none";
    $("faturamento-resumoProtegido").style.display = "none";
    ["faturamento-resumoProdutos", "faturamento-resumoImpostos", "faturamento-resumoFrete", "faturamento-resumoOutras", "faturamento-resumoTotal"].forEach(function (id) {
      $(id).textContent = "—";
    });
    $("faturamento-resumoPeriodo").textContent = "";
    $("faturamento-mensalBloqueado").style.display = "flex";
    $("faturamento-senhaMensal").value = "";
    $("faturamento-senhaMensalErro").textContent = mensagemErro || "";
  }

  async function desbloquearGraficoMensal(ev) {
    ev.preventDefault();
    var senha = $("faturamento-senhaMensal").value;
    if (!senha) return;
    $("faturamento-senhaMensalErro").textContent = "Verificando...";
    try {
      var resumoMes = await carregarFaturamentoResumoMes(senha);
      var mensal = await carregarFaturamentoMensal(senha);
      senhaFaturamentoMensal = senha;
      renderizarCardsFaturamento(resumoMes);
      $("faturamento-resumoProtegido").style.display = "block";
      $("faturamento-senhaMensal").value = "";
      $("faturamento-senhaMensalErro").textContent = "";
      $("faturamento-mensalBloqueado").style.display = "none";
      $("faturamento-chartMensal").style.display = "block";
      renderizarGraficoMensal(mensal);
    } catch (e) {
      $("faturamento-senhaMensal").value = "";
      $("faturamento-senhaMensalErro").textContent = e.senhaInvalida ? "Senha incorreta." : "Erro: " + e.message;
    }
  }

  function imprimirRelatorioAtual() {
    if (!relatorioAtual) return;
    var colunasOriginais = dadosAtuais.colunas || [];
    var escondidas = relatorioAtual.colunasOcultas || [];
    var colunas = colunasOriginais.filter(function (c) {
      return escondidas.indexOf(c) === -1;
    });
    var linhas = modoArvore(colunasOriginais) ? linhasDaArvore(linhasFiltradas()) : linhasOrdenadas(linhasFiltradas());
    var labels = relatorioAtual.colunasLabels || {};
    var idxIndentacao = relatorioAtual.colunaIndentacao ? colunasOriginais.indexOf(relatorioAtual.colunaIndentacao) : -1;
    // Recuo pela profundidade real da ocorrência (NUM_NIVEL), não pelo LLC global do item.
    if (idxIndentacao !== -1 && colunasOriginais.indexOf("NUM_NIVEL") !== -1) idxIndentacao = colunasOriginais.indexOf("NUM_NIVEL");
    var idxCodigo = colunasOriginais.indexOf("COD_ITEM");
    var theadHtml =
      "<tr>" +
      colunas
        .map(function (c) {
          return "<th>" + esc(labels[c] || c) + "</th>";
        })
        .join("") +
      "</tr>";
    var tbodyHtml = linhas
      .map(function (linha) {
        var nivel = idxIndentacao !== -1 ? Number(linha[idxIndentacao]) || 0 : 0;
        return (
          "<tr>" +
          colunas
            .map(function (c) {
              var idxOriginal = colunasOriginais.indexOf(c);
              var valorFormatado = esc(formatarValor(linha[idxOriginal], c));
              if (idxOriginal === idxCodigo && idxIndentacao !== -1) {
                return '<td style="padding-left:' + (10 + 14 * nivel) + 'px">' + (nivel > 0 ? "&#8627; " : "") + valorFormatado + "</td>";
              }
              return "<td>" + valorFormatado + "</td>";
            })
            .join("") +
          "</tr>"
        );
      })
      .join("");
    var agora = new Date().toLocaleString("pt-BR");
    var html =
      "<!doctype html><html lang='pt-BR'><head><meta charset='UTF-8'><title>" +
      esc(relatorioAtual.label) +
      "</title><style>" +
      "@page{size:A4 landscape;margin:12mm}" +
      "body{font-family:Arial,Helvetica,sans-serif;color:#111;font-size:11px}" +
      "h1{font-size:15px;margin:0 0 2px 0}" +
      ".sub{color:#555;font-size:11px;margin-bottom:14px}" +
      "table{width:100%;border-collapse:collapse}" +
      "th,td{border-bottom:1px solid #ddd;padding:5px 6px;text-align:left}" +
      "th{background:#f2f2f2;font-size:10px;text-transform:uppercase;letter-spacing:.03em}" +
      "</style></head><body>" +
      "<h1>" +
      esc(relatorioAtual.label) +
      "</h1>" +
      "<div class='sub'>Gerado em " +
      agora +
      " · " +
      linhas.length +
      " item(ns)</div>" +
      "<table><thead>" +
      theadHtml +
      "</thead><tbody>" +
      tbodyHtml +
      "</tbody></table></body></html>";
    var janela = window.open("", "_blank");
    if (!janela) {
      alert("O navegador bloqueou a janela de impressão. Permita pop-ups pra este site e tente novamente.");
      return;
    }
    janela.document.open();
    janela.document.write(html);
    janela.document.close();
    janela.onload = function () {
      janela.focus();
      janela.print();
    };
  }

  function moedaBR(valor) {
    return (Number(valor) || 0).toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL",
    });
  }

  function numeroBR(valor) {
    return (Number(valor) || 0).toLocaleString("pt-BR", {
      maximumFractionDigits: 4,
    });
  }

  function moedaBRPrecisa(valor) {
    var n = Number(valor) || 0;
    if (n !== 0 && Math.abs(n) < 1) {
      return (
        "R$ " +
        n.toLocaleString("pt-BR", {
          minimumFractionDigits: 4,
          maximumFractionDigits: 4,
        })
      );
    }
    return moedaBR(n);
  }

  function atualizarVisibilidadeFinanceiro() {
    var btn = $("relatorios-btnFinanceiro");
    if (!btn) return;
    var temDados = !!(relatorioAtual && relatorioAtual.relatorioFinanceiro && dadosAtuais.linhas && dadosAtuais.linhas.length);
    btn.style.display = temDados ? "" : "none";
  }

  function itensRaizFinanceiro() {
    if (itensAcumulados.length) {
      return itensAcumulados.map(function (item) {
        return { cod_item: item.cod_item, quantidade: item.quantidade };
      });
    }
    var valores = valoresParametros(relatorioAtual);
    var codigo = String(valores.cod_item || "").trim();
    var quantidade = Number(valores.quantidade);
    if (!codigo || !quantidade || quantidade <= 0) return [];
    return [{ cod_item: codigo, quantidade: quantidade }];
  }

  function itensFaltaFinanceiro() {
    var colunas = dadosAtuais.colunas || [];
    var idxTipo = colunas.indexOf("TIPO_ITEM");
    var idxSaldo = colunas.indexOf("SALDO");
    var idxCod = colunas.indexOf("COD_ITEM");
    if (idxTipo === -1 || idxSaldo === -1 || idxCod === -1) return [];
    return (dadosAtuais.linhas || [])
      .filter(function (linha) {
        return linha[idxTipo] === "C" && Number(linha[idxSaldo]) < 0;
      })
      .map(function (linha) {
        return {
          cod_item: linha[idxCod],
          saldo_negativo: Math.abs(Number(linha[idxSaldo])),
        };
      });
  }

  function linhasMaquinas(itens) {
    return itens
      .map(function (item) {
        var temPreco = item.preco_unit !== null && item.preco_unit !== undefined;
        return (
          "<tr><td>" +
          esc(item.cod_item) +
          "</td><td>" +
          esc(item.descricao) +
          "</td><td class='num'>" +
          numeroBR(item.quantidade) +
          "</td><td class='num'>" +
          (temPreco ? moedaBR(item.preco_unit) : "&mdash;") +
          "</td><td class='num'>" +
          moedaBR(item.valor_total) +
          "</td></tr>"
        );
      })
      .join("");
  }

  function linhasMateriaPrima(itens) {
    return itens
      .map(function (item) {
        var um = item.um_estoque ? " " + esc(item.um_estoque) : "";
        var subiuPorLote = Number(item.qtde_comprar) > Number(item.qtde_falta);
        var refNf = item.um_nf && item.um_nf !== item.um_estoque ? "<div class='ref'>" + moedaBRPrecisa(item.preco_nf) + "/" + esc(item.um_nf) + "</div>" : "";
        return (
          "<tr><td>" +
          esc(item.cod_item) +
          "</td><td>" +
          esc(item.descricao) +
          "</td><td class='num'>" +
          numeroBR(item.qtde_falta) +
          um +
          "</td><td class='num'>" +
          (Number(item.lote_min) > 0 ? numeroBR(item.lote_min) : "&mdash;") +
          "</td><td class='num" +
          (subiuPorLote ? " destaque" : "") +
          "'>" +
          numeroBR(item.qtde_comprar) +
          um +
          "</td><td class='num'>" +
          moedaBRPrecisa(item.preco_unit) +
          refNf +
          "</td><td class='num'>" +
          moedaBR(item.valor_total) +
          "</td></tr>"
        );
      })
      .join("");
  }

  function htmlRelatorioFinanceiro(data) {
    var maquinas = data.maquinas || [];
    var fornecedores = data.fornecedores || [];
    var semPreco = data.sem_preco || [];
    var faturamento = Number(data.faturamento_total) || 0;
    var custoMp = Number(data.custo_mp_total) || 0;
    var COLS_MAQ = "<colgroup><col style='width:15%'><col style='width:43%'><col style='width:12%'><col style='width:15%'><col style='width:15%'></colgroup>";
    var COLS_MP =
      "<colgroup><col style='width:13%'><col style='width:31%'><col style='width:11%'><col style='width:9%'><col style='width:12%'><col style='width:12%'><col style='width:12%'></colgroup>";
    var CABECALHO_MP =
      "<thead><tr><th>Código</th><th>Descrição</th><th class='num'>Falta</th><th class='num'>Lote mín.</th><th class='num'>A Comprar</th><th class='num'>Preço unit.</th><th class='num'>Total</th></tr></thead>";
    var htmlMaquinas =
      "<table>" +
      COLS_MAQ +
      "<thead><tr><th>Código</th><th>Descrição</th><th class='num'>Qtde</th><th class='num'>Preço unit.</th><th class='num'>Total</th></tr></thead><tbody>" +
      linhasMaquinas(maquinas) +
      "</tbody><tfoot><tr><td colspan='4'>Faturamento total</td><td class='num'>" +
      moedaBR(faturamento) +
      "</td></tr></tfoot></table>";
    var htmlFornecedores = fornecedores.length
      ? fornecedores
          .map(function (forn) {
            return (
              "<div class='bloco'><h3>" +
              esc(forn.fornecedor) +
              "</h3><table>" +
              COLS_MP +
              CABECALHO_MP +
              "<tbody>" +
              linhasMateriaPrima(forn.itens || []) +
              "</tbody><tfoot><tr><td colspan='6'>Subtotal do fornecedor</td><td class='num'>" +
              moedaBR(forn.subtotal) +
              "</td></tr></tfoot></table></div>"
            );
          })
          .join("") +
        "<div class='total-geral'>Custo total de matérias-primas: " +
        moedaBR(custoMp) +
        "</div>"
      : "<p class='vazio'>Nenhuma matéria-prima em falta.</p>";
    var htmlSemPreco = semPreco.length
      ? "<h2>Sem preço cadastrado</h2><p class='nota'>Não há nota fiscal de entrada histórica para estes itens — o custo abaixo não entra no total.</p>" +
        "<table>" +
        COLS_MP +
        CABECALHO_MP +
        "<tbody>" +
        semPreco
          .map(function (item) {
            var um = item.um_estoque ? " " + esc(item.um_estoque) : "";
            return (
              "<tr><td>" +
              esc(item.cod_item) +
              "</td><td>" +
              esc(item.descricao) +
              "</td><td class='num'>" +
              numeroBR(item.qtde_falta) +
              um +
              "</td><td class='num'>" +
              (Number(item.lote_min) > 0 ? numeroBR(item.lote_min) : "&mdash;") +
              "</td><td class='num'>" +
              numeroBR(item.qtde_comprar) +
              um +
              "</td><td class='num'>&mdash;</td><td class='num'>&mdash;</td></tr>"
            );
          })
          .join("") +
        "</tbody></table>"
      : "";
    return (
      "<!doctype html><html lang='pt-BR'><head><meta charset='UTF-8'><title>Relatório Financeiro de Produção</title><style>" +
      "@page{size:A4 portrait;margin:14mm}" +
      "body{font-family:Arial,Helvetica,sans-serif;color:#111;font-size:11px;max-width:182mm;margin:0 auto;padding:8mm}" +
      "@media print{body{max-width:none;margin:0;padding:0}}" +
      "h1{font-size:16px;margin:0 0 2px 0}" +
      "h2{font-size:13px;margin:20px 0 6px 0;border-bottom:2px solid #333;padding-bottom:3px}" +
      "h3{font-size:12px;margin:0 0 4px 0}" +
      ".sub{color:#555;font-size:11px;margin-bottom:12px}" +
      ".bloco{page-break-inside:avoid;margin-bottom:12px}" +
      "table{width:100%;table-layout:fixed;border-collapse:collapse;margin-bottom:6px}" +
      "th,td{border-bottom:1px solid #ddd;padding:4px 6px;text-align:left;overflow-wrap:break-word}" +
      "th{background:#f2f2f2;font-size:10px;text-transform:uppercase;letter-spacing:.03em}" +
      "td.num,th.num{text-align:right}" +
      "tfoot td{font-weight:bold;background:#fafafa;border-top:1px solid #999}" +
      ".total-geral{text-align:right;font-weight:bold;font-size:12px;margin:8px 0 4px 0}" +
      ".vazio{color:#555;font-style:italic}" +
      ".nota{color:#555;font-size:10px;margin:0 0 6px 0}" +
      ".ref{color:#666;font-size:9px;font-weight:normal}" +
      "td.destaque{font-weight:bold;background:#fff4d6}" +
      "</style></head><body>" +
      "<h1>GERENCIADOR MAZI — Relatório Financeiro de Produção</h1>" +
      "<div class='sub'>Gerado em " +
      new Date().toLocaleString("pt-BR") +
      "</div>" +
      "<h2>Faturamento Esperado</h2>" +
      htmlMaquinas +
      "<h2>Custo de Matérias-Primas a Comprar</h2>" +
      htmlFornecedores +
      htmlSemPreco +
      "</body></html>"
    );
  }

  async function gerarRelatorioFinanceiro() {
    if (!relatorioAtual) return;
    var raiz = itensRaizFinanceiro();
    if (!raiz.length) {
      feedback("Informe o item e a quantidade (ou adicione itens à lista) antes de gerar o relatório financeiro.");
      return;
    }
    feedback("");
    var janela = window.open("", "_blank");
    if (!janela) {
      feedback("O navegador bloqueou a janela do relatório. Permita pop-ups pra este site e tente novamente.");
      return;
    }
    janela.document.write(
      "<!DOCTYPE html><html><head><meta charset='utf-8'><title>Relatório Financeiro</title></head><body style='font-family:sans-serif;padding:24px'>Gerando relatório financeiro...</body></html>",
    );
    M.showLoading("Gerando relatório financeiro...");
    try {
      var qs = new URLSearchParams({
        empresa_id: String(EMPRESA_ID),
        itens_raiz: JSON.stringify(raiz),
        itens_falta: JSON.stringify(itensFaltaFinanceiro()),
      });

      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/ppcp/relatorio-financeiro?" + qs.toString());
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Falha ao gerar o relatório financeiro.");
      janela.document.open();
      janela.document.write(htmlRelatorioFinanceiro(data));
      janela.document.close();
      janela.onload = function () {
        janela.focus();
        janela.print();
      };
    } catch (e) {
      janela.close();
      feedback("Erro: " + e.message);
    } finally {
      M.hideLoading();
    }
  }

  // Cabeçalho compacto: quando um relatório (qualquer painel filho do container, exceto o hub) fica
  // visível, move o conteúdo da sua .relatorios-toolbar para a linha do H1:
  // [Voltar] Relatório <h2 do relatório> ... [demais botões]. Ao voltar ao hub, devolve tudo à
  // toolbar. Os elementos são movidos, não clonados: ids e listeners continuam valendo, e cada
  // módulo segue só alternando style.display do próprio painel.
  function ligarCabecalhoCompacto() {
    var container = $("relatorios-container");
    var header = $("relatorios-header");
    if (!container || !header || !window.MutationObserver) return;
    var h1 = header.querySelector("h1");
    var tituloH1 = h1.querySelector("span");
    var movido = null;

    function paineis() {
      return Array.prototype.filter.call(container.children, function (el) {
        return el.tagName === "DIV" && el.id && el.id !== "relatorios-hub";
      });
    }

    function descer() {
      if (!movido) return;
      movido.itens.forEach(function (el) {
        el.classList.remove("rel-acao-1");
        movido.toolbar.appendChild(el);
      });

      tituloH1.textContent = "Relatórios";
      header.classList.remove("com-relatorio");
      movido = null;
    }

    function subir(painel) {
      var toolbar = painel.querySelector(":scope > .relatorios-toolbar");
      if (!toolbar) return;
      var itens = Array.prototype.slice.call(toolbar.children);
      var primeiraAcao = true;
      itens.forEach(function (el) {
        if (el.tagName === "H2") {
          h1.after(el);
        } else if (el.tagName === "BUTTON" && /btnVoltar$/.test(el.id)) {
          header.insertBefore(el, h1);
        } else {
          if (primeiraAcao) el.classList.add("rel-acao-1");
          primeiraAcao = false;
          header.appendChild(el);
        }
      });

      tituloH1.textContent = "Relatório";
      header.classList.add("com-relatorio");
      movido = { toolbar: toolbar, painel: painel, itens: itens };
    }

    function sincronizar() {
      var aberto = paineis().filter(function (p) {
        return p.style.display !== "none";
      })[0];

      if (movido && aberto === movido.painel) return;
      descer();
      if (aberto) subir(aberto);
    }

    var obs = new MutationObserver(sincronizar);

    paineis().forEach(function (p) {
      obs.observe(p, { attributes: true, attributeFilter: ["style"] });
    });
    sincronizar();
  }

  function montar() {
    M = window.Mazi;
    montarHub();
    ligarCabecalhoCompacto();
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
    $("relatorios-btnImprimir").addEventListener("click", imprimirRelatorioAtual);
    $("relatorios-btnFinanceiro").addEventListener("click", gerarRelatorioFinanceiro);
    $("faturamento-btnVoltar").addEventListener("click", voltarFaturamento);
    $("faturamento-btnAtualizar").addEventListener("click", atualizarFaturamento);
    $("faturamento-formSenhaMensal").addEventListener("submit", desbloquearGraficoMensal);
    $("relatorios-fecharModalDemandas").addEventListener("click", function () {
      $("relatorios-modalDemandas").classList.remove("aberto");
    });
    $("relatorios-modalDemandas").addEventListener("click", function (e) {
      if (e.target === e.currentTarget) e.currentTarget.classList.remove("aberto");
    });
    $("ordens-fecharModal").addEventListener("click", function () {
      $("ordens-modalInfo").classList.remove("aberto");
    });
    $("ordens-modalInfo").addEventListener("click", function (e) {
      if (e.target === e.currentTarget) e.currentTarget.classList.remove("aberto");
    });
    $("pdcompra-fecharModalInfo").addEventListener("click", function () {
      $("pdcompra-modalInfo").classList.remove("aberto");
    });
    $("pdcompra-modalInfo").addEventListener("click", function (e) {
      if (e.target === e.currentTarget) e.currentTarget.classList.remove("aberto");
    });
  }

  function ativar() {}
  function desativar() {}
  return { montar: montar, ativar: ativar, desativar: desativar };
})();

window.Janelas = window.Janelas || {};
window.Janelas.relatorios = (function () {
  // Se a pagina foi aberta via http(s) (servida pelo proprio oracle_server.py em "/"),
  // usa caminho relativo - assim funciona em qualquer porta/maquina (TESTE=3000, PROD=1666).
  // So cai no fallback fixo se o arquivo for aberto direto (file://); ajuste a porta abaixo
  // se abrir assim e o servidor não estiver em 8000.
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var EMPRESA_ID = window.Mazi.empresaId();
  function hojeISO() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function primeiroDiaMesesAtrasISO(quantidade) {
    var hoje = new Date();
    var d = new Date(hoje.getFullYear(), hoje.getMonth() - quantidade, 1);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-01";
  }

  // Opcoes do filtro "Deposito" do Extrato de Item (value = ID do almoxarifado).
  async function carregarOpcoesAlmoxarifados() {
    var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/estoque/almoxarifados?empresa_id=" + window.Mazi.empresaId());
    var data = await res.json();
    var opcoes = [{ value: "", label: "Todos" }];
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
      semMoldura: true,
      // Colunas com duplo-clique pra abrir as ordens de fabricacao ou os
      // pedidos de compra em aberto do item (ver abrirModalItemOrigem) -
      // usa o modal generico "-modalInfo" de Ordens/Pedidos de Compra,
      // escolhido pela PROCEDENCIA do item (Comprado x Fabricado/Terceirizado).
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
      // Linha extra acima do cabeçalho normal, agrupando colunas relacionadas.
      // Colunas fora deste mapa (código/descrição)
      // ficam com a célula do grupo em branco.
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
      // PROCEDENCIA só existe nos dados para alimentar o filtro de
      // Comprado/Fabricado abaixo - não faz sentido como coluna visivel.
      // MASCARA e' mostrada como badge inline na coluna de descricao.
      nota: "O MPS exibe apenas itens com movimentação (estoque, ordens ou demandas) registrada na view MAZ_PLANEJAMENTO_PRODUCAO_VW. Itens sem nenhuma movimentação não aparecem aqui — use 'Dados de Planejamento' para ver o cadastro completo de todos os itens.",
      colunasOcultas: ["PROCEDENCIA", "MASCARA"],
      badgeInlineDescricao: ["MASCARA"],
      // Classificacao (statusMps) e colunas que ganham fundo colorido por
      // status - só uma cor por linha (a mais grave vence, ver statusMps).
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
      filtroSoCodigo: true,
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
      filtroSoCodigo: true,
      linhaClicavel: true,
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
          obrigatorio: true,
        },
        {
          nome: "quantidade",
          label: "Quantidade desejada",
          tipo: "number",
          obrigatorio: true,
          padrao: 1,
          inteiro: true,
        },
      ],
      buscarAoAbrir: false,
      ocultarBuscaGeral: true,
      semMoldura: true,
      imprimivelComoEstrutura: true,
      relatorioFinanceiro: true,
      colunaIndentacao: "NUM_LLC",
      // Modo alternativo (Adicionar/Calcular): monta uma lista de varios
      // itens+quantidade digitados um a um (sem explodir a estrutura de
      // nenhum deles) e calcula a posicao de todos juntos de uma vez - ver
      // itensAcumulados/adicionarItemAcumulado/calcularItensAcumulados.
      permiteMultiplosItens: true,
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
      // TIPO_ITEM só existe pra alimentar o filtro Fabricados/Comprados
      // abaixo - não faz sentido como coluna visivel (mesmo padrao da
      // PROCEDENCIA do relatorio MPS).
      colunasOcultas: ["TIPO_ITEM"],
      statusFn: statusPosicaoEstrutura,
      statusColunas: {
        critico: ["SALDO"],
        atencao: ["ESTOQUE", "OF", "OC"],
      },
      filtrosCliente: [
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
            if (!valor) return true;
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
            if (!valor) return true;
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
      filtroSoCodigo: true,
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
        {
          nome: "num_nf",
          label: "Buscar por número da NF...",
          tipo: "busca",
        },
        { nome: "dt_ini", label: "De", tipo: "date", padrao: "1900-01-01" },
        { nome: "dt_fim", label: "Até", tipo: "date" },
      ],
      buscarAoAbrir: false,
      ocultarBuscaGeral: true,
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
        {
          nome: "num_nf",
          label: "Buscar por número da NF...",
          tipo: "busca",
        },
        { nome: "dt_ini", label: "De", tipo: "date", padrao: "1900-01-01" },
        { nome: "dt_fim", label: "Até", tipo: "date" },
      ],
      buscarAoAbrir: false,
      ocultarBuscaGeral: true,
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
      // ITEMPR_ID/TMASC_ITEM_ID só existem pra identificar o item no clique
      // da linha (abre o perfil detalhado) - não fazem sentido como coluna.
      colunasOcultas: ["ITEMPR_ID", "TMASC_ITEM_ID"],
      linhaClicavelPerfilItem: true,
    },
    {
      id: "suprimentosFaltas",
      grupo: "Suprimentos",
      label: "Lista de Faltas (Compra)",
      endpoint: "/api/suprimentos/faltas-listar",
      colunasLabels: {
        DATA_SOLICITACAO: "Data Solicitação",
        COD_ITEM: "Código",
        DESC_ITEM: "Item",
        QTD_FALTA: "Qtd. Falta",
        NUM_ORDEM: "Ordem",
        // "PROCV" contra as ordens abertas do ERP feito no backend - veja
        // statusFaltasCompra/FALTAS_API_URL: "-" quando o numero de ordem
        // que veio da Lista de Faltas não bate com nenhuma ordem aberta.
        ORDEM_DESCRICAO: "Descrição",
        QTD_ESTOQUE: "Qtd. Estoque",
        SOLICITACAO: "Observação",
        PREVISAO_CHEGADA: "Previsão Chegada",
        CHEGOU: "Chegou",
        DATA_CHEGADA: "Data Chegada",
      },
      // STATUS continua vindo da API (necessario pro filtro "Status" abaixo,
      // igual ao app original da Lista de Faltas) mas não faz sentido como
      // coluna visivel - mesmo padrao de PROCEDENCIA/TIPO_ITEM em outros
      // relatorios. CHEGOU tambem fica oculta mas continua vindo da API -
      // o filtro "Previsão: Atrasada" abaixo usa ela (ver aplicar). DATA_
      // CHEGADA não e' usada por nenhum filtro, mas fica oculta em vez de
      // removida do backend por ser trivial (ver STATUS acima). ID só serve
      // pra identificar a falta ao atualizar (ver linhaClicavelFaltas).
      colunasOcultas: ["ID", "STATUS", "CHEGOU", "DATA_CHEGADA"],
      // Clique na linha abre um modal pra atualizar previsão/observação/
      // marcar chegou (POST /api/suprimentos/faltas-atualizar, que por sua
      // vez chama o atualizar.asp do app original da Lista de Faltas) - ver
      // abrirModalFalta. só "atualizar": nunca cria, exclui, ou desmarca
      // "chegou" (isso exige usuário/senha protegidos no app original).
      linhaClicavelFaltas: true,
      statusFn: statusFaltasCompra,
      statusColunas: {
        "sem-ordem": ["NUM_ORDEM", "ORDEM_DESCRICAO"],
      },
      // Mesmos filtros do app original da Lista de Faltas (C:\...\Faltas\js\
      // app.js, aplicarFiltros()) - aqui client-side, sobre os dados ja
      // carregados (ver filtrosCliente/montarFiltrosCliente), ja que e' a
      // mesma fonte de dados e o volume e' pequeno.
      filtrosCliente: [
        {
          nome: "previsao",
          tipo: "select",
          label: "Previsão",
          opcoes: [
            { value: "", label: "Todas" },
            { value: "com", label: "Com previsão" },
            { value: "sem", label: "Sem previsão" },
            { value: "atrasada", label: "Atrasada" },
          ],
          aplicar: function (linha, colunas, valor) {
            if (!valor) return true;
            var previsao = linha[colunas.indexOf("PREVISAO_CHEGADA")];
            if (valor === "com") return !!previsao;
            if (valor === "sem") return !previsao;
            if (valor === "atrasada") {
              var chegou = linha[colunas.indexOf("CHEGOU")] === "Sim";
              if (!previsao || chegou) return false;
              var prev = parseIsoFaltas(previsao);
              var hoje = new Date();
              hoje.setHours(0, 0, 0, 0);
              return !!(prev && prev < hoje);
            }
            return true;
          },
        },
        {
          nome: "status",
          tipo: "select",
          label: "Status",
          opcoes: [
            { value: "", label: "Pendentes (aguardando)" },
            { value: "enviado", label: "Aguardando Previsão (PCP)" },
            { value: "previsao_ok", label: "Aguardando Recebimento" },
            { value: "recebido", label: "Recebido" },
          ],
          // Igual ao app original: "Pendentes" (opcao padrao/vazia) mostra
          // tudo que ainda não chegou, em vez de literalmente "todos".
          aplicar: function (linha, colunas, valor) {
            var status = linha[colunas.indexOf("STATUS")];
            if (!valor) return status !== "recebido";
            return status === valor;
          },
        },
      ],
    },
    {
      id: "suprimentosEstoqueAnalise",
      grupo: "Suprimentos",
      label: "Análise de Estoque",
      // Painel próprio, implementado em relatorios-estoque.js.
      dashboard: "estoqueAnalise",
    },
    {
      id: "suprimentosExtratoItem",
      grupo: "Suprimentos",
      label: "Extrato de Item",
      endpoint: "/api/estoque/extrato-item",
      params: [
        {
          nome: "cod_item",
          label: "Buscar item para ver o extrato.",
          tipo: "itemMascara",
          obrigatorio: true,
          // Qualquer item (nao so os com estrutura, que e' o padrao do itemMascara).
          endpointSugestoes: "/api/estoque/itens-sugestao",
        },
        { nome: "dt_ini", label: "De", tipo: "date" },
        { nome: "dt_fim", label: "Até", tipo: "date" },
        {
          nome: "almox_id",
          label: "Depósito",
          tipo: "select",
          carregarOpcoes: carregarOpcoesAlmoxarifados,
        },
      ],
      buscarAoAbrir: false,
      ocultarBuscaGeral: true,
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
      // TIPO_MOV so alimenta a cor da linha (E entrada / S saida / T transferencia).
      colunasOcultas: ["TIPO_MOV"],
      colunasTexto: ["DOCUMENTO"],
      colunasMoeda: ["CUSTO_MED", "SALDO_VLR"],
      linhaClasseFn: function (linha, colunas) {
        var tipo = linha[colunas.indexOf("TIPO_MOV")];
        if (tipo === "E") return "linha-mov-entrada";
        if (tipo === "S") return "linha-mov-saida";
        if (tipo === "T") return "linha-mov-transf";
        return null;
      },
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
        btn.innerHTML = '<i class="fa-solid ' + (rel.dashboard ? "fa-chart-column" : "fa-table") + '"></i> ' + rel.label;
        btn.addEventListener("click", function () {
          if (rel.dashboard === "estoqueAnalise") {
            window.RelatorioEstoque.abrir();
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

  var dadosAtuais = { colunas: [], linhas: [] };
  var buscaToken = 0;
  var itemOrigemToken = 0;
  // Token unico do modal compartilhado (relatorios-modalDemandas): Demandas da Ordem e Perfil do
  // Item escrevem nos MESMOS elementos, entao uma resposta atrasada de um nao pode sobrescrever o
  // render do outro.
  var modalDemandasToken = 0;
  var ordenacao = { col: -1, asc: true };
  var relatorioAtual = null;
  var buscaSoCodigo = false;
  var filtrosClienteValores = {};
  // Estado do parametro tipo "itemMascara" (ver montarParametros/buscar) -
  // guarda se o item digitado tem variacoes de mascara cadastradas, pra
  // obrigar a escolha de uma antes de deixar buscar (estoque/OF/OC do item
  // raiz variam por configuracao).
  var mascaraEstado = { obrigatoria: false, itemVerificado: null, token: 0 };
  // Lista de itens acumulados pelo botao "Adicionar" (modo Adicionar/
  // Calcular, ver permiteMultiplosItens) - cada item {cod_item, quantidade,
  // tmasc_item_id, mascaraLabel}.
  var itensAcumulados = [];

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
    var relCfg = relatorioAtual || {};
    // Colunas numericas que devem aparecer como texto puro (ex.: numero de documento).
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
  // Classificacao de status do MPS - compartilhada pelo destaque visual
  // (fundo colorido) e pelo filtro "Status", pra não ter a regra duplicada.
  // Só uma categoria por linha, nesta ordem de prioridade (a mais grave
  // primeiro):
  //   critico       - projecao de estoque negativa OU cobertura < 0,5 mes
  //                   (risco de ruptura).
  //   atencao       - o sistema calculou que precisa produzir/comprar
  //                   (Nec. Prod. Politica > 0) mas não ha nenhuma ordem em
  //                   aberto ainda - gap de planejamento, ninguem tomou acao.
  //   excedente     - cobertura confortavel (> 5 meses) e AINDA ASSIM ha
  //                   ordem em aberto - possivel excesso, vale revisar se a
  //                   ordem e' realmente necessaria.
  //   sem-parametro - não tem Cons. Medio cadastrado (Cobertura Mes fica
  //                   nula), entao o item não cai em nenhuma das regras
  //                   acima mesmo que devesse - sinaliza cadastro incompleto.
  //   null          - nenhuma das situacoes acima (linha "normal").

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
  // Status do relatorio "Posicao de Planejamento por Estrutura" - só duas
  // categorias (a mais grave vence):
  //   critico  - Saldo negativo mesmo somando Estoque+OF+OC: falta de
  //              verdade, precisa de uma NOVA ordem/pedido.
  //   atencao  - Saldo positivo, mas só porque o Estoque sozinho não
  //              cobre a necessidade - a cobertura depende de uma OF/OC que
  //              ja existe mas ainda não chegou. não aparece em "com
  //              faltas" (o saldo fecha), mas vale cobrar essa ordem, senão
  //              vira falta se ela atrasar.
  function statusPosicaoEstrutura(linha, colunas) {
    var necessidade = valorNumericoBruto(linha[colunas.indexOf("NECESSIDADE")]) || 0;
    var estoque = valorNumericoBruto(linha[colunas.indexOf("ESTOQUE")]) || 0;
    var saldo = valorNumericoBruto(linha[colunas.indexOf("SALDO")]);
    if (saldo !== null && saldo < 0) return "critico";
    if (saldo !== null && estoque < necessidade) return "atencao";
    return null;
  }

  // Faltas de Compra - ORDEM_DESCRICAO vem de um "PROCV" feito no backend
  // contra as ordens abertas do ERP (ver /api/suprimentos/faltas-listar):
  // "-" significa que o numero de ordem que veio da Lista de Faltas (sistema
  // externo) não bateu com nenhuma ordem aberta - sinaliza pra conferir se a
  // falta ainda faz sentido.
  function statusFaltasCompra(linha, colunas) {
    var idxDesc = colunas.indexOf("ORDEM_DESCRICAO");
    if (idxDesc === -1) return null;
    return linha[idxDesc] === "-" ? "sem-ordem" : null;
  }

  // O backend (/api/suprimentos/faltas-listar) já converte as datas da Lista
  // de Faltas (originalmente DD/MM/AA) para ISO (YYYY-MM-DD), pro front
  // ordenar/exibir certo (ver _faltas_data_iso no oracle_server.py) - por
  // isso os valores que chegam aqui (PREVISAO_CHEGADA/DATA_CHEGADA) já vem
  // em ISO, não em BR.
  function parseIsoFaltas(str) {
    if (!str) return null;
    var partes = String(str).split("-");
    if (partes.length !== 3) return null;
    var y = Number(partes[0]);
    var m = Number(partes[1]);
    var d = Number(partes[2]);
    if (!d || !m || !y) return null;
    return new Date(y, m - 1, d);
  }

  function brFromIsoFaltas(iso) {
    var partes = String(iso || "").split("-");
    if (partes.length !== 3) return "";
    return partes[2] + "/" + partes[1] + "/" + partes[0].slice(2);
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

  function renderTabela(colunasOriginais, linhas) {
    var theadRow = $("relatorios-theadRow");
    var tbody = $("relatorios-tbody");
    theadRow.innerHTML = "";
    tbody.innerHTML = "";
    colunasOriginais = colunasOriginais || [];
    var escondidas = (relatorioAtual && relatorioAtual.colunasOcultas) || [];
    // colunasOriginais/linha mantem TODAS as colunas que vieram da API (inclusive
    // as escondidas, usadas só pelos filtros); colunas abaixo e' só o que e'
    // exibido - os indices de ordenacao/click continuam sendo os originais.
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
    var idxFaltasId = relatorioAtual && relatorioAtual.linhaClicavelFaltas ? colunasOriginais.indexOf("ID") : -1;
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
    (linhas || []).forEach(function (linha) {
      var tr = document.createElement("tr");
      var classeLinha = relatorioAtual && typeof relatorioAtual.linhaClasseFn === "function" ? relatorioAtual.linhaClasseFn(linha, colunasOriginais) : null;
      if (classeLinha) tr.classList.add(classeLinha);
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
        var numBruto = valorNumericoBruto(val);
        if (numBruto !== null && numBruto < 0 && !ehColunaIdentificadora(col)) {
          td.classList.add("valor-negativo");
        }
        if (colunasDestaque.indexOf(col) !== -1) td.classList.add("celula-status-" + status);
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
      if (idxFaltasId !== -1 && linha[idxFaltasId] != null) {
        tr.classList.add("linha-grupo");
        tr.title = "Clique para atualizar esta falta (previsão/observação/chegou)";
        tr.addEventListener("click", function () {
          abrirModalFalta(linha, colunasOriginais);
        });
      }
      tbody.appendChild(tr);
    });
  }

  function tipoItemLabel(tp) {
    return tp === "C" ? "Comprado" : tp === "T" ? "Terceirizado" : tp === "F" ? "Fabricado" : tp || "—";
  }

  async function abrirModalDemandas(numOrdem) {
    $("relatorios-modalDemandasTitulo").innerHTML = '<i class="fa-solid fa-diagram-project" style="color:var(--accent)"></i> Demandas da Ordem ' + esc(numOrdem);
    $("relatorios-modalDemandasBody").innerHTML = "<p>Carregando...</p>";
    $("relatorios-modalDemandas").classList.add("aberto");
    var minhaChamada = ++modalDemandasToken;
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/ppcp/ordem-demandas?num_ordem=" + encodeURIComponent(numOrdem) + "&empresa_id=" + EMPRESA_ID);
      var data = await res.json();
      if (minhaChamada !== modalDemandasToken) return; // outro clique ja trocou o modal - descarta resposta atrasada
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

  // Labels dos parametros de planejamento (bloco PARAM do con_perfil.MKQ
  // original) - ordem de exibicao segue a mesma da tela original.
  var PERFIL_ITEM_PARAM_LABELS = [
    { col: "TP_PLAN", label: "Tipo Planejamento" },
    { col: "TEMPO_REP", label: "Tempo Reposição", sufixo: " dias" },
    { col: "TEMPO_SEG", label: "Tempo Segurança", sufixo: " dias" },
    { col: "AGRUPAMENTO", label: "Agrup Demandas", sufixo: " dias" },
    { col: "COB_SEG", label: "Cobertura Segurança", sufixo: " dias" },
    { col: "CONSUMO_MEDIO", label: "Consumo Médio (mensal)", comUnidade: true },
    { col: "ESTQ_SEG", label: "Estoque Segurança", comUnidade: true },
    { col: "LOTE_MIN", label: "Lote Mínimo", comUnidade: true },
    { col: "LOTE_MULT", label: "Lote Múltiplo", comUnidade: true },
  ];

  // Perfil do item: portado de OTM/queries/cli/ppcp/con_perfil.MKQ (ver
  // /api/perfil-item/detalhe no backend) - abre ao clicar numa linha do
  // relatorio "Perfil do Item (por Plano)".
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
      if (minhaChamada !== modalDemandasToken) return; // outro clique ja trocou o modal - descarta resposta atrasada
      $("relatorios-modalDemandasBody").innerHTML = renderModalPerfilItem(data, codItem, descItem);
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
    html += '<button type="button" class="perfil-item-toggle" id="perfilItemToggleParamResumo">' + '<i class="fa-solid fa-chevron-down"></i> Parâmetros e Resumo</button>';
    html += '<div class="perfil-item-conteudo" id="perfilItemConteudoParamResumo">';
    html += '<div style="display:flex;gap:20px;flex-wrap:wrap;margin-top:10px">';

    // Parametros de planejamento
    html += '<div style="flex:1;min-width:260px">';
    html += '<div class="filtros-titulo" style="margin-bottom:6px"><i class="fa-solid fa-sliders"></i> Parâmetros</div>';
    if (!param) {
      html += '<div class="vazio-aviso">Item não encontrado neste plano.</div>';
    } else {
      html += '<table class="comp-tabela" style="border:none;border-radius:0;margin:0;width:100%">';
      PERFIL_ITEM_PARAM_LABELS.forEach(function (p) {
        var val = param[paramCol.indexOf(p.col)];
        // "dias" sao sempre inteiros (sem casas decimais); as quantidades
        // (comUnidade) seguem o mesmo padrao do con_perfil.MKQ original
        // (otm_edt_nro(x,4) - 4 casas decimais, não as 2 do formatarValor
        // generico usado no resto do relatorio).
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

    // Resumo (Natureza x Quantidade)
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
    html += "</div>"; // fim flex
    html += "</div>"; // fim perfil-item-conteudo
    html += "</div>"; // fim perfil-item-secao

    // Linha do tempo (SALDO INICIAL + demandas/ordens, com saldo projetado)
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
        html +=
          "<tr" +
          estiloLinha +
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

  // Labels amigaveis pros tipos da MAZ_PLANEJAMENTO_PRODUCAO_VW usados no
  // drill-down (mesma fonte dos totais Ordens/Demandas do MPS).
  var TIPO_PLANEJAMENTO_LABEL = {
    ORD: "Ordem de Fabricação",
    PDC: "Pedido de Compra",
    PDV_LIB: "Pedido de Venda (Liberado)",
    PDV_BLQ: "Pedido de Venda (Bloqueado)",
    DEM: "Demanda de Componente (ordem de outro item)",
  };

  // Duplo-clique nas colunas "Ordens"/"Demandas" do MPS. "Ordens" mostra de
  // onde vem o suprimento do proprio item (ordem de fabricacao ou pedido de
  // compra); "Demandas" mostra quem esta pedindo o item (pedido de venda +
  // ordens de fabricacao de OUTROS itens que o consomem como componente).
  // O modal usado (Ordens x Pedidos de Compra) segue a procedencia do item
  // nos dois casos. Reaproveita os modais genericos "ordens-modalInfo"/
  // "pdcompra-modalInfo" (movidos em index.html pra fora das .janela de
  // origem, senão ficariam escondidos com outra janela ativa).
  async function abrirModalItemOrigem(codItem, itemDesc, procedencia, coluna) {
    var comprado = procedencia === "C";
    var ehDemanda = coluna === "PEDIDOS_VENDA";
    var modalId = comprado ? "pdcompra-modalInfo" : "ordens-modalInfo";
    var bodyId = comprado ? "pdcompra-modalInfoBody" : "ordens-modalBody";
    var tituloId = comprado ? "pdcompra-modalInfoTitulo" : "ordens-modalInfoTitulo";
    var tipos = ehDemanda ? ["PDV_LIB", "PDV_BLQ", "DEM"] : comprado ? ["PDC"] : ["ORD"];
    var tituloTipo = ehDemanda ? "Demandas do Item" : comprado ? "Pedidos de Compra em Aberto" : "Ordens de Fabricação Abertas";
    var iconeTitulo = ehDemanda ? "fa-diagram-project" : comprado ? "fa-cart-shopping" : "fa-clipboard-list";
    // Usa o cabecalho do modal (em vez de repetir o titulo dentro do corpo) -
    // some' sozinho quando o usuario abrir o botao de "Informacoes do
    // Relatorio" original de Ordens/Pedidos de Compra depois (eles resetam
    // esse titulo pro padrao antes de mostrar o conteudo deles).
    var minhaChamada = ++itemOrigemToken;
    $(tituloId).innerHTML = '<i class="fa-solid ' + iconeTitulo + '" style="color:var(--accent)"></i> ' + esc(tituloTipo) + " — " + esc(codItem);
    $(bodyId).innerHTML = "<p>Carregando...</p>";
    $(modalId).classList.add("aberto");
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/ppcp/item-linhas-planejamento?cod_item=" + encodeURIComponent(codItem) + "&tipos=" + tipos.join(",") + "&empresa_id=" + EMPRESA_ID);
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Falha ao consultar.");
      if (minhaChamada !== itemOrigemToken) return; // outro duplo-clique ja abriu/trocou o modal - descarta esta resposta atrasada
      $(bodyId).innerHTML = renderListaItemOrigem(data, itemDesc);
    } catch (e) {
      if (minhaChamada !== itemOrigemToken) return;
      $(bodyId).innerHTML = "<p>Erro: " + esc(e.message) + "</p>";
    }
  }

  // Modal "Atualizar Falta" (relatorio Lista de Faltas (Compra), ver
  // linhaClicavelFaltas) - só cobre atualizar (previsao/observacao/marcar
  // chegou), nunca criar/excluir/desmarcar chegou (ver comentario no backend
  // em /api/suprimentos/faltas-atualizar).
  var faltaModalId = null;
  var faltaModalQtdOriginal = "";

  function fecharModalFalta() {
    $("relatorios-modalFalta").classList.remove("aberto");
    faltaModalId = null;
  }

  function abrirModalFalta(linha, colunas) {
    var idx = function (nome) {
      return colunas.indexOf(nome);
    };
    faltaModalId = linha[idx("ID")];
    var codItem = idx("COD_ITEM") !== -1 ? linha[idx("COD_ITEM")] : "";
    var descItem = idx("DESC_ITEM") !== -1 ? linha[idx("DESC_ITEM")] : "";
    var previsao = (idx("PREVISAO_CHEGADA") !== -1 && linha[idx("PREVISAO_CHEGADA")]) || "";
    var obs = (idx("SOLICITACAO") !== -1 && linha[idx("SOLICITACAO")]) || "";
    var chegou = idx("CHEGOU") !== -1 && linha[idx("CHEGOU")] === "Sim";
    var dataChegada = (idx("DATA_CHEGADA") !== -1 && linha[idx("DATA_CHEGADA")]) || "";
    var qtdFalta = idx("QTD_FALTA") !== -1 && linha[idx("QTD_FALTA")] != null ? String(linha[idx("QTD_FALTA")]).replace(",", ".") : "";
    faltaModalQtdOriginal = qtdFalta;
    $("relatorios-modalFaltaTitulo").innerHTML = '<i class="fa-solid fa-truck-field" style="color:var(--accent)"></i> Atualizar Falta — ' + esc(codItem) + (descItem ? " — " + esc(descItem) : "");
    var html =
      '<div class="dataline" style="margin-bottom:12px">' +
      "<label>Qtd. em falta</label>" +
      '<input type="number" id="relatorios-modalFalta-qtd" min="0" step="any" value="' +
      esc(qtdFalta) +
      '" style="width:110px" />' +
      "</div>" +
      '<div class="dataline" style="margin-bottom:12px">' +
      "<label>Previsão de chegada</label>" +
      '<input type="date" id="relatorios-modalFalta-previsao" value="' +
      esc(previsao) +
      '" />' +
      "</div>" +
      '<div class="dataline" style="margin-bottom:12px">' +
      "<label>Observação</label>" +
      '<input type="text" id="relatorios-modalFalta-obs" value="' +
      esc(obs) +
      '" style="flex:1;min-width:220px" />' +
      "</div>";
    html += chegou
      ? '<p style="color:var(--text2);font-size:.9rem">Já marcado como chegado' + (dataChegada ? " em " + esc(brFromIsoFaltas(dataChegada)) : "") + ".</p>"
      : '<label class="dataline" style="cursor:pointer"><input type="checkbox" id="relatorios-modalFalta-chegou" /> Marcar como chegou hoje</label>';
    html += '<p id="relatorios-modalFalta-feedback" style="color:var(--red-soft-text);font-size:.85rem;margin-top:10px"></p>';
    $("relatorios-modalFaltaBody").innerHTML = html;
    $("relatorios-modalFalta").classList.add("aberto");
  }

  async function salvarModalFalta() {
    var feedbackEl = $("relatorios-modalFalta-feedback");
    if (feedbackEl) feedbackEl.textContent = "";
    var previsaoInput = $("relatorios-modalFalta-previsao");
    var obsInput = $("relatorios-modalFalta-obs");
    var chegouInput = $("relatorios-modalFalta-chegou");
    var params = new URLSearchParams();
    params.set("id", faltaModalId);
    // Quantidade só vai se o usuário mudou - assim salvar só previsão/obs
    // não depende de o atualizar.asp aceitar qtd_falta.
    var qtdInput = $("relatorios-modalFalta-qtd");
    if (qtdInput && qtdInput.value.trim() !== "" && Number(qtdInput.value) !== Number(faltaModalQtdOriginal)) {
      var novaQtd = Number(qtdInput.value);
      if (!(novaQtd > 0)) {
        if (feedbackEl) feedbackEl.textContent = "Informe uma quantidade maior que zero.";
        return;
      }
      params.set("qtd_falta", String(novaQtd));
    }
    if (previsaoInput && previsaoInput.value) {
      params.set("previsao_chegada", brFromIsoFaltas(previsaoInput.value));
    }
    if (obsInput) {
      params.set("solicitacao", obsInput.value.trim());
    }
    if (chegouInput && chegouInput.checked) {
      params.set("chegou", "true");
    }
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/suprimentos/faltas-atualizar?" + params.toString(), { method: "POST" });
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Falha ao atualizar.");
      fecharModalFalta();
      buscar(relatorioAtual);
    } catch (e) {
      if (feedbackEl) feedbackEl.textContent = "Erro: " + e.message;
    }
  }

  function renderListaItemOrigem(data, itemDesc) {
    var linhas = data.rows || [];
    var cabecalho = itemDesc ? '<div style="margin:0 0 6px;color:var(--text2)">' + esc(itemDesc) + "</div>" : "";
    if (!linhas.length) {
      return cabecalho + '<div class="vazio-aviso">Nada em aberto encontrado para este item.</div>';
    }
    // Colunas vindas da API: TIPO, QTDE, DT_ENTREGA_IPDV, DETALHE1, DETALHE2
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
            if (escondidas.indexOf(colunas[i]) !== -1) return false;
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
    renderTabela(dadosAtuais.colunas, linhasOrdenadas(filtradas));
    if (!dadosAtuais.linhas.length) feedback("Nenhum registro encontrado.");
    else if (filtradas.length !== dadosAtuais.linhas.length) feedback(filtradas.length + " de " + dadosAtuais.linhas.length + " registro(s).");
    else feedback(dadosAtuais.linhas.length + " registro(s).");
    atualizarVisibilidadeFinanceiro();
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

  // Filtros que agem em cima dos dados ja' carregados (sem nova chamada a
  // API) - diferente de "params"/montarParametros, que viram query string do
  // fetch. Cada item de rel.filtrosCliente define como filtrar (aplicar) e
  // este monta o controle (toggle/select/number) e escuta mudancas.
  function montarFiltrosCliente(rel) {
    var wrap = $("relatorios-filtrosCliente");
    wrap.innerHTML = "";
    filtrosClienteValores = {};
    var filtros = rel.filtrosCliente || [];
    if (!filtros.length) {
      wrap.style.display = "none";
      return;
    }
    wrap.style.display = "";
    filtros.forEach(function (f) {
      if (f.tipo === "toggle") {
        filtrosClienteValores[f.nome] = false;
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
        wrap.appendChild(label);
        var sel = document.createElement("select");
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
        wrap.appendChild(sel);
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
          mascaraEstado.obrigatoria = false;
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
            if (minhaChamada !== mascaraEstado.token) return; // digitou outro codigo antes desta resposta chegar
            if (!res.ok) {
              resetarMascaraIM();
              return;
            }
            var mascaras = data.mascaras || [];
            if (mascaras.length) {
              mascaraEstado.obrigatoria = true;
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
              mascaraEstado.obrigatoria = false;
              mascaraEstado.itemVerificado = codigo;
              avisoMascaraIM.style.display = "none";
            }
          } catch (e) {
            if (minhaChamada !== mascaraEstado.token) return;
            resetarMascaraIM();
          }
        };
        // Autocomplete: sugere itens com estrutura cadastrada conforme
        // digita (busca por prefixo, case-insensitive no backend) - clicar
        // numa sugestao preenche o campo com a grafia exata do banco e ja
        // dispara a checagem de mascara pra esse item.
        var buscarSugestoesIM = async function () {
          var termo = campoItemIM.value.trim();
          if (termo.length < 2) {
            esconderSugestoesIM();
            return;
          }
          try {
            var res = await window.Mazi.fetchComTimeout(API_BASE + (p.endpointSugestoes || "/api/estrutura/itens-sugestao") + "?termo=" + encodeURIComponent(termo) + "&empresa_id=" + EMPRESA_ID);
            var data = await res.json();
            if (campoItemIM.value.trim() !== termo) return; // usuario ja mudou o texto - descarta resposta atrasada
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
                e.preventDefault(); // evita o blur do campo antes do clique registrar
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
          setTimeout(esconderSugestoesIM, 150); // da tempo do mousedown da sugestao disparar antes de esconder
        });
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

  // Pega o codigo/quantidade/mascara digitados agora nos campos do
  // parametro "itemMascara"/"quantidade" e poe na lista de itens
  // acumulados (ver permiteMultiplosItens) - limpa os campos em seguida pra
  // o usuario digitar o proximo item.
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
      obrigatoria: false,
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
    if (contadorEl) contadorEl.textContent = itensAcumulados.length;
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
      ordenacao = { col: -1, asc: true };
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
      var qsParams = new URLSearchParams(valores);
      qsParams.set("empresa_id", EMPRESA_ID);
      var qs = qsParams.toString();
      var res = await window.Mazi.fetchComTimeout(API_BASE + rel.endpoint + (qs ? "?" + qs : ""));
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Falha ao consultar.");
      if (minhaBusca !== buscaToken) return; // uma busca mais nova ja comecou - descarta esta resposta atrasada
      dadosAtuais = { colunas: data.columns, linhas: data.rows };
      ordenacao = { col: -1, asc: true };
      $("relatorios-busca").value = "";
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
    ordenacao = { col: -1, asc: true };
    mascaraEstado = { obrigatoria: false, itemVerificado: null, token: 0 };
    itensAcumulados = [];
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
    if (rel.buscarAoAbrir === false) {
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

  var graficoMensal = null;
  var graficosBarra = {};
  var faturamentoToken = 0;
  // Senha do grafico mensal: so em memoria (nada em localStorage), e
  // descartada ao sair da tela de Faturamento - reabrir pede de novo. Quem
  // valida e o backend (header X-Senha-Faturamento, 401 se errada).
  var senhaFaturamentoMensal = null;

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
    var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/fiscal/faturamento-resumo-mes?empresa_id=" + EMPRESA_ID, {
      headers: { "X-Senha-Faturamento": senha || "" },
    });
    if (res.status === 401) {
      var erroSenha = new Error("Senha incorreta.");
      erroSenha.senhaInvalida = true;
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
    var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/fiscal/faturamento-mensal?empresa_id=" + EMPRESA_ID, {
      headers: { "X-Senha-Faturamento": senha || "" },
    });
    if (res.status === 401) {
      var erroSenha = new Error("Senha incorreta.");
      erroSenha.senhaInvalida = true;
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

  // Chart.js e carregado sob demanda (so quando um relatorio com grafico abre).
  function comChart(fn) {
    if (window.Chart) return true;
    window.Mazi.carregarScript(window.Mazi.LIBS.chart).then(fn, function (e) {
      console.error(e);
    });
    return false;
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
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          title: { display: true, text: "Faturamento - últimos 12 meses" },
        },
        scales: { y: { beginAtZero: true } },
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
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          title: { display: true, text: titulo },
        },
        scales: { x: { beginAtZero: true } },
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
      // Cards do resumo + grafico mensal: so com a senha ja digitada nesta
      // visita a tela (ver desbloquearGraficoMensal).
      if (senhaFaturamentoMensal) {
        try {
          var resumoMes = await carregarFaturamentoResumoMes(senhaFaturamentoMensal);
          if (!aindaValido()) return; // clique/atualizacao mais nova em andamento - descarta esta rodada inteira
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
  // Impressao da lista atual (respeitando busca/filtros/ordenacao) - mesmo
  // esquema do "Imprimir estrutura completa" da janela Estrutura (nova aba,
  // tabela HTML, chama print()). Quando o relatorio define
  // colunaIndentacao (ex: NUM_LLC no relatorio de Posicao por Estrutura),
  // usa o valor dessa coluna pra recuar visualmente o Código, reforcando a
  // hierarquia - like a estrutura impressa la.
  function imprimirRelatorioAtual() {
    if (!relatorioAtual) return;
    var colunasOriginais = dadosAtuais.colunas || [];
    var escondidas = relatorioAtual.colunasOcultas || [];
    var colunas = colunasOriginais.filter(function (c) {
      return escondidas.indexOf(c) === -1;
    });
    var linhas = linhasOrdenadas(linhasFiltradas());
    var labels = relatorioAtual.colunasLabels || {};
    var idxIndentacao = relatorioAtual.colunaIndentacao ? colunasOriginais.indexOf(relatorioAtual.colunaIndentacao) : -1;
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

  // Item barato (parafuso a R$ 0,4209) arredondado pra 2 casas nao fecha com o
  // total da linha; nesse caso mostra 4 casas pra conta bater na conferencia.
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

  // As maquinas "que o usuario mandou produzir": no modo Adicionar/Calcular
  // sao os itens acumulados; no modo normal e' o unico item do formulario.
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

  // Le os dados completos do ultimo fetch (dadosAtuais.linhas), nao o que
  // sobrou dos filtros de tela - a falta de MP existe independente do filtro
  // que o usuario deixou ligado.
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
        // O lote minimo elevou a compra acima da necessidade - destaca, porque e'
        // a diferenca entre o que falta e o que o comprador vai ter que pedir.
        var subiuPorLote = Number(item.qtde_comprar) > Number(item.qtde_falta);
        // Preco da NF vira referencia quando a unidade de compra difere da de
        // estoque (parafuso cotado por cento, consumido por peca).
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

    // Sem largura fixa cada tabela se auto-dimensiona pelo proprio conteudo e as
    // colunas numericas caem em posicoes diferentes de um fornecedor pro outro.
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
      // Na tela a aba abre na largura toda do monitor e as colunas esticam; o
      // limite faz a visualizacao bater com a caixa do A4 da impressao.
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
    // A aba precisa ser aberta ainda dentro do gesto do clique: depois do await
    // o navegador nao trata mais a chamada como acao do usuario e bloqueia o pop-up.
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
    $("relatorios-fecharModalFalta").addEventListener("click", fecharModalFalta);
    $("relatorios-modalFalta").addEventListener("click", function (e) {
      if (e.target === e.currentTarget) fecharModalFalta();
    });
    $("relatorios-modalFaltaSalvar").addEventListener("click", salvarModalFalta);
    // Fechar dos modais genericos de Ordens/Pedidos de Compra (reaproveitados
    // no drill-down do MPS, ver abrirModalItemOrigem) - registrados aqui
    // porque as janelas Ordens/Pedidos de Compra só montam (e ligam seus
    // proprios botoes de fechar) na primeira vez que sao abertas, o que pode
    // nunca ter acontecido se o usuario for direto pra Relatórios.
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

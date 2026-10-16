window.Janelas = window.Janelas || {};

window.Janelas.cargamaquina = (function () {
  // M e atribuido direto (nao esperando montar(), como as outras janelas
  // fazem) porque as funcoes prepararConfigTurnos/Feriados/RecursosCentros
  // sao chamadas pela aba "Carga Maquina" de Configuracoes, que pode ser
  // aberta sem o usuario nunca ter visitado a janela Carga Maquina (logo
  // sem montar() ter rodado ainda).
  var M = window.Mazi;
  var CC = window.CargaComum;
  var API_BASE =
    window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var EMPRESA_ID = window.Mazi.empresaId();
  var STORE_SNAPSHOT = "cargaMaquinaSnapshot";
  var CHAVE_TURNOS = "turnos";
  var CHAVE_FERIADOS = "feriados";
  var CHAVE_TEMPOS_PADRAO = "temposPadrao";
  var CHAVE_RECURSOS_CENTROS = "recursosCentros";
  var PISO_DURACAO_OPERACAO_HORAS = 0.08;
  var MAX_ITERACOES_MATERIAL = 6;
  var timeline = null;
  var ganttItems = null;
  var chartInstance = null;
  var zoomPercent = 100;
  var _corItemCache = new Map();
  var turnosConfigCacheRef = { value: null };

  // Feriados nacionais fixos + moveis (Carnaval/Sexta Santa/Corpus Christi)
  var FERIADOS_PADRAO = [
    { data: "2026-10-12", nome: "Nossa Senhora Aparecida" },
    { data: "2026-11-02", nome: "Finados" },
    { data: "2026-11-15", nome: "Proclamação da República" },
    { data: "2026-11-20", nome: "Consciência Negra" },
    { data: "2026-12-25", nome: "Natal" },
    { data: "2027-01-01", nome: "Confraternização Universal" },
    { data: "2027-02-08", nome: "Carnaval" },
    { data: "2027-02-09", nome: "Carnaval" },
    { data: "2027-03-26", nome: "Sexta-feira Santa" },
    { data: "2027-04-21", nome: "Tiradentes" },
    { data: "2027-05-01", nome: "Dia do Trabalho" },
    { data: "2027-05-27", nome: "Corpus Christi" },
    { data: "2027-09-07", nome: "Independência" },
    { data: "2027-10-12", nome: "Nossa Senhora Aparecida" },
    { data: "2027-11-02", nome: "Finados" },
    { data: "2027-11-15", nome: "Proclamação da República" },
    { data: "2027-11-20", nome: "Consciência Negra" },
    { data: "2027-12-25", nome: "Natal" },
  ];

  // Catalogo padrao de centros de trabalho (uniao com os centros vistos nas
  // ordens carregadas - ver centrosPadraoUniao) so pra popular a tabela de
  // Recursos por Centro mesmo antes do primeiro calculo.
  var CENTROS_PADRAO = [
    { codCentro: "10", descCentro: "SERVIÇO EXTERNO" },
    { codCentro: "30", descCentro: "PINTURA EXTERNO" },
    { codCentro: "40", descCentro: "TORNO" },
    { codCentro: "50", descCentro: "MONTAGEM" },
    { codCentro: "60", descCentro: "EMBALAGEM" },
    { codCentro: "70", descCentro: "SOLDAGEM" },
    { codCentro: "90", descCentro: "PINTAR INTERNO" },
    { codCentro: "100", descCentro: "SERRA" },
    { codCentro: "160", descCentro: "MONTAGEM ELÉTRICA" },
    { codCentro: "170", descCentro: "PRENSA" },
    { codCentro: "190", descCentro: "FURADEIRA" },
    { codCentro: "200", descCentro: "ACABAMENTO" },
    { codCentro: "210", descCentro: "CENTRO DE USINAGEM" },
    { codCentro: "220", descCentro: "TORNO CNC" },
    { codCentro: "230", descCentro: "TORNO CONVENCIONAL" },
  ];

  var estado = {
    operacoes: [],
    operacoesAgendadasCompleto: [],
    operacoesAgendadas: [],
    agendamentoAgora: null,
    calculadoEm: null,
    salvoEm: null,
    turnos: null,
    feriados: null,
    temposPadrao: {},
    recursosCentros: {},
    filtroInterno: true,
    filtroTerceiro: true,
    ordemSelecionada: null,
    _configPromise: null,
    _numsAtrasados: null,
    _alertasMascaraMaterial: null,
    _turnosWired: false,
    _feriadosWired: false,
    _recursosWired: false,
  };

  function $(id) {
    return document.getElementById(id);
  }

  function debounce(fn, ms) {
    var t;
    return function () {
      var ctx = this,
        args = arguments;
      clearTimeout(t);
      t = setTimeout(function () {
        fn.apply(ctx, args);
      }, ms);
    };
  }

  function fmtN(v) {
    return Number(v || 0).toLocaleString("pt-BR", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
  }

  function fmtData(d) {
    if (!d) return "";
    return (
      d.toLocaleDateString("pt-BR") +
      " " +
      d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    );
  }

  function fmtDataHora(d) {
    return d ? d.toLocaleString("pt-BR") : "";
  }

  function fmtDataIso(date) {
    return CC.fmtDataIso(date);
  }

  function toast(msg, tipo, duracao) {
    var container = $("cargamaquina-toastContainer");
    if (!container) return;
    var div = document.createElement("div");
    div.className = "cm-toast-item" + (tipo ? " " + tipo : "");
    div.textContent = msg;
    container.appendChild(div);
    setTimeout(function () {
      div.remove();
    }, duracao || 4500);
  }

  function feedbackConfig(id, texto) {
    var el = $(id);
    if (!el) return;
    el.textContent = texto;
    clearTimeout(el._t);
    el._t = setTimeout(function () {
      el.textContent = "";
    }, 4000);
  }

  function campoModal(label, valor) {
    return (
      '<div class="det-campo"><div class="det-label">' +
      M.esc(label) +
      '</div><div class="det-valor">' +
      M.esc(valor) +
      "</div></div>"
    );
  }

  function fmtDataSimples(d) {
    return d ? d.toLocaleDateString("pt-BR") : "—";
  }

  // =====================================================================
  // Calendario / turnos - primitivas usadas pelo motor de agendamento.
  // =====================================================================
  function turnosPadrao() {
    // pisoDtInicial comeca desmarcado por padrao: uma ordem pode ser puxada
    // pra antes da propria data inicial do ERP se o centro estiver livre
    // (limitado so por "agora" + disponibilidade real + sequencia da propria
    // ordem) - marcar preserva o comportamento antigo, nunca comecar antes
    // da data inicial cadastrada no ERP.
    return {
      turno1Inicio: "07:30",
      turno1Fim: "11:40",
      turno2Inicio: "12:40",
      turno2Fim: "17:30",
      agendamento: true,
      pisoDtInicial: false,
      verificarMaterial: true,
    };
  }

  function paraSegundos(valor, unidMed) {
    return CC.paraSegundos(valor, unidMed);
  }

  function chaveTempoPadrao(codCentro, codOperacao) {
    return (codCentro || "") + "::" + (codOperacao || "");
  }

  function invalidarTurnosConfigCache() {
    turnosConfigCacheRef.value = null;
  }

  function obterTurnosConfig() {
    return CC.obterTurnosConfig(
      estado.turnos || turnosPadrao(),
      turnosConfigCacheRef,
    );
  }

  function proximoInstanteUtil(date) {
    return CC.proximoInstanteUtil(
      date,
      obterTurnosConfig(),
      estado.feriados || [],
    );
  }

  function clampFuturo(date, agora) {
    return CC.clampFuturo(date, agora);
  }

  function contarDiasUteis(inicio, fim) {
    return CC.contarDiasUteis(inicio, fim, estado.feriados || []);
  }

  function recursoCentro(codCentro) {
    return CC.recursoCentro(codCentro, estado.recursosCentros);
  }
  function capacidadeCentroHoraria(codCentro) {
    return CC.capacidadeCentroHoraria(
      codCentro,
      obterTurnosConfig(),
      estado.recursosCentros,
    );
  }

  // =====================================================================
  // Persistencia de configuracao - CC.configGet/configSet falam com
  // /api/carga-maquina/config no servidor (compartilhado entre todos os
  // navegadores/usuarios; ver comentario em carga-comum.js).
  // =====================================================================
  async function configGet(chave, padrao) {
    return CC.configGet(M, chave, padrao);
  }

  async function configSet(chave, valor, senha) {
    await CC.configSet(M, chave, valor, senha);
  }

  function garantirConfigCarregada() {
    if (estado._configPromise) return estado._configPromise;
    estado._configPromise = (async function () {
      estado.turnos = await configGet(CHAVE_TURNOS, turnosPadrao());
      estado.feriados = await configGet(
        CHAVE_FERIADOS,
        FERIADOS_PADRAO.slice(),
      );
      estado.temposPadrao = await configGet(CHAVE_TEMPOS_PADRAO, {});
      estado.recursosCentros = await configGet(CHAVE_RECURSOS_CENTROS, {});
      invalidarTurnosConfigCache();
    })();
    return estado._configPromise;
  }

  // =====================================================================
  // Dados: busca em /api/carga-maquina/ordens (bulk, todas as ordens
  // abertas com roteiro + componentes por operacao) e achatamento em
  // operacoes individuais (uma por linha de roteiro).
  // =====================================================================
  function construirOperacoesDeOrdens(ordens) {
    var temposPadrao = estado.temposPadrao || {};
    var lista = [];
    ordens.forEach(function (ordem) {
      var dtInicialDate = ordem.dtInicialTs
        ? new Date(ordem.dtInicialTs)
        : null;
      var dtFinalDate = ordem.dtFinalTs ? new Date(ordem.dtFinalTs) : null;
      (ordem.roteiro || []).forEach(function (rot) {
        var segUnidade = paraSegundos(rot.tempo, rot.unidMed);
        var semTempo = false,
          tempoEstimado = false,
          tempoPadraoSeg = 0;
        if (!(segUnidade > 0)) {
          var chave = chaveTempoPadrao(rot.codCentro, rot.codOperacao);
          var padrao = Number(temposPadrao[chave] || 0);
          if (padrao > 0) {
            segUnidade = padrao;
            tempoEstimado = true;
            tempoPadraoSeg = padrao;
          } else {
            semTempo = true;
            segUnidade = 0;
          }
        }
        var segPreparo = Number(rot.tempoPreparo || 0);
        var qtdePendente = Number(ordem.qtdePendente || 0);
        var horasProducao = (segUnidade * qtdePendente) / 3600;
        var horasPreparo = segPreparo / 3600;
        lista.push({
          opId: rot.rotId,
          numOrdem: ordem.numOrdem,
          codItem: ordem.codItem,
          descricao: ordem.descricao,
          unidMed: ordem.unidMed,
          qtdePendente: qtdePendente,
          mascaraId: ordem.mascaraId || "",
          seq: rot.seq,
          codOperacao: rot.codOperacao,
          descOperacao: rot.descOperacao,
          codCentro: rot.codCentro || "",
          descCentro: rot.descCentro || "",
          origem: rot.origem || "",
          tempo: Number(rot.tempo || 0),
          tempoPreparo: segPreparo,
          semTempo: semTempo,
          tempoEstimado: tempoEstimado,
          tempoPadraoSeg: tempoPadraoSeg,
          unidMedTempo: rot.unidMed || "",
          dtInicialDate: dtInicialDate,
          dtFinalDate: dtFinalDate,
          horasProducao: horasProducao,
          horasPreparo: horasPreparo,
          horasTotal: horasProducao + horasPreparo,
          componentes: rot.componentes || [],
          _busca: (
            ordem.numOrdem +
            " " +
            ordem.codItem +
            " " +
            (ordem.descricao || "") +
            " " +
            (rot.codCentro || "") +
            " " +
            (rot.descCentro || "")
          ).toLowerCase(),
        });
      });
    });
    return lista;
  }

  // =====================================================================
  // Checagem de disponibilidade de material - simulacao de saldo corrente
  // por item (estoque atual + compras pendentes + producao propria de
  // outras ordens - consumo das operacoes agendadas), independente do
  // resultado do MPS/MRP (usa MaziIndex.estoquePorChave/pedidosCompraPorId,
  // populados pelas janelas Estoque/Pedidos de Compra).
  // =====================================================================
  function construirSaldoEstoquePorItem() {
    return CC.construirSaldoEstoquePorItem(M);
  }

  function construirComprasPendentesPorCodigo() {
    return CC.construirComprasPendentesPorCodigo(M);
  }

  function construirProducaoPendentePorItem(opsAgendadas) {
    var porExato = new Map();
    var porCodigo = new Map();
    var porOrdem = new Map();
    opsAgendadas.forEach(function (op) {
      if (!porOrdem.has(op.numOrdem)) porOrdem.set(op.numOrdem, []);
      porOrdem.get(op.numOrdem).push(op);
    });
    porOrdem.forEach(function (lista) {
      var op0 = lista[0];
      var fimMax = null;
      lista.forEach(function (op) {
        var fim = op.agFimDate || op.dtFinalDate;
        if (fim && (!fimMax || fim.getTime() > fimMax.getTime())) fimMax = fim;
      });
      if (!fimMax) return;
      var chaveExata = op0.codItem + "|" + (op0.mascaraId || "");
      // numOrdem viaja junto com o evento de producao - e' o que permite
      // desenhar a seta "ordem fornecedora -> ordem que faltou material"
      // depois (ver avaliarMaterialOperacoes / desenharSetasPrecedencia).
      var entrada = {
        data: fimMax,
        qtde: op0.qtdePendente,
        numOrdem: op0.numOrdem,
      };
      if (!porExato.has(chaveExata)) porExato.set(chaveExata, []);
      porExato.get(chaveExata).push(entrada);
      if (!porCodigo.has(op0.codItem)) porCodigo.set(op0.codItem, []);
      porCodigo
        .get(op0.codItem)
        .push({
          mascaraId: op0.mascaraId || "",
          data: fimMax,
          qtde: op0.qtdePendente,
          numOrdem: op0.numOrdem,
        });
    });
    return { porExato: porExato, porCodigo: porCodigo };
  }

  function resolverProducao(producaoPendente, codItem, mascaraId) {
    estado._alertasMascaraMaterial =
      estado._alertasMascaraMaterial || new Set();
    return CC.resolverProducao(
      producaoPendente,
      codItem,
      mascaraId,
      estado._alertasMascaraMaterial,
    );
  }

  function construirEventosConsumo(opsAgendadas, excluirOpId) {
    var eventos = [];
    opsAgendadas.forEach(function (op) {
      if (excluirOpId && op.opId === excluirOpId) return;
      if (!op.agInicioDate || !op.componentes || !op.componentes.length) return;
      op.componentes.forEach(function (c) {
        var qtd =
          c.qtdePendenteNecessidade != null
            ? c.qtdePendenteNecessidade
            : c.qtdeNecessaria;
        if (!(qtd > 0)) return;
        eventos.push({
          codItem: c.codItem,
          mascaraId: c.mascaraId || "",
          data: op.agInicioDate,
          delta: -qtd,
        });
      });
    });
    return eventos;
  }

  function construirTimelineItem(
    codItem,
    mascaraId,
    saldoInicial,
    compras,
    producaoPendente,
    eventosConsumo,
  ) {
    estado._alertasMascaraMaterial =
      estado._alertasMascaraMaterial || new Set();
    return CC.construirTimelineItem(
      codItem,
      mascaraId,
      saldoInicial,
      compras,
      producaoPendente,
      eventosConsumo,
      estado._alertasMascaraMaterial,
    );
  }

  function saldoNoInstante(timelineArr, instante) {
    return CC.saldoNoInstante(timelineArr, instante);
  }

  function avaliarMaterialOperacoes(opsAgendadas) {
    var saldoInicial = construirSaldoEstoquePorItem();
    var compras = construirComprasPendentesPorCodigo();
    var producaoPendente = construirProducaoPendentePorItem(opsAgendadas);
    var eventosConsumo = construirEventosConsumo(opsAgendadas);
    var timelineCache = new Map();

    function obterTimeline(codItem, mascaraId, excluirOpId) {
      var chaveCache =
        codItem +
        "|" +
        (mascaraId || "") +
        (excluirOpId ? "|x" + excluirOpId : "");
      if (timelineCache.has(chaveCache)) return timelineCache.get(chaveCache);
      var eventos = excluirOpId
        ? construirEventosConsumo(opsAgendadas, excluirOpId)
        : eventosConsumo;
      var chaveSaldo = codItem + "|" + (mascaraId || "");
      var tl = construirTimelineItem(
        codItem,
        mascaraId,
        saldoInicial.get(chaveSaldo) || 0,
        compras,
        producaoPendente,
        eventos,
      );
      timelineCache.set(chaveCache, tl);
      return tl;
    }

    var problemas = new Map();
    opsAgendadas.forEach(function (op) {
      if (!op.agInicioDate || !op.componentes || !op.componentes.length) return;
      var itensFaltantes = [];
      op.componentes.forEach(function (c) {
        var qtdNecessaria =
          c.qtdePendenteNecessidade != null
            ? c.qtdePendenteNecessidade
            : c.qtdeNecessaria;
        if (!(qtdNecessaria > 0)) return;
        var tl = obterTimeline(c.codItem, c.mascaraId);
        var saldo = saldoNoInstante(tl, op.agInicioDate);
        if (saldo >= -0.0001) return;
        var tlSemEsta = obterTimeline(c.codItem, c.mascaraId, op.opId);
        var dataOk = null;
        for (var i = 0; i < tlSemEsta.length; i++) {
          if (tlSemEsta[i].data.getTime() < op.agInicioDate.getTime()) continue;
          if (tlSemEsta[i].saldoAcumulado >= qtdNecessaria - 0.0001) {
            dataOk = tlSemEsta[i].data;
            break;
          }
        }
        // ordemFornecedora: dentre as ordens (do proprio conjunto agendado)
        // que produzem este componente, a que entrega mais tarde ainda
        // dentro do prazo (a ultima antes/igual a dataOk) - usada so' pra
        // desenhar a seta de dependencia entre ordens no Gantt, nao entra no
        // calculo do agendamento em si. null quando a folga veio de saldo
        // de estoque/pedido de compra (sem ordem pra apontar a seta).
        var ordemFornecedora = null;
        if (dataOk) {
          resolverProducao(producaoPendente, c.codItem, c.mascaraId).forEach(
            function (p) {
              if (
                p.data.getTime() <= dataOk.getTime() &&
                (!ordemFornecedora ||
                  p.data.getTime() > ordemFornecedora.data.getTime())
              ) {
                ordemFornecedora = p;
              }
            },
          );
        }
        itensFaltantes.push({
          codigo: c.codItem,
          descricao: c.descItem,
          mascaraId: c.mascaraId,
          faltaQtd: qtdNecessaria,
          dataDisponivel: dataOk,
          ordemFornecedora: ordemFornecedora ? ordemFornecedora.numOrdem : null,
        });
      });
      if (itensFaltantes.length) {
        var semPrevisao = itensFaltantes.some(function (i) {
          return !i.dataDisponivel;
        });
        var dataDisponivel = null;
        itensFaltantes.forEach(function (i) {
          if (
            i.dataDisponivel &&
            (!dataDisponivel ||
              i.dataDisponivel.getTime() > dataDisponivel.getTime())
          )
            dataDisponivel = i.dataDisponivel;
        });
        problemas.set(op.numOrdem + "§" + op.seq, {
          opId: op.opId,
          numOrdem: op.numOrdem,
          seq: op.seq,
          codItem: op.codItem,
          descricao: op.descricao,
          descOperacao: op.descOperacao,
          itensFaltantes: itensFaltantes,
          dataDisponivel: semPrevisao ? null : dataDisponivel,
          semPrevisao: semPrevisao,
        });
      }
    });
    return problemas;
  }

  // =====================================================================
  // Motor de agendamento - fill-forward por centro de trabalho, com N
  // recursos paralelos por centro (balanceamento guloso por menor fim) e
  // loop de ponto-fixo pra respeitar disponibilidade de material.
  // =====================================================================
  function primeiroSlotLivre(intervalos, inicioMinimo, horas) {
    return CC.primeiroSlotLivre(
      intervalos,
      inicioMinimo,
      horas,
      obterTurnosConfig(),
      estado.feriados || [],
    );
  }

  function executarPasseAgendamento(
    ops,
    agora,
    respeitarPisoErp,
    pisosMateriais,
  ) {
    var porOrdem = new Map();
    ops.forEach(function (op) {
      if (!porOrdem.has(op.numOrdem)) porOrdem.set(op.numOrdem, []);
      porOrdem.get(op.numOrdem).push(op);
    });
    porOrdem.forEach(function (lista) {
      lista.sort(function (a, b) {
        return (Number(a.seq) || 0) - (Number(b.seq) || 0);
      });
    });

    var ordensPriorizadas = Array.from(porOrdem.keys()).sort(function (a, b) {
      var opsA = porOrdem.get(a),
        opsB = porOrdem.get(b);
      var fa = opsA[0].dtFinalDate ? opsA[0].dtFinalDate.getTime() : Infinity;
      var fb = opsB[0].dtFinalDate ? opsB[0].dtFinalDate.getTime() : Infinity;
      return fa - fb;
    });

    var centroIntervalos = {};
    var centroProntoDesde = {};
    var resultado = [];

    ordensPriorizadas.forEach(function (numOrdem) {
      var lista = porOrdem.get(numOrdem);
      var primeiraOp = lista[0];
      var prevFimOrdem = agora;
      if (respeitarPisoErp)
        prevFimOrdem = clampFuturo(primeiraOp.dtInicialDate, agora);
      var pisoMaterial = pisosMateriais && pisosMateriais[numOrdem];
      if (pisoMaterial && pisoMaterial.getTime() > prevFimOrdem.getTime())
        prevFimOrdem = pisoMaterial;

      lista.forEach(function (op) {
        var centro = op.codCentro || "_sem_centro";
        var recurso = recursoCentro(centro);
        if (!centroIntervalos[centro]) {
          centroIntervalos[centro] = [];
          for (var i = 0; i < recurso.quantidade; i++)
            centroIntervalos[centro].push([]);
          centroProntoDesde[centro] = respeitarPisoErp
            ? clampFuturo(op.dtInicialDate, agora)
            : agora;
        }
        var horasBrutas =
          recurso.fatorEficiencia > 0
            ? op.horasTotal / recurso.fatorEficiencia
            : op.horasTotal;
        var horasAgendamento =
          horasBrutas > 0 ? horasBrutas : PISO_DURACAO_OPERACAO_HORAS;
        var inicioMinimo = new Date(
          Math.max(prevFimOrdem.getTime(), centroProntoDesde[centro].getTime()),
        );

        var melhorSlot = null,
          indiceRecurso = -1;
        centroIntervalos[centro].forEach(function (intervalos, idx) {
          var slot = primeiroSlotLivre(
            intervalos,
            inicioMinimo,
            horasAgendamento,
          );
          if (!melhorSlot || slot.fim.getTime() < melhorSlot.fim.getTime()) {
            melhorSlot = slot;
            indiceRecurso = idx;
          }
        });

        var dataInicio = melhorSlot.inicio,
          dataFim = melhorSlot.fim;
        centroIntervalos[centro][indiceRecurso].push({
          inicio: dataInicio,
          fim: new Date(dataFim.getTime() + 1000),
        });
        centroIntervalos[centro][indiceRecurso].sort(function (a, b) {
          return a.inicio.getTime() - b.inicio.getTime();
        });

        prevFimOrdem = dataFim;

        var novo = Object.assign({}, op, {
          agInicioDate: proximoInstanteUtil(dataInicio),
          agFimDate: dataFim,
          agRecurso: indiceRecurso + 1,
          agHoras: horasAgendamento,
        });
        resultado.push(novo);
      });
    });

    return resultado;
  }

  function calcularAgendamento(ops) {
    // Codigos com producao em mais de uma mascara (a producao propria deles e' ignorada na
    // checagem de material) - recomeca a cada calculo e e' exibido em renderViolacoesMaterial.
    estado._alertasMascaraMaterial = new Set();
    if (!estado.turnos || !estado.turnos.agendamento) {
      estado.agendamentoAgora = null;
      return ops.map(function (op) {
        return Object.assign({}, op);
      });
    }
    var agora = new Date();
    estado.agendamentoAgora = agora;
    var respeitarPisoErp = !!estado.turnos.pisoDtInicial;
    var resultado = executarPasseAgendamento(
      ops,
      agora,
      respeitarPisoErp,
      null,
    );

    if (!estado.turnos.verificarMaterial) {
      resultado.forEach(function (op) {
        op.agMaterialOk = undefined;
      });
      return resultado;
    }

    var pisosMateriais = {};
    var ordensEmpurradas = new Set();
    for (var iter = 0; iter < MAX_ITERACOES_MATERIAL; iter++) {
      var problemas = avaliarMaterialOperacoes(resultado);
      if (!problemas.size) break;
      var mudou = false;
      problemas.forEach(function (p) {
        if (p.semPrevisao || !p.dataDisponivel) return;
        var atual = pisosMateriais[p.numOrdem];
        if (!atual || p.dataDisponivel.getTime() > atual.getTime()) {
          pisosMateriais[p.numOrdem] = p.dataDisponivel;
          ordensEmpurradas.add(p.numOrdem);
          mudou = true;
        }
      });
      if (!mudou) break;
      resultado = executarPasseAgendamento(
        ops,
        agora,
        respeitarPisoErp,
        pisosMateriais,
      );
    }

    var problemasFinais = avaliarMaterialOperacoes(resultado);
    resultado.forEach(function (op) {
      // agEmpurradaPorMaterial: a ordem inteira levou um piso de data por
      // causa de material em algum momento do loop - mesmo que o problema
      // tenha sido resolvido no final (ordem "empurrada e ok"), fica
      // registrado pra distinguir visualmente de uma ordem que nunca teve
      // problema nenhum. Ver legenda do Gantt.
      op.agEmpurradaPorMaterial = ordensEmpurradas.has(op.numOrdem);
      var problema = problemasFinais.get(op.numOrdem + "§" + op.seq);
      if (problema) {
        op.agMaterialOk = false;
        op.agMaterialSemPrevisao = problema.semPrevisao;
        op.agMaterialItensFaltantes = problema.itensFaltantes;
        // Ordens (do proprio conjunto agendado) que fornecem algum dos
        // componentes faltantes - usado so' pra desenhar a seta de
        // dependencia entre ordens (ver destacarCadeiaPrecedencia).
        op.agOrdensFornecedoras = Array.from(
          new Set(
            problema.itensFaltantes
              .map(function (i) {
                return i.ordemFornecedora;
              })
              .filter(function (n) {
                return n != null && n !== op.numOrdem;
              }),
          ),
        );
      } else {
        op.agMaterialOk = true;
      }
    });
    return resultado;
  }

  function analisarViolacoes(ops) {
    var porOrdem = new Map();
    ops.forEach(function (op) {
      if (!porOrdem.has(op.numOrdem)) porOrdem.set(op.numOrdem, []);
      porOrdem.get(op.numOrdem).push(op);
    });
    var violacoes = [];
    porOrdem.forEach(function (lista, numOrdem) {
      var fimReal = null;
      lista.forEach(function (op) {
        var fim = op.agFimDate || op.dtFinalDate;
        if (fim && (!fimReal || fim.getTime() > fimReal.getTime()))
          fimReal = fim;
      });
      var entrega = lista[0].dtFinalDate;
      if (fimReal && entrega && fimReal.getTime() > entrega.getTime()) {
        violacoes.push({
          numOrdem: numOrdem,
          codItem: lista[0].codItem,
          descricao: lista[0].descricao,
          fimCalculado: fimReal,
          prazoOriginal: entrega,
          atrasoHoras: (fimReal.getTime() - entrega.getTime()) / 3600000,
          atrasoDias: Math.ceil(
            (fimReal.getTime() - entrega.getTime()) / 86400000,
          ),
        });
      }
    });
    violacoes.sort(function (a, b) {
      return b.atrasoDias - a.atrasoDias;
    });
    return violacoes;
  }

  function extrairViolacoesMaterial(ops) {
    return ops.filter(function (op) {
      return op.agMaterialOk === false;
    });
  }

  function identificarGargalo(centrosComPct) {
    var maior = null;
    centrosComPct.forEach(function (c) {
      if (!maior || c.pctOcupacao > maior.pctOcupacao) maior = c;
    });
    return maior && maior.pctOcupacao > 90 ? maior : null;
  }

  // =====================================================================
  // Pipeline: recalcularAgendamento roda o motor sobre TODAS as operacoes;
  // aplicarFiltros so filtra o resultado ja calculado pra exibicao (nunca
  // muda o calculo em si - ver nota no SDD original sobre esse bug corrigido).
  // =====================================================================
  async function recalcularAgendamento() {
    estado.operacoesAgendadasCompleto = calcularAgendamento(estado.operacoes);
    aplicarFiltros();
  }

  function aplicarFiltros() {
    var buscaEl = $("cargamaquina-busca");
    var busca = ((buscaEl && buscaEl.value) || "").toLowerCase().trim();
    var dataDe = $("cargamaquina-dataDe") ? $("cargamaquina-dataDe").value : "";
    var dataAte = $("cargamaquina-dataAte")
      ? $("cargamaquina-dataAte").value
      : "";
    var dataDeTs = dataDe ? new Date(dataDe + "T00:00:00").getTime() : null;
    var dataAteTs = dataAte ? new Date(dataAte + "T23:59:59").getTime() : null;

    estado.operacoesAgendadas = estado.operacoesAgendadasCompleto.filter(
      function (op) {
        if (op.origem === "Interno" && !estado.filtroInterno) return false;
        if (op.origem === "Terceiro" && !estado.filtroTerceiro) return false;
        var inicio = op.agInicioDate || op.dtInicialDate;
        var fim = op.agFimDate || op.dtFinalDate;
        if (dataDeTs != null && fim && fim.getTime() < dataDeTs) return false;
        if (dataAteTs != null && inicio && inicio.getTime() > dataAteTs)
          return false;
        if (busca && op._busca.indexOf(busca) === -1) return false;
        return true;
      },
    );

    renderTudo();
  }

  function renderTudo() {
    renderKpis();
    renderChart();
    renderOcupacao();
    renderViolacoes();
    renderViolacoesMaterial();
    renderListaCentros();
    renderTimeline();
    renderSidebarOrdens();
  }

  // =====================================================================
  // Agregacao
  // =====================================================================
  function agregarPorCentro(ops) {
    var mapa = new Map();
    ops.forEach(function (op) {
      var centro = op.codCentro || "(sem centro)";
      if (!mapa.has(centro))
        mapa.set(centro, {
          codCentro: centro,
          descCentro: op.descCentro || "",
          horasProducao: 0,
          horasPreparo: 0,
          operacoes: [],
        });
      var g = mapa.get(centro);
      g.horasProducao += op.horasProducao || 0;
      g.horasPreparo += op.horasPreparo || 0;
      g.operacoes.push(op);
    });
    return Array.from(mapa.values());
  }

  function agregarPorOrdem(ops) {
    var mapa = new Map();
    ops.forEach(function (op) {
      if (!mapa.has(op.numOrdem))
        mapa.set(op.numOrdem, {
          numOrdem: op.numOrdem,
          codItem: op.codItem,
          descricao: op.descricao,
          operacoes: [],
        });
      mapa.get(op.numOrdem).operacoes.push(op);
    });
    return Array.from(mapa.values());
  }

  function periodoOperacoes(ops, usarAgendado) {
    var min = null,
      max = null;
    ops.forEach(function (op) {
      var inicio = usarAgendado
        ? op.agInicioDate || op.dtInicialDate
        : op.dtInicialDate;
      var fim = usarAgendado ? op.agFimDate || op.dtFinalDate : op.dtFinalDate;
      if (inicio && (!min || inicio.getTime() < min.getTime())) min = inicio;
      if (fim && (!max || fim.getTime() > max.getTime())) max = fim;
    });
    return { inicio: min, fim: max };
  }

  function pctOcupacaoCentro(grupoCentro) {
    var periodo = periodoOperacoes(grupoCentro.operacoes, true);
    if (!periodo.inicio || !periodo.fim) return 0;
    var dias = Math.max(contarDiasUteis(periodo.inicio, periodo.fim), 1);
    var capacidade = capacidadeCentroHoraria(grupoCentro.codCentro) * dias;
    if (!(capacidade > 0)) return 0;
    var horasUsadas = grupoCentro.horasProducao + grupoCentro.horasPreparo;
    return Math.round((horasUsadas / capacidade) * 1000) / 10;
  }

  function agruparCentrosOperacoes(ops) {
    var mapa = new Map();
    ops.forEach(function (op) {
      var cod = op.codCentro || "";
      if (!cod) return;
      if (!mapa.has(cod))
        mapa.set(cod, { codCentro: cod, descCentro: op.descCentro || "" });
    });
    return Array.from(mapa.values());
  }

  // =====================================================================
  // Renderizacao: KPIs, grafico, ocupacao, violacoes, lista por centro.
  // =====================================================================
  function renderKpis() {
    // Sempre sobre o conjunto COMPLETO (nao o filtrado por busca/data/
    // interno-terceiro) - os filtros de tela so devem afetar o Gantt e a
    // lista por centro (aba Carga), igual Ocupacao/Violacoes abaixo; os
    // KPIs do topo (inclusive Gargalo) precisam refletir a carga real da
    // fabrica, nao um recorte de exibicao.
    var ops = estado.operacoesAgendadasCompleto;
    var horasTotal = ops.reduce(function (s, op) {
      return s + (op.horasTotal || 0);
    }, 0);
    var ordens = new Set(
      ops.map(function (op) {
        return op.numOrdem;
      }),
    ).size;
    var centros = agregarPorCentro(ops).map(function (c) {
      return Object.assign({}, c, { pctOcupacao: pctOcupacaoCentro(c) });
    });
    var gargalo = identificarGargalo(centros);
    if ($("cargamaquina-kpiHoras"))
      $("cargamaquina-kpiHoras").textContent = fmtN(horasTotal);
    if ($("cargamaquina-kpiOrdens"))
      $("cargamaquina-kpiOrdens").textContent = ordens;
    if ($("cargamaquina-kpiOperacoes"))
      $("cargamaquina-kpiOperacoes").textContent = ops.length;
    if ($("cargamaquina-kpiGargalo"))
      $("cargamaquina-kpiGargalo").textContent = gargalo
        ? gargalo.codCentro + " — " + fmtN(gargalo.pctOcupacao) + "%"
        : "—";
  }

  function renderChart() {
    var canvas = $("cargamaquina-chart");
    if (!canvas) return;
    if (!window.Chart) {
      // Chart.js e carregado sob demanda: desenha assim que chegar.
      M.carregarScript(M.LIBS.chart).then(renderChart, function (e) {
        console.error(e);
      });
      return;
    }
    var centros = agregarPorCentro(estado.operacoesAgendadas).sort(
      function (a, b) {
        return (
          b.horasProducao + b.horasPreparo - (a.horasProducao + a.horasPreparo)
        );
      },
    );
    var labels = centros.map(function (c) {
      return c.codCentro + (c.descCentro ? " - " + c.descCentro : "");
    });
    var dadosProducao = centros.map(function (c) {
      return Math.round(c.horasProducao * 100) / 100;
    });
    var dadosPreparo = centros.map(function (c) {
      return Math.round(c.horasPreparo * 100) / 100;
    });
    var estilo = getComputedStyle(document.documentElement);
    var corTexto = estilo.getPropertyValue("--text2").trim() || "#9ca3af";
    var corGrid = estilo.getPropertyValue("--border").trim() || "#2a2d3a";
    if (chartInstance) {
      chartInstance.destroy();
      chartInstance = null;
    }
    chartInstance = new Chart(canvas.getContext("2d"), {
      type: "bar",
      data: {
        labels: labels,
        datasets: [
          {
            label: "Produção (h)",
            data: dadosProducao,
            backgroundColor: "#3b82f6",
            stack: "s",
          },
          {
            label: "Preparo (h)",
            data: dadosPreparo,
            backgroundColor: "#eab308",
            stack: "s",
          },
        ],
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: {
            stacked: true,
            ticks: { color: corTexto },
            grid: { color: corGrid },
          },
          y: {
            stacked: true,
            ticks: { color: corTexto },
            grid: { color: corGrid },
          },
        },
        plugins: { legend: { labels: { color: corTexto } } },
      },
    });
  }

  function recolorirGrafico() {
    renderChart();
  }

  function renderOcupacao() {
    var el = $("cargamaquina-ocupacao");
    if (!el) return;
    var centros = agregarPorCentro(estado.operacoesAgendadasCompleto);
    if (!centros.length) {
      el.innerHTML = "";
      return;
    }
    var comPct = centros.map(function (c) {
      return Object.assign({}, c, { pctOcupacao: pctOcupacaoCentro(c) });
    });
    var gargalo = identificarGargalo(comPct);
    var html = "";
    comPct
      .sort(function (a, b) {
        return b.pctOcupacao - a.pctOcupacao;
      })
      .forEach(function (c) {
        var classe =
          c.pctOcupacao > 90
            ? "cm-oc-vermelho"
            : c.pctOcupacao >= 70
              ? "cm-oc-amarelo"
              : "cm-oc-verde";
        var ehGargalo = gargalo && gargalo.codCentro === c.codCentro;
        html +=
          '<div class="cm-ocupacao-card ' +
          classe +
          (ehGargalo ? " cm-oc-gargalo" : "") +
          '">' +
          '<div class="cm-oc-centro"><span>' +
          M.esc(c.codCentro) +
          (c.descCentro ? " - " + M.esc(c.descCentro) : "") +
          "</span>" +
          (ehGargalo
            ? '<i class="fa-solid fa-triangle-exclamation" title="Gargalo" style="color:var(--red)"></i>'
            : "") +
          "</div>" +
          '<div class="cm-oc-pct">' +
          fmtN(c.pctOcupacao) +
          "%</div>" +
          '<div class="cm-oc-bar"><div class="cm-oc-fill" style="width:' +
          Math.min(c.pctOcupacao, 100) +
          '%"></div></div>' +
          "</div>";
      });
    el.innerHTML = html;
  }

  function renderViolacoes() {
    var el = $("cargamaquina-violacoes");
    if (!el) return;
    var violacoes = analisarViolacoes(estado.operacoesAgendadasCompleto);
    estado._numsAtrasados = new Set(
      violacoes.map(function (v) {
        return v.numOrdem;
      }),
    );
    estado._violacoesPorOrdem = new Map(
      violacoes.map(function (v) {
        return [v.numOrdem, v];
      }),
    );
    if (!violacoes.length) {
      el.innerHTML = "";
      return;
    }
    var html =
      '<details class="cm-violacoes-card" open><summary><i class="fa-solid fa-clock-rotate-left" style="color:var(--red)"></i> Violações de Prazo <span class="contagem-chip">' +
      violacoes.length +
      "</span></summary>" +
      '<div class="tabela-grupos-wrap" style="margin:0;border:none;border-radius:0"><table class="comp-tabela"><thead><tr><th>Ordem</th><th>Item</th><th class="text-right">Atraso (dias)</th><th>Prazo Original</th><th>Conclusão Calculada</th></tr></thead><tbody>';
    violacoes.forEach(function (v) {
      html +=
        "<tr><td>" +
        M.esc(v.numOrdem) +
        "</td><td>" +
        M.esc(v.codItem) +
        " - " +
        M.esc(v.descricao) +
        '</td><td class="text-right" style="color:var(--red);font-weight:700">' +
        v.atrasoDias +
        "</td><td>" +
        fmtData(v.prazoOriginal) +
        "</td><td>" +
        fmtData(v.fimCalculado) +
        "</td></tr>";
    });
    html += "</tbody></table></div></details>";
    el.innerHTML = html;
  }

  function renderViolacoesMaterial() {
    var el = $("cargamaquina-violacoesMaterial");
    if (!el) return;
    var lista = extrairViolacoesMaterial(estado.operacoesAgendadasCompleto);
    var ambiguos = estado._alertasMascaraMaterial
      ? Array.from(estado._alertasMascaraMaterial).sort()
      : [];
    var htmlAmbiguos = "";
    if (ambiguos.length) {
      htmlAmbiguos =
        '<details class="cm-violacoes-card"><summary><i class="fa-solid fa-triangle-exclamation" style="color:var(--yellow)"></i> Máscara ambígua na checagem de material <span class="contagem-chip">' +
        ambiguos.length +
        "</span></summary>" +
        '<div style="padding:10px 14px;font-size:12px;line-height:1.5">Estes itens são produzidos em mais de uma máscara, sem correspondência exata com a máscara pedida. ' +
        "A produção própria deles foi <b>ignorada</b> na checagem de material, então um risco de falta envolvendo esses itens pode ser exagerado: " +
        ambiguos
          .map(function (c) {
            return M.esc(c);
          })
          .join(", ") +
        ".</div></details>";
    }
    if (!lista.length) {
      el.innerHTML = htmlAmbiguos;
      return;
    }
    var html =
      htmlAmbiguos +
      '<details class="cm-violacoes-card"><summary><i class="fa-solid fa-boxes-packing" style="color:var(--yellow)"></i> Risco de Falta de Material <span class="contagem-chip">' +
      lista.length +
      "</span></summary>" +
      '<div class="tabela-grupos-wrap" style="margin:0;border:none;border-radius:0"><table class="comp-tabela"><thead><tr><th>Ordem</th><th>Operação</th><th>Centro</th><th>Itens em falta</th></tr></thead><tbody>';
    lista.forEach(function (op) {
      var itens = (op.agMaterialItensFaltantes || [])
        .map(function (i) {
          return (
            M.esc(i.codigo) +
            (i.dataDisponivel
              ? " (disp. " + fmtData(i.dataDisponivel) + ")"
              : " (sem previsão)")
          );
        })
        .join(", ");
      html +=
        "<tr><td>" +
        M.esc(op.numOrdem) +
        "</td><td>" +
        M.esc(op.descOperacao) +
        "</td><td>" +
        M.esc(op.codCentro) +
        "</td><td>" +
        itens +
        "</td></tr>";
    });
    html += "</tbody></table></div></details>";
    el.innerHTML = html;
  }

  function renderListaCentros() {
    var el = $("cargamaquina-listaCentros");
    if (!el) return;
    var centros = agregarPorCentro(estado.operacoesAgendadas).sort(
      function (a, b) {
        return String(a.codCentro).localeCompare(String(b.codCentro));
      },
    );
    var html = "";
    centros.forEach(function (c) {
      var ops = c.operacoes.slice().sort(function (a, b) {
        var da = a.dtInicialDate ? a.dtInicialDate.getTime() : 0,
          db = b.dtInicialDate ? b.dtInicialDate.getTime() : 0;
        return da - db;
      });
      html +=
        '<details class="cm-centro-card"><summary><span>' +
        M.esc(c.codCentro) +
        (c.descCentro ? " - " + M.esc(c.descCentro) : "") +
        '</span><span class="contagem-chip">' +
        ops.length +
        " op.</span></summary>" +
        '<div class="tabela-grupos-wrap" style="margin:0;border:none;border-radius:0"><table class="comp-tabela"><thead><tr><th>Ordem</th><th>Item</th><th>Operação</th><th class="text-right">Horas</th><th>Início</th><th>Fim</th></tr></thead><tbody>';
      ops.forEach(function (op) {
        html +=
          "<tr><td>" +
          M.esc(op.numOrdem) +
          "</td><td>" +
          M.esc(op.codItem) +
          "</td><td>" +
          M.esc(op.descOperacao) +
          '</td><td class="text-right">' +
          fmtN(op.horasTotal) +
          "</td><td>" +
          fmtData(op.agInicioDate || op.dtInicialDate) +
          "</td><td>" +
          fmtData(op.agFimDate || op.dtFinalDate) +
          "</td></tr>";
      });
      html += "</tbody></table></div></details>";
    });
    el.innerHTML =
      html ||
      '<div class="vazio-aviso">Nenhuma operação para os filtros atuais.</div>';
  }

  function renderTemposPadrao() {
    var el = $("cargamaquina-temposPadrao");
    if (!el) return;
    var porCentro = new Map();
    estado.operacoes.forEach(function (op) {
      var cod = op.codCentro || "(sem centro)";
      if (!porCentro.has(cod))
        porCentro.set(cod, {
          descCentro: op.descCentro || "",
          itens: new Map(),
          semTempo: 0,
          estimado: 0,
        });
      var g = porCentro.get(cod);
      var chaveOp = op.codOperacao + "::" + op.descOperacao;
      if (!g.itens.has(chaveOp))
        g.itens.set(chaveOp, {
          codOperacao: op.codOperacao,
          descOperacao: op.descOperacao,
          codCentro: op.codCentro,
        });
      if (op.semTempo) g.semTempo++;
      if (op.tempoEstimado) g.estimado++;
    });
    if (!porCentro.size) {
      el.innerHTML =
        '<div class="vazio-aviso">Calcule a Carga Máquina ao menos uma vez para ver os centros/operações.</div>';
      return;
    }
    var html = "";
    Array.from(porCentro.keys())
      .sort()
      .forEach(function (cod) {
        var g = porCentro.get(cod);
        html +=
          '<details class="cm-tempos-centro"><summary>' +
          M.esc(cod) +
          (g.descCentro ? " - " + M.esc(g.descCentro) : "") +
          (g.semTempo
            ? ' <span class="contagem-chip" style="background:rgba(239,68,68,.15);color:var(--red)">' +
              g.semTempo +
              " sem tempo</span>"
            : "") +
          (g.estimado
            ? ' <span class="contagem-chip" style="background:rgba(234,179,8,.15);color:var(--yellow)">' +
              g.estimado +
              " estimado</span>"
            : "") +
          "</summary>";
        Array.from(g.itens.values()).forEach(function (it) {
          var chave = chaveTempoPadrao(it.codCentro, it.codOperacao);
          var valorAtual = estado.temposPadrao[chave] || "";
          html +=
            '<div class="cm-tempos-row"><span style="flex:1">' +
            M.esc(it.codOperacao) +
            " - " +
            M.esc(it.descOperacao) +
            '</span><input type="number" min="0" step="1" data-chave="' +
            M.esc(chave) +
            '" value="' +
            M.esc(valorAtual) +
            '" placeholder="seg/un" /></div>';
        });
        html += "</details>";
      });
    el.innerHTML = html;
  }

  // =====================================================================
  // Faixas de fundo do Gantt: horario fora de turno (dentro de um dia util)
  // e dias inteiros nao uteis (fim de semana/feriado) - type:"background" do
  // vis-timeline, sem "group" pra cobrir a altura inteira do grafico.
  // =====================================================================
  function feriadoDoDia(date) {
    var iso = fmtDataIso(date);
    return (estado.feriados || []).find(function (f) {
      return f.data === iso;
    });
  }

  function construirItensInativos(inicio, fim) {
    var cfg = obterTurnosConfig();
    var itens = [];
    var idc = 1;
    function addMin(base, min) {
      return new Date(
        base.getFullYear(),
        base.getMonth(),
        base.getDate(),
        0,
        min,
        0,
        0,
      );
    }
    function bg(ini, f, cls) {
      if (f.getTime() <= ini.getTime()) return;
      itens.push({
        id: "bg" + idc++,
        start: ini,
        end: f,
        type: "background",
        className: cls,
      });
    }
    var atual = new Date(
      inicio.getFullYear(),
      inicio.getMonth(),
      inicio.getDate(),
    );
    var limite = new Date(fim.getFullYear(), fim.getMonth(), fim.getDate() + 1);
    var guarda = 0;
    while (atual.getTime() < limite.getTime() && guarda++ < 3660) {
      var diaSemana = atual.getDay();
      var feriado = feriadoDoDia(atual);
      if (diaSemana === 0 || diaSemana === 6 || feriado) {
        bg(
          new Date(atual),
          addMin(atual, 1440),
          feriado ? "cm-bg-feriado" : "cm-bg-inativo",
        );
      } else {
        if (cfg.turno1.iniMin > 0)
          bg(
            addMin(atual, 0),
            addMin(atual, cfg.turno1.iniMin),
            "cm-bg-inativo",
          );
        if (cfg.turno2.duracao > 0 && cfg.turno2.iniMin > cfg.turno1.fimMin)
          bg(
            addMin(atual, cfg.turno1.fimMin),
            addMin(atual, cfg.turno2.iniMin),
            "cm-bg-inativo",
          );
        var fimUltimoTurno =
          cfg.turno2.duracao > 0 ? cfg.turno2.fimMin : cfg.turno1.fimMin;
        if (fimUltimoTurno < 1440)
          bg(
            addMin(atual, fimUltimoTurno),
            addMin(atual, 1440),
            "cm-bg-inativo",
          );
      }
      atual.setDate(atual.getDate() + 1);
    }
    return itens;
  }

  // =====================================================================
  // Gantt (vis-timeline) - uma faixa por centro, subfaixas por recurso
  // paralelo (op.agRecurso), marca do "Início do planejamento".
  // =====================================================================

  // Cor de cada bloco do Gantt agora é por item (op.codItem), nao por
  // origem - assim uma mesma trilha/centro pode mostrar varias cores ao
  // mesmo tempo (uma por item diferente passando por ali). Hash simples
  // (djb2) do codigo do item vira um "hue" estavel: o mesmo item sempre
  // cai na mesma cor, em qualquer render/sessao, sem precisar guardar um
  // mapa item->cor em disco. S/L fixos numa faixa que mantem o texto
  // branco do bloco legivel em cima (ver uso em renderTimeline abaixo).

  function corPorItem(codItem) {
    var chave = codItem || "";
    if (_corItemCache.has(chave)) return _corItemCache.get(chave);
    var hash = 0;
    for (var i = 0; i < chave.length; i++)
      hash = (hash * 31 + chave.charCodeAt(i)) >>> 0;
    var cor = "hsl(" + (hash % 360) + ", 58%, 42%)";
    _corItemCache.set(chave, cor);
    return cor;
  }

  function renderTimeline() {
    var container = $("cargamaquina-gantt");
    if (!container) return;
    if (!window.vis) {
      // vis-timeline e carregado sob demanda: desenha assim que chegar.
      M.carregarCSS(M.LIBS.visCss);
      M.carregarScript(M.LIBS.vis).then(renderTimeline, function (e) {
        console.error(e);
      });
      return;
    }
    var ops = estado.operacoesAgendadas;

    var infoCentro = {};
    ops.forEach(function (op) {
      var cod = op.codCentro || "(sem centro)";
      if (!infoCentro[cod]) infoCentro[cod] = op.descCentro || "";
    });
    // Respeita a ordem definida em Configurações > Carga Máquina > Recursos
    // por Centro (botões ▲▼, persistida em recursosCentros[cod].ordem) em
    // vez de alfabética - equivalente ao drag-order do módulo original.
    var codsOrdenados = Object.keys(infoCentro).sort(function (a, b) {
      var oa = ordemCentro(a),
        ob = ordemCentro(b);
      if (oa !== ob) return oa - ob;
      return String(a).localeCompare(String(b), undefined, { numeric: true });
    });
    var groups = new vis.DataSet(
      codsOrdenados.map(function (cod, i) {
        return {
          id: cod,
          content:
            M.esc(cod) +
            (infoCentro[cod] ? " - " + M.esc(infoCentro[cod]) : ""),
          order: i,
        };
      }),
    );

    var items = new vis.DataSet();
    var idCounter = 1;
    var minD = null,
      maxD = null;
    // numOrdem -> [{itemId, seq}] ordenado por seq - usado pra desenhar as
    // setas de sequencia (OP10->OP20->...) e localizar a ULTIMA operacao de
    // uma ordem fornecedora (seta de dependencia de material). Espelha
    // ganttOpsPorId/itemIdsPorOrdemGantt do modulo original.
    var itemIdsPorOrdem = {};
    ops.forEach(function (op) {
      var inicio = op.agInicioDate || op.dtInicialDate;
      var fim = op.agFimDate || op.dtFinalDate;
      if (!inicio || !fim) return;
      if (fim.getTime() <= inicio.getTime())
        fim = new Date(
          inicio.getTime() + PISO_DURACAO_OPERACAO_HORAS * 3600000,
        );
      if (!minD || inicio.getTime() < minD.getTime()) minD = inicio;
      if (!maxD || fim.getTime() > maxD.getTime()) maxD = fim;
      var itemId = idCounter++;
      // op-origem-* nao pinta mais o fundo do bloco (isso agora e' por item,
      // ver corPorItem) - vira so uma faixa lateral (border-left) pra ainda
      // dar pra distinguir Interno/Terceiro so' de bater o olho.
      var classes = [
        "gantt-op-" + itemId,
        op.origem === "Terceiro" ? "op-origem-terceiro" : "op-origem-interno",
      ];
      if (!itemIdsPorOrdem[op.numOrdem]) itemIdsPorOrdem[op.numOrdem] = [];
      itemIdsPorOrdem[op.numOrdem].push({
        itemId: itemId,
        seq: Number(op.seq) || 0,
      });
      var atrasada =
        estado._numsAtrasados && estado._numsAtrasados.has(op.numOrdem);
      if (atrasada) classes.push("op-atraso");
      if (op.agMaterialOk === false) classes.push("op-material-sem-previsao");
      else if (op.agEmpurradaPorMaterial) classes.push("op-material-empurrada");

      var recurso = recursoCentro(op.codCentro);
      var linhasTitle = [
        "Ordem " + op.numOrdem + " — " + op.codItem,
        op.descricao || "",
        "Seq " + op.seq + " · " + (op.descOperacao || "").toUpperCase(),
        "Qtde: " + fmtN(op.qtdePendente) + " " + (op.unidMed || ""),
        "Carga: " + fmtN(op.horasTotal) + " h",
        "Origem: " + (op.origem || "—"),
        "Recurso " + (op.agRecurso || 1) + " de " + recurso.quantidade,
      ];
      if (op.tempoEstimado)
        linhasTitle.push(
          "⏱ Tempo estimado (padrão cadastrado, sem tempo no ERP)",
        );
      if (atrasada) {
        var v =
          estado._violacoesPorOrdem &&
          estado._violacoesPorOrdem.get(op.numOrdem);
        linhasTitle.push(
          "⚠ Atraso previsto" +
            (v
              ? ": " +
                v.atrasoDias +
                "d (prazo " +
                fmtDataSimples(v.prazoOriginal) +
                ")"
              : ""),
        );
      }
      if (op.agMaterialOk === false) {
        var faltantes = (op.agMaterialItensFaltantes || [])
          .map(function (i) {
            return (
              i.codigo +
              " (" +
              fmtN(i.faltaQtd) +
              (i.dataDisponivel
                ? ", disp. " + fmtDataSimples(i.dataDisponivel)
                : ", sem previsão de recebimento") +
              (i.ordemFornecedora ? ", ordem " + i.ordemFornecedora : "") +
              ")"
            );
          })
          .join(", ");
        linhasTitle.push("📦 Falta material: " + faltantes);
      } else if (op.agEmpurradaPorMaterial) {
        linhasTitle.push("📦 Ordem empurrada por disponibilidade de material");
      }

      items.add({
        id: itemId,
        group: op.codCentro || "(sem centro)",
        subgroup: "r" + (op.agRecurso || 1),
        start: inicio,
        end: fim,
        // Operacao nao entra mais aqui - a trilha (centro/maquina) ja deixa
        // isso implicito. Numero da OP tambem saiu do texto do bloco (ainda
        // aparece no tooltip/title abaixo) - so' item + qtde no bloco.
        content: M.esc(op.codItem) + " · " + fmtN(op.qtdePendente),
        className: classes.join(" "),
        style: "background-color: " + corPorItem(op.codItem) + ";",
        title: linhasTitle.join("\n"),
        _op: op,
      });
    });

    // Sombreado de fora-de-turno/feriado: gerado numa janela mais larga que o
    // periodo real das operacoes (soh pra cobrir o que da pra rolar ate o
    // limite "min" abaixo e um pouco de folga adiante), independente do
    // limite de navegacao em si.
    if (minD && maxD) {
      var padIni = new Date(minD.getTime() - 21 * 86400000);
      var padFim = new Date(maxD.getTime() + 21 * 86400000);
      var maxSpanMs = 400 * 86400000;
      if (padFim.getTime() - padIni.getTime() > maxSpanMs)
        padFim = new Date(padIni.getTime() + maxSpanMs);
      construirItensInativos(padIni, padFim).forEach(function (bgItem) {
        items.add(bgItem);
      });
    }
    ganttItems = items;
    Object.keys(itemIdsPorOrdem).forEach(function (numOrdem) {
      itemIdsPorOrdem[numOrdem].sort(function (a, b) {
        return a.seq - b.seq;
      });
    });
    estado._itemIdsPorOrdem = itemIdsPorOrdem;

    // Igual ao modulo original: so' trava o passado (1 dia antes da operacao
    // mais cedo) - "min", sem "max" nenhum, pra nao impedir o usuario de
    // rolar pro futuro o quanto quiser.
    var ganttMin = minD ? new Date(minD.getTime() - 86400000) : undefined;

    var opts = {
      // altura fixa via option (nao so' CSS): sem isso, o vis-timeline mede o
      // proprio conteudo pra decidir a altura dentro de um container flex
      // (.cm-gantt-shell/.cm-gantt-main/.cm-gantt), gerando um ciclo de
      // redraw->remedir->redraw ("infinite loop in redraw?" no console).
      height: "100%",
      // stack:false (em vez do default true) e proposital: com stack:true o
      // vis-timeline evita sobreposicao VISUAL (empurrando pra novas linhas
      // quando o retangulo renderizado - que inclui a largura do texto do
      // content, nao so' a duracao real - colide com outro item), o que com
      // muitas operacoes curtas gera dezenas de linhas por centro sem
      // relacao com o numero real de recursos paralelos configurado. Com
      // stack:false + stackSubgroups:true, cada subgroup (op.agRecurso, uma
      // pista/recurso) vira exatamente UMA linha - o motor de agendamento ja
      // garante que operacoes da mesma pista nunca se sobrepoem no tempo,
      // entao nao ha necessidade do vis re-empacotar visualmente.
      stack: false,
      stackSubgroups: true,
      groupOrder: "order",
      orientation: "top",
      zoomable: true,
      moveable: true,
      horizontalScroll: true,
      zoomMin: 1000 * 60 * 60,
      zoomMax: 1000 * 60 * 60 * 24 * 365,
      // so' trava o passado (ganttMin, calculado acima) - igual o original,
      // sem "max": o futuro fica livre pra rolar/arrastar sem limite.
      min: ganttMin,
      margin: { item: 4, axis: 8 },
      selectable: true,
      tooltip: { followMouse: true, overflowMethod: "flip" },
      // "fitItems" (igual o original) em vez do default "auto": cada faixa
      // de centro/recurso fica do tamanho exato do conteudo, sem sobra de
      // altura por linha - o resto do espaço vertical vai pra caber mais
      // centros na tela, nao pra inflar as linhas que ja tem.
      groupHeightMode: "fitItems",
    };

    if (timeline) {
      timeline.destroy();
      timeline = null;
    }
    timeline = new vis.Timeline(container, items, groups, opts);
    // Clique simples: destaca todas as operacoes da mesma ordem + desenha a
    // cadeia de setas (sequencia dentro da ordem + dependencia de material
    // com outras ordens do proprio conjunto agendado). Duplo clique: abre o
    // modal de detalhe - igual o original (select != abrir modal).
    timeline.on("select", function (props) {
      if (!props.items.length) {
        timeline.setSelection([]);
        destacarCadeiaPrecedencia(null);
        return;
      }
      var item = items.get(props.items[0]);
      if (!item || !item._op) return;
      var numOrdem = item._op.numOrdem;
      var ids = [];
      ganttItems.forEach(function (it) {
        if (it._op && it._op.numOrdem === numOrdem) ids.push(it.id);
      });
      timeline.setSelection(ids);
      destacarCadeiaPrecedencia(item._op);
    });
    timeline.on("doubleClick", function (props) {
      if (props.item == null) return;
      var item = items.get(props.item);
      if (item && item._op) abrirModalOperacao(item._op);
    });
    // As setas sao posicionadas via getBoundingClientRect() dos elementos
    // .gantt-op-<id> - precisam ser redesenhadas sempre que o vis-timeline
    // muda o pan/zoom (evento "changed") ou o container muda de tamanho
    // (ResizeObserver, ex: recolher a sidebar/redimensionar a janela).
    timeline.on("changed", function () {
      desenharSetasPrecedencia(
        estado._setasAtuais,
        estado._setasAtuaisAtrasada,
      );
    });
    if (typeof ResizeObserver !== "undefined") {
      if (estado._resizeObs) estado._resizeObs.disconnect();
      estado._resizeObs = new ResizeObserver(function () {
        if (!timeline) return;
        try {
          timeline.redraw();
          desenharSetasPrecedencia(
            estado._setasAtuais,
            estado._setasAtuaisAtrasada,
          );
        } catch (e) {}
      });
      estado._resizeObs.observe(container);
    }

    if (estado.agendamentoAgora) {
      try {
        timeline.addCustomTime(estado.agendamentoAgora, "inicio");
        timeline.setCustomTimeMarker("Início do planejamento", "inicio");
      } catch (e) {}
    } else {
      timeline.setOptions({ showCurrentTime: true });
    }

    if (estado.ordemSelecionada) destacarOrdemNoGantt(estado.ordemSelecionada);
    else desenharSetasPrecedencia([]);
  }

  // =====================================================================
  // Setas de precedencia/dependencia - overlay SVG sobre o Gantt, desenhado
  // por cima dos blocos via getBoundingClientRect() (vis-timeline nao tem
  // uma API nativa pra "linha entre dois itens"). Dois tipos de par:
  // "sequencia" (OP10->OP20->... dentro da MESMA ordem, sempre visivel ao
  // selecionar) e "material" (da ULTIMA operacao da ordem que FORNECE um
  // componente até a operacao desta ordem que ficou faltando esse
  // componente - ver op.agOrdensFornecedoras em avaliarMaterialOperacoes).
  // =====================================================================
  function destacarCadeiaPrecedencia(op) {
    if (!op) {
      desenharSetasPrecedencia([]);
      return;
    }
    var mapaOrdem = estado._itemIdsPorOrdem || {};
    var cadeia = mapaOrdem[op.numOrdem] || [];
    var pares = [];
    for (var i = 1; i < cadeia.length; i++) {
      pares.push({
        deId: cadeia[i - 1].itemId,
        paraId: cadeia[i].itemId,
        tipo: "sequencia",
      });
    }
    (estado.operacoesAgendadas || []).forEach(function (opAtual) {
      if (
        opAtual.numOrdem !== op.numOrdem ||
        !opAtual.agOrdensFornecedoras ||
        !opAtual.agOrdensFornecedoras.length
      )
        return;
      var itemAtual = cadeia.find(function (c) {
        return c.seq === (Number(opAtual.seq) || 0);
      });
      if (!itemAtual) return;
      opAtual.agOrdensFornecedoras.forEach(function (numOrdemFornecedora) {
        var cadeiaFornecedora = mapaOrdem[numOrdemFornecedora];
        if (!cadeiaFornecedora || !cadeiaFornecedora.length) return;
        var ultimaOp = cadeiaFornecedora[cadeiaFornecedora.length - 1];
        pares.push({
          deId: ultimaOp.itemId,
          paraId: itemAtual.itemId,
          tipo: "material",
        });
      });
    });
    var atrasada =
      estado._numsAtrasados && estado._numsAtrasados.has(op.numOrdem);
    desenharSetasPrecedencia(pares, atrasada);
  }

  function desenharSetasPrecedencia(pares, atrasada) {
    var container = $("cargamaquina-gantt");
    if (!container) return;
    estado._setasAtuais = pares || [];
    estado._setasAtuaisAtrasada = !!atrasada;
    var svg = container.querySelector(".gantt-setas-svg");
    if (!svg) {
      svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "gantt-setas-svg");
      svg.innerHTML =
        "<defs>" +
        '<marker id="cmSetaPonta" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 Z" class="gantt-seta-arrowhead"></path></marker>' +
        '<marker id="cmSetaPontaAtraso" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 Z" class="gantt-seta-arrowhead atraso"></path></marker>' +
        '<marker id="cmSetaPontaMaterial" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 Z" class="gantt-seta-arrowhead material"></path></marker>' +
        "</defs>";
      container.appendChild(svg);
    }
    while (svg.childNodes.length > 1) svg.removeChild(svg.lastChild);
    if (!pares || !pares.length) return;
    var containerRect = container.getBoundingClientRect();
    pares.forEach(function (par) {
      var elDe = container.querySelector(".gantt-op-" + par.deId);
      var elPara = container.querySelector(".gantt-op-" + par.paraId);
      if (!elDe || !elPara) return;
      var rDe = elDe.getBoundingClientRect();
      var rPara = elPara.getBoundingClientRect();
      var x1 = rDe.left + rDe.width / 2 - containerRect.left;
      var y1 = rDe.top + rDe.height / 2 - containerRect.top;
      var x2 = rPara.left + rPara.width / 2 - containerRect.left;
      var y2 = rPara.top + rPara.height / 2 - containerRect.top;
      var midX = (x1 + x2) / 2;
      var d =
        "M" +
        x1 +
        "," +
        y1 +
        " C" +
        midX +
        "," +
        y1 +
        " " +
        midX +
        "," +
        y2 +
        " " +
        x2 +
        "," +
        y2;
      var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      var ehMaterial = par.tipo === "material";
      path.setAttribute(
        "class",
        "gantt-seta-path" +
          (ehMaterial ? " material" : "") +
          (atrasada && !ehMaterial ? " atraso" : ""),
      );
      path.setAttribute(
        "marker-end",
        ehMaterial
          ? "url(#cmSetaPontaMaterial)"
          : atrasada
            ? "url(#cmSetaPontaAtraso)"
            : "url(#cmSetaPonta)",
      );
      svg.appendChild(path);
    });
  }

  function zoomGantt(fator) {
    if (!timeline) return;
    var range = timeline.getWindow();
    var centro = (range.start.getTime() + range.end.getTime()) / 2;
    var duracaoAtual = range.end.getTime() - range.start.getTime();
    var novaDuracao = duracaoAtual / fator;
    timeline.setWindow(
      new Date(centro - novaDuracao / 2),
      new Date(centro + novaDuracao / 2),
    );
    zoomPercent = Math.max(10, Math.round(zoomPercent * fator));
    if ($("cargamaquina-zoomLabel"))
      $("cargamaquina-zoomLabel").textContent = zoomPercent + "%";
  }

  function ganttAjustar() {
    if (!timeline) return;
    timeline.fit();
    zoomPercent = 100;
    if ($("cargamaquina-zoomLabel"))
      $("cargamaquina-zoomLabel").textContent = "100%";
  }

  function ganttIrParaHoje() {
    if (timeline) timeline.moveTo(new Date());
  }

  function destacarOrdemNoGantt(numOrdem) {
    if (!timeline || !ganttItems) return;
    var ids = [];
    var primeiroOp = null;
    ganttItems.forEach(function (it) {
      if (it._op && it._op.numOrdem === numOrdem) {
        ids.push(it.id);
        if (!primeiroOp) primeiroOp = it._op;
      }
    });
    timeline.setSelection(ids);
    destacarCadeiaPrecedencia(primeiroOp);
    if (ids.length) {
      var it = ganttItems.get(ids[0]);
      timeline.moveTo(it.start);
    }
  }

  function abrirModalOperacao(op) {
    var body = $("cargamaquina-modalOperacaoBody");
    if (!body) return;
    var violacao =
      estado._violacoesPorOrdem && estado._violacoesPorOrdem.get(op.numOrdem);
    var recurso = recursoCentro(op.codCentro);
    $("cargamaquina-modalOperacaoTitulo").innerHTML =
      '<i class="fa-solid fa-diagram-project" style="color: var(--accent)"></i> Ordem ' +
      M.esc(op.numOrdem) +
      " — " +
      M.esc(op.codItem);

    var h = "";
    h +=
      '<div class="modal-section-title"><i class="fa-solid fa-box-open"></i> Ordem</div>';
    h += campoModal("Item", op.codItem + " — " + (op.descricao || ""));
    h += campoModal(
      "Quantidade pendente",
      fmtN(op.qtdePendente) + " " + (op.unidMed || ""),
    );
    h += campoModal(
      "Prazo original (ERP)",
      fmtDataSimples(op.dtInicialDate) + " → " + fmtDataSimples(op.dtFinalDate),
    );

    h +=
      '<div class="modal-section-title"><i class="fa-solid fa-gear"></i> Operação</div>';
    h += campoModal("Sequência", op.seq);
    h += campoModal(
      "Operação",
      (op.descOperacao || "") + " (" + op.codOperacao + ")",
    );
    h += campoModal(
      "Centro de trabalho",
      (op.descCentro || "") + " (" + op.codCentro + ")",
    );
    h += campoModal("Origem", op.origem || "—");
    h += campoModal(
      "Recurso",
      (op.agRecurso || 1) + " de " + recurso.quantidade,
    );
    h +=
      '<div class="det-campo"><div class="det-label">Tempo padrão</div><div class="det-valor">' +
      (op.tempoEstimado
        ? M.esc((op.tempoPadraoSeg || 0) + " s / un.") +
          ' <span class="badge" style="background:rgba(234,179,8,.18);color:var(--yellow-soft-text)">estimado</span>'
        : M.esc((op.tempo || 0) + " " + (op.unidMedTempo || "") + " / un.")) +
      "</div></div>";
    h += campoModal("Tempo de preparo", (op.tempoPreparo || 0) + " s");
    h += campoModal("Carga total", fmtN(op.horasTotal) + " h");

    h +=
      '<div class="modal-section-title"><i class="fa-solid fa-timeline"></i> ' +
      (op.agInicioDate ? "Agendamento calculado" : "Datas da ordem (ERP)") +
      "</div>";
    h += campoModal(
      "Início" + (op.agInicioDate ? " calculado" : ""),
      fmtData(op.agInicioDate || op.dtInicialDate),
    );
    h += campoModal(
      "Fim" + (op.agFimDate ? " calculado" : ""),
      fmtData(op.agFimDate || op.dtFinalDate),
    );
    if (violacao) {
      h +=
        '<div class="det-campo"><div class="det-label">Situação</div><div class="det-valor" style="color:var(--red)"><i class="fa-solid fa-triangle-exclamation"></i> Atraso previsto de ' +
        violacao.atrasoDias +
        " dia(s) — ordem deveria terminar em " +
        M.esc(fmtDataSimples(violacao.prazoOriginal)) +
        "</div></div>";
    } else {
      h +=
        '<div class="det-campo"><div class="det-label">Situação</div><div class="det-valor" style="color:var(--green)">Dentro do prazo</div></div>';
    }
    if (op.agMaterialOk === false) {
      var itens = (op.agMaterialItensFaltantes || [])
        .map(function (i) {
          return (
            M.esc(i.codigo) +
            (i.dataDisponivel
              ? " (disp. " + fmtDataSimples(i.dataDisponivel)
              : " (sem previsão") +
            (i.ordemFornecedora
              ? " — ordem " + M.esc(i.ordemFornecedora)
              : "") +
            ")"
          );
        })
        .join(", ");
      h +=
        '<div class="det-campo"><div class="det-label">Material</div><div class="det-valor" style="color:var(--red)"><i class="fa-solid fa-boxes-packing"></i> Faltando: ' +
        itens +
        "</div></div>";
    } else if (op.agEmpurradaPorMaterial) {
      h +=
        '<div class="det-campo"><div class="det-label">Material</div><div class="det-valor" style="color:var(--yellow-soft-text)"><i class="fa-solid fa-boxes-packing"></i> Ordem empurrada por disponibilidade de material (já resolvido)</div></div>';
    }
    if (op.componentes && op.componentes.length) {
      h +=
        '<div class="modal-section-title"><i class="fa-solid fa-cubes"></i> Componentes</div>';
      op.componentes.forEach(function (c) {
        h += campoModal(
          c.codItem + " — " + (c.descItem || ""),
          fmtN(
            c.qtdePendenteNecessidade != null
              ? c.qtdePendenteNecessidade
              : c.qtdeNecessaria,
          ) +
            " " +
            (c.unidMed || ""),
        );
      });
    }
    h +=
      '<div style="margin-top: 16px; text-align: right"><button class="btn-secundario" type="button" data-localizar-ordem="' +
      M.esc(op.numOrdem) +
      '"><i class="fa-solid fa-list"></i> Localizar na lateral</button></div>';

    body.innerHTML = h;
    $("cargamaquina-modalOperacao").classList.add("show");
  }

  function localizarOrdemNaLateral(numOrdem) {
    estado.ordemSelecionada = numOrdem;
    var sidebar = $("cargamaquina-sidebarOrdens");
    if (sidebar) sidebar.classList.remove("recolhida");
    renderSidebarOrdens();
    destacarOrdemNoGantt(numOrdem);
    $("cargamaquina-modalOperacao").classList.remove("show");
    var el = document.querySelector(
      '.cm-sidebar-item[data-num-ordem="' + CSS.escape(String(numOrdem)) + '"]',
    );
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  // =====================================================================
  // Sidebar de ordens (busca + seleção -> destaque no Gantt).
  // =====================================================================
  function renderSidebarOrdens() {
    var el = $("cargamaquina-sidebarLista");
    if (!el) return;
    var buscaEl = $("cargamaquina-sidebarBusca");
    var busca = ((buscaEl && buscaEl.value) || "").toLowerCase().trim();
    var ordens = agregarPorOrdem(estado.operacoesAgendadasCompleto);
    if (busca) {
      ordens = ordens.filter(function (o) {
        return (
          (o.numOrdem + " " + o.codItem + " " + o.descricao)
            .toLowerCase()
            .indexOf(busca) !== -1
        );
      });
    }
    ordens.sort(function (a, b) {
      return String(a.numOrdem).localeCompare(String(b.numOrdem), undefined, {
        numeric: true,
      });
    });
    var html = "";
    ordens.forEach(function (o) {
      var selecionada = estado.ordemSelecionada === o.numOrdem;
      html +=
        '<div class="cm-sidebar-item' +
        (selecionada ? " selecionada" : "") +
        '" data-num-ordem="' +
        M.esc(o.numOrdem) +
        '"><div class="cm-si-num">' +
        M.esc(o.numOrdem) +
        '</div><div class="cm-si-desc">' +
        M.esc(o.codItem) +
        " - " +
        M.esc(o.descricao) +
        "</div></div>";
    });
    el.innerHTML = html || '<div class="vazio-aviso">Nenhuma ordem.</div>';
  }

  // =====================================================================
  // Config UI - turnos/opções, feriados, recursos por centro (aba "Carga
  // Máquina" de Configurações). Nada aqui recalcula o agendamento sozinho -
  // só persiste e avisa o usuário a clicar em "Calcular Carga Máquina"
  // (mesmo padrão adotado pelo módulo original: cálculo sempre sob demanda).
  // =====================================================================
  async function prepararConfigTurnos() {
    await garantirConfigCarregada();
    var t = estado.turnos;
    if ($("cargamaquina-turno1Inicio"))
      $("cargamaquina-turno1Inicio").value = t.turno1Inicio;
    if ($("cargamaquina-turno1Fim"))
      $("cargamaquina-turno1Fim").value = t.turno1Fim;
    if ($("cargamaquina-turno2Inicio"))
      $("cargamaquina-turno2Inicio").value = t.turno2Inicio;
    if ($("cargamaquina-turno2Fim"))
      $("cargamaquina-turno2Fim").value = t.turno2Fim;
    if ($("cargamaquina-schedToggleInput"))
      $("cargamaquina-schedToggleInput").checked = !!t.agendamento;
    if ($("cargamaquina-pisoDtInicialInput"))
      $("cargamaquina-pisoDtInicialInput").checked = !!t.pisoDtInicial;
    if ($("cargamaquina-verificarMaterialInput"))
      $("cargamaquina-verificarMaterialInput").checked = !!t.verificarMaterial;
    if (estado._turnosWired) return;
    estado._turnosWired = true;
    $("cargamaquina-btnSalvarTurnos").addEventListener(
      "click",
      async function () {
        estado.turnos = {
          turno1Inicio: $("cargamaquina-turno1Inicio").value || "07:30",
          turno1Fim: $("cargamaquina-turno1Fim").value || "11:40",
          turno2Inicio: $("cargamaquina-turno2Inicio").value || "12:40",
          turno2Fim: $("cargamaquina-turno2Fim").value || "17:30",
          agendamento: $("cargamaquina-schedToggleInput").checked,
          pisoDtInicial: $("cargamaquina-pisoDtInicialInput").checked,
          verificarMaterial: $("cargamaquina-verificarMaterialInput").checked,
        };
        await configSet(CHAVE_TURNOS, estado.turnos);
        invalidarTurnosConfigCache();
        feedbackConfig(
          "cargamaquina-feedbackTurnos",
          'Configurações salvas — clique em "Calcular Carga Máquina" para aplicar.',
        );
      },
    );
  }

  function renderFeriadosUI() {
    var el = $("cargamaquina-feriadosLista");
    if (!el) return;
    var html = "";
    (estado.feriados || []).forEach(function (f, idx) {
      html +=
        '<div class="cm-feriado-linha"><span style="width:100px">' +
        M.esc(f.data) +
        '</span><span style="flex:1">' +
        M.esc(f.nome || "") +
        '</span><button type="button" class="cm-btn-remover" data-idx="' +
        idx +
        '"><i class="fa-solid fa-xmark"></i></button></div>';
    });
    el.innerHTML =
      html || '<div class="config-vazio">Nenhum feriado cadastrado.</div>';
  }

  async function prepararConfigFeriados() {
    await garantirConfigCarregada();
    renderFeriadosUI();
    if (estado._feriadosWired) return;
    estado._feriadosWired = true;
    $("cargamaquina-btnAddFeriado").addEventListener("click", function () {
      var data = $("cargamaquina-novoFeriadoData").value;
      var nome = $("cargamaquina-novoFeriadoNome").value.trim();
      if (!data) return;
      estado.feriados = estado.feriados || [];
      if (
        estado.feriados.some(function (f) {
          return f.data === data;
        })
      ) {
        $("cargamaquina-novoFeriadoData").value = "";
        $("cargamaquina-novoFeriadoNome").value = "";
        return;
      }
      estado.feriados.push({ data: data, nome: nome });
      estado.feriados.sort(function (a, b) {
        return a.data.localeCompare(b.data);
      });
      $("cargamaquina-novoFeriadoData").value = "";
      $("cargamaquina-novoFeriadoNome").value = "";
      renderFeriadosUI();
    });
    $("cargamaquina-feriadosLista").addEventListener("click", function (e) {
      var btn = e.target.closest(".cm-btn-remover");
      if (!btn) return;
      estado.feriados.splice(Number(btn.dataset.idx), 1);
      renderFeriadosUI();
    });
    $("cargamaquina-btnRestaurarFeriados").addEventListener(
      "click",
      function () {
        estado.feriados = FERIADOS_PADRAO.slice();
        renderFeriadosUI();
      },
    );
    $("cargamaquina-btnSalvarFeriados").addEventListener(
      "click",
      async function () {
        await configSet(CHAVE_FERIADOS, estado.feriados);
        invalidarTurnosConfigCache();
        feedbackConfig(
          "cargamaquina-feedbackFeriados",
          'Feriados salvos — clique em "Calcular Carga Máquina" para aplicar.',
        );
      },
    );
  }

  function centrosPadraoUniao() {
    var mapa = new Map();
    CENTROS_PADRAO.forEach(function (c) {
      mapa.set(c.codCentro, {
        codCentro: c.codCentro,
        descCentro: c.descCentro,
      });
    });
    agruparCentrosOperacoes(estado.operacoes || []).forEach(function (c) {
      if (!mapa.has(c.codCentro))
        mapa.set(c.codCentro, {
          codCentro: c.codCentro,
          descCentro: c.descCentro,
        });
    });
    return Array.from(mapa.values());
  }

  function listarCentrosRecursos() {
    var mapa = new Map();
    centrosPadraoUniao().forEach(function (c) {
      mapa.set(c.codCentro, c);
    });
    Object.keys(estado.recursosCentros || {}).forEach(function (cod) {
      var r = estado.recursosCentros[cod];
      if (r && r.nome && !mapa.has(cod))
        mapa.set(cod, { codCentro: cod, descCentro: r.nome });
    });
    return Array.from(mapa.values())
      .filter(function (c) {
        var r = (estado.recursosCentros || {})[c.codCentro];
        return !(r && r.excluido);
      })
      .sort(function (a, b) {
        var ra = (estado.recursosCentros || {})[a.codCentro],
          rb = (estado.recursosCentros || {})[b.codCentro];
        var oa = ra && ra.ordem != null ? ra.ordem : Infinity;
        var ob = rb && rb.ordem != null ? rb.ordem : Infinity;
        if (oa !== ob) return oa - ob;
        return String(a.codCentro).localeCompare(
          String(b.codCentro),
          undefined,
          { numeric: true },
        );
      });
  }

  // Ordem de exibicao dos centros no Gantt (agregarPorCentro/renderTimeline)
  // e na propria tabela de config - persistida em recursosCentros[cod].ordem,
  // editavel pelos botoes ▲▼ abaixo (equivalente ao drag-order do original).
  function ordemCentro(cod) {
    var r = (estado.recursosCentros || {})[cod];
    return r && r.ordem != null ? r.ordem : Infinity;
  }

  function moverCentro(cod, direcao) {
    var lista = listarCentrosRecursos();
    var idx = lista.findIndex(function (c) {
      return c.codCentro === cod;
    });
    var alvo = idx + direcao;
    if (idx === -1 || alvo < 0 || alvo >= lista.length) return;
    estado.recursosCentros = estado.recursosCentros || {};
    // materializa um "ordem" concreto pra todos os centros visiveis antes de
    // trocar (na 1a vez que o usuario reordena, todos ainda estao com ordem
    // implicito = Infinity/alfabetico) - sem isso, trocar dois "Infinity"
    // entre si nao muda nada.
    lista.forEach(function (c, i) {
      var atual = estado.recursosCentros[c.codCentro] || {};
      if (atual.ordem == null) atual.ordem = i;
      estado.recursosCentros[c.codCentro] = atual;
    });
    var a = estado.recursosCentros[lista[idx].codCentro];
    var b = estado.recursosCentros[lista[alvo].codCentro];
    var tmp = a.ordem;
    a.ordem = b.ordem;
    b.ordem = tmp;
    renderRecursosCentros();
  }

  function renderRecursosCentros() {
    var el = $("cargamaquina-recursosCentrosLista");
    if (!el) return;
    var centros = listarCentrosRecursos();
    if (!centros.length) {
      el.innerHTML =
        '<div class="config-vazio">Nenhum centro de trabalho carregado ainda.</div>';
      return;
    }
    var html = "";
    centros.forEach(function (c, i) {
      var r = (estado.recursosCentros || {})[c.codCentro] || {};
      var qtd = r.quantidade || 1,
        ef = r.eficiencia != null ? r.eficiencia : 100;
      html +=
        '<div class="cm-recurso-linha"><span class="cm-recurso-ordem">' +
        '<button type="button" class="cm-btn-mover" data-mover="' +
        M.esc(c.codCentro) +
        '" data-dir="-1" title="Mover pra cima"' +
        (i === 0 ? " disabled" : "") +
        '><i class="fa-solid fa-chevron-up"></i></button>' +
        '<button type="button" class="cm-btn-mover" data-mover="' +
        M.esc(c.codCentro) +
        '" data-dir="1" title="Mover pra baixo"' +
        (i === centros.length - 1 ? " disabled" : "") +
        '><i class="fa-solid fa-chevron-down"></i></button>' +
        '</span><span style="width:190px">' +
        M.esc(c.codCentro) +
        " - " +
        M.esc(c.descCentro || "") +
        '</span><label style="font-size:11px;color:var(--text2)">Recursos <input type="number" min="1" step="1" data-cod="' +
        M.esc(c.codCentro) +
        '" data-campo="quantidade" value="' +
        qtd +
        '" /></label><label style="font-size:11px;color:var(--text2)">Eficiência % <input type="number" min="1" max="200" step="1" data-cod="' +
        M.esc(c.codCentro) +
        '" data-campo="eficiencia" value="' +
        ef +
        '" /></label><button type="button" class="cm-btn-remover" data-remover="' +
        M.esc(c.codCentro) +
        '"><i class="fa-solid fa-xmark"></i></button></div>';
    });
    el.innerHTML = html;
  }

  async function prepararConfigRecursosCentros() {
    await garantirConfigCarregada();
    renderRecursosCentros();
    if (estado._recursosWired) return;
    estado._recursosWired = true;
    $("cargamaquina-btnAddCentro").addEventListener("click", function () {
      var cod = $("cargamaquina-novoCentroCod").value.trim();
      var nome = $("cargamaquina-novoCentroNome").value.trim();
      if (!cod) return;
      estado.recursosCentros = estado.recursosCentros || {};
      var atual = estado.recursosCentros[cod] || {};
      estado.recursosCentros[cod] = Object.assign({}, atual, {
        nome: nome,
        excluido: false,
        quantidade: atual.quantidade || 1,
        eficiencia: atual.eficiencia != null ? atual.eficiencia : 100,
      });
      $("cargamaquina-novoCentroCod").value = "";
      $("cargamaquina-novoCentroNome").value = "";
      renderRecursosCentros();
    });
    $("cargamaquina-recursosCentrosLista").addEventListener(
      "click",
      function (e) {
        var btnMover = e.target.closest("[data-mover]");
        if (btnMover) {
          moverCentro(btnMover.dataset.mover, Number(btnMover.dataset.dir));
          return;
        }
        var btn = e.target.closest("[data-remover]");
        if (!btn) return;
        var cod = btn.dataset.remover;
        estado.recursosCentros = estado.recursosCentros || {};
        var atual = estado.recursosCentros[cod] || {};
        estado.recursosCentros[cod] = Object.assign({}, atual, {
          excluido: true,
        });
        renderRecursosCentros();
      },
    );
    $("cargamaquina-btnRestaurarCentros").addEventListener(
      "click",
      function () {
        estado.recursosCentros = {};
        renderRecursosCentros();
      },
    );
    $("cargamaquina-btnSalvarRecursos").addEventListener(
      "click",
      async function () {
        var inputs = document.querySelectorAll(
          "#cargamaquina-recursosCentrosLista input[data-cod]",
        );
        var novo = Object.assign({}, estado.recursosCentros);
        inputs.forEach(function (input) {
          var cod = input.dataset.cod,
            campo = input.dataset.campo;
          var atual = novo[cod] || {};
          atual[campo] =
            Number(input.value) || (campo === "eficiencia" ? 100 : 1);
          novo[cod] = atual;
        });
        estado.recursosCentros = novo;
        await configSet(CHAVE_RECURSOS_CENTROS, estado.recursosCentros);
        feedbackConfig(
          "cargamaquina-feedbackRecursos",
          'Capacidade dos centros salva — clique em "Calcular Carga Máquina" para aplicar.',
        );
      },
    );
  }

  async function salvarTemposPadrao(senha) {
    var inputs = document.querySelectorAll(
      "#cargamaquina-temposPadrao input[data-chave]",
    );
    var novo = Object.assign({}, estado.temposPadrao);
    inputs.forEach(function (input) {
      var chave = input.dataset.chave;
      var valor = Number(input.value);
      if (valor > 0) novo[chave] = valor;
      else delete novo[chave];
    });
    await configSet(CHAVE_TEMPOS_PADRAO, novo, senha);
    estado.temposPadrao = novo;
    feedbackConfig(
      "cargamaquina-feedbackTempos",
      'Tempos padrão salvos — clique em "Calcular Carga Máquina" para aplicar.',
    );
  }

  // =====================================================================
  // Snapshot (ultimo agendamento calculado) e cenarios nomeados - stores
  // dedicados no IndexedDB (ver main-logic.js). Datas sao serializadas como
  // epoch-ms pra caber em IndexedDB/estrutura clonavel sem perder precisao.
  // =====================================================================
  function serializarOperacoes(ops) {
    return ops.map(function (op) {
      var clone = Object.assign({}, op);
      ["dtInicialDate", "dtFinalDate", "agInicioDate", "agFimDate"].forEach(
        function (campo) {
          clone[campo] = clone[campo] ? clone[campo].getTime() : null;
        },
      );
      if (clone.agMaterialItensFaltantes) {
        clone.agMaterialItensFaltantes = clone.agMaterialItensFaltantes.map(
          function (i) {
            return Object.assign({}, i, {
              dataDisponivel: i.dataDisponivel
                ? i.dataDisponivel.getTime()
                : null,
            });
          },
        );
      }
      return clone;
    });
  }

  function desserializarOperacoes(ops) {
    return (ops || []).map(function (op) {
      var clone = Object.assign({}, op);
      ["dtInicialDate", "dtFinalDate", "agInicioDate", "agFimDate"].forEach(
        function (campo) {
          clone[campo] = clone[campo] ? new Date(clone[campo]) : null;
        },
      );
      if (clone.agMaterialItensFaltantes) {
        clone.agMaterialItensFaltantes = clone.agMaterialItensFaltantes.map(
          function (i) {
            return Object.assign({}, i, {
              dataDisponivel: i.dataDisponivel
                ? new Date(i.dataDisponivel)
                : null,
            });
          },
        );
      }
      return clone;
    });
  }

  // Persistencia do calculo: a fonte de verdade e' o servidor (JSON em
  // data/carga-maquina/<empresa>/, ver oracle_server.py).
  async function apiCarga(caminho, opcoes) {
    var sep = caminho.indexOf("?") >= 0 ? "&" : "?";
    var res = await M.fetchComTimeout(
      API_BASE +
        "/api/carga-maquina/" +
        caminho +
        sep +
        "empresa_id=" +
        EMPRESA_ID,
      Object.assign({ timeoutMs: 120000 }, opcoes || {}),
    );
    var data = null;
    try {
      data = await res.json();
    } catch (e) {
      data = null;
    }
    if (!res.ok)
      throw new Error(
        (data && data.detail) || "Erro " + res.status + " no servidor.",
      );
    return data;
  }

  function enviarJson(metodo, corpo) {
    return {
      method: metodo,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
    };
  }

  async function salvarEstadoAtivo() {
    estado.salvoEm = new Date();
    var registro = {
      id: "atual",
      operacoes: serializarOperacoes(estado.operacoesAgendadasCompleto),
      meta: {
        agendamentoAgora: estado.agendamentoAgora
          ? estado.agendamentoAgora.getTime()
          : null,
        calculadoEm: estado.calculadoEm ? estado.calculadoEm.getTime() : null,
        salvoEm: estado.salvoEm.getTime(),
      },
    };
    try {
      await M.dbPut(STORE_SNAPSHOT, registro);
    } catch (e) {
      console.warn("Cache local do snapshot indisponível:", e);
    }
    try {
      await apiCarga("snapshot", enviarJson("PUT", registro));
    } catch (e) {
      console.error(e);
      estado.salvoEm = null;
      toast(
        "Não foi possível salvar no servidor: " +
          (e && e.message ? e.message : e) +
          " (ficou só neste navegador).",
        "erro",
        8000,
      );
    }
    window.atualizarBadgesSidebar && window.atualizarBadgesSidebar();
    atualizarStatusSnapshot();
  }

  async function carregarEstadoAtivo() {
    var registro = null;
    try {
      registro = await apiCarga("snapshot");
      // Servidor respondeu: ele manda, mesmo que esteja vazio (evita mostrar
      // a copia antiga do navegador como se fosse o calculo oficial).
      if (registro && registro.operacoes && registro.operacoes.length) {
        try {
          await M.dbPut(STORE_SNAPSHOT, registro);
        } catch (e) {
          console.warn("Cache local do snapshot indisponível:", e);
        }
      }
    } catch (e) {
      console.error(e);
      toast(
        "Servidor indisponível; mostrando a cópia salva neste navegador (pode estar desatualizada).",
        "erro",
        8000,
      );
      registro = await M.dbGet(STORE_SNAPSHOT, "atual");
    }
    if (!registro || !registro.operacoes || !registro.operacoes.length)
      return false;
    estado.operacoesAgendadasCompleto = desserializarOperacoes(
      registro.operacoes,
    );
    estado.operacoes = estado.operacoesAgendadasCompleto;
    estado.agendamentoAgora =
      registro.meta && registro.meta.agendamentoAgora
        ? new Date(registro.meta.agendamentoAgora)
        : null;
    estado.calculadoEm =
      registro.meta && registro.meta.calculadoEm
        ? new Date(registro.meta.calculadoEm)
        : null;
    estado.salvoEm =
      registro.meta && registro.meta.salvoEm
        ? new Date(registro.meta.salvoEm)
        : null;
    aplicarFiltros();
    return true;
  }

  function atualizarStatusSnapshot() {
    var el = $("cargamaquina-statusSnapshot");
    if (!el) return;
    if (!estado.calculadoEm) {
      el.textContent = "Nenhum cálculo salvo ainda.";
      return;
    }
    if (estado.salvoEm) {
      el.textContent =
        "Snapshot salvo em " +
        fmtDataHora(estado.salvoEm) +
        " (calculado em " +
        fmtDataHora(estado.calculadoEm) +
        ").";
    } else {
      el.textContent =
        "Calculado em " +
        fmtDataHora(estado.calculadoEm) +
        " — ainda não salvo.";
    }
  }

  async function salvarCenario(nome) {
    var registro = {
      id: "cm_" + Date.now(),
      nome: nome,
      criadoEm: Date.now(),
      totalOperacoes: estado.operacoesAgendadasCompleto.length,
      operacoes: serializarOperacoes(estado.operacoesAgendadasCompleto),
      meta: {
        agendamentoAgora: estado.agendamentoAgora
          ? estado.agendamentoAgora.getTime()
          : null,
        calculadoEm: estado.calculadoEm ? estado.calculadoEm.getTime() : null,
      },
    };
    await apiCarga(
      "cenarios/" + encodeURIComponent(registro.id),
      enviarJson("PUT", registro),
    );
    await salvarEstadoAtivo();
    return registro;
  }

  async function listarCenarios() {
    var lista = await apiCarga("cenarios");
    return (lista || []).sort(function (a, b) {
      return (b.criadoEm || 0) - (a.criadoEm || 0);
    });
  }

  async function carregarCenario(id) {
    var cenario = await apiCarga("cenarios/" + encodeURIComponent(id));
    if (!cenario) return;
    estado.operacoesAgendadasCompleto = desserializarOperacoes(
      cenario.operacoes,
    );
    estado.operacoes = estado.operacoesAgendadasCompleto;
    estado.agendamentoAgora =
      cenario.meta && cenario.meta.agendamentoAgora
        ? new Date(cenario.meta.agendamentoAgora)
        : null;
    estado.calculadoEm =
      cenario.meta && cenario.meta.calculadoEm
        ? new Date(cenario.meta.calculadoEm)
        : null;
    await salvarEstadoAtivo();
    aplicarFiltros();
    mostrarConteudoPrincipal();
    toast('Cenário "' + cenario.nome + '" carregado.', "sucesso");
  }

  async function excluirCenario(id) {
    await apiCarga("cenarios/" + encodeURIComponent(id), { method: "DELETE" });
  }

  async function renderCenarios() {
    var el = $("cargamaquina-listaCenarios");
    var lista;
    try {
      lista = await listarCenarios();
    } catch (e) {
      el.innerHTML =
        '<div class="vazio-aviso">Não foi possível listar os cenários: ' +
        M.esc(e && e.message ? e.message : String(e)) +
        "</div>";
      return;
    }
    if (!lista.length) {
      el.innerHTML = '<div class="vazio-aviso">Nenhum cenário salvo.</div>';
      return;
    }
    var html =
      '<div class="tabela-grupos-wrap" style="margin:0;border:none"><table class="comp-tabela"><thead><tr><th>Nome</th><th>Operações</th><th>Criado em</th><th></th></tr></thead><tbody>';
    lista.forEach(function (c) {
      html +=
        '<tr><td class="linha-clicavel" data-carregar="' +
        M.esc(c.id) +
        '">' +
        M.esc(c.nome) +
        "</td><td>" +
        (c.totalOperacoes || 0) +
        "</td><td>" +
        fmtDataHora(new Date(c.criadoEm)) +
        '</td><td><button type="button" class="cm-btn-remover" data-excluir="' +
        M.esc(c.id) +
        '"><i class="fa-solid fa-trash"></i></button></td></tr>';
    });
    html += "</tbody></table></div>";
    el.innerHTML = html;
  }

  // =====================================================================
  // Acao principal: busca as ordens abertas no Oracle (bulk) e roda o
  // pipeline completo. Sempre sob demanda (clique explicito) - ver nota nas
  // funcoes de config UI acima.
  // =====================================================================
  function mostrarConteudoPrincipal() {
    $("cargamaquina-estadoVazio").style.display = "none";
    $("cargamaquina-estadoSemCalculo").style.display = "none";
    // "flex" (nao "block"): #cargamaquina-conteudo eh uma coluna flex que
    // faz a aba ativa (.cm-view) esticar pro resto da altura da janela - ver
    // wireTabs() e o bloco de layout full-height no CSS.
    $("cargamaquina-conteudo").style.display = "flex";
  }

  // Gerar um calculo novo exige senha (validada no backend - header
  // X-Senha-Faturamento, 401 se errada). Ver o calculo salvo (snapshot) e
  // abrir cenarios continua livre. A senha nao e guardada: cada calculo pede.
  // O mesmo modal serve a duas acoes: "calcular" (padrao) e "tempos"
  // (salvar tempos padrao, que tambem altera o resultado de todos).
  var acaoSenha = "calcular";

  function abrirModalSenhaCalculo(mensagemErro, acao) {
    // Reabertura por senha errada repete a acao atual (mensagemErro preenchida).
    acaoSenha = acao || (mensagemErro ? acaoSenha : "calcular");
    var ehTempos = acaoSenha === "tempos";
    $("cargamaquina-senhaTitulo").textContent = ehTempos
      ? "Salvar Tempos Padrão"
      : "Calcular Carga Máquina";
    $("cargamaquina-senhaTexto").textContent = ehTempos
      ? "Alterar os tempos padrão exige senha."
      : "Gerar um novo cálculo exige senha.";
    $("cargamaquina-senhaBtn").innerHTML = ehTempos
      ? '<i class="fa-solid fa-floppy-disk"></i> Salvar'
      : '<i class="fa-solid fa-calculator"></i> Calcular';
    $("cargamaquina-senhaCalculo").value = "";
    $("cargamaquina-senhaCalculoErro").textContent = mensagemErro || "";
    $("cargamaquina-modalSenhaCalculo").classList.add("show");
    setTimeout(function () {
      $("cargamaquina-senhaCalculo").focus();
    }, 50);
  }

  function fecharModalSenhaCalculo() {
    $("cargamaquina-senhaCalculo").value = "";
    $("cargamaquina-modalSenhaCalculo").classList.remove("show");
  }

  function wireModalSenhaCalculo() {
    $("cargamaquina-fecharModalSenhaCalculo").addEventListener(
      "click",
      fecharModalSenhaCalculo,
    );
    $("cargamaquina-modalSenhaCalculo").addEventListener("click", function (e) {
      if (e.target === this) fecharModalSenhaCalculo();
    });
    $("cargamaquina-formSenhaCalculo").addEventListener(
      "submit",
      async function (e) {
        e.preventDefault();
        var senha = $("cargamaquina-senhaCalculo").value;
        if (!senha) return;
        if (acaoSenha === "tempos") {
          try {
            await salvarTemposPadrao(senha);
            fecharModalSenhaCalculo();
          } catch (err) {
            if (err.senhaInvalida) abrirModalSenhaCalculo("Senha incorreta.");
            else {
              fecharModalSenhaCalculo();
              toast(err.message || "Erro ao salvar tempos padrão.", "erro");
            }
          }
          return;
        }
        fecharModalSenhaCalculo();
        var resultado = await calcularCargaMaquina(senha);
        if (resultado === "senhaInvalida")
          abrirModalSenhaCalculo("Senha incorreta.");
      },
    );
  }

  async function calcularCargaMaquina(senha) {
    M.showLoading("Consultando ordens de produção...");
    try {
      var res = await window.Mazi.fetchComTimeout(
        API_BASE + "/api/carga-maquina/ordens?empresa_id=" + EMPRESA_ID,
        {
          headers: { "X-Senha-Faturamento": senha || "" },
        },
      );
      if (res.status === 401) return "senhaInvalida";
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Erro ao consultar o banco.");
      if (!data.ordens || !data.ordens.length) {
        $("cargamaquina-estadoSemCalculo").style.display = "none";
        $("cargamaquina-conteudo").style.display = "none";
        $("cargamaquina-estadoVazio").style.display = "block";
        toast("Nenhuma ordem de produção em aberto encontrada.", "erro");
        return;
      }
      await garantirConfigCarregada();
      estado.operacoes = construirOperacoesDeOrdens(data.ordens);
      estado.calculadoEm = new Date();
      estado.salvoEm = null;
      await recalcularAgendamento();
      await salvarEstadoAtivo();
      mostrarConteudoPrincipal();
      var totalOrdens = new Set(
        estado.operacoes.map(function (o) {
          return o.numOrdem;
        }),
      ).size;
      toast(
        "Carga Máquina calculada: " +
          estado.operacoes.length +
          " operações em " +
          totalOrdens +
          " ordens.",
        "sucesso",
      );
    } catch (e) {
      console.error(e);
      toast("Erro ao calcular: " + (e && e.message ? e.message : e), "erro");
    } finally {
      M.hideLoading();
    }
  }

  // =====================================================================
  // Wiring de DOM (montar) e ciclo de vida (ativar/desativar).
  // =====================================================================
  function wireFiltros() {
    $("cargamaquina-busca").addEventListener(
      "input",
      debounce(aplicarFiltros, 250),
    );
    $("cargamaquina-dataDe").addEventListener("change", aplicarFiltros);
    $("cargamaquina-dataAte").addEventListener("change", aplicarFiltros);
    $("cargamaquina-toggleInterno").addEventListener("click", function () {
      estado.filtroInterno = !estado.filtroInterno;
      this.classList.toggle("ativo", estado.filtroInterno);
      aplicarFiltros();
    });
    $("cargamaquina-toggleTerceiro").addEventListener("click", function () {
      estado.filtroTerceiro = !estado.filtroTerceiro;
      this.classList.toggle("ativo", estado.filtroTerceiro);
      aplicarFiltros();
    });
    $("cargamaquina-btnLimparFiltros").addEventListener("click", function () {
      $("cargamaquina-busca").value = "";
      $("cargamaquina-dataDe").value = "";
      $("cargamaquina-dataAte").value = "";
      estado.filtroInterno = true;
      estado.filtroTerceiro = true;
      $("cargamaquina-toggleInterno").classList.add("ativo");
      $("cargamaquina-toggleTerceiro").classList.add("ativo");
      aplicarFiltros();
    });
  }

  function wireTabs() {
    document
      .querySelectorAll("#janela-cargamaquina .cm-tabs .tab-btn")
      .forEach(function (btn) {
        btn.addEventListener("click", function () {
          document
            .querySelectorAll("#janela-cargamaquina .cm-tabs .tab-btn")
            .forEach(function (b) {
              b.classList.remove("ativo");
            });
          btn.classList.add("ativo");
          document
            .querySelectorAll("#janela-cargamaquina .cm-view")
            .forEach(function (v) {
              v.style.display = "none";
            });
          var view = btn.dataset.view;
          var alvo = $(
            "cargamaquina-view" + view.charAt(0).toUpperCase() + view.slice(1),
          );
          // "flex" (nao "block"): cada .cm-view eh uma coluna flex que ocupa o
          // resto da altura disponivel (ver CSS) - a do Gantt esticando a
          // .cm-gantt-shell, as outras duas so ganhando scroll interno proprio.
          if (alvo) alvo.style.display = "flex";
          if (view === "gantt" && timeline)
            setTimeout(function () {
              timeline.redraw();
            }, 50);
          if (view === "carga") renderChart();
          if (view === "tempos") renderTemposPadrao();
        });
      });
  }

  function fecharMenuGestao() {
    var menu = $("cargamaquina-menuGestao");
    if (menu) menu.hidden = true;
  }

  function wireGestaoMenu() {
    $("cargamaquina-btnGestao").addEventListener("click", function (e) {
      e.stopPropagation();
      var menu = $("cargamaquina-menuGestao");
      menu.hidden = !menu.hidden;
    });
    document.addEventListener("click", function (e) {
      var menu = $("cargamaquina-menuGestao");
      if (!menu || menu.hidden) return;
      if (!menu.contains(e.target) && e.target !== $("cargamaquina-btnGestao"))
        menu.hidden = true;
    });
    $("cargamaquina-btnCalcular").addEventListener("click", function () {
      fecharMenuGestao();
      abrirModalSenhaCalculo("");
    });
    $("cargamaquina-btnAbrirSalvarCenario").addEventListener(
      "click",
      function () {
        fecharMenuGestao();
        $("cargamaquina-nomeCenario").value = "";
        $("cargamaquina-modalSalvarCenario").classList.add("show");
      },
    );
    $("cargamaquina-btnAbrirCenarios").addEventListener(
      "click",
      async function () {
        fecharMenuGestao();
        await renderCenarios();
        $("cargamaquina-modalCenarios").classList.add("show");
      },
    );
  }

  function wireScenarioModals() {
    $("cargamaquina-fecharModalSalvarCenario").addEventListener(
      "click",
      function () {
        $("cargamaquina-modalSalvarCenario").classList.remove("show");
      },
    );
    $("cargamaquina-modalSalvarCenario").addEventListener(
      "click",
      function (e) {
        if (e.target === this) this.classList.remove("show");
      },
    );
    $("cargamaquina-confirmarSalvarCenario").addEventListener(
      "click",
      async function () {
        var nome = $("cargamaquina-nomeCenario").value.trim();
        if (!nome) return;
        try {
          await salvarCenario(nome);
        } catch (e) {
          console.error(e);
          toast(
            "Erro ao salvar o cenário: " + (e && e.message ? e.message : e),
            "erro",
            8000,
          );
          return;
        }
        $("cargamaquina-modalSalvarCenario").classList.remove("show");
        toast('Cenário "' + nome + '" salvo.', "sucesso");
      },
    );
    $("cargamaquina-fecharModalCenarios").addEventListener(
      "click",
      function () {
        $("cargamaquina-modalCenarios").classList.remove("show");
      },
    );
    $("cargamaquina-modalCenarios").addEventListener("click", function (e) {
      if (e.target === this) this.classList.remove("show");
    });
    $("cargamaquina-listaCenarios").addEventListener(
      "click",
      async function (e) {
        var btnExcluir = e.target.closest("[data-excluir]");
        if (btnExcluir) {
          if (!confirm("Excluir este cenário?")) return;
          try {
            await excluirCenario(btnExcluir.dataset.excluir);
          } catch (err) {
            console.error(err);
            toast(
              "Erro ao excluir o cenário: " +
                (err && err.message ? err.message : err),
              "erro",
              8000,
            );
          }
          await renderCenarios();
          return;
        }
        var celCarregar = e.target.closest("[data-carregar]");
        if (celCarregar) {
          try {
            await carregarCenario(celCarregar.dataset.carregar);
          } catch (err) {
            console.error(err);
            toast(
              "Erro ao carregar o cenário: " +
                (err && err.message ? err.message : err),
              "erro",
              8000,
            );
            return;
          }
          $("cargamaquina-modalCenarios").classList.remove("show");
        }
      },
    );
  }

  // Tela cheia do Gantt: oculta o menu lateral/cabecalho/abas via classe no
  // #appShell (CSS em gerenciador.css) pra sobrar o maximo de espaco pro
  // grafico. O vis-timeline se redesenha sozinho (ResizeObserver ja
  // observando o container, ver renderTimeline) quando o tamanho muda.
  function ganttFullscreenAtivo() {
    var appShell = document.getElementById("appShell");
    return !!appShell && appShell.classList.contains("cm-fullscreen");
  }

  function toggleGanttFullscreen() {
    var appShell = document.getElementById("appShell");
    if (!appShell) return;
    var ativo = appShell.classList.toggle("cm-fullscreen");
    var btn = $("cargamaquina-ganttFullscreen");
    var icone = btn.querySelector("i");
    icone.className = ativo ? "fa-solid fa-compress" : "fa-solid fa-expand";
    btn.title = ativo ? "Sair da tela cheia (Esc)" : "Tela cheia";
  }

  function wireGanttToolbar() {
    $("cargamaquina-zoomIn").addEventListener("click", function () {
      zoomGantt(1.4);
    });
    $("cargamaquina-zoomOut").addEventListener("click", function () {
      zoomGantt(1 / 1.4);
    });
    $("cargamaquina-ganttAjustar").addEventListener("click", ganttAjustar);
    $("cargamaquina-ganttHoje").addEventListener("click", ganttIrParaHoje);
    $("cargamaquina-ganttFullscreen").addEventListener(
      "click",
      toggleGanttFullscreen,
    );
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && ganttFullscreenAtivo()) toggleGanttFullscreen();
    });
    $("cargamaquina-toggleSidebar").addEventListener("click", function () {
      $("cargamaquina-sidebarOrdens").classList.toggle("recolhida");
    });
  }

  function wireModalOperacao() {
    $("cargamaquina-fecharModalOperacao").addEventListener(
      "click",
      function () {
        $("cargamaquina-modalOperacao").classList.remove("show");
      },
    );
    $("cargamaquina-modalOperacao").addEventListener("click", function (e) {
      if (e.target === this) this.classList.remove("show");
    });
    $("cargamaquina-modalOperacaoBody").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-localizar-ordem]");
      if (btn) localizarOrdemNaLateral(btn.dataset.localizarOrdem);
    });
  }

  function wireSidebar() {
    $("cargamaquina-sidebarBusca").addEventListener(
      "input",
      debounce(renderSidebarOrdens, 200),
    );
    $("cargamaquina-sidebarLista").addEventListener("click", function (e) {
      var item = e.target.closest(".cm-sidebar-item");
      if (!item) return;
      var num = item.dataset.numOrdem;
      estado.ordemSelecionada = estado.ordemSelecionada === num ? null : num;
      renderSidebarOrdens();
      destacarOrdemNoGantt(estado.ordemSelecionada);
    });
  }

  function montar() {
    M = window.Mazi;
    // Bibliotecas pesadas so desta janela: comeca a baixar ja na abertura.
    M.carregarCSS(M.LIBS.visCss);
    M.carregarScript(M.LIBS.vis).catch(function () {});
    M.carregarScript(M.LIBS.chart).catch(function () {});
    wireFiltros();
    wireTabs();
    wireGestaoMenu();
    wireGanttToolbar();
    wireModalOperacao();
    wireScenarioModals();
    wireSidebar();
    wireModalSenhaCalculo();
    $("cargamaquina-btnCalcularInicial").addEventListener("click", function () {
      abrirModalSenhaCalculo("");
    });
    $("cargamaquina-btnSalvarTempos").addEventListener("click", function () {
      abrirModalSenhaCalculo("", "tempos");
    });
  }

  async function ativar() {
    await garantirConfigCarregada();
    var carregou = await carregarEstadoAtivo();
    $("cargamaquina-estadoVazio").style.display = "none";
    if (carregou) {
      mostrarConteudoPrincipal();
    } else {
      $("cargamaquina-estadoSemCalculo").style.display = "block";
      $("cargamaquina-conteudo").style.display = "none";
    }
    atualizarStatusSnapshot();
  }

  function desativar() {
    fecharMenuGestao();
    var modalOp = $("cargamaquina-modalOperacao");
    if (modalOp) modalOp.classList.remove("show");
    fecharModalSenhaCalculo();
  }

  return {
    montar: montar,
    ativar: ativar,
    desativar: desativar,
    prepararConfigTurnos: prepararConfigTurnos,
    prepararConfigFeriados: prepararConfigFeriados,
    prepararConfigRecursosCentros: prepararConfigRecursosCentros,
    renderRecursosCentros: renderRecursosCentros,
    recolorirGrafico: recolorirGrafico,
  };
})();

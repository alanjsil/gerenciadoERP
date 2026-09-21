window.Janelas = window.Janelas || {};

// Plano-Alvo: simulacao de agendamento reverso (backward) - v1. Ver plano em
// C:\Users\alan_\.claude\plans\transient-growing-fog.md e o motor forward
// espelhado em cargamaquina.js/carga-comum.js.
//
// Diferenca central pro Carga Maquina: aqui NAO existe ordem real - o
// usuario digita o que QUER produzir (item + mascara + quantidade +
// data-alvo) e o motor calcula de tras pra frente quando cada operacao do
// item RAIZ precisaria comecar. So' o item raiz e' agendado operacao a
// operacao por capacidade; os componentes da arvore BOM abaixo dele viram
// so' uma checagem simplificada de material (um unico evento de consumo, na
// data calculada de inicio da 1a operacao do raiz) - sem loop de ponto fixo,
// sem mesclar com a carga real das ordens abertas (agenda propria e limpa).
window.Janelas.planoalvo = (function () {
  var M = window.Mazi;
  var CC = window.CargaComum;
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var EMPRESA_ID = window.Mazi.empresaId();

  var STORE_CONFIG_CARGAMAQUINA = "cargaMaquinaConfig"; // reaproveita turnos/feriados/recursos do Carga Maquina, sem duplicar cadastro
  var STORE_LINHAS = "planoAlvoLinhas";
  var STORE_RESULTADO = "planoAlvoResultado";
  var CHAVE_TURNOS = "turnos";
  var CHAVE_FERIADOS = "feriados";
  var CHAVE_RECURSOS_CENTROS = "recursosCentros";
  var PISO_DURACAO_OPERACAO_HORAS = 0.08;

  var turnosConfigCacheRef = { value: null };

  var estado = {
    linhas: [],
    turnos: null,
    feriados: null,
    recursosCentros: {},
    resultado: null,
    _configPromise: null,
  };

  function $(id) {
    return document.getElementById(id);
  }

  function gerarId() {
    return "linha_" + Date.now() + "_" + Math.random().toString(36).slice(2);
  }

  function linhaVazia() {
    return { id: gerarId(), codItem: "", tmascItemId: null, mascaraLabel: "", quantidade: "", dataAlvo: "" };
  }

  function fmtN(v) {
    return Number(v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }

  function fmtDataHora(d) {
    return d ? d.toLocaleString("pt-BR") : "—";
  }

  function feedback(texto) {
    var el = $("planoalvo-feedback");
    if (!el) return;
    el.textContent = texto || "";
    clearTimeout(el._t);
    if (texto) {
      el._t = setTimeout(function () {
        el.textContent = "";
      }, 6000);
    }
  }

  // =====================================================================
  // Config compartilhada com o Carga Maquina (mesma store "cargaMaquinaConfig")
  // =====================================================================
  function invalidarTurnosConfigCache() {
    turnosConfigCacheRef.value = null;
  }

  function obterTurnosConfig() {
    return CC.obterTurnosConfig(estado.turnos || CC.turnosPadrao(), turnosConfigCacheRef);
  }

  function garantirConfigCarregada() {
    if (estado._configPromise) return estado._configPromise;
    estado._configPromise = (async function () {
      estado.turnos = await CC.configGet(M, STORE_CONFIG_CARGAMAQUINA, CHAVE_TURNOS, CC.turnosPadrao());
      estado.feriados = await CC.configGet(M, STORE_CONFIG_CARGAMAQUINA, CHAVE_FERIADOS, []);
      estado.recursosCentros = await CC.configGet(M, STORE_CONFIG_CARGAMAQUINA, CHAVE_RECURSOS_CENTROS, {});
      invalidarTurnosConfigCache();
    })();
    return estado._configPromise;
  }

  // =====================================================================
  // Persistencia do plano digitado e do ultimo resultado (IndexedDB)
  // =====================================================================
  async function carregarLinhasSalvas() {
    var registros = await M.dbGetAll(STORE_LINHAS);
    estado.linhas = registros && registros.length ? registros : [];
  }

  async function salvarLinhas() {
    await M.dbSubstituirStore(STORE_LINHAS, estado.linhas);
  }

  function serializarResultado(r) {
    return {
      calculadoEm: r.calculadoEm ? r.calculadoEm.getTime() : null,
      naoEncontrados: r.naoEncontrados || [],
      linhas: r.linhas.map(function (lc) {
        return Object.assign({}, lc, {
          dataAlvo: lc.dataAlvo ? lc.dataAlvo.getTime() : null,
          inicioPrimeiraOp: lc.inicioPrimeiraOp ? lc.inicioPrimeiraOp.getTime() : null,
          fimUltimaOp: lc.fimUltimaOp ? lc.fimUltimaOp.getTime() : null,
          operacoes: (lc.operacoes || []).map(function (op) {
            return Object.assign({}, op, {
              agInicioDate: op.agInicioDate ? op.agInicioDate.getTime() : null,
              agFimDate: op.agFimDate ? op.agFimDate.getTime() : null,
            });
          }),
          alertasMaterial: (lc.alertasMaterial || []).map(function (a) {
            return Object.assign({}, a, { dataNecessaria: a.dataNecessaria ? a.dataNecessaria.getTime() : null });
          }),
        });
      }),
    };
  }

  function desserializarResultado(r) {
    return {
      calculadoEm: r.calculadoEm ? new Date(r.calculadoEm) : null,
      naoEncontrados: r.naoEncontrados || [],
      linhas: (r.linhas || []).map(function (lc) {
        return Object.assign({}, lc, {
          dataAlvo: lc.dataAlvo ? new Date(lc.dataAlvo) : null,
          inicioPrimeiraOp: lc.inicioPrimeiraOp ? new Date(lc.inicioPrimeiraOp) : null,
          fimUltimaOp: lc.fimUltimaOp ? new Date(lc.fimUltimaOp) : null,
          operacoes: (lc.operacoes || []).map(function (op) {
            return Object.assign({}, op, {
              agInicioDate: op.agInicioDate ? new Date(op.agInicioDate) : null,
              agFimDate: op.agFimDate ? new Date(op.agFimDate) : null,
            });
          }),
          alertasMaterial: (lc.alertasMaterial || []).map(function (a) {
            return Object.assign({}, a, { dataNecessaria: a.dataNecessaria ? new Date(a.dataNecessaria) : null });
          }),
        });
      }),
    };
  }

  async function carregarResultadoSalvo() {
    var r = await M.dbGet(STORE_RESULTADO, "atual");
    if (r && r.valor) estado.resultado = desserializarResultado(r.valor);
  }

  async function salvarResultado() {
    if (!estado.resultado) return;
    await M.dbPut(STORE_RESULTADO, { id: "atual", valor: serializarResultado(estado.resultado) });
  }

  // =====================================================================
  // Grid de entrada (item+mascara+quantidade+data-alvo) - reaproveita os
  // mesmos dois endpoints do seletor "itemMascara" de relatorios.js
  // (/api/estrutura/itens-sugestao, /api/estrutura/mascaras-item), so' que
  // reconstruido aqui como linha de tabela em vez de campo de parametro
  // unico (a funcao original esta fechada dentro de montarParametros, sem
  // como reaproveitar direto).
  // =====================================================================
  function wireItemMascara(campoItem, listaSugestoes, selectMascara, linhaOriginal) {
    var timerMascara, timerSugestoes;

    function esconderSugestoes() {
      listaSugestoes.style.display = "none";
      listaSugestoes.innerHTML = "";
    }
    function resetarMascara() {
      selectMascara.style.display = "none";
      selectMascara.innerHTML = "";
    }
    async function verificarMascara(preselecionarId) {
      var codigo = campoItem.value.trim();
      if (!codigo) {
        resetarMascara();
        return;
      }
      try {
        var res = await M.fetchComTimeout(API_BASE + "/api/estrutura/mascaras-item?cod_item=" + encodeURIComponent(codigo) + "&empresa_id=" + EMPRESA_ID);
        var data = await res.json();
        if (campoItem.value.trim() !== codigo) return; // digitou outro codigo antes da resposta chegar
        var mascaras = (res.ok && data.mascaras) || [];
        if (mascaras.length) {
          selectMascara.innerHTML = "";
          var optVazia = document.createElement("option");
          optVazia.value = "";
          optVazia.textContent = "Selecione a máscara...";
          selectMascara.appendChild(optVazia);
          mascaras.forEach(function (m) {
            var opt = document.createElement("option");
            opt.value = m.id;
            opt.textContent = m.mascara;
            selectMascara.appendChild(opt);
          });
          if (preselecionarId) selectMascara.value = String(preselecionarId);
          selectMascara.style.display = "";
        } else {
          resetarMascara();
        }
      } catch (e) {
        resetarMascara();
      }
    }
    var buscarSugestoes = async function () {
      var termo = campoItem.value.trim();
      if (termo.length < 2) {
        esconderSugestoes();
        return;
      }
      try {
        var res = await M.fetchComTimeout(API_BASE + "/api/estrutura/itens-sugestao?termo=" + encodeURIComponent(termo) + "&empresa_id=" + EMPRESA_ID);
        var data = await res.json();
        if (campoItem.value.trim() !== termo) return;
        var itens = (res.ok && data.itens) || [];
        if (!itens.length) {
          esconderSugestoes();
          return;
        }
        listaSugestoes.innerHTML = "";
        itens.forEach(function (it) {
          var opcao = document.createElement("div");
          opcao.style.cssText = "padding:8px 10px;cursor:pointer;border-bottom:1px solid var(--border)";
          opcao.innerHTML = "<b>" + M.esc(it.cod_item) + "</b>" + (it.descricao ? ' <span style="color:var(--text2)"> — ' + M.esc(it.descricao) + "</span>" : "");
          opcao.addEventListener("mouseenter", function () {
            opcao.style.background = "var(--overlay)";
          });
          opcao.addEventListener("mouseleave", function () {
            opcao.style.background = "";
          });
          opcao.addEventListener("mousedown", function (e) {
            e.preventDefault(); // evita o blur do campo antes do clique registrar
            campoItem.value = it.cod_item;
            esconderSugestoes();
            verificarMascara();
          });
          listaSugestoes.appendChild(opcao);
        });
        listaSugestoes.style.display = "";
      } catch (e) {
        esconderSugestoes();
      }
    };
    campoItem.addEventListener("input", function () {
      clearTimeout(timerMascara);
      clearTimeout(timerSugestoes);
      resetarMascara();
      timerMascara = setTimeout(function () {
        verificarMascara();
      }, 400);
      timerSugestoes = setTimeout(buscarSugestoes, 200);
    });
    campoItem.addEventListener("focus", function () {
      if (campoItem.value.trim().length >= 2) buscarSugestoes();
    });
    campoItem.addEventListener("blur", function () {
      setTimeout(esconderSugestoes, 150);
    });

    if (linhaOriginal && linhaOriginal.codItem) verificarMascara(linhaOriginal.tmascItemId);
  }

  function montarLinhaTr(linha, numero) {
    var tr = document.createElement("tr");
    tr.dataset.linhaId = linha.id;

    var tdNum = document.createElement("td");
    tdNum.textContent = String(numero);
    tr.appendChild(tdNum);

    var tdItem = document.createElement("td");
    var wrapperIM = document.createElement("div");
    wrapperIM.style.position = "relative";
    var campoItem = document.createElement("input");
    campoItem.type = "text";
    campoItem.placeholder = "Código do item...";
    campoItem.autocomplete = "off";
    campoItem.value = linha.codItem || "";
    campoItem.id = "planoalvo-item-" + linha.id;
    campoItem.style.width = "100%";
    wrapperIM.appendChild(campoItem);
    var listaSugestoes = document.createElement("div");
    listaSugestoes.style.cssText =
      "display:none;position:absolute;top:100%;left:0;right:0;z-index:20;background:var(--card);" +
      "border:1px solid var(--border);border-radius:6px;margin-top:4px;max-height:220px;overflow-y:auto;" +
      "box-shadow:0 4px 12px rgba(0,0,0,.35)";
    wrapperIM.appendChild(listaSugestoes);
    tdItem.appendChild(wrapperIM);
    tr.appendChild(tdItem);

    var tdMascara = document.createElement("td");
    var selectMascara = document.createElement("select");
    selectMascara.id = "planoalvo-mascara-" + linha.id;
    selectMascara.style.display = "none";
    selectMascara.style.width = "100%";
    tdMascara.appendChild(selectMascara);
    tr.appendChild(tdMascara);

    var tdQtd = document.createElement("td");
    tdQtd.className = "text-right";
    var campoQtd = document.createElement("input");
    campoQtd.type = "number";
    campoQtd.min = "0";
    campoQtd.step = "any";
    campoQtd.style.width = "100%";
    campoQtd.value = linha.quantidade || "";
    campoQtd.id = "planoalvo-qtd-" + linha.id;
    tdQtd.appendChild(campoQtd);
    tr.appendChild(tdQtd);

    var tdData = document.createElement("td");
    var campoData = document.createElement("input");
    campoData.type = "date";
    campoData.value = linha.dataAlvo || "";
    campoData.id = "planoalvo-data-" + linha.id;
    campoData.style.width = "100%";
    tdData.appendChild(campoData);
    tr.appendChild(tdData);

    var tdRemover = document.createElement("td");
    var btnRemover = document.createElement("button");
    btnRemover.type = "button";
    btnRemover.className = "btn-limpar";
    btnRemover.title = "Remover linha";
    btnRemover.innerHTML = '<i class="fa-solid fa-trash"></i>';
    btnRemover.addEventListener("click", function () {
      aoClicarRemover(linha.id);
    });
    tdRemover.appendChild(btnRemover);
    tr.appendChild(tdRemover);

    wireItemMascara(campoItem, listaSugestoes, selectMascara, linha);

    return tr;
  }

  function renderLinhas() {
    var tbody = $("planoalvo-tbodyLinhas");
    if (!tbody) return;
    tbody.innerHTML = "";
    estado.linhas.forEach(function (linha, idx) {
      tbody.appendChild(montarLinhaTr(linha, idx + 1));
    });
  }

  // Le o estado atual dos campos direto do DOM - unica fonte de verdade
  // entre re-renders (o grid so' e' reconstruido inteiro ao adicionar/
  // remover linha, e sempre le o DOM antes pra nao perder o que o usuario
  // ja' tinha digitado nas outras linhas).
  function lerLinhasDoDOM() {
    var linhas = [];
    document.querySelectorAll("#planoalvo-tbodyLinhas tr").forEach(function (tr) {
      var id = tr.dataset.linhaId;
      var campoItem = $("planoalvo-item-" + id);
      var selectMascara = $("planoalvo-mascara-" + id);
      var campoQtd = $("planoalvo-qtd-" + id);
      var campoData = $("planoalvo-data-" + id);
      if (!campoItem) return;
      var temMascara = selectMascara && selectMascara.style.display !== "none" && selectMascara.value;
      var mascaraId = temMascara ? Number(selectMascara.value) : null;
      var mascaraLabel = temMascara && selectMascara.selectedOptions.length ? selectMascara.selectedOptions[0].textContent : "";
      linhas.push({
        id: id,
        codItem: campoItem.value.trim(),
        tmascItemId: mascaraId,
        mascaraLabel: mascaraLabel,
        quantidade: Number(campoQtd.value || 0),
        dataAlvo: campoData.value || "",
      });
    });
    return linhas;
  }

  function aoClicarAddLinha() {
    estado.linhas = lerLinhasDoDOM();
    estado.linhas.push(linhaVazia());
    renderLinhas();
    salvarLinhas();
  }

  function aoClicarRemover(id) {
    estado.linhas = lerLinhasDoDOM().filter(function (l) {
      return l.id !== id;
    });
    if (!estado.linhas.length) estado.linhas.push(linhaVazia());
    renderLinhas();
    salvarLinhas();
  }

  function dedupItens(linhas) {
    var vistos = new Set();
    var itens = [];
    linhas.forEach(function (l) {
      var chave = l.codItem.toUpperCase() + "|" + (l.tmascItemId || "");
      if (vistos.has(chave)) return;
      vistos.add(chave);
      itens.push({ cod_item: l.codItem, tmasc_item_id: l.tmascItemId || null });
    });
    return itens;
  }

  // =====================================================================
  // Explosao de necessidade BRUTA da arvore BOM (sem netting contra
  // estoque, ver decisao de escopo v1) - BFS na ordem topologica ja'
  // devolvida pelo backend (arvore.nos[0] e' sempre a raiz).
  // =====================================================================
  function explodirNecessidadeBruta(arvore, quantidadeAlvo) {
    if (!arvore || !arvore.nos || !arvore.nos.length) return [];
    var raizNo = arvore.nos[0].no;
    var necessidade = new Map();
    necessidade.set(raizNo, quantidadeAlvo);
    var porPai = new Map();
    (arvore.arestas || []).forEach(function (a) {
      if (!porPai.has(a.pai)) porPai.set(a.pai, []);
      porPai.get(a.pai).push(a);
    });
    arvore.nos.forEach(function (n) {
      var qtdNo = necessidade.get(n.no) || 0;
      (porPai.get(n.no) || []).forEach(function (a) {
        necessidade.set(a.filho, (necessidade.get(a.filho) || 0) + qtdNo * a.qtdePorUnidade);
      });
    });
    var resultado = [];
    arvore.nos.forEach(function (n) {
      if (n.no === raizNo) return;
      var qtd = necessidade.get(n.no) || 0;
      if (qtd <= 0) return;
      var partes = n.no.split(":");
      resultado.push({ codItem: n.codItem, descricao: n.descricao, mascaraId: partes[1] || "", necessidade: qtd });
    });
    return resultado;
  }

  // =====================================================================
  // Motor de agendamento BACKWARD - espelho de executarPasseAgendamento/
  // calcularAgendamento (cargamaquina.js), mas: sem ordem real (opera sobre
  // linhas do plano-alvo), seq DECRESCENTE all dentro de cada linha, e
  // escolhendo o slot de pista com fim MAIS TARDIO possivel (nao mais cedo).
  // =====================================================================
  function executarPassoBackward(linhasComRaiz, cfgTurnos, feriados, recursosCentros) {
    var linhasOrdenadas = linhasComRaiz.slice().sort(function (a, b) {
      return a.dataAlvoDate.getTime() - b.dataAlvoDate.getTime();
    });

    var centroIntervalos = {};
    var resultadoPorLinhaId = new Map();

    linhasOrdenadas.forEach(function (item) {
      var roteiro = (item.raiz.roteiro || [])
        .slice()
        .sort(function (a, b) {
          return (Number(b.seq) || 0) - (Number(a.seq) || 0);
        });
      var proxInicioLinha = item.dataAlvoDate;
      var opsAgendadas = [];

      roteiro.forEach(function (rot) {
        var centro = rot.codCentro || "_sem_centro";
        var recurso = CC.recursoCentro(centro, recursosCentros);
        if (!centroIntervalos[centro]) {
          centroIntervalos[centro] = [];
          for (var i = 0; i < recurso.quantidade; i++) centroIntervalos[centro].push([]);
        }
        var segUnidade = CC.paraSegundos(rot.tempo, rot.unidMed);
        var horasProducao = (segUnidade * item.linha.quantidade) / 3600;
        var horasPreparo = Number(rot.tempoPreparo || 0) / 3600;
        var horasTotal = horasProducao + horasPreparo;
        var horasBrutas = recurso.fatorEficiencia > 0 ? horasTotal / recurso.fatorEficiencia : horasTotal;
        var horasAgendamento = horasBrutas > 0 ? horasBrutas : PISO_DURACAO_OPERACAO_HORAS;

        var melhorSlot = null,
          indiceRecurso = -1;
        centroIntervalos[centro].forEach(function (intervalos, idx) {
          var slot = CC.ultimoSlotLivreAntes(intervalos, proxInicioLinha, horasAgendamento, cfgTurnos, feriados);
          if (!melhorSlot || slot.fim.getTime() > melhorSlot.fim.getTime()) {
            melhorSlot = slot;
            indiceRecurso = idx;
          }
        });

        var dataInicio = melhorSlot.inicio,
          dataFim = melhorSlot.fim;
        centroIntervalos[centro][indiceRecurso].push({ inicio: dataInicio, fim: new Date(dataFim.getTime() + 1000) });
        centroIntervalos[centro][indiceRecurso].sort(function (a, b) {
          return a.inicio.getTime() - b.inicio.getTime();
        });

        proxInicioLinha = dataInicio;

        opsAgendadas.push({
          seq: rot.seq,
          codOperacao: rot.codOperacao,
          descOperacao: rot.descOperacao,
          codCentro: rot.codCentro || "",
          descCentro: rot.descCentro || "",
          origem: rot.origem || "",
          agInicioDate: dataInicio,
          agFimDate: dataFim,
          agRecurso: indiceRecurso + 1,
          agHoras: horasAgendamento,
        });
      });

      opsAgendadas.sort(function (a, b) {
        return (Number(a.seq) || 0) - (Number(b.seq) || 0);
      });
      resultadoPorLinhaId.set(item.linha.id, opsAgendadas);
    });

    return resultadoPorLinhaId;
  }

  // Checagem de material simplificada (v1): UM evento de consumo por
  // componente, na data de inicio da 1a operacao do item raiz da linha -
  // sem loop de ponto-fixo (so' sinaliza, nao replaneja). Reaproveita as
  // mesmas primitivas de timeline do Carga Maquina (CC.construir*), com
  // producaoPendente vazia (v1 nao mistura com carga real de outras ordens
  // - so' estoque + compras pendentes contam como oferta).
  function avaliarMaterialSimplificado(linhasCalculadas) {
    var saldoInicial = CC.construirSaldoEstoquePorItem(M);
    var compras = CC.construirComprasPendentesPorCodigo(M);
    var producaoPendenteVazia = { porExato: new Map(), porCodigo: new Map() };
    var avisos = new Set();

    var todosEventos = [];
    linhasCalculadas.forEach(function (lc) {
      (lc.necessidadeComponentes || []).forEach(function (comp) {
        if (!(comp.necessidade > 0)) return;
        todosEventos.push({ codItem: comp.codItem, mascaraId: comp.mascaraId, data: lc.inicioPrimeiraOp, delta: -comp.necessidade });
      });
    });

    linhasCalculadas.forEach(function (lc) {
      var alertas = [];
      (lc.necessidadeComponentes || []).forEach(function (comp) {
        if (!(comp.necessidade > 0)) return;
        var chaveSaldo = comp.codItem + "|" + (comp.mascaraId || "");
        var tl = CC.construirTimelineItem(comp.codItem, comp.mascaraId, saldoInicial.get(chaveSaldo) || 0, compras, producaoPendenteVazia, todosEventos, avisos);
        var saldo = CC.saldoNoInstante(tl, lc.inicioPrimeiraOp);
        if (saldo >= -0.0001) return;
        alertas.push({ codItem: comp.codItem, descricao: comp.descricao, mascaraId: comp.mascaraId, faltaQtd: -saldo, dataNecessaria: lc.inicioPrimeiraOp });
      });
      lc.alertasMaterial = alertas;
    });
  }

  // =====================================================================
  // Fluxo "Calcular"
  // =====================================================================
  async function aoClicarCalcular() {
    var linhas = lerLinhasDoDOM();
    var linhasValidas = linhas.filter(function (l) {
      return l.codItem && l.quantidade > 0 && l.dataAlvo;
    });
    estado.linhas = linhas;
    await salvarLinhas();

    if (!linhasValidas.length) {
      feedback("Preencha ao menos uma linha completa (item, quantidade e data-alvo).");
      return;
    }

    M.showLoading("Calculando plano-alvo...");
    try {
      await garantirConfigCarregada();

      var itensParaApi = dedupItens(linhasValidas);
      var res = await M.fetchComTimeout(API_BASE + "/api/plano-alvo/dados?itens=" + encodeURIComponent(JSON.stringify(itensParaApi)) + "&empresa_id=" + EMPRESA_ID);
      var data = await res.json();
      if (!res.ok) {
        feedback(data.detail || "Erro ao buscar dados do(s) item(ns).");
        return;
      }

      var raizesPorChave = new Map();
      (data.raizes || []).forEach(function (r) {
        raizesPorChave.set(r.codItem.toUpperCase() + "|" + (r.tmascItemId || ""), r);
      });

      var linhasComRaiz = [];
      var codigosSemRaiz = [];
      linhasValidas.forEach(function (l) {
        var chave = l.codItem.toUpperCase() + "|" + (l.tmascItemId || "");
        var raiz = raizesPorChave.get(chave);
        if (!raiz) {
          codigosSemRaiz.push(l.codItem);
          return;
        }
        linhasComRaiz.push({ linha: l, raiz: raiz, dataAlvoDate: new Date(l.dataAlvo + "T23:59:59") });
      });

      if (!linhasComRaiz.length) {
        feedback("Nenhum dos itens preenchidos foi encontrado.");
        return;
      }

      var agora = new Date();
      var cfgTurnos = obterTurnosConfig();
      var opsPorLinhaId = executarPassoBackward(linhasComRaiz, cfgTurnos, estado.feriados || [], estado.recursosCentros || {});

      var linhasCalculadas = linhasComRaiz.map(function (item) {
        var ops = opsPorLinhaId.get(item.linha.id) || [];
        var inicioPrimeiraOp = ops.length ? ops[0].agInicioDate : item.dataAlvoDate;
        var fimUltimaOp = ops.length ? ops[ops.length - 1].agFimDate : item.dataAlvoDate;
        var violacaoCapacidade = inicioPrimeiraOp.getTime() < agora.getTime();
        var atrasoHoras = violacaoCapacidade ? (agora.getTime() - inicioPrimeiraOp.getTime()) / 3600000 : 0;
        return {
          linhaId: item.linha.id,
          codItem: item.linha.codItem,
          mascaraLabel: item.linha.mascaraLabel,
          quantidade: item.linha.quantidade,
          dataAlvo: item.dataAlvoDate,
          descricao: item.raiz.descricao,
          operacoes: ops,
          semRoteiro: !ops.length,
          inicioPrimeiraOp: inicioPrimeiraOp,
          fimUltimaOp: fimUltimaOp,
          violacaoCapacidade: violacaoCapacidade,
          atrasoHoras: atrasoHoras,
          necessidadeComponentes: explodirNecessidadeBruta(item.raiz.arvore, item.linha.quantidade),
          alertasMaterial: [],
        };
      });

      avaliarMaterialSimplificado(linhasCalculadas);

      estado.resultado = {
        calculadoEm: agora,
        naoEncontrados: (data.naoEncontrados || []).concat(codigosSemRaiz),
        linhas: linhasCalculadas,
      };
      await salvarResultado();
      renderResultado();
      feedback("Cálculo concluído.");
    } catch (e) {
      feedback((e && e.message) || "Erro ao calcular o plano-alvo.");
    } finally {
      M.hideLoading();
    }
  }

  // =====================================================================
  // Renderizacao do resultado
  // =====================================================================
  function atualizarStatusSnapshot() {
    var el = $("planoalvo-statusSnapshot");
    if (!el) return;
    el.textContent = estado.resultado ? "Último cálculo: " + fmtDataHora(estado.resultado.calculadoEm) : "Nenhum cálculo realizado ainda.";
  }

  function renderResultado() {
    var container = $("planoalvo-resultado");
    if (!container) return;
    atualizarStatusSnapshot();
    var r = estado.resultado;
    if (!r) {
      container.innerHTML = "";
      return;
    }

    var linhasHtml = r.linhas
      .map(function (lc, idx) {
        var status = lc.violacaoCapacidade
          ? '<span style="color:var(--red)"><i class="fa-solid fa-triangle-exclamation"></i> Violação de capacidade</span>'
          : lc.alertasMaterial && lc.alertasMaterial.length
            ? '<span style="color:#d9a441"><i class="fa-solid fa-box"></i> Atenção: material</span>'
            : '<span style="color:var(--green)"><i class="fa-solid fa-check"></i> OK</span>';
        var detalheId = "planoalvo-detalhe-" + lc.linhaId;
        var opsHtml = (lc.operacoes || [])
          .map(function (op) {
            return (
              "<tr><td>" +
              op.seq +
              "</td><td>" +
              M.esc((op.codOperacao || "") + " - " + (op.descOperacao || "")) +
              "</td><td>" +
              M.esc((op.codCentro || "") + (op.descCentro ? " - " + op.descCentro : "")) +
              " (pista " +
              op.agRecurso +
              ")</td><td>" +
              M.esc(op.origem || "") +
              "</td><td>" +
              fmtDataHora(op.agInicioDate) +
              "</td><td>" +
              fmtDataHora(op.agFimDate) +
              "</td></tr>"
            );
          })
          .join("");
        var detalheCorpo = opsHtml
          ? "<table class='tabela-grupos' style='margin:8px 0'><thead><tr><th>Seq</th><th>Operação</th><th>Centro</th><th>Origem</th><th>Início</th><th>Fim</th></tr></thead><tbody>" + opsHtml + "</tbody></table>"
          : "<p style='color:var(--text2);padding:8px 0'>Item sem roteiro cadastrado (FOCCO3I.TROTEIRO) — não foi possível calcular operação a operação.</p>";
        return (
          "<tr class='planoalvo-linha-resumo' data-toggle='" +
          detalheId +
          "' style='cursor:pointer'>" +
          "<td>" +
          (idx + 1) +
          "</td><td>" +
          M.esc(lc.codItem) +
          (lc.mascaraLabel ? " <span style='color:var(--text2)'>(" + M.esc(lc.mascaraLabel) + ")</span>" : "") +
          "</td><td class='text-right'>" +
          M.esc(String(lc.quantidade)) +
          "</td><td>" +
          fmtDataHora(lc.dataAlvo) +
          "</td><td>" +
          (lc.semRoteiro ? "—" : fmtDataHora(lc.inicioPrimeiraOp)) +
          "</td><td>" +
          (lc.semRoteiro ? "—" : fmtDataHora(lc.fimUltimaOp)) +
          "</td><td>" +
          status +
          "</td></tr>" +
          "<tr id='" +
          detalheId +
          "' style='display:none'><td colspan='7'>" +
          detalheCorpo +
          "</td></tr>"
        );
      })
      .join("");

    var alertasMaterial = [];
    r.linhas.forEach(function (lc) {
      (lc.alertasMaterial || []).forEach(function (a) {
        alertasMaterial.push(
          "<tr><td>" +
            M.esc(lc.codItem) +
            "</td><td>" +
            M.esc(a.codItem) +
            (a.descricao ? " - " + M.esc(a.descricao) : "") +
            "</td><td class='text-right'>" +
            fmtN(a.faltaQtd) +
            "</td><td>" +
            fmtDataHora(a.dataNecessaria) +
            "</td></tr>",
        );
      });
    });

    var violacoes = r.linhas.filter(function (lc) {
      return lc.violacaoCapacidade;
    });

    var html = "";
    if (r.naoEncontrados && r.naoEncontrados.length) {
      html += "<div class='vazio-aviso' style='padding:12px'><i class=\"fa-solid fa-triangle-exclamation\"></i> Itens não encontrados: " + r.naoEncontrados.map(M.esc).join(", ") + "</div>";
    }
    html +=
      "<div class='tabela-grupos-wrap'><table class='tabela-grupos'><thead><tr>" +
      "<th>#</th><th>Item</th><th class='text-right'>Qtde</th><th>Data-alvo</th><th>Início 1ª operação</th><th>Fim última operação</th><th>Status</th>" +
      "</tr></thead><tbody>" +
      linhasHtml +
      "</tbody></table></div>";

    if (violacoes.length) {
      html +=
        "<h3 style='margin-top:20px'><i class=\"fa-solid fa-triangle-exclamation\" style='color:var(--red)'></i> Violações de capacidade</h3>" +
        "<p style='color:var(--text2);font-size:0.85rem'>Não coube todo o roteiro entre agora e a data-alvo com a capacidade configurada — o cálculo mostra onde o encaixe não coube em vez de esconder o problema.</p><ul>" +
        violacoes
          .map(function (lc) {
            return "<li>" + M.esc(lc.codItem) + ": precisaria começar " + fmtN(lc.atrasoHoras) + "h antes de agora.</li>";
          })
          .join("") +
        "</ul>";
    }

    if (alertasMaterial.length) {
      html +=
        "<h3 style='margin-top:20px'><i class=\"fa-solid fa-box\"></i> Alertas de material</h3>" +
        "<div class='tabela-grupos-wrap'><table class='tabela-grupos'><thead><tr><th>Linha</th><th>Componente</th><th class='text-right'>Falta</th><th>Necessário em</th></tr></thead><tbody>" +
        alertasMaterial.join("") +
        "</tbody></table></div>";
    }

    container.innerHTML = html;
    container.querySelectorAll(".planoalvo-linha-resumo").forEach(function (tr) {
      tr.addEventListener("click", function () {
        var alvo = $(tr.dataset.toggle);
        if (alvo) alvo.style.display = alvo.style.display === "none" ? "" : "none";
      });
    });
  }

  // =====================================================================
  // Ciclo de vida da janela
  // =====================================================================
  function wireEventos() {
    var btnAdd = $("planoalvo-btnAddLinha");
    if (btnAdd) btnAdd.addEventListener("click", aoClicarAddLinha);
    var btnCalcular = $("planoalvo-btnCalcular");
    if (btnCalcular) btnCalcular.addEventListener("click", aoClicarCalcular);
  }

  async function montar() {
    wireEventos();
    await carregarLinhasSalvas();
    if (!estado.linhas.length) estado.linhas.push(linhaVazia());
    renderLinhas();
    await carregarResultadoSalvo();
    renderResultado();
  }

  function ativar() {
    garantirConfigCarregada();
  }

  function desativar() {}

  return { montar: montar, ativar: ativar, desativar: desativar };
})();

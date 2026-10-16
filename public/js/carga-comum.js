// Primitivas de calendario/capacidade/material usadas pela Carga Maquina
// (fill-forward, public/js/janelas/cargamaquina.js). Extraido de cargamaquina.js pra nao
// inchar o arquivo da janela - cargamaquina.js continua chamando as
// mesmas funcoes locais de sempre (obterTurnosConfig(), ehDiaUtil(date)...),
// so que a DEFINICAO delas virou um wrapper de uma linha delegando pra
// CargaComum.*, injetando o estado do proprio modulo (ver comentario em
// cargamaquina.js).
//
// Toda funcao aqui e' pura: recebe turnos/feriados/recursosCentros por
// parametro em vez de ler `estado.*` de um modulo especifico.
window.CargaComum = (function () {
  function fmtDataIso(date) {
    return (
      date.getFullYear() +
      "-" +
      String(date.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(date.getDate()).padStart(2, "0")
    );
  }

  function paraSegundos(valor, unidMed) {
    var v = Number(valor || 0);
    if (unidMed === "H") return v * 3600;
    if (unidMed === "MIN") return v * 60;
    return v;
  }

  function turnosPadrao() {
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

  // cacheRef: objeto mutavel { value } mantido pelo chamador (um por modulo),
  // invalidado manualmente (cacheRef.value = null) quando `turnos` muda.
  function obterTurnosConfig(turnos, cacheRef) {
    if (cacheRef && cacheRef.value) return cacheRef.value;
    var t = turnos || turnosPadrao();
    function paraMin(hhmm) {
      var partes = (hhmm || "00:00").split(":");
      return Number(partes[0]) * 60 + Number(partes[1] || 0);
    }
    var t1ini = paraMin(t.turno1Inicio),
      t1fim = paraMin(t.turno1Fim);
    var t2ini = paraMin(t.turno2Inicio),
      t2fim = paraMin(t.turno2Fim);
    var turno1 = {
      iniMin: t1ini,
      fimMin: t1fim,
      duracao: Math.max(0, (t1fim - t1ini) / 60),
    };
    var turno2 = {
      iniMin: t2ini,
      fimMin: t2fim,
      duracao: Math.max(0, (t2fim - t2ini) / 60),
    };
    var cfg = {
      turno1: turno1,
      turno2: turno2,
      totalTurnos: turno1.duracao + turno2.duracao,
    };
    if (cacheRef) cacheRef.value = cfg;
    return cfg;
  }

  function ehDiaUtil(date, feriados) {
    var dia = date.getDay();
    if (dia === 0 || dia === 6) return false;
    var iso = fmtDataIso(date);
    return !(feriados || []).some(function (f) {
      return f.data === iso;
    });
  }

  function proximoInstanteUtil(date, cfgTurnos, feriados) {
    var atual = new Date(date.getTime());
    var guarda = 0;
    while (guarda++ < 3650) {
      if (!ehDiaUtil(atual, feriados)) {
        atual = new Date(
          atual.getFullYear(),
          atual.getMonth(),
          atual.getDate() + 1,
          0,
          0,
          0,
          0,
        );
        continue;
      }
      var minutoAtual = atual.getHours() * 60 + atual.getMinutes();
      if (minutoAtual < cfgTurnos.turno1.iniMin) {
        atual.setHours(0, cfgTurnos.turno1.iniMin, 0, 0);
        return atual;
      }
      if (
        minutoAtual >= cfgTurnos.turno1.iniMin &&
        minutoAtual < cfgTurnos.turno1.fimMin
      ) {
        return atual;
      }
      if (
        cfgTurnos.turno2.duracao > 0 &&
        minutoAtual >= cfgTurnos.turno1.fimMin &&
        minutoAtual < cfgTurnos.turno2.iniMin
      ) {
        atual.setHours(0, cfgTurnos.turno2.iniMin, 0, 0);
        return atual;
      }
      if (
        cfgTurnos.turno2.duracao > 0 &&
        minutoAtual >= cfgTurnos.turno2.iniMin &&
        minutoAtual < cfgTurnos.turno2.fimMin
      ) {
        return atual;
      }
      atual = new Date(
        atual.getFullYear(),
        atual.getMonth(),
        atual.getDate() + 1,
        0,
        0,
        0,
        0,
      );
    }
    return atual;
  }

  // Espelho de proximoInstanteUtil andando pra TRAS: acha o instante util
  // mais tardio que seja <= date. Se `date` ja' esta dentro de turno, devolve
  // ele mesmo; se esta depois do turno2 (ou fim de semana/feriado), pula pro
  // fim do turno2 do ultimo dia util anterior; se esta no intervalo entre
  // turno1 e turno2, pula pro fim do turno1 do mesmo dia; se esta antes do
  // turno1, pula pro fim do turno2 do dia util anterior.
  function instanteUtilAnterior(date, cfgTurnos, feriados) {
    var atual = new Date(date.getTime());
    var guarda = 0;
    while (guarda++ < 3650) {
      if (!ehDiaUtil(atual, feriados)) {
        atual = new Date(
          atual.getFullYear(),
          atual.getMonth(),
          atual.getDate() - 1,
          23,
          59,
          59,
          999,
        );
        continue;
      }
      var minutoAtual = atual.getHours() * 60 + atual.getMinutes();
      if (
        cfgTurnos.turno2.duracao > 0 &&
        minutoAtual > cfgTurnos.turno2.fimMin
      ) {
        atual.setHours(0, cfgTurnos.turno2.fimMin, 0, 0);
        return atual;
      }
      if (
        cfgTurnos.turno2.duracao > 0 &&
        minutoAtual >= cfgTurnos.turno2.iniMin &&
        minutoAtual <= cfgTurnos.turno2.fimMin
      ) {
        return atual;
      }
      if (minutoAtual > cfgTurnos.turno1.fimMin) {
        atual.setHours(0, cfgTurnos.turno1.fimMin, 0, 0);
        return atual;
      }
      if (
        minutoAtual >= cfgTurnos.turno1.iniMin &&
        minutoAtual <= cfgTurnos.turno1.fimMin
      ) {
        return atual;
      }
      // antes do turno1 do proprio dia - nao ha nada util neste dia ainda,
      // volta pro fim do turno2 (ou turno1) do dia util anterior.
      atual = new Date(
        atual.getFullYear(),
        atual.getMonth(),
        atual.getDate() - 1,
        23,
        59,
        59,
        999,
      );
    }
    return atual;
  }

  function avancarHorasUteis(inicio, horas, cfgTurnos, feriados) {
    var atual = proximoInstanteUtil(inicio, cfgTurnos, feriados);
    var restante = horas * 60;
    var guarda = 0;
    while (restante > 0.0001 && guarda++ < 20000) {
      var minutoAtual = atual.getHours() * 60 + atual.getMinutes();
      var fimTurno =
        minutoAtual < cfgTurnos.turno1.fimMin
          ? cfgTurnos.turno1.fimMin
          : cfgTurnos.turno2.fimMin;
      var minutosDisponiveis = fimTurno - minutoAtual;
      if (restante <= minutosDisponiveis) {
        atual = new Date(atual.getTime() + restante * 60000);
        break;
      }
      restante -= minutosDisponiveis;
      atual = new Date(
        atual.getFullYear(),
        atual.getMonth(),
        atual.getDate(),
        0,
        fimTurno,
        0,
        0,
      );
      atual = proximoInstanteUtil(atual, cfgTurnos, feriados);
    }
    return atual;
  }

  // Espelho de avancarHorasUteis andando pra TRAS a partir de um FIM
  // desejado: consome `horas` uteis recuando no tempo, devolve a data de
  // INICIO correspondente (nao o fim, que ja' e' o parametro de entrada).
  function recuarHorasUteis(fimDesejado, horas, cfgTurnos, feriados) {
    var atual = instanteUtilAnterior(fimDesejado, cfgTurnos, feriados);
    var restante = horas * 60;
    var guarda = 0;
    while (restante > 0.0001 && guarda++ < 20000) {
      var minutoAtual = atual.getHours() * 60 + atual.getMinutes();
      var inicioTurno =
        minutoAtual > cfgTurnos.turno2.iniMin
          ? cfgTurnos.turno2.iniMin
          : cfgTurnos.turno1.iniMin;
      var minutosDisponiveis = minutoAtual - inicioTurno;
      if (restante <= minutosDisponiveis) {
        atual = new Date(atual.getTime() - restante * 60000);
        break;
      }
      restante -= minutosDisponiveis;
      atual = new Date(
        atual.getFullYear(),
        atual.getMonth(),
        atual.getDate(),
        0,
        inicioTurno,
        0,
        0,
      );
      atual = new Date(atual.getTime() - 1000);
      atual = instanteUtilAnterior(atual, cfgTurnos, feriados);
    }
    return atual;
  }

  function clampFuturo(date, agora) {
    if (!date) return agora;
    return date.getTime() >= agora.getTime() ? date : agora;
  }

  function contarDiasUteis(inicio, fim, feriados) {
    if (!inicio || !fim) return 0;
    var count = 0;
    var atual = new Date(
      inicio.getFullYear(),
      inicio.getMonth(),
      inicio.getDate(),
    );
    var limite = new Date(fim.getFullYear(), fim.getMonth(), fim.getDate());
    var guarda = 0;
    while (atual.getTime() <= limite.getTime() && guarda++ < 3650) {
      if (ehDiaUtil(atual, feriados)) count++;
      atual.setDate(atual.getDate() + 1);
    }
    return count;
  }

  function recursoCentro(codCentro, recursosCentros) {
    var r = (recursosCentros || {})[codCentro] || {};
    var quantidade =
      Number(r.quantidade) > 0 ? Math.round(Number(r.quantidade)) : 1;
    var eficiencia =
      r.eficiencia != null && Number(r.eficiencia) > 0
        ? Number(r.eficiencia)
        : 100;
    return {
      quantidade: quantidade,
      eficiencia: eficiencia,
      fatorEficiencia: eficiencia / 100,
    };
  }

  function capacidadeCentroHoraria(codCentro, cfgTurnos, recursosCentros) {
    var recurso = recursoCentro(codCentro, recursosCentros);
    return cfgTurnos.totalTurnos * recurso.quantidade * recurso.fatorEficiencia;
  }

  // First-fit: primeiro buraco (numa lista de intervalos ocupados, ordenada
  // crescente por inicio) onde a operacao cabe inteira a partir de um minimo.
  function primeiroSlotLivre(
    intervalos,
    inicioMinimo,
    horas,
    cfgTurnos,
    feriados,
  ) {
    var candidato = inicioMinimo;
    for (var i = 0; i < intervalos.length; i++) {
      var iv = intervalos[i];
      if (iv.fim.getTime() <= candidato.getTime()) continue;
      var fimCandidato = avancarHorasUteis(
        candidato,
        horas,
        cfgTurnos,
        feriados,
      );
      if (fimCandidato.getTime() <= iv.inicio.getTime())
        return { inicio: candidato, fim: fimCandidato };
      candidato = iv.fim;
    }
    return {
      inicio: candidato,
      fim: avancarHorasUteis(candidato, horas, cfgTurnos, feriados),
    };
  }

  // Last-fit: espelho de primeiroSlotLivre andando pra TRAS a partir de um
  // fim maximo desejado - acha o ULTIMO buraco antes dele onde a operacao
  // cabe inteira. `intervalos` continua ordenado CRESCENTE por inicio (mesma
  // lista mantida por quem chama); percorremos de tras pra frente aqui.
  function ultimoSlotLivreAntes(
    intervalos,
    fimMaximo,
    horas,
    cfgTurnos,
    feriados,
  ) {
    var candidato = fimMaximo;
    for (var i = intervalos.length - 1; i >= 0; i--) {
      var iv = intervalos[i];
      if (iv.inicio.getTime() >= candidato.getTime()) continue;
      var inicioCandidato = recuarHorasUteis(
        candidato,
        horas,
        cfgTurnos,
        feriados,
      );
      if (inicioCandidato.getTime() >= iv.fim.getTime())
        return { inicio: inicioCandidato, fim: candidato };
      candidato = iv.inicio;
    }
    return {
      inicio: recuarHorasUteis(candidato, horas, cfgTurnos, feriados),
      fim: candidato,
    };
  }

  // Persistencia de configuracao (turnos/feriados/temposPadrao/recursosCentros)
  // no /api/carga-maquina/config do servidor - GET carrega o dict inteiro UMA
  // vez (cacheado em _configApiPromise; qualquer modulo,
  // reaproveita a MESMA config, sem duplicar cadastro), PUT grava uma chave
  // por vez e atualiza o cache com o retorno do servidor.
  var _configApiPromise = null;

  function _configApiCarregar(M) {
    var API_BASE =
      window.location.protocol === "file:" ? "http://localhost:8000" : "";
    if (!_configApiPromise) {
      _configApiPromise = M.fetchComTimeout(
        API_BASE + "/api/carga-maquina/config",
      )
        .then(function (res) {
          return res.json();
        })
        .catch(function () {
          return {};
        });
    }
    return _configApiPromise;
  }

  async function configGet(M, chave, padrao) {
    var config = await _configApiCarregar(M);
    return config && config[chave] !== undefined ? config[chave] : padrao;
  }

  async function configSet(M, chave, valor, senha) {
    var API_BASE =
      window.location.protocol === "file:" ? "http://localhost:8000" : "";
    var headers = { "Content-Type": "application/json" };
    if (senha) headers["X-Senha-Faturamento"] = senha;
    var res = await M.fetchComTimeout(API_BASE + "/api/carga-maquina/config", {
      method: "PUT",
      headers: headers,
      body: JSON.stringify({ chave: chave, valor: valor }),
    });
    var config = await res.json();
    if (res.status === 401) {
      var e401 = new Error("Senha incorreta.");
      e401.senhaInvalida = true;
      throw e401;
    }
    if (!res.ok)
      throw new Error(
        (config && config.detail) || "Erro ao salvar configuração.",
      );
    _configApiPromise = Promise.resolve(config);
  }

  // =====================================================================
  // Checagem de disponibilidade de material - simulacao de saldo corrente
  // por item (estoque atual + compras pendentes + producao propria ja'
  // agendada - consumo), independente do MPS/MRP (usa
  // M.MaziIndex.estoquePorChave/pedidosCompraPorId, populados pelas janelas
  // Estoque/Pedidos de Compra). Ver função_carga_máquina.md §5.
  // =====================================================================
  function construirSaldoEstoquePorItem(M) {
    var mapa = new Map();
    if (M.MaziIndex && M.MaziIndex.estoquePorChave) {
      M.MaziIndex.estoquePorChave.forEach(function (item) {
        var chave = item.cod + "|" + (item.mascaraId || "");
        mapa.set(chave, (mapa.get(chave) || 0) + Number(item.sld || 0));
      });
    }
    return mapa;
  }

  function construirComprasPendentesPorCodigo(M) {
    var mapa = new Map();
    if (M.MaziIndex && M.MaziIndex.pedidosCompraPorId) {
      M.MaziIndex.pedidosCompraPorId.forEach(function (pedido) {
        (pedido.itens || []).forEach(function (it) {
          if (!it.dtEntregaTs) return;
          var pendente =
            Number(it.qtde || 0) -
            Number(it.qtdAtendida || 0) -
            Number(it.qtdCancelada || 0);
          if (pendente <= 0) return;
          if (!mapa.has(it.codigo)) mapa.set(it.codigo, []);
          mapa
            .get(it.codigo)
            .push({ data: new Date(it.dtEntregaTs), qtde: pendente });
        });
      });
    }
    return mapa;
  }

  // producaoPendente: { porExato: Map<"cod|mascaraId", entrada[]>, porCodigo:
  // Map<cod, entrada[]> } - passe Maps vazios pra ignorar producao propria
  // (ex.: simulacao que nao mistura com carga real de ordens abertas).
  // avisosSet (opcional): Set mutavel pra deduplicar o warning de ambiguidade
  // de mascara entre chamadas - sem ele, avisa a cada chamada ambigua.
  function resolverProducao(producaoPendente, codItem, mascaraId, avisosSet) {
    var chaveExata = codItem + "|" + (mascaraId || "");
    if (producaoPendente.porExato.has(chaveExata))
      return producaoPendente.porExato.get(chaveExata);
    var candidatos = producaoPendente.porCodigo.get(codItem) || [];
    var mascaras = new Set(
      candidatos.map(function (c) {
        return c.mascaraId;
      }),
    );
    if (mascaras.size === 1) return candidatos;
    if (mascaras.size > 1 && candidatos.length) {
      if (!avisosSet || !avisosSet.has(codItem)) {
        if (avisosSet) avisosSet.add(codItem);
        console.warn(
          'CargaComum: multiplas mascaras produzidas para "' +
            codItem +
            '" - ignorando producao propria na checagem de material (ambiguo).',
        );
      }
    }
    return [];
  }

  function construirTimelineItem(
    codItem,
    mascaraId,
    saldoInicial,
    compras,
    producaoPendente,
    eventosConsumo,
    avisosSet,
  ) {
    var pontos = [{ data: new Date(0), delta: Number(saldoInicial || 0) }];
    (compras.get(codItem) || []).forEach(function (c) {
      pontos.push({ data: c.data, delta: c.qtde });
    });
    resolverProducao(producaoPendente, codItem, mascaraId, avisosSet).forEach(
      function (p) {
        pontos.push({ data: p.data, delta: p.qtde });
      },
    );
    eventosConsumo.forEach(function (e) {
      if (e.codItem === codItem && (e.mascaraId || "") === (mascaraId || ""))
        pontos.push(e);
    });
    pontos.sort(function (a, b) {
      return a.data.getTime() - b.data.getTime();
    });
    var acumulado = 0;
    pontos.forEach(function (p) {
      acumulado += p.delta;
      p.saldoAcumulado = acumulado;
    });
    return pontos;
  }

  function saldoNoInstante(timelineArr, instante) {
    var saldo = 0;
    for (var i = 0; i < timelineArr.length; i++) {
      if (timelineArr[i].data.getTime() <= instante.getTime())
        saldo = timelineArr[i].saldoAcumulado;
      else break;
    }
    return saldo;
  }

  return {
    fmtDataIso: fmtDataIso,
    paraSegundos: paraSegundos,
    turnosPadrao: turnosPadrao,
    obterTurnosConfig: obterTurnosConfig,
    ehDiaUtil: ehDiaUtil,
    proximoInstanteUtil: proximoInstanteUtil,
    instanteUtilAnterior: instanteUtilAnterior,
    avancarHorasUteis: avancarHorasUteis,
    recuarHorasUteis: recuarHorasUteis,
    clampFuturo: clampFuturo,
    contarDiasUteis: contarDiasUteis,
    recursoCentro: recursoCentro,
    capacidadeCentroHoraria: capacidadeCentroHoraria,
    primeiroSlotLivre: primeiroSlotLivre,
    ultimoSlotLivreAntes: ultimoSlotLivreAntes,
    configGet: configGet,
    configSet: configSet,
    construirSaldoEstoquePorItem: construirSaldoEstoquePorItem,
    construirComprasPendentesPorCodigo: construirComprasPendentesPorCodigo,
    resolverProducao: resolverProducao,
    construirTimelineItem: construirTimelineItem,
    saldoNoInstante: saldoNoInstante,
  };
})();

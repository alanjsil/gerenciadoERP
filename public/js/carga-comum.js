window.CargaComum = (function () {
  var _configApiPromise = null;
  function fmtDataIso(date) {
    return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
  }
  function paraSegundos(valor, unidMed) {
    var v = Number(valor || 0);
    if (unidMed === "H") return v * 3600;
    if (unidMed === "MIN") return v * 60;
    return v;
  }
  function turnosPadrao() {
    return { turno1Inicio: "07:30", turno1Fim: "11:40", turno2Inicio: "12:40", turno2Fim: "17:30", agendamento: !0, pisoDtInicial: !1, verificarMaterial: !0 };
  }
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
    var turno1 = { iniMin: t1ini, fimMin: t1fim, duracao: Math.max(0, (t1fim - t1ini) / 60) };
    var turno2 = { iniMin: t2ini, fimMin: t2fim, duracao: Math.max(0, (t2fim - t2ini) / 60) };
    var cfg = { turno1: turno1, turno2: turno2, totalTurnos: turno1.duracao + turno2.duracao };
    if (cacheRef) cacheRef.value = cfg;
    return cfg;
  }
  function ehDiaUtil(date, feriados) {
    var dia = date.getDay();
    if (dia === 0 || dia === 6) return !1;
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
        atual = new Date(atual.getFullYear(), atual.getMonth(), atual.getDate() + 1, 0, 0, 0, 0);
        continue;
      }
      var minutoAtual = atual.getHours() * 60 + atual.getMinutes();
      if (minutoAtual < cfgTurnos.turno1.iniMin) {
        atual.setHours(0, cfgTurnos.turno1.iniMin, 0, 0);
        return atual;
      }
      if (minutoAtual >= cfgTurnos.turno1.iniMin && minutoAtual < cfgTurnos.turno1.fimMin) {
        return atual;
      }
      if (cfgTurnos.turno2.duracao > 0 && minutoAtual >= cfgTurnos.turno1.fimMin && minutoAtual < cfgTurnos.turno2.iniMin) {
        atual.setHours(0, cfgTurnos.turno2.iniMin, 0, 0);
        return atual;
      }
      if (cfgTurnos.turno2.duracao > 0 && minutoAtual >= cfgTurnos.turno2.iniMin && minutoAtual < cfgTurnos.turno2.fimMin) {
        return atual;
      }
      atual = new Date(atual.getFullYear(), atual.getMonth(), atual.getDate() + 1, 0, 0, 0, 0);
    }
    return atual;
  }
  function instanteUtilAnterior(date, cfgTurnos, feriados) {
    var atual = new Date(date.getTime());
    var guarda = 0;
    while (guarda++ < 3650) {
      if (!ehDiaUtil(atual, feriados)) {
        atual = new Date(atual.getFullYear(), atual.getMonth(), atual.getDate() - 1, 23, 59, 59, 999);
        continue;
      }
      var minutoAtual = atual.getHours() * 60 + atual.getMinutes();
      if (cfgTurnos.turno2.duracao > 0 && minutoAtual > cfgTurnos.turno2.fimMin) {
        atual.setHours(0, cfgTurnos.turno2.fimMin, 0, 0);
        return atual;
      }
      if (cfgTurnos.turno2.duracao > 0 && minutoAtual >= cfgTurnos.turno2.iniMin && minutoAtual <= cfgTurnos.turno2.fimMin) {
        return atual;
      }
      if (minutoAtual > cfgTurnos.turno1.fimMin) {
        atual.setHours(0, cfgTurnos.turno1.fimMin, 0, 0);
        return atual;
      }
      if (minutoAtual >= cfgTurnos.turno1.iniMin && minutoAtual <= cfgTurnos.turno1.fimMin) {
        return atual;
      }
      atual = new Date(atual.getFullYear(), atual.getMonth(), atual.getDate() - 1, 23, 59, 59, 999);
    }
    return atual;
  }
  function avancarHorasUteis(inicio, horas, cfgTurnos, feriados) {
    var atual = proximoInstanteUtil(inicio, cfgTurnos, feriados);
    var restante = horas * 60;
    var guarda = 0;
    while (restante > 0.0001 && guarda++ < 20000) {
      var minutoAtual = atual.getHours() * 60 + atual.getMinutes();
      var fimTurno = minutoAtual < cfgTurnos.turno1.fimMin ? cfgTurnos.turno1.fimMin : cfgTurnos.turno2.fimMin;
      var minutosDisponiveis = fimTurno - minutoAtual;
      if (restante <= minutosDisponiveis) {
        atual = new Date(atual.getTime() + restante * 60000);
        break;
      }
      restante -= minutosDisponiveis;
      atual = new Date(atual.getFullYear(), atual.getMonth(), atual.getDate(), 0, fimTurno, 0, 0);
      atual = proximoInstanteUtil(atual, cfgTurnos, feriados);
    }
    return atual;
  }
  function recuarHorasUteis(fimDesejado, horas, cfgTurnos, feriados) {
    var atual = instanteUtilAnterior(fimDesejado, cfgTurnos, feriados);
    var restante = horas * 60;
    var guarda = 0;
    while (restante > 0.0001 && guarda++ < 20000) {
      var minutoAtual = atual.getHours() * 60 + atual.getMinutes();
      var inicioTurno = minutoAtual > cfgTurnos.turno2.iniMin ? cfgTurnos.turno2.iniMin : cfgTurnos.turno1.iniMin;
      var minutosDisponiveis = minutoAtual - inicioTurno;
      if (restante <= minutosDisponiveis) {
        atual = new Date(atual.getTime() - restante * 60000);
        break;
      }
      restante -= minutosDisponiveis;
      atual = new Date(atual.getFullYear(), atual.getMonth(), atual.getDate(), 0, inicioTurno, 0, 0);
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
    var atual = new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate());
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
    var quantidade = Number(r.quantidade) > 0 ? Math.round(Number(r.quantidade)) : 1;
    var eficiencia = r.eficiencia != null && Number(r.eficiencia) > 0 ? Number(r.eficiencia) : 100;
    return { quantidade: quantidade, eficiencia: eficiencia, fatorEficiencia: eficiencia / 100 };
  }
  function capacidadeCentroHoraria(codCentro, cfgTurnos, recursosCentros) {
    var recurso = recursoCentro(codCentro, recursosCentros);
    return cfgTurnos.totalTurnos * recurso.quantidade * recurso.fatorEficiencia;
  }
  function primeiroSlotLivre(intervalos, inicioMinimo, horas, cfgTurnos, feriados) {
    var candidato = inicioMinimo;
    for (var i = 0; i < intervalos.length; i++) {
      var iv = intervalos[i];
      if (iv.fim.getTime() <= candidato.getTime()) continue;
      var fimCandidato = avancarHorasUteis(candidato, horas, cfgTurnos, feriados);
      if (fimCandidato.getTime() <= iv.inicio.getTime()) return { inicio: candidato, fim: fimCandidato };
      candidato = iv.fim;
    }
    return { inicio: candidato, fim: avancarHorasUteis(candidato, horas, cfgTurnos, feriados) };
  }
  function ultimoSlotLivreAntes(intervalos, fimMaximo, horas, cfgTurnos, feriados) {
    var candidato = fimMaximo;
    for (var i = intervalos.length - 1; i >= 0; i--) {
      var iv = intervalos[i];
      if (iv.inicio.getTime() >= candidato.getTime()) continue;
      var inicioCandidato = recuarHorasUteis(candidato, horas, cfgTurnos, feriados);
      if (inicioCandidato.getTime() >= iv.fim.getTime()) return { inicio: inicioCandidato, fim: candidato };
      candidato = iv.inicio;
    }
    return { inicio: recuarHorasUteis(candidato, horas, cfgTurnos, feriados), fim: candidato };
  }
  function _configApiCarregar(M) {
    var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
    if (!_configApiPromise) {
      _configApiPromise = M.fetchComTimeout(API_BASE + "/api/carga-maquina/config")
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
    var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
    var headers = { "Content-Type": "application/json" };
    if (senha) headers["X-Senha-Faturamento"] = senha;
    var res = await M.fetchComTimeout(API_BASE + "/api/carga-maquina/config", { method: "PUT", headers: headers, body: JSON.stringify({ chave: chave, valor: valor }) });
    var config = await res.json();
    if (res.status === 401) {
      var e401 = new Error("Senha incorreta.");
      e401.senhaInvalida = !0;
      throw e401;
    }
    if (!res.ok) throw new Error((config && config.detail) || "Erro ao salvar configuração.");
    _configApiPromise = Promise.resolve(config);
  }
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
  // Separa as linhas de compra em aberto: entrega de hoje em diante = recebimento previsto;
  // entrega antes de hoje = vencida. Vencida nao entra no saldo projetado: nao chegou e nao se
  // sabe quando chega (uma data no passado somaria no saldo como se ja estivesse em estoque).
  function percorrerComprasPendentes(M, agora, fn) {
    if (!M.MaziIndex || !M.MaziIndex.pedidosCompraPorId) return;
    var hojeTs = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate()).getTime();
    M.MaziIndex.pedidosCompraPorId.forEach(function (pedido) {
      (pedido.itens || []).forEach(function (it) {
        if (!it.dtEntregaTs) return;
        var pendente = Number(it.qtde || 0) - Number(it.qtdAtendida || 0) - Number(it.qtdCancelada || 0);
        if (pendente <= 0) return;
        fn(it, pendente, new Date(it.dtEntregaTs).getTime() < hojeTs);
      });
    });
  }
  function construirComprasPendentesPorCodigo(M, agora) {
    var mapa = new Map();
    percorrerComprasPendentes(M, agora || new Date(), function (it, pendente, vencida) {
      if (vencida) return;
      if (!mapa.has(it.codigo)) mapa.set(it.codigo, []);
      mapa.get(it.codigo).push({ data: new Date(it.dtEntregaTs), qtde: pendente });
    });
    return mapa;
  }
  // codigo -> quantidade total em linhas de compra vencidas (so para avisar na tela).
  function construirComprasVencidasPorCodigo(M, agora) {
    var mapa = new Map();
    percorrerComprasPendentes(M, agora || new Date(), function (it, pendente, vencida) {
      if (vencida) mapa.set(it.codigo, (mapa.get(it.codigo) || 0) + pendente);
    });
    return mapa;
  }
  function resolverProducao(producaoPendente, codItem, mascaraId, avisosSet) {
    var chaveExata = codItem + "|" + (mascaraId || "");
    if (producaoPendente.porExato.has(chaveExata)) return producaoPendente.porExato.get(chaveExata);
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
        console.warn('CargaComum: multiplas mascaras produzidas para "' + codItem + '" - ignorando producao propria na checagem de material (ambiguo).');
      }
    }
    return [];
  }
  function construirTimelineItem(codItem, mascaraId, saldoInicial, compras, producaoPendente, eventosConsumo, avisosSet) {
    var pontos = [{ data: new Date(0), delta: Number(saldoInicial || 0) }];
    (compras.get(codItem) || []).forEach(function (c) {
      pontos.push({ data: c.data, delta: c.qtde });
    });
    resolverProducao(producaoPendente, codItem, mascaraId, avisosSet).forEach(function (p) {
      pontos.push({ data: p.data, delta: p.qtde });
    });
    eventosConsumo.forEach(function (e) {
      if (e.codItem === codItem && (e.mascaraId || "") === (mascaraId || "")) pontos.push(e);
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
      if (timelineArr[i].data.getTime() <= instante.getTime()) saldo = timelineArr[i].saldoAcumulado;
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
    construirComprasVencidasPorCodigo: construirComprasVencidasPorCodigo,
    resolverProducao: resolverProducao,
    construirTimelineItem: construirTimelineItem,
    saldoNoInstante: saldoNoInstante,
  };
})();

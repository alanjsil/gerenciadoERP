window.Janelas = window.Janelas || {};

window.Janelas.ordens = (function () {
  var M = null;
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var EMPRESA_ID = window.Mazi.empresaId();
  var carregando = !1;
  var tsDados = null;
  var dadosDoBanco = !1;
  var controleMapa = {};
  var PRIORIDADE_RISCO = { atrasada: 0, atencao: 1, emdia: 2 };
  var CONTROLE_PAPEIS = {
    pcp: { rotulo: "PCP", chave: "controle-pcp", icone: "fa-paper-plane", dica: "enviada pelo PCP" },
    almox: { rotulo: "Almoxarife", chave: "controle-almox", icone: "fa-boxes-packing", dica: "enviada para separação" },
  };
  var state = {
    ordens: [],
    ordensFiltradas: [],
    linhas: [],
    paginaAtual: 1,
    itensPorPagina: 20,
    ordenacao: "recente",
    filtroMrp: "todos",
    filtroCentro: "todos",
    filtroAtrasado: !1,
    processando: !1,
    grupoExpandido: null,
    totalGrupos: 0,
    gruposPagina: [],
    sortCol: "codigo",
    sortAsc: !0,
    buscaSoCodigo: !1,
  };
  function $(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    return M.esc(s);
  }
  function num(v, casas) {
    return M.fmtNum(v, casas);
  }
  function debounce(fn, delay) {
    var t;
    return function () {
      var args = arguments;
      clearTimeout(t);
      t = setTimeout(function () {
        fn.apply(null, args);
      }, delay);
    };
  }
  function bloquearUI(bloquear) {
    state.processando = bloquear;
    document.querySelectorAll("#janela-ordens .btn-limpar").forEach(function (el) {
      el.classList.toggle("bloqueado", bloquear);
    });
  }
  function renderizarOrdens() {
    state.paginaAtual = 1;
    filtrar();
  }
  function mostrarStatus(msg, erro) {
    $("ordens-dashboard").style.display = "none";
    $("ordens-uploadScreen").style.display = "flex";
    $("ordens-statusMsg").textContent = msg;
    $("ordens-progressWrap").style.display = erro ? "none" : "flex";
    $("ordens-btnTentarNovamente").style.display = erro ? "inline-block" : "none";
  }
  function dataCurtaIso(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(iso || "");
    return m ? { curta: m[3] + "/" + m[2], completa: m[3] + "/" + m[2] + "/" + m[1] + " " + m[4] } : { curta: "", completa: "" };
  }
  function aplicarControle(registros) {
    registros.forEach(function (o) {
      var c = controleMapa[o.numOrdem] || {};
      o.pcp = (c.pcp && c.pcp.em) || null;
      o.almox = (c.almox && c.almox.em) || null;
    });
  }
  async function buscarControle() {
    try {
      var res = await M.fetchComTimeout(API_BASE + "/api/controle-ordens?empresa_id=" + EMPRESA_ID);
      var data = await res.json();
      if (!res.ok) return !1;
      controleMapa = data.ordens || {};
      return !0;
    } catch (_) {
      return !1;
    }
  }
  async function atualizarControle() {
    if (!state.ordens.length || !(await buscarControle())) return;
    aplicarControle(state.ordens);
    state.ordens.forEach(function (o) {
      var ix = M.MaziIndex.ordensPorId.get(o.id);
      if (ix && ix !== o) {
        ix.pcp = o.pcp;
        ix.almox = o.almox;
      }
    });
    filtrar();
  }
  function popularSelectCentros(registros) {
    var mapa = {};
    registros.forEach(function (o) {
      (o.centrosTrabalho || []).forEach(function (c) {
        mapa[c.cod] = c.desc || c.cod;
      });
    });
    var codigos = Object.keys(mapa).sort();
    var select = $("ordens-selectCentro");
    var valorAtual = select.value;
    var html = '<option value="todos">Centro: Todos</option>';
    codigos.forEach(function (cod) {
      html += '<option value="' + esc(cod) + '">' + esc(cod + " - " + mapa[cod]) + "</option>";
    });
    select.innerHTML = html;
    if (valorAtual === "todos" || codigos.indexOf(valorAtual) !== -1) {
      select.value = valorAtual;
    } else {
      select.value = "todos";
      state.filtroCentro = "todos";
    }
  }
  async function exibirOrdens(registros, ts, doCache) {
    if (doCache && dadosDoBanco) return;
    registros.forEach(function (o) {});
    aplicarControle(registros);
    state.ordens = registros;
    popularSelectCentros(registros);
    state.linhas = ["Empresa: " + window.Mazi.empresaNome(), "Ordens carregadas: " + registros.length, "Escopo: Ordens abertas (exceto OFE)"];
    tsDados = ts;
    $("ordens-uploadScreen").style.display = "none";
    $("ordens-dashboard").style.display = "block";
    renderizarOrdens();
    window.atualizarBadgesSidebar && window.atualizarBadgesSidebar();
    if (!doCache) atualizarControle();
  }
  async function carregarDoCache() {
    var c = await window.Mazi.cacheLer("ordens");
    if (!c || dadosDoBanco || state.ordens.length) return;
    await exibirOrdens(c.registros, c.ts, !0);
    if (dadosDoBanco) return;
    window.Mazi.cacheStatus("ordens-headerDate", c.ts, carregando ? "atualizando" : "ok");
  }
  async function carregarDoBanco() {
    if (carregando) return;
    carregando = !0;
    if (state.ordens.length) window.Mazi.cacheStatus("ordens-headerDate", tsDados, "atualizando");
    else mostrarStatus("Consultando ordens de produção no banco...", !1);
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/ordens-producao/listar?empresa_id=" + EMPRESA_ID);
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Erro ao consultar o banco.");
      var registros = data.ordens || [];
      registros.forEach(function (o) {
        o.percentualConcluido = o.qtde > 0 ? Math.round((o.qtdeEntregue / o.qtde) * 100) : 0;
        o._busca = (o.codItem + " " + o.descricao + " " + o.numOrdem).toLowerCase();
      });
      var agora = Date.now();
      dadosDoBanco = !0;
      if (window.Mazi) {
        try {
          await window.Mazi.dbSubstituirStore("ordens", registros);
          window.Mazi.cacheMarcar("ordens", agora);
        } catch (e) {}
        window.Mazi.construirIndices("ordens", registros);
      }
      await exibirOrdens(registros, agora);
      window.Mazi.cacheStatus("ordens-headerDate", agora, "ok");
    } catch (e) {
      console.error(e);
      var msg = e && e.message ? e.message : String(e);
      if (state.ordens.length) window.Mazi.cacheStatus("ordens-headerDate", tsDados, "erro", msg);
      else mostrarStatus("Erro ao consultar o banco: " + msg, !0);
    } finally {
      carregando = !1;
    }
  }
  function ordenarLista(lista) {
    switch (state.ordenacao) {
      case "recente":
        lista.sort(function (a, b) {
          return (b.dtInicialTs || 0) - (a.dtInicialTs || 0);
        });
        break;
      case "antiga":
        lista.sort(function (a, b) {
          return (a.dtInicialTs || 0) - (b.dtInicialTs || 0);
        });
        break;
      case "maior_qtd":
        lista.sort(function (a, b) {
          return b.qtde - a.qtde;
        });
        break;
      case "menor_qtd":
        lista.sort(function (a, b) {
          return a.qtde - b.qtde;
        });
        break;
      case "maior_pend":
        lista.sort(function (a, b) {
          return b.qtdePendente - a.qtdePendente;
        });
        break;
      case "codigo":
        lista.sort(function (a, b) {
          return a.codItem.localeCompare(b.codItem);
        });
        break;
    }
  }
  function passaFiltrosBase(o, busca) {
    if (o.tipoOrdem === "OFE") return !1;
    o._risco = classificarRisco(o);
    if (busca) {
      if (state.buscaSoCodigo) {
        if (String(o.codItem).toLowerCase().indexOf(busca) === -1) return !1;
      } else if (o._busca.indexOf(busca) === -1) {
        return !1;
      }
    }
    if (state.filtroMrp !== "todos") {
      var tipoMrp = tipoMensagemMrp(o.mensagemMrp);
      if (state.filtroMrp === "com") {
        if (!tipoMrp) return !1;
      } else if (state.filtroMrp === "sem") {
        if (tipoMrp) return !1;
      } else if (tipoMrp !== state.filtroMrp) {
        return !1;
      }
    }
    if (
      state.filtroCentro !== "todos" &&
      !(o.centrosTrabalho || []).some(function (c) {
        return c.cod === state.filtroCentro;
      })
    )
      return !1;
    return !0;
  }
  function pad3(n) {
    return String(n).padStart(3, "0");
  }
  function renderContador(filtradasBase) {
    var total = filtradasBase.length;
    var enviadas = filtradasBase.filter(function (o) {
      return o.pcp;
    }).length;
    var almox = filtradasBase.filter(function (o) {
      return o.almox;
    }).length;
    $("ordens-contadorPcp").textContent = pad3(total) + "/" + pad3(enviadas);
    $("ordens-contadorAlmox").textContent = "Almox. " + pad3(almox);
  }
  function filtrar() {
    if (!state.ordens.length) {
      state.gruposPagina = [];
      state.totalGrupos = 0;
      renderTabelaGrupos([]);
      renderPaginacao(0);
      renderContador([]);
      return;
    }
    var busca = $("ordens-busca").value.trim().toLowerCase();
    var filtradasBase = state.ordens.filter(function (o) {
      return passaFiltrosBase(o, busca);
    });
    var filtradas = filtradasBase;
    ordenarLista(filtradas);
    state.ordensFiltradas = filtradas;
    var grupos = agruparPorCodigo(filtradas);
    if (state.filtroAtrasado) {
      grupos = grupos.filter(function (g) {
        var p = piorRiscoGrupo(g.ordens);
        return p && p.tipo === "atrasada";
      });
    }
    ordenarGrupos(grupos);
    state.totalGrupos = grupos.length;
    var totalPaginasG = Math.max(1, Math.ceil(grupos.length / state.itensPorPagina));
    if (state.paginaAtual < 1) state.paginaAtual = 1;
    if (state.paginaAtual > totalPaginasG) state.paginaAtual = totalPaginasG;
    var inicioG = (state.paginaAtual - 1) * state.itensPorPagina;
    var paginaGrupos = grupos.slice(inicioG, inicioG + state.itensPorPagina);
    state.gruposPagina = paginaGrupos;
    renderTabelaGrupos(paginaGrupos);
    renderPaginacao(grupos.length);
    var ordensVisiveis = [];
    grupos.forEach(function (g) {
      ordensVisiveis = ordensVisiveis.concat(g.ordens);
    });
    renderContador(ordensVisiveis);
  }
  function estoqueDetalhePorCodigo() {
    var mapa = new Map();
    M.MaziIndex.estoquePorChave.forEach(function (item) {
      var sld = Number(item.sld || 0);
      var entry = mapa.get(item.cod);
      if (!entry) {
        entry = { total: 0, melhorAlmox: null, melhorSaldo: -Infinity };
        mapa.set(item.cod, entry);
      }
      entry.total += sld;
      if (sld > entry.melhorSaldo) {
        entry.melhorSaldo = sld;
        entry.melhorAlmox = item.almoxD;
      }
    });
    return mapa;
  }
  function pendenteComprasPorCodigo() {
    var mapa = new Map();
    M.MaziIndex.pedidosCompraPorId.forEach(function (pedido) {
      (pedido.itens || []).forEach(function (it) {
        var pendente = Math.round((Number(it.qtde || 0) - Number(it.qtdAtendida || 0) - Number(it.qtdCancelada || 0)) * 10000) / 10000;
        if (pendente <= 0) return;
        mapa.set(it.codigo, (mapa.get(it.codigo) || 0) + pendente);
      });
    });
    return mapa;
  }
  function mascaraTexto(codigo, mascaraId) {
    if (!mascaraId) return "";
    var produto = M.MaziIndex.produtosPorCodigoMascara.get(codigo + "|" + mascaraId);
    return (produto && produto.mascara) || "";
  }
  function classificarRisco(o) {
    if (!o.qtdePendente || o.qtdePendente <= 0) return null;
    if (!o.dtFinalTs) return null;
    var hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    var alvo = new Date(o.dtFinalTs);
    alvo.setHours(0, 0, 0, 0);
    var diffDias = Math.round((alvo.getTime() - hoje.getTime()) / 86400000);
    if (diffDias < 0) return { tipo: "atrasada", label: "Atrasada", icone: "fa-triangle-exclamation" };
    if (diffDias <= 10) {
      var diasUteis = 0;
      var cursor = new Date(hoje);
      while (cursor.getTime() < alvo.getTime()) {
        cursor.setDate(cursor.getDate() + 1);
        var dow = cursor.getDay();
        if (dow !== 0 && dow !== 6) diasUteis++;
      }
      if (diasUteis <= 3) return { tipo: "atencao", label: "Vence em breve", icone: "fa-clock" };
    }
    return { tipo: "emdia", label: "Em dia", icone: "fa-check" };
  }
  function badgeRiscoHtml(risco) {
    if (!risco) return "";
    return '<span class="badge-risco badge-risco-' + risco.tipo + '"><i class="fa-solid ' + risco.icone + '"></i> ' + risco.label + "</span>";
  }
  function tipoMensagemMrp(msg) {
    if (!msg) return "";
    var tipo = String(msg).split(" ")[0].replace(/\.$/, "").toLowerCase();
    return { cancelar: "cancelar", antecipar: "antecipar", postergar: "postergar" }[tipo] || "outra";
  }
  function badgeMensagemMrpHtml(msg) {
    if (!msg) return "&mdash;";
    var texto = String(msg).replace(/\.$/, "");
    var classe = tipoMensagemMrp(msg);
    return '<span class="badge-mrp badge-mrp-' + classe + '" title="Sugestão do MRP (plano oficial): ' + esc(msg) + '">' + esc(texto) + "</span>";
  }
  function agruparPorCodigo(lista) {
    var mapa = new Map();
    var ordemCodigos = [];
    lista.forEach(function (o) {
      if (!mapa.has(o.codItem)) {
        mapa.set(o.codItem, { codigo: o.codItem, descricao: o.descricao, ordens: [] });
        ordemCodigos.push(o.codItem);
      }
      mapa.get(o.codItem).ordens.push(o);
    });
    return ordemCodigos.map(function (cod) {
      var g = mapa.get(cod);
      g.ordens.sort(function (a, b) {
        return (a.dtInicialTs || 0) - (b.dtInicialTs || 0);
      });
      return g;
    });
  }
  function ordenarGrupos(grupos) {
    var campo = state.sortCol;
    var dir = state.sortAsc ? 1 : -1;
    grupos.sort(function (a, b) {
      var va, vb;
      switch (campo) {
        case "codigo":
          va = a.codigo.toLowerCase();
          vb = b.codigo.toLowerCase();
          break;
        case "descricao":
          va = (a.descricao || "").toLowerCase();
          vb = (b.descricao || "").toLowerCase();
          break;
        case "ops":
          va = a.ordens.length;
          vb = b.ordens.length;
          break;
        case "pendente":
          va = totalPendenteGrupo(a.ordens);
          vb = totalPendenteGrupo(b.ordens);
          break;
        case "critica": {
          var ca = dataCriticaGrupo(a.ordens);
          var cb = dataCriticaGrupo(b.ordens);
          va = ca ? ca.dtFinalTs : Infinity;
          vb = cb ? cb.dtFinalTs : Infinity;
          break;
        }
        case "status": {
          var pa = piorRiscoGrupo(a.ordens);
          var pb = piorRiscoGrupo(b.ordens);
          va = pa ? PRIORIDADE_RISCO[pa.tipo] : Infinity;
          vb = pb ? PRIORIDADE_RISCO[pb.tipo] : Infinity;
          break;
        }
      }
      if (typeof va === "string") return dir * va.localeCompare(vb, "pt-BR");
      return dir * (va - vb);
    });
  }
  function piorRiscoGrupo(ordens) {
    var pior = null;
    ordens.forEach(function (o) {
      if (!o._risco) return;
      if (!pior || PRIORIDADE_RISCO[o._risco.tipo] < PRIORIDADE_RISCO[pior.tipo]) pior = o._risco;
    });
    return pior;
  }
  function totalPendenteGrupo(ordens) {
    return ordens.reduce(function (s, o) {
      return s + Number(o.qtdePendente || 0);
    }, 0);
  }
  function dataCriticaGrupo(ordens) {
    var comData = ordens.filter(function (o) {
      return o.dtFinalTs;
    });
    if (!comData.length) return null;
    return comData.reduce(function (menor, o) {
      return o.dtFinalTs < menor.dtFinalTs ? o : menor;
    });
  }
  function controleCelulaHtml(o, papel) {
    var cfg = CONTROLE_PAPEIS[papel];
    var em = o[papel];
    var d = dataCurtaIso(em);
    return (
      '<span class="drill-controle">' +
      '<button type="button" class="btn-controle' +
      (em ? " ativo" : "") +
      '" data-papel="' +
      papel +
      '" title="' +
      (em ? "Desmarcar (" + cfg.dica + " em " + esc(d.completa) + ") - exige senha" : "Marcar como " + cfg.dica + " - exige senha do " + cfg.rotulo) +
      '"><i class="fa-solid ' +
      (em ? "fa-square-check" : "fa-square") +
      '"></i></button>' +
      (em ? '<span class="drill-controle-data" title="' + esc(d.completa) + '">' + esc(d.curta) + "</span>" : "") +
      "</span>"
    );
  }
  function renderDrillHtml(grupo) {
    var html =
      '<div class="drill-lista">' +
      '<div class="drill-cols drill-cabecalho">' +
      "<span>Ordem</span><span>Máscara</span><span>MRP</span><span>PCP</span><span>Almox.</span><span>Datas</span>" +
      '<span class="drill-col-num">Total</span><span class="drill-col-pend">Pendente</span><span></span>' +
      "</div>";
    grupo.ordens.forEach(function (o) {
      var mascaraTxt = mascaraTexto(o.codItem, o.mascaraId);
      html +=
        '<div class="drill-cols drill-item" data-id="' +
        esc(o.id) +
        '">' +
        '<span class="drill-num">' +
        esc(o.numOrdem) +
        "</span>" +
        '<span class="drill-mascara">' +
        (mascaraTxt ? esc(mascaraTxt) : "&mdash;") +
        "</span>" +
        '<span class="drill-msg">' +
        badgeMensagemMrpHtml(o.mensagemMrp) +
        "</span>" +
        controleCelulaHtml(o, "pcp") +
        controleCelulaHtml(o, "almox") +
        '<span class="drill-periodo">' +
        esc(o.dtInicial) +
        " &rarr; " +
        esc(o.dtFinal) +
        "</span>" +
        '<span class="drill-total">' +
        num(o.qtde) +
        "</span>" +
        '<span class="drill-pend">' +
        num(o.qtdePendente) +
        "</span>" +
        '<span class="drill-badges">' +
        badgeRiscoHtml(o._risco) +
        "</span>" +
        "</div>";
    });
    html += "</div>";
    return html;
  }
  function renderTabelaGrupos(grupos) {
    var tbody = $("ordens-tbodyGrupos");
    var autoExp = M.autoExpandirGrupos("ordens", state.totalGrupos);
    if (!grupos.length) {
      tbody.innerHTML =
        '<tr><td colspan="6" class="sem-resultado"><i class="fa-solid fa-inbox" style="font-size:28px;opacity:.5"></i><p style="margin-top:10px">Nenhuma ordem encontrada com os filtros atuais.</p></td></tr>';
      return;
    }
    var html = "";
    grupos.forEach(function (g) {
      var critica = dataCriticaGrupo(g.ordens);
      var expandida = autoExp || state.grupoExpandido === g.codigo;
      html +=
        '<tr class="linha-grupo' +
        (expandida ? " expandida" : "") +
        '" data-codigo="' +
        esc(g.codigo) +
        '">' +
        '<td><i class="fa-solid fa-chevron-right grupo-toggle"></i></td>' +
        '<td class="grupo-codigo">' +
        esc(g.codigo) +
        "</td>" +
        "<td>" +
        esc(g.descricao) +
        "</td>" +
        '<td class="text-right"><span class="contagem-chip">' +
        g.ordens.length +
        "</span></td>" +
        '<td class="text-right" style="font-family:Consolas,monospace">' +
        num(totalPendenteGrupo(g.ordens)) +
        "</td>" +
        "<td>" +
        (critica ? esc(critica.dtFinal) : "—") +
        "</td>" +
        "</tr>";
      if (expandida) {
        html += '<tr class="linha-drill"><td colspan="6">' + renderDrillHtml(g) + "</td></tr>";
      }
    });
    tbody.innerHTML = html;
    document.querySelectorAll("#ordens-resultadoTabela thead th[data-campo]").forEach(function (th) {
      th.classList.remove("sorted-asc", "sorted-desc");
      if (th.dataset.campo === state.sortCol) th.classList.add(state.sortAsc ? "sorted-asc" : "sorted-desc");
    });
  }
  function renderPaginacao(totalFiltradas) {
    var totalPaginas = Math.max(1, Math.ceil(totalFiltradas / state.itensPorPagina));
    $("ordens-pagInfo").textContent = "Página " + state.paginaAtual + " de " + totalPaginas + " (" + totalFiltradas + " códigos)";
    $("ordens-btnPagAnterior").disabled = state.paginaAtual <= 1;
    $("ordens-btnPagProxima").disabled = state.paginaAtual >= totalPaginas;
  }
  function limparFiltros() {
    if (state.processando) return;
    bloquearUI(!0);
    M.showLoading("Limpando filtros...");
    setTimeout(function () {
      $("ordens-busca").value = "";
      $("ordens-busca").placeholder = "";
      state.buscaSoCodigo = !1;
      $("ordens-toggleSoCodigo").classList.remove("ativo");
      state.ordenacao = "recente";
      state.filtroMrp = "todos";
      state.filtroCentro = "todos";
      state.filtroAtrasado = !1;
      $("ordens-toggleAtrasado").classList.remove("ativo");
      $("ordens-selectMrp").value = "todos";
      $("ordens-selectCentro").value = "todos";
      state.paginaAtual = 1;
      filtrar();
      M.hideLoading();
      bloquearUI(!1);
    }, 50);
  }
  function obterResumoOrdem(id) {
    var cache = M.cacheDemandas;
    if (cache.has(id)) return cache.get(id);
    var ordem = M.MaziIndex.ordensPorId.get(id);
    if (!ordem) return null;
    var totalSegundosApontados = 0;
    var totalApontamentos = 0;
    var totalRefugoApontado = 0;
    var horasPorOperacao = [];
    ordem.roteiro.forEach(function (r) {
      var segundosOperacao = 0;
      var apontamentosOperacao = 0;
      r.apontamentos.forEach(function (a) {
        segundosOperacao += a.tempo || 0;
        totalSegundosApontados += a.tempo || 0;
        totalApontamentos++;
        apontamentosOperacao++;
        totalRefugoApontado += a.qtdeRefugo || 0;
      });
      horasPorOperacao.push({
        seq: r.seq,
        descOperacao: r.descOperacao,
        codCentro: r.codCentro,
        descCentro: r.descCentro,
        tempoPadrao: r.tempo,
        totalApontamentos: apontamentosOperacao,
        horasApontadas: Math.round((segundosOperacao / 3600) * 100) / 100,
        semApontamentoDeTempo: apontamentosOperacao > 0 && segundosOperacao === 0,
      });
    });
    var outrasComMesmoItem = (M.MaziIndex.ordensPorItem.get(ordem.codItem) || []).length - 1;
    var resumo = {
      totalOperacoes: ordem.roteiro.length,
      totalComponentes: ordem.totalComponentes,
      totalApontamentos: totalApontamentos,
      totalRefugoApontado: totalRefugoApontado,
      totalHorasEstimadas: Math.round((totalSegundosApontados / 3600) * 100) / 100,
      horasPorOperacao: horasPorOperacao,
      outrasOrdensMesmoItem: outrasComMesmoItem < 0 ? 0 : outrasComMesmoItem,
    };
    cache.set(id, resumo);
    return resumo;
  }
  async function garantirDetalheOrdem(id) {
    var ordem = M.MaziIndex.ordensPorId.get(id);
    if (!ordem) return null;
    if (ordem.roteiro) return ordem;
    var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/ordens-producao/detalhe?num_ordem=" + encodeURIComponent(ordem.numOrdem) + "&empresa_id=" + EMPRESA_ID);
    var data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Erro ao buscar detalhe da ordem.");
    var detalhe = data.ordem;
    detalhe.pcp = ordem.pcp || null;
    detalhe.almox = ordem.almox || null;
    detalhe._busca = (detalhe.codItem + " " + detalhe.descricao + " " + detalhe.numOrdem).toLowerCase();
    M.MaziIndex.ordensPorId.set(id, detalhe);
    var listaItem = M.MaziIndex.ordensPorItem.get(detalhe.codItem);
    if (listaItem) {
      for (var i = 0; i < listaItem.length; i++) {
        if (String(listaItem[i].id) === String(id)) {
          listaItem[i] = detalhe;
          break;
        }
      }
    }
    for (var j = 0; j < state.ordens.length; j++) {
      if (String(state.ordens[j].id) === String(id)) {
        state.ordens[j] = detalhe;
        break;
      }
    }
    return detalhe;
  }
  function htmlTerceiros(ordem) {
    var h = "";
    (ordem.terceiros || []).forEach(function (t) {
      var op = t.seq != null ? " (op. " + esc(t.seq) + (t.descOperacao ? " — " + esc(t.descOperacao) : "") + ")" : "";
      h += '<div class="linha"><b>Ordem de terceiro:</b> ' + esc(t.numOrdem) + op + " &middot; " + num(t.qtde) + " " + esc(ordem.unidMed) + "</div>";
      if (!t.pedidos || !t.pedidos.length) {
        h += '<div class="linha" style="padding-left:14px"><b>Pedido de compra:</b> ainda não emitido</div>';
        return;
      }
      t.pedidos.forEach(function (p) {
        h +=
          '<div class="linha" style="padding-left:14px"><b>Pedido de compra:</b> ' +
          esc(p.numPedido) +
          " (item " +
          esc(p.numItem) +
          ")" +
          (p.fornecedor ? " — " + esc(p.fornecedor) : "") +
          " &middot; Qtde " +
          num(p.qtde) +
          " &middot; Saldo " +
          num(p.saldo) +
          (p.dtEntrega ? " &middot; Entrega " + esc(p.dtEntrega) : "") +
          "</div>";
      });
    });
    return h;
  }
  async function abrirModalOrdem(id) {
    var ordem;
    M.showLoading("Carregando ordem...");
    try {
      ordem = await garantirDetalheOrdem(id);
    } catch (e) {
      console.error(e);
      M.hideLoading();
      alert("Erro ao carregar detalhe da ordem: " + (e && e.message ? e.message : e));
      return;
    }
    M.hideLoading();
    if (!ordem) return;
    var resumo = obterResumoOrdem(id);
    $("ordens-modalOrdemTitulo").innerHTML = '<i class="fa-solid fa-box-open" style="color:var(--accent)"></i> Ordem ' + esc(ordem.numOrdem) + " — " + esc(ordem.codItem);
    var pctBar = Math.max(0, Math.min(100, ordem.percentualConcluido));
    var mascaraTxt = mascaraTexto(ordem.codItem, ordem.mascaraId);
    var htmlVisao =
      '<div class="linha"><b>Descrição:</b> ' +
      esc(ordem.descricao) +
      "</div>" +
      '<div class="linha"><b>Tipo:</b> ' +
      esc(ordem.tipoOrdem) +
      " &middot; <b>Situação:</b> " +
      esc(ordem.situacao) +
      "</div>" +
      (mascaraTxt ? '<div class="linha"><b>Máscara/Configuração:</b> ' + esc(mascaraTxt) + "</div>" : "") +
      '<div class="linha"><b>Período:</b> ' +
      esc(ordem.dtInicial) +
      " &rarr; " +
      esc(ordem.dtFinal) +
      "</div>" +
      '<div class="linha"><b>Emissão:</b> ' +
      esc(ordem.dtEmissao || "—") +
      " &middot; <b>Criada por:</b> " +
      (ordem.criadoPor ? esc(ordem.criadoPor) + (ordem.criadoEm ? " em " + esc(ordem.criadoEm) : "") : "—") +
      "</div>" +
      htmlTerceiros(ordem) +
      '<div class="progresso-wrap"><div class="progresso-bar"><div class="progresso-fill" style="width:' +
      pctBar +
      '%"></div></div><div style="font-size:12px;margin-top:4px">' +
      pctBar +
      "% concluído</div></div>" +
      '<div class="resumo-grid">' +
      '<div class="box"><div>Quantidade</div><h2>' +
      num(ordem.qtde) +
      " " +
      esc(ordem.unidMed) +
      "</h2></div>" +
      '<div class="box"><div>Entregue</div><h2 style="color:#22c55e">' +
      num(ordem.qtdeEntregue) +
      "</h2></div>" +
      '<div class="box"><div>Pendente</div><h2 style="color:#ef4444">' +
      num(ordem.qtdePendente) +
      "</h2></div>" +
      '<div class="box"><div>Refugo</div><h2 style="color:#eab308">' +
      num(ordem.qtdeRefugo) +
      "</h2></div>" +
      '<div class="box"><div>Horas Apontadas (est.)</div><h2>' +
      num(resumo.totalHorasEstimadas, 2) +
      "h</h2></div>" +
      '<div class="box"><div>Outras Ordens (mesmo item)</div><h2>' +
      resumo.outrasOrdensMesmoItem +
      "</h2></div>" +
      "</div>";
    if (resumo.horasPorOperacao && resumo.horasPorOperacao.length) {
      htmlVisao +=
        '<div style="margin-top:6px;margin-bottom:8px;font-weight:700;color:var(--heading);font-size:13px;">' +
        '<i class="fa-solid fa-stopwatch" style="color:var(--accent)"></i> Horas Apontadas por Operação (ERP)' +
        "</div>" +
        '<div class="tabela-grupos-wrap" style="margin-bottom:8px"><table class="apont-tabela" style="border:none;border-radius:0;margin:0">' +
        "<thead><tr><th>Seq</th><th>Operação</th><th>Centro</th><th>Tempo Padrão</th><th>Apont.</th><th>Horas Apontadas</th></tr></thead><tbody>";
      resumo.horasPorOperacao.forEach(function (op) {
        var avisoTempo = op.semApontamentoDeTempo
          ? ' <span style="color:var(--yellow);font-size:11px;" title="Há apontamento(s) de quantidade, mas sem tempo (TEMPO1) lançado"><i class="fa-solid fa-triangle-exclamation"></i> sem tempo lançado</span>'
          : "";
        htmlVisao +=
          "<tr><td>" +
          esc(op.seq) +
          "</td><td>" +
          esc(op.descOperacao) +
          "</td><td>" +
          esc(op.descCentro) +
          " (" +
          esc(op.codCentro) +
          ")</td><td>" +
          num(op.tempoPadrao) +
          "</td><td>" +
          op.totalApontamentos +
          "</td><td>" +
          num(op.horasApontadas, 2) +
          "h" +
          avisoTempo +
          "</td></tr>";
      });
      htmlVisao +=
        "</tbody></table></div>" +
        '<div style="font-size:11px;color:var(--text2);margin-bottom:10px;">' +
        "Horas apontadas = soma do campo TEMPO dos apontamentos, não o tempo padrão (TEMPO) do roteiro." +
        "</div>";
    }
    $("ordens-painelVisao").innerHTML = htmlVisao;
    var htmlRoteiro = "";
    if (!ordem.roteiro.length) {
      htmlRoteiro = '<div class="vazio-aviso">Nenhuma operação de roteiro registrada.</div>';
    } else {
      ordem.roteiro.forEach(function (r) {
        htmlRoteiro +=
          '<div class="op-item">' +
          "<h4>Seq " +
          esc(r.seq) +
          " — " +
          esc(r.descOperacao) +
          " (" +
          esc(r.codOperacao) +
          ")</h4>" +
          '<div class="op-meta">Centro: ' +
          esc(r.descCentro) +
          " (" +
          esc(r.codCentro) +
          ") &middot; Tempo padrão: " +
          num(r.tempo) +
          " &middot; Origem: " +
          esc(r.origem) +
          "</div>" +
          (r.observacao ? '<div class="op-obs">' + esc(r.observacao) + "</div>" : "") +
          "</div>";
      });
    }
    $("ordens-painelRoteiro").innerHTML = htmlRoteiro;
    var todosComponentes = [];
    ordem.roteiro.forEach(function (r) {
      r.componentes.forEach(function (c) {
        todosComponentes.push(c);
      });
    });
    var htmlComp = "";
    if (!todosComponentes.length) {
      htmlComp = '<div class="vazio-aviso">Nenhum componente/demanda registrado.</div>';
    } else {
      var estoqueDetalhe = estoqueDetalhePorCodigo();
      var pendenteCompras = pendenteComprasPorCodigo();
      htmlComp =
        '<div class="tabela-grupos-wrap"><table class="comp-tabela" style="border:none;border-radius:0"><thead><tr><th>Código</th><th>Descrição</th><th>Un.</th><th class="text-right">Qtd. Pendente</th>' +
        '<th class="text-right">Disponível</th><th class="text-right">Em compra</th><th class="text-right">Falta</th><th>Almoxarifado de origem</th></tr></thead><tbody>';
      todosComponentes.forEach(function (c) {
        var detalhe = estoqueDetalhe.get(c.codItem);
        var disponivel = detalhe ? detalhe.total : 0;
        var emCompra = pendenteCompras.get(c.codItem) || 0;
        var falta = c.qtdePendenteNecessidade === undefined ? undefined : Math.max(0, Math.round((c.qtdePendenteNecessidade - disponivel - emCompra) * 10000) / 10000);
        var almoxarifado = detalhe && detalhe.melhorAlmox ? detalhe.melhorAlmox : "—";
        htmlComp +=
          "<tr><td>" +
          esc(c.codItem) +
          "</td><td>" +
          esc(c.descItem) +
          "</td><td>" +
          esc(c.unidMed) +
          '</td><td class="text-right">' +
          (c.qtdePendenteNecessidade === undefined ? '<span title="Necessidade calculada não disponível para este componente">—</span>' : num(c.qtdePendenteNecessidade)) +
          '</td><td class="text-right">' +
          num(disponivel) +
          '</td><td class="text-right">' +
          num(emCompra) +
          '</td><td class="text-right"' +
          (falta > 0 ? ' style="color:var(--red);font-weight:700"' : "") +
          ">" +
          (falta === undefined ? "—" : num(falta)) +
          "</td><td>" +
          esc(almoxarifado) +
          "</td></tr>";
      });
      htmlComp += "</tbody></table></div>";
    }
    $("ordens-painelComponentes").innerHTML = htmlComp;
    var todosApontamentos = [];
    ordem.roteiro.forEach(function (r) {
      r.apontamentos.forEach(function (a) {
        todosApontamentos.push({ ...a, seq: r.seq, codOperacao: r.codOperacao, descOperacao: r.descOperacao });
      });
    });
    var htmlApont = "";
    if (!todosApontamentos.length) {
      htmlApont = '<div class="vazio-aviso">Nenhum apontamento registrado.</div>';
    } else {
      htmlApont =
        '<div class="tabela-grupos-wrap"><table class="apont-tabela" style="border:none;border-radius:0">' +
        "<thead><tr>" +
        "<th>Data</th>" +
        "<th>Operação</th>" +
        "<th>Qtde</th>" +
        "<th>Operador</th>" +
        "<th>Refugo</th>" +
        "<th>Motivo</th>" +
        "</tr></thead><tbody>";
      todosApontamentos.forEach(function (a) {
        var motivos = (a.motivosRefugo || [])
          .map(function (m) {
            return m.motivo;
          })
          .join(", ");
        htmlApont +=
          "<tr>" +
          "<td>" +
          esc(a.data) +
          "</td>" +
          "<td>" +
          esc(a.seq + " - " + a.descOperacao) +
          "</td>" +
          "<td>" +
          num(a.quantidade) +
          "</td>" +
          "<td>" +
          esc(a.operador) +
          "</td>" +
          "<td>" +
          num(a.qtdeRefugo || 0) +
          "</td>" +
          "<td>" +
          esc(motivos) +
          "</td>" +
          "</tr>";
      });
      htmlApont += "</tbody></table></div>";
    }
    $("ordens-painelApontamentos").innerHTML = htmlApont;
    document.querySelectorAll("#ordens-modalOrdemTabs .modal-tab").forEach(function (t) {
      t.classList.remove("ativo");
    });
    document.querySelector('#ordens-modalOrdemTabs .modal-tab[data-painel="ordens-painelVisao"]').classList.add("ativo");
    document.querySelectorAll("#ordens-modalOrdem .modal-painel").forEach(function (p) {
      p.classList.remove("ativo");
    });
    $("ordens-painelVisao").classList.add("ativo");
    $("ordens-modalOrdem").classList.add("aberto");
  }
  function substituirNoIndice(atualizada) {
    var idx = M.MaziIndex;
    idx.ordensPorId.set(atualizada.id, atualizada);
    for (var i = 0; i < state.ordens.length; i++) {
      if (String(state.ordens[i].numOrdem) === String(atualizada.numOrdem)) {
        state.ordens[i] = atualizada;
        break;
      }
    }
    var listaItem = idx.ordensPorItem.get(atualizada.codItem);
    if (listaItem) {
      for (var k = 0; k < listaItem.length; k++) {
        if (String(listaItem[k].numOrdem) === String(atualizada.numOrdem)) {
          listaItem[k] = atualizada;
          break;
        }
      }
    }
  }
  async function marcarControle(id, papel) {
    var ordem = M.MaziIndex.ordensPorId.get(id);
    var cfg = CONTROLE_PAPEIS[papel];
    if (!ordem || !cfg) return;
    var marcar = !ordem[papel];
    try {
      var reg = await M.comSenha(
        cfg.rotulo,
        (marcar ? "Marcar" : "Desmarcar") + " a ordem " + ordem.numOrdem + " (" + cfg.dica + "). Digite a senha do " + cfg.rotulo + ".",
        async function (senha) {
          var res = await M.fetchComTimeout(API_BASE + "/api/controle-ordens/" + encodeURIComponent(ordem.numOrdem) + "?empresa_id=" + EMPRESA_ID + "&papel=" + papel, {
            method: "PUT",
            headers: { "Content-Type": "application/json", "X-Senha-Controle": senha },
            body: JSON.stringify({ marcado: marcar }),
          });
          var data = await res.json().catch(function () {
            return {};
          });
          if (res.status === 401) {
            var e401 = new Error("Senha incorreta.");
            e401.senhaInvalida = !0;
            throw e401;
          }
          if (!res.ok) throw new Error(data.detail || "Erro ao gravar a marca.");
          return data;
        },
        { chave: cfg.chave, ttlMs: 3600000 },
      );
    } catch (e) {
      alert("Não foi possível gravar: " + (e && e.message ? e.message : e));
      return;
    }
    if (!reg) return;
    if (reg.registro) controleMapa[ordem.numOrdem] = reg.registro;
    else delete controleMapa[ordem.numOrdem];
    var c = reg.registro || {};
    var atualizada = Object.assign({}, ordem, { pcp: (c.pcp && c.pcp.em) || null, almox: (c.almox && c.almox.em) || null });
    substituirNoIndice(atualizada);
    filtrar();
  }
  function montar() {
    M = window.Mazi;
    $("ordens-btnReset").addEventListener("click", carregarDoBanco);
    $("ordens-btnTentarNovamente").addEventListener("click", carregarDoBanco);
    $("ordens-tbodyGrupos").addEventListener("click", function (e) {
      var btnControle = e.target.closest(".btn-controle");
      if (btnControle) {
        e.preventDefault();
        e.stopPropagation();
        var drillItemC = e.target.closest(".drill-item");
        if (drillItemC) marcarControle(drillItemC.dataset.id, btnControle.dataset.papel);
        return;
      }
      var drillItem = e.target.closest(".drill-item");
      if (drillItem) {
        abrirModalOrdem(drillItem.dataset.id);
        return;
      }
      var linha = e.target.closest("tr.linha-grupo");
      if (!linha) return;
      var cod = linha.dataset.codigo;
      if (M.autoExpandirGrupos("ordens", state.totalGrupos)) {
        // grupos abertos pela busca: o clique recolhe todos (e passa a valer o controle manual)
        M.suprimirAutoExpandir("ordens");
        state.grupoExpandido = null;
      } else {
        state.grupoExpandido = state.grupoExpandido === cod ? null : cod;
      }
      renderTabelaGrupos(state.gruposPagina);
    });
    document.querySelectorAll("#ordens-resultadoTabela thead th[data-campo]").forEach(function (th) {
      th.addEventListener("click", function () {
        var campo = th.dataset.campo;
        if (state.sortCol === campo) {
          state.sortAsc = !state.sortAsc;
        } else {
          state.sortCol = campo;
          state.sortAsc = !0;
        }
        state.paginaAtual = 1;
        filtrar();
      });
    });
    $("ordens-btnPagAnterior").addEventListener("click", function () {
      state.paginaAtual--;
      filtrar();
      $("ordens-resultadoTabela").scrollIntoView({ behavior: "smooth", block: "start" });
    });
    $("ordens-btnPagProxima").addEventListener("click", function () {
      state.paginaAtual++;
      filtrar();
      $("ordens-resultadoTabela").scrollIntoView({ behavior: "smooth", block: "start" });
    });
    $("ordens-selectItensPorPagina").addEventListener("change", function (e) {
      state.itensPorPagina = Number(e.target.value);
      state.paginaAtual = 1;
      filtrar();
    });
    var filtrarComDebounce = debounce(function () {
      state.paginaAtual = 1;
      filtrar();
    }, 300);
    $("ordens-busca").addEventListener("input", filtrarComDebounce);
    $("ordens-toggleSoCodigo").addEventListener("click", function () {
      state.buscaSoCodigo = !state.buscaSoCodigo;
      this.classList.toggle("ativo", state.buscaSoCodigo);
      $("ordens-busca").placeholder = state.buscaSoCodigo ? "Buscar só no código..." : "";
      state.paginaAtual = 1;
      filtrar();
    });
    $("ordens-toggleAtrasado").addEventListener("click", function () {
      state.filtroAtrasado = !state.filtroAtrasado;
      this.classList.toggle("ativo", state.filtroAtrasado);
      state.paginaAtual = 1;
      filtrar();
    });
    $("ordens-btnLimpar").addEventListener("click", limparFiltros);
    $("ordens-selectMrp").addEventListener("change", function () {
      state.filtroMrp = this.value;
      state.paginaAtual = 1;
      filtrar();
    });
    $("ordens-selectCentro").addEventListener("change", function () {
      state.filtroCentro = this.value;
      state.paginaAtual = 1;
      filtrar();
    });
    $("ordens-btnInfo").addEventListener("click", function () {
      $("ordens-modalInfoTitulo").innerHTML = '<i class="fa-solid fa-circle-info" style="color:var(--accent)"></i> Informações do Relatório';
      var linhas = state.linhas || [];
      if (!linhas.length) {
        $("ordens-modalBody").innerHTML = "<p>Nenhuma informação disponível.</p>";
      } else {
        var html = "";
        linhas.forEach(function (texto) {
          html += "<p>" + esc(texto) + "</p>";
        });
        $("ordens-modalBody").innerHTML = html;
      }
      $("ordens-modalInfo").classList.add("aberto");
    });
    $("ordens-fecharModal").addEventListener("click", function () {
      $("ordens-modalInfo").classList.remove("aberto");
    });
    $("ordens-modalInfo").addEventListener("click", function (e) {
      if (e.target === e.currentTarget) e.currentTarget.classList.remove("aberto");
    });
    document.querySelectorAll("#ordens-modalOrdemTabs .modal-tab").forEach(function (tab) {
      tab.addEventListener("click", function () {
        document.querySelectorAll("#ordens-modalOrdemTabs .modal-tab").forEach(function (t) {
          t.classList.remove("ativo");
        });
        tab.classList.add("ativo");
        document.querySelectorAll("#ordens-modalOrdem .modal-painel").forEach(function (p) {
          p.classList.remove("ativo");
        });
        $(tab.dataset.painel).classList.add("ativo");
      });
    });
    $("ordens-fecharModalOrdem").addEventListener("click", function () {
      $("ordens-modalOrdem").classList.remove("aberto");
    });
    $("ordens-modalOrdem").addEventListener("click", function (e) {
      if (e.target === e.currentTarget) e.currentTarget.classList.remove("aberto");
    });
    carregarDoBanco();
    carregarDoCache();
  }
  function ativar() {
    atualizarControle();
  }
  function desativar() {}
  return { montar: montar, ativar: ativar, desativar: desativar, recarregar: carregarDoBanco };
})();

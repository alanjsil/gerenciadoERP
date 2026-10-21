window.RelatorioMaquinas = (function () {
  "use strict";
  // Calendário de Máquinas (Relatórios > PPCP). "Gerar" grava no servidor as ordens abertas
  // das máquinas configuradas; ao abrir, o servidor devolve o status atual de cada ordem gravada
  // e a produção por dia (apontamentos da última operação). Ver /api/calendario-maquinas/*.
  // Também monta a aba Configurações > Calendário de Máquinas (lista de máquinas, com senha).
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var COLUNAS = [
    { k: "numOrdem", nome: "Ordem", num: !0 },
    { k: "codItem", nome: "Código" },
    { k: "descricao", nome: "Descrição" },
    { k: "qtdePendenteGravacao", nome: "Qtd pendente", num: !0 },
    { k: "fabricado", nome: "Fabricado", num: !0 },
    { k: "dtEmissao", nome: "Data de emissão" },
    { k: "gravadoEm", nome: "Data da gravação" },
    { k: "status", nome: "Status" },
  ];
  var JANELA_RITMO = 20; // dias úteis usados no ritmo de produção
  var M = null;
  var montado = !1;
  var ano = 0;
  var mes = 0; // 0-11
  var dados = null; // resposta de /dados
  var ordemPorId = {};
  var porDia = {}; // "YYYY-MM-DD" -> [{ordem, qtde, antes}]
  var feriados = {}; // "YYYY-MM-DD" -> nome (config compartilhada da Carga Máquina)
  var ordenacao = { k: "codItem", asc: !0 };
  var cargaToken = 0;
  var graficos = {};
  var senhaSessao = null; // senha aceita nesta aba; pedida de novo se o servidor recusar

  function $(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    return window.Mazi.esc(s === null || s === undefined ? "" : s);
  }
  function css(nome) {
    return getComputedStyle(document.documentElement).getPropertyValue(nome).trim();
  }
  function fmt(v) {
    return v == null ? "" : Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
  }
  function dataBR(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || "");
    return m ? m[3] + "/" + m[2] + "/" + m[1] : s || "";
  }
  function dataHoraBR(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2})/.exec(s || "");
    return m ? m[3] + "/" + m[2] + "/" + m[1] + " " + m[4] : dataBR(s);
  }
  function feedback(t, erro) {
    var el = $("maq-feedback");
    el.textContent = t || "";
    el.style.color = erro ? "var(--red)" : "";
  }
  function iso(d) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function hojeISO() {
    return iso(new Date());
  }
  function ehDiaUtil(d) {
    var dow = d.getDay();
    return dow !== 0 && dow !== 6 && !feriados[iso(d)];
  }
  function diasEntre(a, b) {
    return Math.round((new Date(b + "T00:00:00") - new Date(a + "T00:00:00")) / 86400000);
  }

  // ---------------------------------------------------------------- senha
  // Mesma senha do faturamento/cálculo da Carga Máquina (header X-Senha-Faturamento).
  var senhaPendente = null;
  function pedirSenha(titulo, texto, erro) {
    return new Promise(function (resolve) {
      senhaPendente = resolve;
      $("maq-senhaTitulo").textContent = titulo;
      $("maq-senhaTexto").textContent = texto;
      $("maq-senhaErro").textContent = erro || "";
      $("maq-senha").value = "";
      $("maq-modalSenha").classList.add("show");
      setTimeout(function () {
        $("maq-senha").focus();
      }, 50);
    });
  }
  function fecharSenha(valor) {
    $("maq-senha").value = "";
    $("maq-modalSenha").classList.remove("show");
    var r = senhaPendente;
    senhaPendente = null;
    if (r) r(valor);
  }
  var senhaLigada = !1;
  function ligarModalSenha() {
    if (senhaLigada) return;
    senhaLigada = !0;
    $("maq-fecharModalSenha").addEventListener("click", function () {
      fecharSenha(null);
    });
    $("maq-modalSenha").addEventListener("click", function (e) {
      if (e.target === this) fecharSenha(null);
    });
    $("maq-formSenha").addEventListener("submit", function (e) {
      e.preventDefault();
      var s = $("maq-senha").value;
      if (s) fecharSenha(s);
    });
  }
  // Roda acao(senha); se o servidor responder 401, pede a senha de novo com a mensagem de erro.
  // Devolve o resultado da ação, ou null se o usuário cancelar.
  async function comSenha(titulo, texto, acao) {
    ligarModalSenha();
    var erro = "";
    var senha = senhaSessao;
    for (;;) {
      if (!senha) {
        senha = await pedirSenha(titulo, texto, erro);
        if (!senha) return null;
      }
      try {
        var r = await acao(senha);
        senhaSessao = senha;
        return r;
      } catch (e) {
        if (!e.senhaInvalida) throw e;
        senhaSessao = null;
        senha = null;
        erro = "Senha incorreta.";
      }
    }
  }
  async function chamarApi(metodo, caminho, senha, corpo) {
    var opcoes = { method: metodo, headers: { "X-Senha-Faturamento": senha || "" } };
    if (corpo !== undefined) {
      opcoes.headers["Content-Type"] = "application/json";
      opcoes.body = JSON.stringify(corpo);
    }
    var res = await window.Mazi.fetchComTimeout(API_BASE + caminho, opcoes);
    var j = await res.json();
    if (res.status === 401) {
      var e401 = new Error("Senha incorreta.");
      e401.senhaInvalida = !0;
      throw e401;
    }
    if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
    return j;
  }

  // ------------------------------------------------------------ indexação
  // Apontamento anterior à gravação da ordem aparece no calendário (esmaecido), mas não conta
  // como "Fabricado": o acompanhamento começa no dia em que a ordem foi gravada.
  function indexar() {
    ordemPorId = {};
    porDia = {};
    var ordens = (dados && dados.ordens) || [];
    ordens.forEach(function (o) {
      o.fabricado = 0;
      o.status = o.final === 1 ? "Concluída" : o.final === 0 ? "Em aberto" : "Não encontrada";
      ordemPorId[o.id] = o;
    });
    ((dados && dados.producao) || []).forEach(function (p) {
      var o = ordemPorId[p.ordemId];
      if (!o || !p.data) return;
      var antes = p.data < String(o.gravadoEm || "").slice(0, 10);
      if (!antes) o.fabricado += p.qtde || 0;
      (porDia[p.data] = porDia[p.data] || []).push({ ordem: o, qtde: p.qtde || 0, antes: antes });
    });
    $("maq-info").textContent = dados ? ordens.length + " ordens · última gravação " + dataHoraBR(dados.atualizadoEm) : "Nenhuma ordem gravada ainda. Clique em Gerar.";
  }
  // Fabricado (só pós-gravação) num dia.
  function fabricadoNoDia(k) {
    return (porDia[k] || []).reduce(function (s, p) {
      return s + (p.antes ? 0 : p.qtde);
    }, 0);
  }

  // --------------------------------------------------------------- resumo
  function desenharResumo() {
    var ordens = (dados && dados.ordens) || [];
    var pend = 0;
    var fab = 0;
    ordens.forEach(function (o) {
      pend += o.qtdePendenteGravacao || 0;
      fab += o.fabricado;
    });
    var cards = [
      { nome: "Ordens gravadas", valor: ordens.length },
      { nome: "Pendente na gravação", valor: fmt(pend) + " un" },
      { nome: "Fabricado", valor: fmt(fab) + " un", cls: "ok" },
      { nome: "Atendimento", valor: pend > 0 ? Math.round((100 * fab) / pend) + "%" : "–" },
    ];
    $("maq-resumo").innerHTML = cards
      .map(function (c) {
        return '<div class="maq-stat"><div class="maq-stat-nome">' + c.nome + '</div><div class="maq-stat-valor' + (c.cls ? " " + c.cls : "") + '">' + c.valor + "</div></div>";
      })
      .join("");
  }

  // ----------------------------------------------------------- calendário
  // Semanas seg-sex do mês: cada semana é um array de 5 posições (data ISO ou null).
  function semanasDoMes() {
    var semanas = [];
    var atual = null;
    var dias = new Date(ano, mes + 1, 0).getDate();
    for (var d = 1; d <= dias; d++) {
      var dt = new Date(ano, mes, d);
      var dow = dt.getDay();
      if (dow === 0 || dow === 6) continue;
      if (!atual || dow === 1) {
        atual = [null, null, null, null, null];
        semanas.push(atual);
      }
      atual[dow - 1] = iso(dt);
    }
    return semanas;
  }
  function desenharCalendario() {
    $("maq-mes").value = ano + "-" + String(mes + 1).padStart(2, "0");
    var hoje = hojeISO();
    var h = "";
    semanasDoMes().forEach(function (semana) {
      h += '<div class="maq-semana">';
      semana.forEach(function (k) {
        if (!k) {
          h += '<div class="maq-dia fora"></div>';
          return;
        }
        // Agrupa por código no dia (várias ordens do mesmo item viram um chip só).
        var porCod = {};
        var chaves = [];
        (porDia[k] || []).forEach(function (p) {
          var chave = p.ordem.codItem + (p.antes ? "|a" : "");
          if (!porCod[chave]) {
            porCod[chave] = { cod: p.ordem.codItem, qtde: 0, antes: p.antes, ordens: [] };
            chaves.push(chave);
          }
          porCod[chave].qtde += p.qtde;
          porCod[chave].ordens.push(p.ordem.numOrdem);
        });
        var chips = chaves
          .map(function (chave) {
            var c = porCod[chave];
            var titulo = c.cod + " · ordem " + c.ordens.join(", ") + (c.antes ? " · antes da gravação (não conta)" : "");
            return (
              '<div class="maq-chip' +
              (c.antes ? " antes" : "") +
              '" title="' +
              esc(titulo) +
              '"><span class="maq-chip-cod">' +
              esc(c.cod) +
              '</span><span class="maq-chip-qtd">' +
              fmt(c.qtde) +
              "</span></div>"
            );
          })
          .join("");
        var total = fabricadoNoDia(k);
        var feriado = feriados[k];
        h +=
          '<div class="maq-dia' +
          (chips ? "" : " vazio") +
          (k === hoje ? " hoje" : "") +
          (feriado ? " feriado" : "") +
          '">' +
          '<div class="maq-dia-topo"><span class="maq-dia-num">' +
          Number(k.slice(8, 10)) +
          "</span>" +
          (feriado ? '<span class="maq-feriado" title="' + esc(feriado) + '">feriado</span>' : "") +
          "</div>" +
          (chips ? '<div class="maq-chips">' + chips + "</div>" : "") +
          (total ? '<div class="maq-dia-total">' + fmt(total) + " un</div>" : "") +
          "</div>";
      });
      h += "</div>";
    });
    $("maq-calendario").innerHTML = h;
  }

  // --------------------------------------------------------------- tabela
  function desenharTabela() {
    var ordens = ((dados && dados.ordens) || []).slice();
    var k = ordenacao.k;
    var dir = ordenacao.asc ? 1 : -1;
    ordens.sort(function (a, b) {
      var va = a[k] == null ? "" : a[k];
      var vb = b[k] == null ? "" : b[k];
      return va < vb ? -dir : va > vb ? dir : 0;
    });
    $("maq-thead").innerHTML =
      "<tr>" +
      COLUNAS.map(function (c) {
        var seta = c.k === k ? (ordenacao.asc ? " ▲" : " ▼") : "";
        return '<th data-k="' + c.k + '"' + (c.num ? ' class="num"' : "") + ">" + c.nome + seta + "</th>";
      }).join("") +
      "</tr>";
    $("maq-tbody").innerHTML = ordens.length
      ? ordens
          .map(function (o) {
            var badge = o.final === 1 ? "ok" : o.final === 0 ? "aberta" : "erro";
            return (
              "<tr>" +
              '<td class="num">' +
              esc(o.numOrdem) +
              ' <span class="maq-tipo">' +
              esc(o.tipoOrdem) +
              "</span></td>" +
              '<td class="maq-mono">' +
              esc(o.codItem) +
              "</td>" +
              "<td>" +
              esc(o.descricao) +
              "</td>" +
              '<td class="num">' +
              fmt(o.qtdePendenteGravacao) +
              "</td>" +
              '<td class="num">' +
              fmt(o.fabricado) +
              "</td>" +
              "<td>" +
              dataBR(o.dtEmissao) +
              "</td>" +
              "<td>" +
              dataHoraBR(o.gravadoEm) +
              "</td>" +
              '<td><span class="maq-badge ' +
              badge +
              '">' +
              o.status +
              "</span></td>" +
              "</tr>"
            );
          })
          .join("")
      : '<tr><td colspan="' + COLUNAS.length + '" class="maq-tabela-vazia">Nenhuma ordem gravada.</td></tr>';
  }

  // ----------------------------------------------------------- indicadores
  // Ritmo = fabricado (pós-gravação) nos últimos JANELA_RITMO dias úteis até hoje, por dia útil.
  function ritmoRecente() {
    var d = new Date();
    var dias = 0;
    var soma = 0;
    var guarda = 0;
    while (dias < JANELA_RITMO && guarda++ < 120) {
      if (ehDiaUtil(d)) {
        soma += fabricadoNoDia(iso(d));
        dias++;
      }
      d.setDate(d.getDate() - 1);
    }
    return dias ? soma / dias : 0;
  }
  function calcularKpis() {
    var ordens = (dados && dados.ordens) || [];
    var hoje = hojeISO();
    var abertas = ordens.filter(function (o) {
      return o.final === 0;
    });
    var concluidas = ordens.filter(function (o) {
      return o.final === 1;
    }).length;
    var atrasadas = abertas.filter(function (o) {
      return o.dtFinal && o.dtFinal < hoje;
    }).length;
    var idade = abertas.length
      ? abertas.reduce(function (s, o) {
          return s + (o.dtEmissao ? diasEntre(o.dtEmissao, hoje) : 0);
        }, 0) / abertas.length
      : 0;
    var saldo = abertas.reduce(function (s, o) {
      return s + Math.max(0, (o.qtdePendenteGravacao || 0) - o.fabricado);
    }, 0);
    var ritmo = ritmoRecente();
    return {
      abertas: abertas.length,
      concluidas: concluidas,
      atrasadas: atrasadas,
      idade: idade,
      saldo: saldo,
      ritmo: ritmo,
      diasParaZerar: ritmo > 0 ? Math.ceil(saldo / ritmo) : null,
    };
  }
  function desenharKpis() {
    var k = calcularKpis();
    var cards = [
      { ic: "fa-folder-open", nome: "Ordens em aberto", valor: k.abertas, sub: k.concluidas + " concluída(s) desde a gravação" },
      { ic: "fa-triangle-exclamation", nome: "Atrasadas", valor: k.atrasadas, sub: "prazo do ERP (data final) vencido", cls: k.atrasadas ? "alerta" : "" },
      { ic: "fa-calendar-day", nome: "Idade média", valor: fmt(Math.round(k.idade)) + " d", sub: "das abertas, desde a emissão" },
      { ic: "fa-gauge", nome: "Ritmo", valor: fmt(Math.round(k.ritmo * 10) / 10) + " un/dia", sub: "média dos últimos " + JANELA_RITMO + " dias úteis" },
      {
        ic: "fa-flag-checkered",
        nome: "Previsão p/ zerar",
        valor: k.diasParaZerar == null ? "–" : k.diasParaZerar + " d úteis",
        sub: k.diasParaZerar == null ? "sem produção recente para estimar" : fmt(k.saldo) + " un restantes no ritmo atual",
      },
    ];
    $("maq-kpis").innerHTML = cards
      .map(function (c) {
        return (
          '<div class="maq-kpi' +
          (c.cls ? " " + c.cls : "") +
          '"><div class="maq-kpi-topo"><i class="fa-solid ' +
          c.ic +
          '"></i>' +
          c.nome +
          "</div>" +
          '<div class="maq-kpi-valor">' +
          c.valor +
          '</div><div class="maq-kpi-sub">' +
          c.sub +
          "</div></div>"
        );
      })
      .join("");
  }
  function desenharParadas() {
    var hoje = hojeISO();
    var lista = ((dados && dados.ordens) || [])
      .filter(function (o) {
        return o.final === 0 && o.fabricado === 0;
      })
      .sort(function (a, b) {
        return (a.dtFinal || "") < (b.dtFinal || "") ? -1 : 1;
      });
    if (!lista.length) {
      $("maq-paradas").innerHTML = '<div class="maq-vazio"><i class="fa-solid fa-circle-check"></i> Toda ordem aberta já teve produção desde a gravação.</div>';
      return;
    }
    $("maq-paradas").innerHTML =
      '<div class="maq-tabela-wrap"><table class="maq-tabela"><thead><tr><th class="num">Ordem</th><th>Código</th><th class="num">Pendente</th><th class="num">Dias sem produção</th><th>Prazo do ERP</th></tr></thead><tbody>' +
      lista
        .map(function (o) {
          var vencido = o.dtFinal && o.dtFinal < hoje;
          return (
            '<tr><td class="num">' +
            esc(o.numOrdem) +
            '</td><td class="maq-mono">' +
            esc(o.codItem) +
            '</td><td class="num">' +
            fmt(o.qtdePendenteGravacao) +
            "</td>" +
            '<td class="num">' +
            diasEntre(String(o.gravadoEm).slice(0, 10), hoje) +
            "</td>" +
            '<td class="' +
            (vencido ? "maq-vencido" : "") +
            '">' +
            dataBR(o.dtFinal) +
            (vencido ? " · vencido" : "") +
            "</td></tr>"
          );
        })
        .join("") +
      "</tbody></table></div>";
  }
  function grafico(id, cfg) {
    // Espera as fontes: o Chart.js mede os rótulos ao desenhar e cortaria o texto se a
    // IBM Plex Mono chegasse depois.
    Promise.all([window.Mazi.carregarScript(window.Mazi.LIBS.chart), document.fonts ? document.fonts.load("11px 'IBM Plex Mono'").catch(function () {}) : null]).then(
      function () {
        if (graficos[id]) graficos[id].destroy();
        graficos[id] = new window.Chart($(id), cfg);
      },
      function () {
        feedback("Falha ao carregar a biblioteca de gráficos.", !0);
      },
    );
  }
  function opcoesBase() {
    var texto = css("--text2");
    var grade = css("--border");
    return {
      responsive: !0,
      maintainAspectRatio: !1,
      animation: { duration: 300 },
      plugins: { legend: { labels: { color: texto, boxWidth: 12 } } },
      scales: {
        x: { ticks: { color: texto }, grid: { color: grade } },
        y: { ticks: { color: texto }, grid: { color: grade }, beginAtZero: !0 },
      },
    };
  }
  // Produção diária do mês exibido (barras) + acumulado (linha), só dias úteis.
  function desenharGraficoMes() {
    var nomeMes = new Date(ano, mes, 1).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
    $("maq-graficoMesNome").textContent = "· " + nomeMes.charAt(0).toUpperCase() + nomeMes.slice(1);
    var rotulos = [];
    var diarios = [];
    var acumulado = [];
    var soma = 0;
    var hoje = hojeISO();
    var dias = new Date(ano, mes + 1, 0).getDate();
    for (var d = 1; d <= dias; d++) {
      var dt = new Date(ano, mes, d);
      if (!ehDiaUtil(dt)) continue;
      var k = iso(dt);
      var q = fabricadoNoDia(k);
      soma += q;
      rotulos.push(String(d).padStart(2, "0"));
      diarios.push(q);
      acumulado.push(k <= hoje ? soma : null);
    }
    var o = opcoesBase();
    o.scales.y.title = { display: !0, text: "no dia", color: css("--text2") };
    o.scales.y1 = { position: "right", beginAtZero: !0, title: { display: !0, text: "acumulado", color: css("--green") }, ticks: { color: css("--green") }, grid: { display: !1 } };
    grafico("maq-chartMes", {
      data: {
        labels: rotulos,
        datasets: [
          { type: "bar", label: "Fabricado no dia", data: diarios, backgroundColor: css("--accent"), borderRadius: 3, yAxisID: "y", order: 2 },
          { type: "line", label: "Acumulado no mês", data: acumulado, borderColor: css("--green"), backgroundColor: css("--green"), pointRadius: 2, tension: 0.2, yAxisID: "y1", order: 1 },
        ],
      },
      options: o,
    });
  }
  // Por máquina: fabricado x falta (pendente na gravação − fabricado), barras empilhadas.
  function desenharGraficoMaquinas() {
    var porCod = {};
    ((dados && dados.ordens) || []).forEach(function (o) {
      var c = (porCod[o.codItem] = porCod[o.codItem] || { fab: 0, falta: 0 });
      c.fab += o.fabricado;
      c.falta += Math.max(0, (o.qtdePendenteGravacao || 0) - o.fabricado);
    });
    var cods = Object.keys(porCod).sort(function (a, b) {
      return porCod[b].fab + porCod[b].falta - (porCod[a].fab + porCod[a].falta);
    });
    $("maq-chartMaquinasArea").style.height = Math.max(220, cods.length * 24 + 70) + "px";
    var o = opcoesBase();
    o.indexAxis = "y";
    o.scales.x.stacked = !0;
    o.scales.y.stacked = !0;
    o.scales.y.ticks.font = { family: "'IBM Plex Mono', Consolas, monospace", size: 11 };
    o.layout = { padding: { left: 8 } };
    grafico("maq-chartMaquinas", {
      type: "bar",
      data: {
        labels: cods,
        datasets: [
          { label: "Fabricado", data: cods.map((c) => porCod[c].fab), backgroundColor: css("--green"), borderRadius: 3 },
          { label: "Falta", data: cods.map((c) => porCod[c].falta), backgroundColor: css("--border"), borderRadius: 3 },
        ],
      },
      options: o,
    });
  }
  function desenharIndicadores() {
    desenharKpis();
    desenharGraficoMes();
    desenharGraficoMaquinas();
    desenharParadas();
  }

  function desenhar() {
    desenharResumo();
    desenharCalendario();
    desenharTabela();
    desenharIndicadores();
  }
  function mover(delta) {
    var d = new Date(ano, mes + delta, 1);
    ano = d.getFullYear();
    mes = d.getMonth();
    desenharCalendario();
    desenharGraficoMes();
  }

  // ----------------------------------------------------------- carga/gerar
  async function carregarFeriados() {
    try {
      var lista = await window.CargaComum.configGet(M, "feriados", []);
      feriados = {};
      (lista || []).forEach(function (f) {
        if (f && f.data) feriados[f.data] = f.nome || "Feriado";
      });
    } catch (e) {
      feriados = {};
    }
  }
  async function carregar() {
    var meu = ++cargaToken;
    M.showLoading();
    try {
      var res = await M.fetchComTimeout(API_BASE + "/api/calendario-maquinas/dados?empresa_id=" + M.empresaId());
      var j = await res.json();
      if (meu !== cargaToken) return;
      if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
      dados = j;
    } catch (e) {
      if (meu !== cargaToken) return;
      dados = null;
      feedback("Erro ao carregar: " + e.message, !0);
    } finally {
      if (meu === cargaToken) M.hideLoading();
    }
    if (meu !== cargaToken) return;
    indexar();
    desenhar();
  }
  async function gerar() {
    var meu = ++cargaToken;
    try {
      var r = await comSenha("Gerar Calendário de Máquinas", "Gravar as ordens abertas das máquinas exige senha.", async function (senha) {
        M.showLoading("Gravando ordens abertas...");
        try {
          return await chamarApi("POST", "/api/calendario-maquinas/gerar?empresa_id=" + M.empresaId(), senha);
        } finally {
          M.hideLoading();
        }
      });
      if (!r || meu !== cargaToken) return;
      await carregar();
      feedback(r.novas ? r.novas + " ordem(ns) nova(s) gravada(s) · " + r.total + " no total." : "Nenhuma ordem aberta nova · " + r.total + " no total.");
    } catch (e) {
      if (meu === cargaToken) feedback("Erro ao gerar: " + e.message, !0);
    }
  }

  function montar() {
    M = window.Mazi;
    $("maq-btnVoltar").addEventListener("click", voltar);
    $("maq-prev").addEventListener("click", function () {
      mover(-1);
    });
    $("maq-next").addEventListener("click", function () {
      mover(1);
    });
    $("maq-btnGerar").addEventListener("click", gerar);
    $("maq-mes").addEventListener("change", function () {
      var m = /^(\d{4})-(\d{2})$/.exec(this.value);
      if (!m) return;
      ano = Number(m[1]);
      mes = Number(m[2]) - 1;
      desenharCalendario();
      desenharGraficoMes();
    });
    $("maq-thead").addEventListener("click", function (ev) {
      var th = ev.target.closest("th[data-k]");
      if (!th) return;
      var k = th.getAttribute("data-k");
      ordenacao = { k: k, asc: ordenacao.k === k ? !ordenacao.asc : !0 };
      desenharTabela();
    });
    montado = !0;
  }
  async function abrir() {
    if (!montado) montar();
    M.carregarCSS(M.LIBS.fontes);
    var hoje = new Date();
    ano = hoje.getFullYear();
    mes = hoje.getMonth();
    feedback("");
    $("relatorios-hub").style.display = "none";
    $("relatorios-maquinas").style.display = "block";
    indexar();
    desenhar();
    await carregarFeriados();
    carregar();
  }
  function voltar() {
    cargaToken++;
    M.hideLoading();
    feedback("");
    Object.keys(graficos).forEach(function (id) {
      graficos[id].destroy();
    });
    graficos = {};
    $("relatorios-maquinas").style.display = "none";
    $("relatorios-hub").style.display = "block";
  }

  // ------------------------------------------- Configurações > Máquinas
  var cfg = { salvos: [], itens: [], token: 0, timerSug: null, montado: !1 };
  function cfgFeedback(t, erro) {
    var el = $("maq-cfgFeedback");
    el.textContent = t || "";
    el.style.color = erro ? "var(--red)" : "";
  }
  function cfgAlterado() {
    var a = cfg.itens
      .map((i) => i.cod)
      .sort()
      .join("|");
    var b = cfg.salvos
      .map((i) => i.cod)
      .sort()
      .join("|");
    return a !== b;
  }
  function cfgDesenhar() {
    var itens = cfg.itens.slice().sort(function (a, b) {
      return a.cod < b.cod ? -1 : 1;
    });
    $("maq-cfgLista").innerHTML = itens.length
      ? itens
          .map(function (i) {
            return (
              '<div class="maq-cfg-item"><span class="maq-mono">' +
              esc(i.cod) +
              '</span><span class="maq-cfg-desc">' +
              esc(i.descricao || "") +
              "</span>" +
              '<button type="button" class="maq-cfg-remover" data-cod="' +
              esc(i.cod) +
              '" title="Remover"><i class="fa-solid fa-xmark"></i></button></div>'
            );
          })
          .join("")
      : '<div class="maq-vazio">Nenhuma máquina na lista.</div>';
    $("maq-cfgContagem").textContent = itens.length + " máquina(s)" + (cfgAlterado() ? " · alterações não salvas" : "");
  }
  async function cfgCarregar() {
    var meu = ++cfg.token;
    cfgFeedback("Carregando...");
    try {
      var j = await chamarApi("GET", "/api/calendario-maquinas/itens?empresa_id=" + window.Mazi.empresaId());
      if (meu !== cfg.token) return;
      cfg.salvos = j.itens || [];
      cfg.itens = cfg.salvos.slice();
      cfgFeedback("");
    } catch (e) {
      if (meu === cfg.token) cfgFeedback("Erro ao carregar a lista: " + e.message, !0);
    }
    cfgDesenhar();
  }
  function cfgEsconderSugestoes() {
    $("maq-cfgSugestoes").style.display = "none";
    $("maq-cfgSugestoes").innerHTML = "";
  }
  function cfgAdicionar(it) {
    if (
      !cfg.itens.some(function (i) {
        return i.cod === it.cod_item;
      })
    ) {
      cfg.itens.push({ cod: it.cod_item, descricao: it.descricao });
    }
    $("maq-cfgBusca").value = "";
    cfgEsconderSugestoes();
    cfgDesenhar();
  }
  // Autocomplete: só dá para incluir escolhendo uma sugestão vinda do ERP (código existente).
  async function cfgBuscarSugestoes() {
    var termo = $("maq-cfgBusca").value.trim();
    if (termo.length < 2) {
      cfgEsconderSugestoes();
      return;
    }
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/estoque/itens-sugestao?termo=" + encodeURIComponent(termo) + "&empresa_id=" + window.Mazi.empresaId());
      var data = await res.json();
      if ($("maq-cfgBusca").value.trim() !== termo) return;
      var itens = (res.ok && data.itens) || [];
      var caixa = $("maq-cfgSugestoes");
      if (!itens.length) {
        caixa.innerHTML = '<div class="maq-cfg-sug vazio">Nenhum item com esse código.</div>';
        caixa.style.display = "block";
        return;
      }
      caixa.innerHTML = "";
      itens.forEach(function (it) {
        var jaNaLista = cfg.itens.some(function (i) {
          return i.cod === it.cod_item;
        });
        var op = document.createElement("div");
        op.className = "maq-cfg-sug" + (jaNaLista ? " ja" : "");
        op.innerHTML = '<b class="maq-mono">' + esc(it.cod_item) + "</b> <span>" + esc(it.descricao || "") + "</span>" + (jaNaLista ? ' <i class="fa-solid fa-check"></i>' : "");
        op.addEventListener("mousedown", function (e) {
          e.preventDefault();
          cfgAdicionar(it);
        });
        caixa.appendChild(op);
      });
      caixa.style.display = "block";
    } catch (e) {
      cfgEsconderSugestoes();
    }
  }
  async function cfgSalvar() {
    try {
      var j = await comSenha("Salvar máquinas", "Alterar a lista de máquinas exige senha.", function (senha) {
        return chamarApi("PUT", "/api/calendario-maquinas/itens?empresa_id=" + window.Mazi.empresaId(), senha, { itens: cfg.itens.map((i) => i.cod) });
      });
      if (!j) return;
      cfg.salvos = j.itens || [];
      cfg.itens = cfg.salvos.slice();
      cfgDesenhar();
      cfgFeedback("Lista salva. Vale a partir do próximo Gerar.");
    } catch (e) {
      cfgFeedback("Erro ao salvar: " + e.message, !0);
    }
  }
  // Chamado por Janelas.config.montar() (a aba fica em Configurações).
  function montarConfig() {
    if (cfg.montado) return;
    cfg.montado = !0;
    $("maq-cfgBusca").addEventListener("input", function () {
      clearTimeout(cfg.timerSug);
      cfg.timerSug = setTimeout(cfgBuscarSugestoes, 200);
    });
    $("maq-cfgBusca").addEventListener("blur", function () {
      setTimeout(cfgEsconderSugestoes, 150);
    });
    $("maq-cfgBusca").addEventListener("keydown", function (e) {
      if (e.key === "Escape") cfgEsconderSugestoes();
    });
    $("maq-cfgLista").addEventListener("click", function (e) {
      var b = e.target.closest(".maq-cfg-remover");
      if (!b) return;
      var cod = b.getAttribute("data-cod");
      cfg.itens = cfg.itens.filter(function (i) {
        return i.cod !== cod;
      });
      cfgDesenhar();
    });
    $("maq-cfgSalvar").addEventListener("click", cfgSalvar);
    $("maq-cfgDescartar").addEventListener("click", function () {
      cfg.itens = cfg.salvos.slice();
      cfgFeedback("");
      cfgDesenhar();
    });
    window.Mazi.carregarCSS(window.Mazi.LIBS.fontes);
    cfgCarregar();
  }

  return { abrir: abrir, voltar: voltar, montarConfig: montarConfig };
})();

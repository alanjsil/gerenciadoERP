window.RelatorioMaquinas = (function () {
  "use strict";
  // Calendário de Máquinas (Relatórios > PPCP). "Gerar" grava no servidor as ordens abertas
  // das máquinas do PCP; ao abrir, o servidor devolve o status atual de cada ordem gravada e a
  // produção por dia (apontamentos da última operação). Ver /api/calendario-maquinas/*.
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
  var M = null;
  var montado = !1;
  var ano = 0;
  var mes = 0; // 0-11
  var dados = null; // resposta de /dados
  var ordemPorId = {};
  var porDia = {}; // "YYYY-MM-DD" -> [{ordem, qtde, antes}]
  var ordenacao = { k: "codItem", asc: !0 };
  var cargaToken = 0;
  function $(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    return M.esc(s === null || s === undefined ? "" : s);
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
    var hoje = iso(new Date());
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
        var ordemCods = [];
        (porDia[k] || []).forEach(function (p) {
          var cod = p.ordem.codItem;
          var chave = cod + (p.antes ? "|a" : "");
          if (!porCod[chave]) {
            porCod[chave] = { cod: cod, qtde: 0, antes: p.antes, ordens: [] };
            ordemCods.push(chave);
          }
          porCod[chave].qtde += p.qtde;
          porCod[chave].ordens.push(p.ordem.numOrdem);
        });
        var total = 0;
        var chips = ordemCods
          .map(function (chave) {
            var c = porCod[chave];
            if (!c.antes) total += c.qtde;
            var titulo = c.cod + " · ordem " + c.ordens.join(", ") + (c.antes ? " · antes da gravação (não conta)" : "");
            return '<div class="maq-chip' + (c.antes ? " antes" : "") + '" title="' + esc(titulo) + '"><span class="maq-chip-cod">' + esc(c.cod) + '</span><span class="maq-chip-qtd">' + fmt(c.qtde) + "</span></div>";
          })
          .join("");
        var num = Number(k.slice(8, 10));
        h +=
          '<div class="maq-dia' + (chips ? "" : " vazio") + (k === hoje ? " hoje" : "") + '"><div class="maq-dia-num">' + num + "</div>" +
          (chips ? '<div class="maq-chips">' + chips + "</div>" : "") +
          (total ? '<div class="maq-dia-total">' + fmt(total) + " un</div>" : "") +
          "</div>";
      });
      h += "</div>";
    });
    $("maq-calendario").innerHTML = h;
  }

  function valorOrdenacao(o, k) {
    var v = o[k];
    return v == null ? "" : v;
  }
  function desenharTabela() {
    var ordens = ((dados && dados.ordens) || []).slice();
    var k = ordenacao.k;
    var dir = ordenacao.asc ? 1 : -1;
    ordens.sort(function (a, b) {
      var va = valorOrdenacao(a, k);
      var vb = valorOrdenacao(b, k);
      if (va < vb) return -dir;
      if (va > vb) return dir;
      return 0;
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
              '<td class="num">' + esc(o.numOrdem) + ' <span class="maq-tipo">' + esc(o.tipoOrdem) + "</span></td>" +
              "<td>" + esc(o.codItem) + "</td>" +
              "<td>" + esc(o.descricao) + "</td>" +
              '<td class="num">' + fmt(o.qtdePendenteGravacao) + "</td>" +
              '<td class="num">' + fmt(o.fabricado) + "</td>" +
              "<td>" + dataBR(o.dtEmissao) + "</td>" +
              "<td>" + dataHoraBR(o.gravadoEm) + "</td>" +
              '<td><span class="maq-badge ' + badge + '">' + o.status + "</span></td>" +
              "</tr>"
            );
          })
          .join("")
      : '<tr><td colspan="' + COLUNAS.length + '" class="maq-tabela-vazia">Nenhuma ordem gravada.</td></tr>';
  }

  function desenhar() {
    desenharResumo();
    desenharCalendario();
    desenharTabela();
  }

  function mover(delta) {
    var d = new Date(ano, mes + delta, 1);
    ano = d.getFullYear();
    mes = d.getMonth();
    desenharCalendario();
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
    M.showLoading();
    try {
      var res = await M.fetchComTimeout(API_BASE + "/api/calendario-maquinas/gerar?empresa_id=" + M.empresaId(), { method: "POST" });
      var r = await res.json();
      if (!res.ok) throw new Error(r.detail || "Erro " + res.status);
      M.hideLoading();
      if (meu !== cargaToken) return;
      await carregar();
      feedback(r.novas ? r.novas + " ordem(ns) nova(s) gravada(s) · " + r.total + " no total." : "Nenhuma ordem aberta nova · " + r.total + " no total.");
    } catch (e) {
      M.hideLoading();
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

  function abrir() {
    if (!montado) montar();
    var hoje = new Date();
    ano = hoje.getFullYear();
    mes = hoje.getMonth();
    feedback("");
    $("relatorios-hub").style.display = "none";
    $("relatorios-maquinas").style.display = "block";
    indexar();
    desenhar();
    carregar();
  }

  function voltar() {
    cargaToken++;
    M.hideLoading();
    feedback("");
    $("relatorios-maquinas").style.display = "none";
    $("relatorios-hub").style.display = "block";
  }

  return { abrir: abrir, voltar: voltar };
})();

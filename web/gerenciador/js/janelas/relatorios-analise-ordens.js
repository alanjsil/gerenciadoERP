window.Janelas = window.Janelas || {};
window.Janelas.analiseordens = (function () {
  "use strict";
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var QUASE_MAX = 3;
  var M = null;
  var dados = null;
  var token = 0;
  var ordenacao = null;
  var SIT_NOME = { 0: "Sem demanda", 1: "Estoque cobre", 2: "OFs cobrem", 3: "Nada cobre" };
  function $(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    return M.esc(s === null || s === undefined ? "" : s);
  }
  function fmt(v) {
    return Number(v || 0).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
  }
  function norm(s) {
    return String(s || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toUpperCase();
  }
  function feedback(t, erro) {
    var el = $("anord-feedback");
    el.textContent = t || "";
    el.style.color = erro ? "var(--red)" : "";
  }
  function classificar(o) {
    var pend = o.demOf + o.demFalta;
    if (pend === 0) return "completa";
    return pend <= QUASE_MAX ? "quase" : "incompleta";
  }
  var CLASSE_NOME = { completa: "Completa", quase: "Quase", incompleta: "Incompleta" };
  function montarUrl() {
    var p = ["empresa_id=" + M.empresaId()];
    var add = function (k, v) {
      if (v) p.push(k + "=" + encodeURIComponent(v));
    };
    add("data_fim", $("anord-datafim").value);
    add("ordens", $("anord-ordens").value.trim());
    add("cod_material", $("anord-material").value.trim());
    return API_BASE + "/api/ppcp/analise-ordens?" + p.join("&");
  }
  async function carregar() {
    var meu = ++token;
    feedback("Analisando… (pode levar alguns segundos)");
    $("anord-btnAnalisar").disabled = !0;
    try {
      var res = await M.fetchComTimeout(montarUrl(), { timeoutMs: 180000 });
      var j = await res.json();
      if (meu !== token) return;
      if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
      dados = j;
      var dot = document.getElementById("dot-analiseordens");
      if (dot) dot.classList.add("carregado");
      if (!$("anord-datafim").value) $("anord-datafim").value = j.dataFim;
      feedback("");
      desenhar();
    } catch (e) {
      if (meu !== token) return;
      feedback("Erro ao carregar: " + e.message, !0);
    } finally {
      if (meu === token) $("anord-btnAnalisar").disabled = !1;
    }
  }
  function bolinha(sit, tp) {
    return '<span class="anord-sem anord-sem-' + sit + '" title="' + esc(tp + ": " + SIT_NOME[sit]) + '"></span>';
  }
  function visiveis() {
    var termo = norm($("anord-busca").value.trim());
    var cl = $("anord-classe").value;
    var lista = ((dados && dados.ordens) || []).filter(function (o) {
      if (cl && classificar(o) !== cl) return !1;
      if (!termo) return !0;
      return norm([o.numOrdem, o.codItem, o.descricao, o.mascara].join(" ")).indexOf(termo) >= 0;
    });
    if (ordenacao) {
      var k = ordenacao.k;
      lista.sort(function (a, b) {
        var x = k === "classe" ? classificar(a) : a[k];
        var y = k === "classe" ? classificar(b) : b[k];
        var r = typeof x === "number" && typeof y === "number" ? x - y : String(x || "").localeCompare(String(y || ""), "pt-BR", { numeric: !0 });
        return ordenacao.asc ? r : -r;
      });
    }
    return lista;
  }
  function marcarOrdenacao() {
    var ths = $("anord-thead").querySelectorAll("th[data-k]");
    for (var i = 0; i < ths.length; i++) {
      var th = ths[i];
      var velha = th.querySelector(".anord-ord");
      if (velha) th.removeChild(velha);
      if (ordenacao && th.getAttribute("data-k") === ordenacao.k) {
        var sp = document.createElement("span");
        sp.className = "anord-ord";
        sp.textContent = ordenacao.asc ? "▲" : "▼";
        th.appendChild(sp);
      }
    }
  }
  function desenhar() {
    var tb = $("anord-tbody");
    if (!dados) {
      tb.innerHTML = '<tr><td colspan="9" class="maq-tabela-vazia">Clique em Analisar.</td></tr>';
      $("anord-resumo").innerHTML = "";
      return;
    }
    var termo = norm($("anord-busca").value.trim());
    var todas = ((dados && dados.ordens) || []).filter(function (o) {
      return !termo || norm([o.numOrdem, o.codItem, o.descricao, o.mascara].join(" ")).indexOf(termo) >= 0;
    });
    var conta = { completa: 0, quase: 0, incompleta: 0 };
    todas.forEach(function (o) {
      conta[classificar(o)]++;
    });
    var lista = visiveis();
    marcarOrdenacao();
    tb.innerHTML = lista.length
      ? lista
          .map(function (o) {
            var c = classificar(o);
            return (
              '<tr class="anord-linha' +
              (String(o.numOrdem) === selNum ? " anord-linha-sel" : "") +
              '" data-num="' +
              esc(o.numOrdem) +
              '" title="Clique para selecionar; clique de novo para ver as demandas da ordem">' +
              '<td class="anord-sems">' +
              bolinha(o.sitF, "F (fabricados)") +
              bolinha(o.sitC, "C (comprados)") +
              "</td>" +
              '<td><span class="anord-chip anord-' +
              c +
              '">' +
              CLASSE_NOME[c] +
              "</span></td>" +
              "<td><strong>" +
              esc(o.numOrdem) +
              "</strong> <small>" +
              esc(o.tipoOrdem) +
              (o.origem === "T" ? " · terceiro" : "") +
              "</small></td>" +
              "<td>" +
              esc(o.codItem) +
              "</td>" +
              '<td class="anord-desc">' +
              esc(o.descricao) +
              (o.mascara ? "<br><small>" + esc(o.mascara) + "</small>" : "") +
              "</td>" +
              '<td class="num">' +
              fmt(o.qtdePendente) +
              "</td>" +
              "<td>" +
              esc(o.dtInicial) +
              "</td>" +
              '<td class="' +
              (o.atrasada ? "anord-atraso" : "") +
              '">' +
              esc(o.dtFinal) +
              "</td>" +
              '<td class="num" title="Estoque / só OF / sem cobertura">' +
              o.demEstoque +
              " / " +
              o.demOf +
              " / " +
              o.demFalta +
              "</td>" +
              "</tr>"
            );
          })
          .join("")
      : '<tr><td colspan="9" class="maq-tabela-vazia">Nenhuma ordem para mostrar.</td></tr>';
    $("anord-resumo").innerHTML =
      '<div class="maq-stat"><div class="maq-stat-nome">Ordens abertas</div><div class="maq-stat-valor">' +
      todas.length +
      "</div></div>" +
      '<div class="maq-stat"><div class="maq-stat-nome">Completas</div><div class="maq-stat-valor ok">' +
      conta.completa +
      "</div></div>" +
      '<div class="maq-stat"><div class="maq-stat-nome">Quase (até ' +
      QUASE_MAX +
      ' pendências)</div><div class="maq-stat-valor anord-amarelo">' +
      conta.quase +
      "</div></div>" +
      '<div class="maq-stat"><div class="maq-stat-nome">Incompletas</div><div class="maq-stat-valor' +
      (conta.incompleta ? " anord-vermelho" : "") +
      '">' +
      conta.incompleta +
      "</div></div>";
  }
  var selNum = null;
  var det = null;
  var detOrd = null;
  function textoPossivel(cab) {
    if (cab.possivel === undefined || cab.possivel === null) return "";
    var n = Number(cab.possivel);
    var txt = Number.isInteger(n) ? String(n).padStart(2, "0") : fmt(n);
    var inteira = n >= Number(cab.qtde_pendente || 0);
    return (
      '<span class="anord-possivel' +
      (inteira ? " ok" : n === 0 ? " zero" : "") +
      '" title="Considera só o estoque atual dos componentes (F e C), proporcional à quantidade pendente da ordem">' +
      "Possível realizar " +
      esc(txt) +
      (inteira ? " (ordem inteira)" : " de " + esc(fmt(cab.qtde_pendente))) +
      (!inteira && cab.limitante ? " — limita: " + esc(cab.limitante) : "") +
      "</span>"
    );
  }
  function desenharDetalhe() {
    var box = $("anord-detalhe");
    var cab = det.cab || {};
    var rows = det.rows.slice();
    if (detOrd) {
      var k = detOrd.i;
      rows.sort(function (a, b) {
        var x = a[k];
        var y = b[k];
        var r;
        if (x === null || x === undefined || x === "") r = y === null || y === undefined || y === "" ? 0 : -1;
        else if (y === null || y === undefined || y === "") r = 1;
        else if (typeof x === "number" && typeof y === "number") r = x - y;
        else r = String(x).localeCompare(String(y), "pt-BR", { numeric: !0 });
        return detOrd.asc ? r : -r;
      });
    }
    box.innerHTML =
      '<div class="anord-modal-box"><div class="anord-detalhe-topo"><div><strong>Ordem ' +
      esc(cab.num_ordem) +
      " — " +
      esc(cab.cod_item) +
      " " +
      esc(cab.item_desc_tecnica) +
      "</strong> " +
      textoPossivel(cab) +
      "</div><div>" +
      '<button class="btn-limpar" id="anord-det-etiquetas" type="button"><i class="fa-solid fa-qrcode"></i> Imprimir etiquetas</button> ' +
      '<button class="btn-limpar" id="anord-fechar" type="button"><i class="fa-solid fa-xmark"></i> Fechar</button></div></div>' +
      '<div class="maq-tabela-wrap"><table class="maq-tabela"><thead><tr id="anord-det-thead">' +
      det.columns
        .map(function (c, i) {
          var seta = detOrd && detOrd.i === i ? ' <span class="anord-ord">' + (detOrd.asc ? "▲" : "▼") + "</span>" : "";
          return '<th data-i="' + i + '" class="anord-th-ord">' + esc(c) + seta + "</th>";
        })
        .join("") +
      "</tr></thead><tbody>" +
      rows
        .map(function (r) {
          return (
            "<tr>" +
            r
              .map(function (v) {
                return "<td>" + esc(v) + "</td>";
              })
              .join("") +
            "</tr>"
          );
        })
        .join("") +
      "</tbody></table></div></div>";
    $("anord-fechar").addEventListener("click", fecharDetalhe);
    $("anord-det-etiquetas").addEventListener("click", function () {
      abrirEtiquetas(cab.num_ordem);
    });
    $("anord-det-thead").addEventListener("click", function (ev) {
      var th = ev.target.closest("th[data-i]");
      if (!th) return;
      var i = Number(th.getAttribute("data-i"));
      if (!detOrd || detOrd.i !== i) detOrd = { i: i, asc: !0 };
      else if (detOrd.asc) detOrd = { i: i, asc: !1 };
      else detOrd = null;
      desenharDetalhe();
    });
  }
  function fecharDetalhe() {
    $("anord-detalhe").classList.remove("show");
  }
  function abrirEtiquetas(num) {
    if (!num) return;
    window.open(API_BASE + "/etiquetas?ordem=" + encodeURIComponent(num) + "&empresa_id=" + encodeURIComponent(M.empresaId()), "_blank", "noopener");
  }
  async function abrirDetalhe(num) {
    var box = $("anord-detalhe");
    box.classList.add("show");
    box.innerHTML = '<div class="anord-modal-box"><div class="maq-info">Carregando demandas da ordem ' + esc(num) + "…</div></div>";
    try {
      var res = await M.fetchComTimeout(API_BASE + "/api/ppcp/ordem-demandas?empresa_id=" + M.empresaId() + "&num_ordem=" + encodeURIComponent(num));
      var j = await res.json();
      if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
      det = { cab: j.cabecalho, columns: j.columns || [], rows: j.rows || [] };
      detOrd = null;
      desenharDetalhe();
    } catch (e) {
      box.innerHTML =
        '<div class="anord-modal-box"><div class="anord-detalhe-topo"><div class="maq-info" style="color:var(--red)">Erro ao carregar as demandas: ' +
        esc(e.message) +
        '</div><button class="btn-limpar" id="anord-fechar" type="button"><i class="fa-solid fa-xmark"></i> Fechar</button></div></div>';
      $("anord-fechar").addEventListener("click", fecharDetalhe);
    }
  }
  function montar() {
    M = window.Mazi;
    $("anord-btnAnalisar").addEventListener("click", carregar);
    $("anord-busca").addEventListener("input", desenhar);
    $("anord-classe").addEventListener("change", desenhar);
    ["anord-ordens", "anord-material", "anord-datafim"].forEach(function (id) {
      $(id).addEventListener("keydown", function (ev) {
        if (ev.key === "Enter") carregar();
      });
    });
    $("anord-thead").addEventListener("click", function (ev) {
      var th = ev.target.closest("th[data-k]");
      if (!th) return;
      var k = th.getAttribute("data-k");
      if (!ordenacao || ordenacao.k !== k) ordenacao = { k: k, asc: !0 };
      else if (ordenacao.asc) ordenacao = { k: k, asc: !1 };
      else ordenacao = null;
      desenhar();
    });
    $("anord-tbody").addEventListener("click", function (ev) {
      var tr = ev.target.closest("tr.anord-linha");
      if (!tr) return;
      var num = tr.getAttribute("data-num");
      if (num === selNum) return abrirDetalhe(num);
      selNum = num;
      var ant = $("anord-tbody").querySelector("tr.anord-linha-sel");
      if (ant) ant.classList.remove("anord-linha-sel");
      tr.classList.add("anord-linha-sel");
      $("anord-btnEtiquetas").disabled = !1;
      $("anord-btnEtiquetas").title = "Etiquetas da OF " + num;
    });
    $("anord-btnEtiquetas").addEventListener("click", function () {
      abrirEtiquetas(selNum);
    });
    $("anord-detalhe").addEventListener("click", function (ev) {
      if (ev.target === this) fecharDetalhe();
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") fecharDetalhe();
    });
  }
  function ativar() {
    feedback("");
    if (!dados) carregar();
  }
  function desativar() {
    token++;
    $("anord-btnAnalisar").disabled = !1;
  }
  return { montar: montar, ativar: ativar, desativar: desativar };
})();

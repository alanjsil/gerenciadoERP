// Relatórios > PPCP > Consumo de Componentes: aponta uma OF e consome (requisição planejada) os componentes,
// como a FEST0111 do ERP. Lista: GET /api/consumo-componentes/ordem; sugestões de OF: GET .../ordens-sugestao;
// grava: POST /api/consumo-componentes/consumir (senha do PCP/almoxarifado, header X-Senha-Controle), uma demanda
// por chamada (cada uma é uma transação própria). Estorno continua na FEST0123 do ERP.
window.RelatorioConsumo = (function () {
  "use strict";
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var M = null;
  var montado = false;
  var dados = null;
  var token = 0;
  var timerSug = null;
  var listaSug = null;

  function $(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    return M.esc(s === null || s === undefined ? "" : s);
  }
  function fmt(v) {
    return Number(v || 0).toLocaleString("pt-BR", { maximumFractionDigits: 4 });
  }
  function feedback(t, erro) {
    var el = $("consumo-feedback");
    el.textContent = t || "";
    el.style.color = erro ? "var(--red)" : "";
  }
  function novoToken() {
    return "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  // ---- autocomplete da OF -----------------------------------------------------------------------------
  function esconderSug() {
    if (listaSug) listaSug.style.display = "none";
  }
  async function buscarSug() {
    var campo = $("consumo-ordem");
    var termo = campo.value.trim();
    if (termo.length < 2) return esconderSug();
    try {
      var res = await M.fetchComTimeout(API_BASE + "/api/consumo-componentes/ordens-sugestao?termo=" + encodeURIComponent(termo) + "&empresa_id=" + M.empresaId());
      var j = await res.json();
      if (campo.value.trim() !== termo) return; // o usuário já digitou outra coisa
      var itens = (res.ok && j.itens) || [];
      if (!itens.length) return esconderSug();
      listaSug.innerHTML = "";
      itens.forEach(function (it) {
        var op = document.createElement("div");
        op.style.cssText = "padding:8px 10px;cursor:pointer;border-bottom:1px solid var(--border)";
        op.innerHTML =
          "<b>" +
          esc(it.numOrdem) +
          "</b> <small>" +
          esc(it.tipoOrdem) +
          "</small>" +
          (it.codItem ? ' <span style="color:var(--text2)"> — ' + esc(it.codItem) + (it.descricao ? " " + esc(it.descricao) : "") + "</span>" : "");
        op.addEventListener("mouseenter", function () {
          op.style.background = "var(--overlay)";
        });
        op.addEventListener("mouseleave", function () {
          op.style.background = "";
        });
        op.addEventListener("mousedown", function (e) {
          e.preventDefault();
          campo.value = it.numOrdem;
          esconderSug();
          carregar(false);
        });
        listaSug.appendChild(op);
      });
      listaSug.style.display = "";
    } catch (e) {
      esconderSug();
    }
  }

  // ---- carga e desenho --------------------------------------------------------------------------------
  async function carregar(manterMsg) {
    var num = $("consumo-ordem").value.trim();
    if (!num) return feedback("Informe o número da OF.", true);
    var meu = ++token;
    if (!manterMsg) feedback("Carregando…");
    $("consumo-btnBuscar").disabled = true;
    try {
      var res = await M.fetchComTimeout(API_BASE + "/api/consumo-componentes/ordem?empresa_id=" + M.empresaId() + "&num_ordem=" + encodeURIComponent(num));
      var j = await res.json();
      if (meu !== token) return;
      if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
      dados = j;
      if (!manterMsg) feedback("");
      desenhar();
    } catch (e) {
      if (meu !== token) return;
      dados = null;
      desenhar();
      feedback("Erro: " + e.message, true);
    } finally {
      if (meu === token) $("consumo-btnBuscar").disabled = false;
    }
  }

  function indices() {
    var ix = {};
    dados.columns.forEach(function (n, i) {
      ix[n] = i;
    });
    return ix;
  }
  function atualizarSelecao() {
    var todas = document.querySelectorAll(".consumo-sel");
    var marc = document.querySelectorAll(".consumo-sel:checked");
    var cab = $("consumo-selTodos");
    cab.disabled = !todas.length;
    cab.checked = todas.length > 0 && marc.length === todas.length;
    cab.indeterminate = marc.length > 0 && marc.length < todas.length;
    $("consumo-btnTudo").disabled = !marc.length;
    $("consumo-btnTudoN").textContent = marc.length ? " (" + marc.length + ")" : "";
  }

  function desenhar() {
    var cab = $("consumo-cab");
    var tb = $("consumo-tbody");
    if (!dados) {
      cab.innerHTML = "";
      tb.innerHTML = '<tr><td colspan="10" class="maq-tabela-vazia">Informe a OF e clique em Buscar.</td></tr>';
      atualizarSelecao();
      return;
    }
    var c = dados.cabecalho;
    cab.innerHTML =
      "<strong>OF " +
      esc(c.numOrdem) +
      "</strong> <small>" +
      esc(c.tipoOrdem) +
      "</small> · " +
      esc(c.codItem) +
      " — " +
      esc(c.descricao) +
      (c.mascara ? " <small>" + esc(c.mascara) + "</small>" : "") +
      " · qtde " +
      fmt(c.qtde) +
      " (pendente " +
      fmt(c.qtdePendente) +
      ")" +
      (c.final === 1 ? ' <span style="color:var(--red)"><strong>· OF ENCERRADA</strong></span>' : "") +
      (dados.consumoAtivo ? "" : ' <span style="color:var(--red)">· gravação desativada no servidor (falta DB_CONSUMO_USER/DB_CONSUMO_PASSWORD)</span>');
    var ix = indices();
    tb.innerHTML = dados.rows.length
      ? dados.rows
          .map(function (r) {
            var pend = r[ix.QTDE_PENDENTE] || 0;
            var aberto = r[ix.FINAL] !== 1 && pend > 0 && c.final !== 1 && dados.consumoAtivo;
            var sem = r[ix.ESTOQUE] < pend;
            return (
              "<tr>" +
              "<td>" +
              (aberto ? '<input type="checkbox" class="consumo-sel" data-d="' + r[ix.DEMANDA_ID] + '" />' : "") +
              "</td>" +
              "<td>" +
              esc(r[ix.COD_ITEM]) +
              "</td>" +
              "<td>" +
              esc(r[ix.DESC_TECNICA]) +
              (r[ix.MASCARA] ? "<br><small>" + esc(r[ix.MASCARA]) + "</small>" : "") +
              "</td>" +
              "<td>" +
              esc(r[ix.ALMOX]) +
              "</td>" +
              "<td>" +
              fmt(r[ix.QTDE]) +
              " " +
              esc(r[ix.UM]) +
              "</td>" +
              "<td>" +
              fmt(r[ix.QTDE_REQUIS]) +
              "</td>" +
              "<td><strong>" +
              fmt(pend) +
              "</strong></td>" +
              '<td style="' +
              (pend > 0 && sem ? "color:var(--red)" : "") +
              '" title="Saldo total do item (não só do almoxarifado da demanda)">' +
              fmt(r[ix.ESTOQUE]) +
              "</td>" +
              "<td>" +
              (aberto ? '<input type="number" class="consumo-qtde" step="any" min="0" max="' + pend + '" value="' + pend + '" style="width:90px" data-d="' + r[ix.DEMANDA_ID] + '" />' : "—") +
              "</td>" +
              "<td>" +
              (aberto
                ? '<button type="button" class="btn-secundario consumo-btn" data-d="' + r[ix.DEMANDA_ID] + '"><i class="fa-solid fa-arrow-right-from-bracket"></i> Consumir</button>'
                : "<small>" + (r[ix.FINAL] === 1 ? "Consumido" : "—") + "</small>") +
              "</td>" +
              "</tr>"
            );
          })
          .join("")
      : '<tr><td colspan="10" class="maq-tabela-vazia">Esta OF não tem componentes (demandas DD).</td></tr>';
    atualizarSelecao();
  }

  // ---- gravação ---------------------------------------------------------------------------------------
  // ids = demandas a consumir (a quantidade de cada uma é a digitada na linha). Uma senha para o lote;
  // cada demanda é uma chamada/transação própria, e a falha de uma (ex.: estoque negativo) não impede as outras.
  function consumirLinhas(ids) {
    var ix = indices();
    var cods = {};
    dados.rows.forEach(function (r) {
      cods[r[ix.DEMANDA_ID]] = r[ix.COD_ITEM];
    });
    var itens = [];
    for (var i = 0; i < ids.length; i++) {
      var inp = document.querySelector('.consumo-qtde[data-d="' + ids[i] + '"]');
      var qtde = inp ? parseFloat(String(inp.value).replace(",", ".")) : NaN;
      if (!(qtde > 0)) return feedback("Quantidade inválida em " + (cods[ids[i]] || "um componente") + ".", true);
      itens.push({ demandaId: Number(ids[i]), qtde: qtde, cod: cods[ids[i]], token: novoToken() }); // token fixo: reenviar após erro de senha não duplica
    }
    var texto = itens.length === 1 ? "consumir " + fmt(itens[0].qtde) + " de " + itens[0].cod : "consumir " + itens.length + " componentes";
    M.comSenha("Consumir componentes", "Senha do PCP/almoxarifado para " + texto + " da OF " + dados.cabecalho.numOrdem + ".", async function (s) {
      var usuario = "";
      try {
        usuario = localStorage.getItem("mazi_consumo_usuario") || "";
      } catch (e) {}
      var ok = 0;
      var falhas = [];
      for (var k = 0; k < itens.length; k++) {
        var it = itens[k];
        if (it.feito) {
          ok++;
          continue;
        }
        feedback("Consumindo " + (k + 1) + " de " + itens.length + "…");
        var res = await M.fetchComTimeout(API_BASE + "/api/consumo-componentes/consumir?empresa_id=" + M.empresaId(), {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Senha-Controle": s },
          body: JSON.stringify({ demandaId: it.demandaId, qtde: it.qtde, usuario: usuario, token: it.token }),
          timeoutMs: 90000,
        });
        var j = await res.json().catch(function () {
          return {};
        });
        if (res.status === 401) {
          var er = new Error("Senha incorreta.");
          er.senhaInvalida = true;
          throw er;
        }
        if (res.ok) {
          it.feito = true;
          ok++;
        } else {
          falhas.push(it.cod + ": " + ((j && j.detail) || "erro " + res.status));
        }
      }
      if (!falhas.length) feedback(ok === 1 ? "Consumido." : ok + " componentes consumidos.");
      else feedback((ok ? ok + " consumido(s). " : "Nada consumido. ") + "Não consumiu — " + falhas.join(" | "), true);
      await carregar(true);
    });
  }

  function montar() {
    M = window.Mazi;
    $("consumo-btnVoltar").addEventListener("click", voltar);
    $("consumo-btnBuscar").addEventListener("click", function () {
      esconderSug();
      carregar(false);
    });

    // autocomplete: a lista fica dentro do mesmo wrapper do campo, posicionada logo abaixo dele
    var campo = $("consumo-ordem");
    listaSug = document.createElement("div");
    listaSug.style.cssText =
      "display:none;position:absolute;top:100%;left:0;right:0;z-index:20;background:var(--card);" +
      "border:1px solid var(--border);border-radius:6px;margin-top:4px;max-height:260px;overflow-y:auto;" +
      "box-shadow:0 4px 12px rgba(0,0,0,.35)";
    campo.parentNode.appendChild(listaSug);
    campo.autocomplete = "off";
    campo.addEventListener("input", function () {
      clearTimeout(timerSug);
      timerSug = setTimeout(buscarSug, 200);
    });
    campo.addEventListener("focus", function () {
      if (campo.value.trim().length >= 2) buscarSug();
    });
    campo.addEventListener("blur", function () {
      setTimeout(esconderSug, 150);
    });
    campo.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") {
        clearTimeout(timerSug);
        esconderSug();
        carregar(false);
      } else if (ev.key === "Escape") {
        esconderSug();
      }
    });

    $("consumo-usuario").addEventListener("change", function () {
      try {
        localStorage.setItem("mazi_consumo_usuario", this.value.trim());
      } catch (e) {}
    });
    try {
      $("consumo-usuario").value = localStorage.getItem("mazi_consumo_usuario") || "";
    } catch (e) {}
    $("consumo-tbody").addEventListener("click", function (ev) {
      var b = ev.target.closest(".consumo-btn");
      if (b) consumirLinhas([b.getAttribute("data-d")]);
    });
    $("consumo-tbody").addEventListener("change", function (ev) {
      if (ev.target.classList.contains("consumo-sel")) atualizarSelecao();
    });
    $("consumo-selTodos").addEventListener("change", function () {
      var marcar = this.checked;
      Array.prototype.forEach.call(document.querySelectorAll(".consumo-sel"), function (c) {
        c.checked = marcar;
      });
      atualizarSelecao();
    });
    $("consumo-btnTudo").addEventListener("click", function () {
      var ids = Array.prototype.map.call(document.querySelectorAll(".consumo-sel:checked"), function (c) {
        return c.getAttribute("data-d");
      });
      if (ids.length) consumirLinhas(ids);
    });
    montado = true;
    desenhar();
  }
  function abrir() {
    if (!montado) montar();
    $("relatorios-hub").style.display = "none";
    $("relatorios-consumo").style.display = "block";
    $("consumo-ordem").focus();
  }
  function voltar() {
    token++;
    esconderSug();
    feedback("");
    $("relatorios-consumo").style.display = "none";
    $("relatorios-hub").style.display = "block";
  }
  return { abrir: abrir, voltar: voltar };
})();

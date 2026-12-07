// Relatórios > PPCP > Apontamento de Ordens (equivale à FPRD0201 do ERP): aponta a produção de uma operação do
// roteiro da OF. O ERP, ao apontar, também BAIXA os componentes (proporcional) e DÁ ENTRADA no produto: a prévia do
// painel mostra isso antes de gravar. Leitura: GET /api/apontamento/ordem (OF + operações + componentes + histórico),
// /funcionarios, /refugo-opcoes; sugestões de OF: GET /api/consumo-componentes/ordens-sugestao (as mesmas do Consumo).
// Grava: POST /api/apontamento/apontar e /estornar (login do Focco: token em X-Focco-Token).
// Documento completo, experimentos e regras: Claude outputs/funcao-apontamento-ordens.md
window.RelatorioApontamento = (function () {
  "use strict";
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var M = null;
  var montado = false;
  var dados = null; // resposta de /api/apontamento/ordem
  var apoio = null; // {empresa, funcionarios, motivos, causas}
  var token = 0; // descarta resposta velha
  var timerSug = null;
  var listaSug = null;
  var opSel = null; // rotId da operação com o painel aberto
  var finalManual = false; // o usuário mexeu no "Final": para de sugerir
  var ultimoEnvio = null; // {chave, token}: reenviar o MESMO apontamento depois de erro de rede não duplica

  function $(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    return M.esc(s === null || s === undefined ? "" : s);
  }
  function fmt(v) {
    return Number(v || 0).toLocaleString("pt-BR", { maximumFractionDigits: 4 });
  }
  function num(v) {
    var n = parseFloat(String(v === undefined || v === null ? "" : v).replace(",", "."));
    return isNaN(n) || n < 0 ? 0 : n;
  }
  function feedback(t, erro) {
    var el = $("apont-feedback");
    el.textContent = t || "";
    el.style.color = erro ? "var(--red)" : "";
  }
  function novoToken() {
    return "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function hojeISO() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function minISO(dias) {
    var d = new Date();
    d.setDate(d.getDate() - dias);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function lsGet(k) {
    try {
      return localStorage.getItem(k) || "";
    } catch (e) {
      return "";
    }
  }
  function lsSet(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch (e) {}
  }

  // ---- autocomplete da OF (mesma rota do Consumo) -----------------------------------------------------
  function esconderSug() {
    if (listaSug) listaSug.style.display = "none";
  }
  async function buscarSug() {
    var campo = $("apont-ordem");
    var termo = campo.value.trim();
    if (termo.length < 2) return esconderSug();
    try {
      var res = await M.fetchComTimeout(API_BASE + "/api/consumo-componentes/ordens-sugestao?termo=" + encodeURIComponent(termo) + "&empresa_id=" + M.empresaId());
      var j = await res.json();
      if (campo.value.trim() !== termo) return;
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

  // ---- carga ------------------------------------------------------------------------------------------
  async function carregarApoio() {
    // funcionários e motivos/causas de refugo: uma vez por empresa
    var emp = M.empresaId();
    if (apoio && apoio.empresa === emp) return;
    var r = await Promise.all([
      M.fetchComTimeout(API_BASE + "/api/apontamento/funcionarios?empresa_id=" + emp).then(function (x) {
        return x.json();
      }),
      M.fetchComTimeout(API_BASE + "/api/apontamento/refugo-opcoes?empresa_id=" + emp).then(function (x) {
        return x.json();
      }),
    ]);
    apoio = { empresa: emp, funcionarios: r[0].itens || [], motivos: r[1].motivos || [], causas: r[1].causas || [] };
  }
  async function carregar(manterMsg) {
    var num = $("apont-ordem").value.trim();
    if (!num) return feedback("Informe o número da OF.", true);
    var meu = ++token;
    if (!manterMsg) feedback("Carregando…");
    $("apont-btnBuscar").disabled = true;
    try {
      var res = await M.fetchComTimeout(API_BASE + "/api/apontamento/ordem?empresa_id=" + M.empresaId() + "&num_ordem=" + encodeURIComponent(num));
      var j = await res.json();
      if (meu !== token) return;
      if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
      await carregarApoio();
      if (meu !== token) return;
      var outra = !dados || dados.cabecalho.numOrdem !== j.cabecalho.numOrdem;
      dados = j;
      if (outra) opSel = null;
      if (!manterMsg) feedback("");
      desenhar();
    } catch (e) {
      if (meu !== token) return;
      dados = null;
      opSel = null;
      desenhar();
      feedback("Erro: " + e.message, true);
    } finally {
      if (meu === token) $("apont-btnBuscar").disabled = false;
    }
  }

  // ---- desenho ----------------------------------------------------------------------------------------
  function operacao(rotId) {
    return (dados.operacoes || []).filter(function (o) {
      return o.rotId === rotId;
    })[0];
  }
  function desenhar() {
    var area = $("apont-area");
    if (!dados) {
      area.style.display = "none";
      return;
    }
    area.style.display = "";
    var c = dados.cabecalho;
    $("apont-cab").innerHTML =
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
      " · entregue <strong>" +
      fmt(c.qtdeEntregue) +
      "</strong> · pendente <strong>" +
      fmt(c.qtdePendente) +
      "</strong>" +
      (c.qtdeRefugo ? " · refugo " + fmt(c.qtdeRefugo) : "") +
      (c.almoxEntrada ? " · entra em " + esc(c.almoxEntrada) : "") +
      (c.final === 1 ? ' <span style="color:var(--red)"><strong>· OF ENCERRADA</strong></span>' : "") +
      (dados.apontamentoAtivo ? "" : ' <span style="color:var(--red)">· gravação desativada no servidor (falta DB_CONSUMO_USER/DB_CONSUMO_PASSWORD)</span>');

    $("apont-tbOper").innerHTML = (dados.operacoes || []).length
      ? dados.operacoes
          .map(function (o) {
            var acao =
              o.apontavel && dados.apontamentoAtivo
                ? '<button type="button" class="btn-secundario apont-btnAp" data-rot="' + o.rotId + '"><i class="fa-solid fa-pen-to-square"></i> Apontar</button>'
                : '<span class="apont-chip" title="' + esc(o.bloqueio) + '">' + esc(o.final === 1 ? "finalizada" : o.bloqueio ? "bloqueada" : "—") + "</span> <small>" + esc(o.bloqueio) + "</small>";
            return (
              '<tr class="' +
              (o.rotId === opSel ? "apont-linha-sel" : "") +
              '">' +
              "<td>" +
              esc(o.seq) +
              "</td>" +
              "<td>" +
              esc(o.descOperacao) +
              " <small>" +
              esc(o.codOperacao) +
              "</small></td>" +
              "<td>" +
              esc(o.codCentro) +
              (o.descCentro ? " <small>" + esc(o.descCentro) + "</small>" : "") +
              "</td>" +
              "<td>" +
              (o.origem === "T" ? "Terceiro" : "Interno") +
              (o.obrigatorio ? "" : " <small>(opcional)</small>") +
              "</td>" +
              '<td class="num">' +
              fmt(o.apontado) +
              "</td>" +
              '<td class="num">' +
              fmt(o.refugo) +
              "</td>" +
              '<td class="num"><strong>' +
              fmt(o.saldo) +
              "</strong></td>" +
              "<td>" +
              acao +
              "</td>" +
              "</tr>"
            );
          })
          .join("")
      : '<tr><td colspan="8" class="maq-tabela-vazia">A OF não tem roteiro.</td></tr>';

    desenharPainel();
    desenharComponentes();
    desenharHistorico();
  }

  function desenharComponentes() {
    var op = opSel ? operacao(opSel) : null;
    var total = op ? num($("apont-qtde") && $("apont-qtde").value) + num($("apont-refugo") && $("apont-refugo").value) : 0;
    $("apont-thBaixa").style.display = op ? "" : "none";
    var comps = dados.componentes || [];
    $("apont-tbComp").innerHTML = comps.length
      ? comps
          .map(function (x) {
            var estim = x.porUnidade * total;
            var falta = op && !x.final && x.estoque + 1e-9 < estim;
            return (
              "<tr>" +
              "<td>" +
              esc(x.codItem) +
              "</td>" +
              "<td>" +
              esc(x.descricao) +
              (x.mascara ? "<br><small>" + esc(x.mascara) + "</small>" : "") +
              "</td>" +
              "<td>" +
              esc(x.almox) +
              "</td>" +
              '<td class="num">' +
              fmt(x.porUnidade) +
              "</td>" +
              '<td class="num">' +
              fmt(x.requisitado) +
              " / " +
              fmt(x.qtde) +
              "</td>" +
              '<td class="num ' +
              (falta ? "apont-falta" : "") +
              '">' +
              fmt(x.estoque) +
              " " +
              esc(x.um) +
              "</td>" +
              (op ? '<td class="num ' + (falta ? "apont-falta" : "") + '">' + fmt(estim) + (falta ? " ⚠" : "") + "</td>" : "") +
              "</tr>"
            );
          })
          .join("")
      : '<tr><td colspan="7" class="maq-tabela-vazia">A OF não tem componentes (demandas).</td></tr>';
  }

  function desenharHistorico() {
    var h = dados.historico || [];
    $("apont-tbHist").innerHTML = h.length
      ? h
          .map(function (x) {
            return (
              "<tr>" +
              "<td>" +
              esc(x.data) +
              "</td>" +
              "<td>" +
              esc(x.seq) +
              " — " +
              esc(x.operacao) +
              "</td>" +
              '<td class="num">' +
              fmt(x.qtde) +
              "</td>" +
              '<td class="num">' +
              (x.refugo ? fmt(x.refugo) + (x.refugoMotivos ? " <small>(" + esc(x.refugoMotivos) + ")</small>" : "") : "") +
              "</td>" +
              "<td>" +
              (x.final ? '<span class="apont-chip info">final</span>' : "") +
              "</td>" +
              "<td>" +
              esc(x.funcionario) +
              (x.codFunc ? " <small>" + esc(x.codFunc) + "</small>" : "") +
              "</td>" +
              "<td><small>" +
              esc(x.usuario) +
              "</small></td>" +
              "<td><small>" +
              esc(x.lcto) +
              "</small></td>" +
              "<td>" +
              (x.estornavel && dados.apontamentoAtivo
                ? '<button type="button" class="btn-secundario apont-btnEst" data-movto="' +
                  x.movtoId +
                  '" title="Desfaz o apontamento e as movimentações de estoque dele"><i class="fa-solid fa-rotate-left"></i> Estornar</button>'
                : "") +
              "</td>" +
              "</tr>"
            );
          })
          .join("")
      : '<tr><td colspan="9" class="maq-tabela-vazia">Nenhum apontamento nesta OF.</td></tr>';
  }

  // ---- painel de apontamento ----------------------------------------------------------------------------
  function opcoes(lista, vazio, selecionado) {
    return (
      '<option value="">' +
      esc(vazio) +
      "</option>" +
      lista
        .map(function (x) {
          return '<option value="' + x.id + '"' + (String(x.id) === String(selecionado) ? " selected" : "") + ">" + esc(x.cod) + " — " + esc(x.descricao) + "</option>";
        })
        .join("")
    );
  }
  function chaveFunc() {
    return "mazi_apont_func_" + M.empresaId();
  }
  function desenharPainel() {
    var box = $("apont-painel");
    var op = opSel ? operacao(opSel) : null;
    if (!op) {
      box.style.display = "none";
      box.innerHTML = "";
      opSel = null;
      return;
    }
    // preserva o que o usuário já digitou quando a lista é redesenhada
    var ja = box.style.display !== "none" && $("apont-qtde");
    var vQtde = ja ? $("apont-qtde").value : String(op.saldo);
    var vRef = ja ? $("apont-refugo").value : "0";
    var vFunc = ja ? $("apont-func").value : lsGet(chaveFunc());
    var vMot = ja ? $("apont-motivo").value : "";
    var vCau = ja ? $("apont-causa").value : "";
    var vData = ja ? $("apont-data").value : hojeISO();
    var vFinal = ja ? $("apont-final").checked : true;
    box.style.display = "";
    box.innerHTML =
      "<h3>Apontar — operação " +
      esc(op.seq) +
      " " +
      esc(op.descOperacao) +
      ' <small style="font-weight:400;color:var(--text2)">saldo ' +
      fmt(op.saldo) +
      "</small></h3>" +
      '<div class="apont-grid">' +
      '<div class="apont-campo"><label for="apont-qtde">Quantidade boa</label><input type="number" id="apont-qtde" min="0" step="any" value="' +
      esc(vQtde) +
      '" /></div>' +
      '<div class="apont-campo"><label for="apont-refugo">Refugo</label><input type="number" id="apont-refugo" min="0" step="any" value="' +
      esc(vRef) +
      '" /></div>' +
      '<div class="apont-campo" id="apont-boxMotivo"><label for="apont-motivo">Motivo do refugo</label><select id="apont-motivo">' +
      opcoes(apoio.motivos, "— escolha —", vMot) +
      "</select></div>" +
      '<div class="apont-campo" id="apont-boxCausa"><label for="apont-causa">Causa (opcional)</label><select id="apont-causa">' +
      opcoes(apoio.causas, "— sem causa —", vCau) +
      "</select></div>" +
      '<div class="apont-campo"><label for="apont-func">Funcionário que apontou</label><select id="apont-func">' +
      '<option value="">— escolha —</option>' +
      apoio.funcionarios
        .map(function (f) {
          return '<option value="' + f.id + '"' + (String(f.id) === String(vFunc) ? " selected" : "") + ">" + esc(f.cod) + " — " + esc(f.nome) + "</option>";
        })
        .join("") +
      "</select></div>" +
      '<div class="apont-campo"><label for="apont-data">Data do apontamento</label><input type="date" id="apont-data" value="' +
      esc(vData) +
      '" min="' +
      minISO(dados.regras.maxDiasRetro) +
      '" max="' +
      hojeISO() +
      '" /></div>' +
      '<div class="apont-campo check"><label><input type="checkbox" id="apont-final"' +
      (vFinal ? " checked" : "") +
      " /> Apontamento final (encerra a operação)</label></div>" +
      "</div>" +
      '<div class="apont-previa" id="apont-previa"></div>' +
      '<div class="apont-aviso" id="apont-aviso" style="display:none"></div>' +
      '<div class="apont-acoes">' +
      '<button type="button" class="btn-secundario apont-btn-ok" id="apont-btnGravar"><i class="fa-solid fa-check"></i> Apontar</button>' +
      '<button type="button" class="btn-secundario" id="apont-btnCancelar">Cancelar</button>' +
      "</div>";
    atualizarPainel();
  }

  // Recalcula visibilidade do refugo, "Final" sugerido, prévia e avisos a cada digitação.
  function atualizarPainel() {
    var op = opSel ? operacao(opSel) : null;
    if (!op || !$("apont-qtde")) return;
    var q = num($("apont-qtde").value);
    var r = num($("apont-refugo").value);
    var total = q + r;
    var comRef = r > 0;
    $("apont-boxMotivo").style.display = comRef ? "" : "none";
    $("apont-boxCausa").style.display = comRef ? "" : "none";
    if (!finalManual) $("apont-final").checked = total > 0 && total >= op.saldo - 1e-9;

    var c = dados.cabecalho;
    var baixa = (dados.componentes || []).filter(function (x) {
      return !x.final;
    });
    $("apont-previa").innerHTML =
      "<strong>O que o ERP vai fazer:</strong><ul style='margin:6px 0 0 18px'>" +
      "<li>Entrada de <strong>" +
      fmt(q) +
      " " +
      esc(c.um) +
      "</strong> de " +
      esc(c.codItem) +
      (c.almoxEntrada ? " em " + esc(c.almoxEntrada) : "") +
      " (só as boas).</li>" +
      "<li>Baixa dos componentes pela produção total (boas + refugo = <strong>" +
      fmt(total) +
      "</strong>): " +
      (baixa.length ? "veja a coluna “Baixa estimada” abaixo." : "a OF não tem componentes pendentes.") +
      "</li>" +
      "<li>OF: entregue " +
      fmt(c.qtdeEntregue) +
      " → <strong>" +
      fmt(c.qtdeEntregue + q) +
      "</strong>; saldo da operação " +
      fmt(op.saldo) +
      " → <strong>" +
      fmt(Math.max(op.saldo - total, 0)) +
      "</strong>." +
      "</li></ul>";

    var aviso = "";
    var tipo = "";
    var semEstoque = baixa.filter(function (x) {
      return x.estoque + 1e-9 < x.porUnidade * total;
    });
    var ehFinal = $("apont-final").checked;
    if (total > op.saldo + 1e-9) {
      aviso = "Quantidade (boa + refugo = " + fmt(total) + ") maior que o saldo da operação (" + fmt(op.saldo) + ").";
      tipo = "erro";
    } else if (ehFinal && total < op.saldo - 1e-9 && !dados.regras.permiteFinalParcial) {
      aviso = "Final com quantidade menor que o saldo travou o ERP na base de desenvolvimento: aponte sem “Final” ou informe o saldo todo (" + fmt(op.saldo) + ").";
      tipo = "erro";
    } else if (semEstoque.length) {
      aviso =
        "Estoque insuficiente para baixar: " +
        semEstoque
          .map(function (x) {
            return x.codItem;
          })
          .join(", ") +
        ". O ERP deve recusar (estoque negativo).";
      tipo = "atencao";
    }
    var el = $("apont-aviso");
    el.className = "apont-aviso" + (tipo ? " " + tipo : "");
    el.style.display = aviso ? "" : "none";
    el.textContent = aviso;
    $("apont-btnGravar").disabled = tipo === "erro" || total <= 0;
    desenharComponentes();
  }

  // ---- gravação ---------------------------------------------------------------------------------------
  function corpoDoPainel() {
    var q = num($("apont-qtde").value);
    var r = num($("apont-refugo").value);
    return {
      rotId: opSel,
      qtde: q,
      refugo: r,
      motivoId: r > 0 ? $("apont-motivo").value : "",
      causaId: r > 0 ? $("apont-causa").value : "",
      funcionarioId: $("apont-func").value,
      data: $("apont-data").value,
      final: $("apont-final").checked,
    };
  }
  async function enviar(url, corpo) {
    var res = await window.LoginFocco.fetch(API_BASE + url + "?empresa_id=" + M.empresaId(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
      timeoutMs: 90000,
    });
    var j = await res.json().catch(function () {
      return {};
    });
    return { ok: res.ok, status: res.status, j: j };
  }
  function gravar() {
    var op = operacao(opSel);
    var corpo = corpoDoPainel();
    if (!corpo.funcionarioId) return feedback("Escolha o funcionário que apontou.", true);
    if (corpo.refugo > 0 && !corpo.motivoId) return feedback("Escolha o motivo do refugo.", true);
    if (!corpo.data) return feedback("Informe a data.", true);
    lsSet(chaveFunc(), corpo.funcionarioId);
    var chave = JSON.stringify(corpo);
    if (!ultimoEnvio || ultimoEnvio.chave !== chave) ultimoEnvio = { chave: chave, token: novoToken() };
    corpo.token = ultimoEnvio.token;
    var texto =
      "apontar " +
      fmt(corpo.qtde) +
      (corpo.refugo ? " boas + " + fmt(corpo.refugo) + " de refugo" : "") +
      " na operação " +
      op.seq +
      " " +
      op.descOperacao +
      " da OF " +
      dados.cabecalho.numOrdem +
      (corpo.final ? " (final)" : "");
    $("apont-btnGravar").disabled = true;
    (async function () {
      var s = await window.LoginFocco.garantir({ titulo: "Apontamento de Ordens", texto: "Entre com seu usuário e senha do FoccoERP." });
      if (!s) return;
      if (!window.confirm("Confirma " + texto + " como " + s.login + "? O ERP também baixa os componentes e dá entrada no produto.")) return;
      feedback("Apontando… (o ERP baixa os componentes e dá entrada no estoque)");
      var r = await enviar("/api/apontamento/apontar", corpo);
      if (r.ok) {
        ultimoEnvio = null;
        var o = r.j.ordem || {};
        feedback(
          "Apontado (movimento " + r.j.movtoId + ", lançamento " + r.j.lcto + "). OF: entregue " + fmt(o.qtdeEntregue) + ", pendente " + fmt(o.qtdePendente) + (o.final ? " — OF ENCERRADA." : "."),
        );
        opSel = null;
        finalManual = false;
        await carregar(true);
      } else {
        feedback("Não apontou — " + ((r.j && r.j.detail) || "erro " + r.status), true);
        $("apont-btnGravar") && ($("apont-btnGravar").disabled = false);
      }
    })()
      .catch(function (e) {
        if (!e || !e.cancelado) feedback((e && e.message) || "Erro ao apontar.", true);
        if ($("apont-btnGravar")) $("apont-btnGravar").disabled = false;
      })
      .then(function () {
        if ($("apont-btnGravar")) $("apont-btnGravar").disabled = false;
      });
  }
  function estornar(movtoId) {
    var h = (dados.historico || []).filter(function (x) {
      return x.movtoId === movtoId;
    })[0];
    if (!h) return;
    (async function () {
      var s = await window.LoginFocco.garantir({ titulo: "Estornar apontamento", texto: "Entre com seu usuário e senha do FoccoERP." });
      if (!s) return;
      if (
        !window.confirm(
          "ESTORNAR o apontamento de " +
            fmt(h.qtde) +
            " (operação " +
            h.seq +
            ", " +
            h.data +
            ") da OF " +
            dados.cabecalho.numOrdem +
            " como " +
            s.login +
            "? Isso desfaz a entrada do produto, a baixa dos componentes e apaga o apontamento.",
        )
      )
        return;
      feedback("Estornando…");
      var r = await enviar("/api/apontamento/estornar", { movtoId: movtoId });
      if (r.ok) {
        feedback("Apontamento " + movtoId + " estornado.");
        await carregar(true);
      } else {
        feedback("Não estornou — " + ((r.j && r.j.detail) || "erro " + r.status), true);
      }
    })().catch(function (e) {
      if (!e || !e.cancelado) feedback((e && e.message) || "Erro ao estornar.", true);
    });
  }

  // ---- ciclo de vida ----------------------------------------------------------------------------------
  function montar() {
    M = window.Mazi;
    $("apont-btnVoltar").addEventListener("click", voltar);
    $("apont-btnBuscar").addEventListener("click", function () {
      esconderSug();
      carregar(false);
    });
    var campo = $("apont-ordem");
    listaSug = document.createElement("div");
    listaSug.style.cssText =
      "display:none;position:absolute;top:100%;left:0;right:0;z-index:20;background:var(--card);" +
      "border:1px solid var(--border);border-radius:6px;margin-top:4px;max-height:260px;overflow-y:auto;box-shadow:0 4px 12px rgba(0,0,0,.35)";
    campo.parentNode.appendChild(listaSug);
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
      } else if (ev.key === "Escape") esconderSug();
    });
    window.LoginFocco.chip($("apont-focco"));

    $("apont-tbOper").addEventListener("click", function (ev) {
      var b = ev.target.closest(".apont-btnAp");
      if (!b) return;
      opSel = Number(b.getAttribute("data-rot"));
      finalManual = false;
      ultimoEnvio = null;
      $("apont-painel").style.display = "none"; // força o painel a recomeçar com os padrões da operação
      desenhar();
      $("apont-painel").scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    $("apont-tbHist").addEventListener("click", function (ev) {
      var b = ev.target.closest(".apont-btnEst");
      if (b) estornar(Number(b.getAttribute("data-movto")));
    });
    var painel = $("apont-painel");
    painel.addEventListener("input", function (ev) {
      if (ev.target.id === "apont-final") finalManual = true;
      atualizarPainel();
    });
    painel.addEventListener("change", function (ev) {
      if (ev.target.id === "apont-final") finalManual = true;
      atualizarPainel();
    });
    painel.addEventListener("click", function (ev) {
      if (ev.target.closest("#apont-btnGravar")) gravar();
      else if (ev.target.closest("#apont-btnCancelar")) {
        opSel = null;
        desenhar();
      }
    });
    montado = true;
    desenhar();
  }
  function abrir() {
    if (!montado) montar();
    $("relatorios-hub").style.display = "none";
    $("relatorios-apontamento").style.display = "block";
    $("apont-ordem").focus();
  }
  function voltar() {
    token++;
    esconderSug();
    feedback("");
    $("relatorios-apontamento").style.display = "none";
    $("relatorios-hub").style.display = "block";
  }
  return { abrir: abrir, voltar: voltar };
})();

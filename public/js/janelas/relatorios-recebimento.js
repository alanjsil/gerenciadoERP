window.RelatorioRecebimento = (function () {
  "use strict";
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var LOTE = 200;
  var MAX_URL = 1800;
  var OPC_SENHA = { chave: "recebimento", ttlMs: 60 * 60 * 1000 };
  var EPS = 1e-9;
  var M = null;
  var EMPRESA_ID = null;
  var montado = !1;
  var token = 0;
  // S.editar: modal em modo edicao (senha ja validada). S.editando: id da chegada em correcao (null = nova chegada).
  var S = { linhas: [], marc: {}, flags: [], destinatarios: [], filtradas: [], mostrar: LOTE, atual: null, editar: !1, editando: null, usuarioLogin: "" };
  function $(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    return M.esc(s === null || s === undefined ? "" : s);
  }
  function escA(s) {
    return esc(s).replace(/"/g, "&quot;");
  }
  function fmtq(v) {
    return v == null ? "" : Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 3 });
  }
  function semAcento(s) {
    return String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "");
  }
  function feedback(texto, erro) {
    var el = $("receb-feedback");
    el.textContent = texto || "";
    el.style.color = erro ? "var(--red-soft-text)" : "";
  }
  function injetarEstilo() {
    if ($("receb-estilo")) return;
    var st = document.createElement("style");
    st.id = "receb-estilo";
    st.textContent =
      ".receb-badge{display:inline-block;padding:2px 8px;border-radius:10px;font-size:.78rem;font-weight:600;white-space:nowrap;margin:0 4px 2px 0}" +
      ".receb-f-completo,.receb-f-chegou{background:#d6f5e0;color:#12643a}.receb-f-parcial{background:#fff0c9;color:#7a5200}" +
      ".receb-f-divergente{background:#ffe0c2;color:#8a3d00}.receb-f-recusado{background:#fbd5d5;color:#8f1d1d}" +
      ".receb-f-avariado{background:#e6d9f5;color:#4a2a7a}.receb-enviado{opacity:.75;font-size:.72rem;margin-left:4px}" +
      ".receb-l-completo td:first-child{box-shadow:inset 4px 0 0 #2e9e5b}.receb-l-parcial td:first-child{box-shadow:inset 4px 0 0 #d9a000}" +
      ".receb-l-recusado td:first-child{box-shadow:inset 4px 0 0 #d64545}" +
      ".receb-chegada{font-weight:700;white-space:nowrap}.receb-chegada small{display:block;font-weight:400;opacity:.7;text-transform:capitalize}" +
      ".receb-recebido{white-space:nowrap;font-weight:600}.receb-recebido small{display:block;font-weight:400;opacity:.75}" +
      ".receb-atrasado{color:var(--red-soft-text);font-weight:600}.receb-flags{display:flex;flex-wrap:wrap;gap:8px 18px;margin:4px 0 16px}" +
      ".receb-flags label{cursor:pointer;display:flex;align-items:center;gap:6px;font-size:1rem}" +
      ".receb-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px 18px}.receb-campo{display:flex;flex-direction:column;gap:5px}" +
      ".receb-campo.cheio{grid-column:1/-1}.receb-campo label{font-size:.85rem;font-weight:600}" +
      ".receb-campo input{width:100%;box-sizing:border-box;min-height:42px;padding:8px 12px;font-size:1rem;border:1px solid var(--border-color,#c8ced8);border-radius:8px;background:var(--input-bg,transparent);color:inherit}" +
      ".receb-prog{margin:8px 0 14px;padding:10px 14px;border-radius:8px;border:1px solid var(--border-color,#c8ced8);font-weight:600}" +
      ".receb-barra{height:8px;border-radius:4px;background:rgba(128,128,128,.25);margin-top:8px;overflow:hidden}.receb-barra>div{height:100%;background:#2e9e5b}" +
      ".receb-hist{width:100%;border-collapse:collapse;font-size:.88rem;margin-bottom:16px}.receb-hist th,.receb-hist td{padding:5px 8px;border-bottom:1px solid rgba(128,128,128,.25);text-align:left}" +
      ".receb-subtitulo{font-weight:700;margin:6px 0 8px}.receb-mini{padding:2px 8px;font-size:.78rem}" +
      "@media(max-width:640px){.receb-grid{grid-template-columns:1fr}}" +
      ".receb-mais{text-align:center;padding:12px}";
    document.head.appendChild(st);
  }
  async function requisitar(url, opcoes) {
    var res = await M.fetchComTimeout(url, opcoes);
    var corpo;
    try {
      corpo = await res.json();
    } catch (e) {
      corpo = null;
    }
    if (!res.ok) {
      var msg = corpo && corpo.detail;
      if (msg && typeof msg !== "string") msg = JSON.stringify(msg);
      var erro = new Error(msg || "HTTP " + res.status);
      erro.senhaInvalida = res.status === 401;
      throw erro;
    }
    if (corpo === null) throw new Error("Resposta inválida do servidor.");
    return corpo;
  }
  function url(rota, extra) {
    return API_BASE + rota + "?empresa_id=" + encodeURIComponent(String(EMPRESA_ID)) + (extra || "");
  }
  function achatar(pedidos) {
    var linhas = [];
    (pedidos || []).forEach(function (p) {
      (p.itens || []).forEach(function (it) {
        var pend = (Number(it.qtde) || 0) - (Number(it.qtdAtendida) || 0) - (Number(it.qtdCancelada) || 0);
        linhas.push({
          chave: p.id + ":" + it.numItem,
          pedidoId: p.id,
          numItem: it.numItem,
          numPedido: p.numPedido,
          fornecedor: p.cliente || "",
          dtEmissao: p.dtEmissao || "",
          dtEntrega: it.dtEntrega || "",
          ts: it.dtEntregaTs == null ? null : Number(it.dtEntregaTs),
          codigo: it.codigo || "",
          descricao: it.descricao || "",
          unidade: it.unidade || "",
          pend: pend,
          busca: semAcento([p.numPedido, p.cliente, it.codigo, it.descricao, it.obs].join(" ")),
        });
      });
    });
    linhas.sort(function (a, b) {
      return (a.ts == null ? Infinity : a.ts) - (b.ts == null ? Infinity : b.ts) || String(a.numPedido).localeCompare(String(b.numPedido));
    });
    return linhas;
  }
  function hojeISO() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function inicioHoje() {
    var d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  function isoParaTs(iso, fimDia) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    if (!m) return null;
    return new Date(+m[1], +m[2] - 1, +m[3], fimDia ? 23 : 0, fimDia ? 59 : 0, fimDia ? 59 : 0).getTime();
  }
  function dataBR(iso) {
    var p = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
    return p ? p[3] + "/" + p[2] + "/" + p[1] : iso || "";
  }
  function diaSemana(iso) {
    var p = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
    return p ? new Date(+p[1], +p[2] - 1, +p[3]).toLocaleDateString("pt-BR", { weekday: "long" }) : "";
  }
  function rotuloFlag(id) {
    for (var i = 0; i < S.flags.length; i++) if (S.flags[i].id === id) return S.flags[i].label;
    return id;
  }
  function ordenarRecs(recs) {
    return recs.slice().sort(function (a, b) {
      return String(a.dtChegada || "").localeCompare(String(b.dtChegada || "")) || String(a.criadoEm || "").localeCompare(String(b.criadoEm || ""));
    });
  }
  // Resumo de um item: soma das chegadas (recusado nao conta) contra a quantidade base.
  function resumo(l) {
    var item = S.marc[l.chave];
    var recs = item ? item.recebimentos || [] : [];
    var base = item && item.qtdeBase ? Number(item.qtdeBase) : l.pend;
    var recebido = 0;
    var recusado = 0;
    var problemas = 0;
    var ultima = "";
    var envPend = 0;
    recs.forEach(function (r) {
      var q = Number(r.qtd) || 0;
      if (r.flag === "recusado") recusado += q;
      else recebido += q;
      if (r.flag === "divergente" || r.flag === "avariado") problemas++;
      if ((r.dtChegada || "") > ultima) ultima = r.dtChegada || "";
      if (!r.enviadoEm) envPend++;
    });
    var status = "";
    if (recs.length) status = recebido >= base - EPS && recebido > 0 ? "completo" : recebido > 0 ? "parcial" : "recusado";
    return { item: item, recs: recs, base: base, recebido: recebido, recusado: recusado, faltam: Math.max(base - recebido, 0), problemas: problemas, ultima: ultima, status: status, envPend: envPend };
  }
  function badge(r) {
    if (!r.recs.length) return '<span style="opacity:.55">—</span>';
    var rot = { completo: "Completo", parcial: "Parcial", recusado: "Recusado" }[r.status];
    var html = '<span class="receb-badge receb-f-' + r.status + '">' + rot + "</span>";
    var contagem = { divergente: 0, avariado: 0 };
    r.recs.forEach(function (x) {
      if (contagem[x.flag] !== undefined) contagem[x.flag]++;
    });
    if (contagem.divergente) html += '<span class="receb-badge receb-f-divergente">Divergente' + (contagem.divergente > 1 ? " ×" + contagem.divergente : "") + "</span>";
    if (contagem.avariado) html += '<span class="receb-badge receb-f-avariado">Avariado' + (contagem.avariado > 1 ? " ×" + contagem.avariado : "") + "</span>";
    if (r.status !== "recusado" && r.recusado > 0) html += '<span class="receb-badge receb-f-recusado">Recusado ' + fmtq(r.recusado) + "</span>";
    html += r.envPend === 0 ? '<span class="receb-enviado" title="Todas as chegadas já foram enviadas por e-mail"><i class="fa-solid fa-envelope-circle-check"></i></span>' : "";
    return html;
  }
  function celulaRecebido(l, r) {
    if (!r.recs.length) return '<span style="opacity:.55">—</span>';
    var extra = r.faltam > EPS ? "faltam " + fmtq(r.faltam) : r.recebido > r.base + EPS ? "acima do pedido" : "";
    return '<span class="receb-recebido">' + fmtq(r.recebido) + " / " + fmtq(r.base) + " " + esc(l.unidade) + (extra ? "<small>" + extra + "</small>" : "") + "</span>";
  }
  function celulaChegada(r) {
    if (!r.ultima) return '<span style="opacity:.55">—</span>';
    var mais = r.recs.length > 1 ? " · " + r.recs.length + " chegadas" : "";
    return '<span class="receb-chegada">' + dataBR(r.ultima) + "<small>" + esc(diaSemana(r.ultima)) + mais + "</small></span>";
  }
  function contarEnvio() {
    var n = 0;
    Object.keys(S.marc).forEach(function (k) {
      (S.marc[k].recebimentos || []).forEach(function (r) {
        if (!r.enviadoEm) n++;
      });
    });
    return n;
  }
  function atualizarBotaoEmail() {
    var n = contarEnvio();
    $("receb-qtdEmail").textContent = String(n);
    var btn = $("receb-btnEmail");
    btn.disabled = n === 0;
    btn.title = "Abre o e-mail para: " + S.destinatarios.join(", ");
  }
  function filtrar() {
    var termo = semAcento($("receb-busca").value.trim());
    var situacao = $("receb-situacao").value;
    var de = isoParaTs($("receb-de").value, !1);
    var ate = isoParaTs($("receb-ate").value, !0);
    S.filtradas = S.linhas.filter(function (l) {
      if (termo && l.busca.indexOf(termo) === -1) return !1;
      var r = resumo(l);
      if (situacao === "pend" && r.recs.length) return !1;
      if (situacao === "marc" && !r.recs.length) return !1;
      if (situacao === "parcial" && r.status !== "parcial") return !1;
      if (situacao === "completo" && r.status !== "completo") return !1;
      if (situacao === "problema" && !(r.problemas || r.recusado > 0)) return !1;
      if (situacao === "naoenv" && !r.envPend) return !1;
      if (de != null && (l.ts == null || l.ts < de)) return !1;
      if (ate != null && (l.ts == null || l.ts > ate)) return !1;
      return !0;
    });
    S.mostrar = LOTE;
    desenhar();
  }
  function desenhar() {
    var hoje = inicioHoje();
    var comRec = 0;
    S.linhas.forEach(function (l) {
      if (S.marc[l.chave]) comRec++;
    });
    $("receb-info").textContent =
      S.filtradas.length.toLocaleString("pt-BR") +
      " de " +
      S.linhas.length.toLocaleString("pt-BR") +
      " itens em aberto · " +
      comRec +
      " com recebimento · " +
      contarEnvio() +
      " chegada(s) aguardando e-mail";
    atualizarBotaoEmail();
    var corpo = $("receb-conteudo");
    if (!S.filtradas.length) {
      corpo.innerHTML = '<div class="est-aviso">Nenhum item encontrado com esses filtros.</div>';
      return;
    }
    var html =
      '<table class="tabela-grupos"><thead><tr><th>Entrega</th><th>Pedido</th><th>Fornecedor</th><th>Código</th><th>Descrição</th><th>Un.</th><th>Qtd. pendente</th><th>Recebido</th><th>Situação</th><th>Dia da chegada</th><th></th></tr></thead><tbody>';
    S.filtradas.slice(0, S.mostrar).forEach(function (l) {
      var r = resumo(l);
      var atrasado = l.ts != null && l.ts < hoje && !r.recs.length;
      html +=
        '<tr data-chave="' +
        escA(l.chave) +
        '"' +
        (r.status ? ' class="receb-l-' + r.status + '"' : "") +
        ' style="cursor:pointer">' +
        "<td" +
        (atrasado ? ' class="receb-atrasado"' : "") +
        ">" +
        esc(l.dtEntrega) +
        "</td>" +
        "<td>" +
        esc(l.numPedido) +
        "</td>" +
        "<td>" +
        esc(l.fornecedor) +
        "</td>" +
        "<td>" +
        esc(l.codigo) +
        "</td>" +
        "<td>" +
        esc(l.descricao) +
        "</td>" +
        "<td>" +
        esc(l.unidade) +
        "</td>" +
        '<td style="text-align:right">' +
        fmtq(l.pend) +
        "</td>" +
        "<td>" +
        celulaRecebido(l, r) +
        "</td>" +
        "<td>" +
        badge(r) +
        "</td>" +
        "<td>" +
        celulaChegada(r) +
        "</td>" +
        '<td><button class="btn-secundario" type="button" data-acao="marcar"><i class="fa-solid fa-flag"></i> ' +
        (r.recs.length ? "Nova chegada" : "Marcar") +
        "</button></td></tr>";
    });
    html += "</tbody></table>";
    if (S.filtradas.length > S.mostrar) {
      html +=
        '<div class="receb-mais"><button class="btn-limpar" id="receb-btnMais" type="button">Mostrar mais (' + (S.filtradas.length - S.mostrar).toLocaleString("pt-BR") + " restantes)</button></div>";
    }
    corpo.innerHTML = html;
  }
  function linhaPorChave(chave) {
    for (var i = 0; i < S.linhas.length; i++) if (S.linhas[i].chave === chave) return S.linhas[i];
    return null;
  }
  async function login() {
    return M.comSenha(
      "Recebimento de Material",
      "Digite a sua senha para registrar recebimentos.",
      async function (senha) {
        var d = await requisitar(url("/api/recebimento/login"), { headers: { "X-Senha-Recebimento": senha } });
        S.usuarioLogin = d.usuario || "";
        return d;
      },
      OPC_SENHA,
    );
  }
  function recAtual(l) {
    var r = resumo(l);
    for (var i = 0; i < r.recs.length; i++) if (r.recs[i].id === S.editando) return r.recs[i];
    return null;
  }
  // Monta o conteudo do modal a partir de S.atual / S.editar / S.editando (sem ir ao servidor).
  function renderModal(msg) {
    var l = S.atual;
    var r = resumo(l);
    $("receb-modalTitulo").innerHTML = '<i class="fa-solid fa-flag" style="color: var(--accent)"></i> Pedido ' + esc(l.numPedido) + " — " + esc(l.codigo);
    var html = '<p style="margin-bottom:6px"><b>' + esc(l.descricao) + "</b><br>" + esc(l.fornecedor) + " · pendente no ERP: " + fmtq(l.pend) + " " + esc(l.unidade) + "</p>";
    if (r.recs.length) {
      var pct = r.base > 0 ? Math.min(100, (r.recebido / r.base) * 100) : 0;
      html +=
        '<div class="receb-prog">Recebido ' +
        fmtq(r.recebido) +
        " de " +
        fmtq(r.base) +
        " " +
        esc(l.unidade) +
        (r.faltam > EPS ? " · faltam " + fmtq(r.faltam) : r.recebido > r.base + EPS ? " · acima do pedido" : " · completo") +
        '<div class="receb-barra"><div style="width:' +
        pct +
        '%"></div></div></div>';
      html +=
        '<div class="receb-subtitulo">Chegadas registradas</div><table class="receb-hist"><thead><tr><th>Dia</th><th>Qtd.</th><th>Situação</th><th>NF</th><th>Transportadora</th><th>Por</th><th></th>' +
        (S.editar ? "<th></th>" : "") +
        "</tr></thead><tbody>";
      ordenarRecs(r.recs).forEach(function (x) {
        html +=
          "<tr><td>" +
          dataBR(x.dtChegada) +
          " <small style='opacity:.7;text-transform:capitalize'>" +
          esc(diaSemana(x.dtChegada)) +
          "</small></td><td>" +
          fmtq(x.qtd) +
          "</td>" +
          '<td><span class="receb-badge receb-f-' +
          escA(x.flag) +
          '">' +
          esc(rotuloFlag(x.flag)) +
          "</span></td><td>" +
          esc(x.nf || "") +
          "</td><td>" +
          esc(x.transportadora || "") +
          "</td><td>" +
          esc(x.usuario || "") +
          "</td>" +
          "<td>" +
          (x.enviadoEm ? '<i class="fa-solid fa-envelope-circle-check" title="Enviada por e-mail em ' + escA(String(x.enviadoEm).replace("T", " ")) + '"></i>' : "") +
          "</td>" +
          (S.editar ? '<td><button class="btn-secundario receb-mini" type="button" data-rec-editar="' + escA(x.id) + '">Corrigir</button></td>' : "") +
          "</tr>";
        if (x.obs) html += '<tr><td></td><td colspan="' + (S.editar ? 7 : 6) + '" style="opacity:.8">' + esc(x.obs) + "</td></tr>";
      });
      html += "</tbody></table>";
    } else if (!S.editar) {
      html += '<div class="est-aviso">Nenhuma chegada registrada para este item.</div>';
    }
    if (S.editar) {
      var x = recAtual(l) || {};
      var faltam = r.faltam > EPS ? r.faltam : "";
      html +=
        '<div class="receb-subtitulo">' +
        (S.editando ? "Corrigindo chegada de " + dataBR(x.dtChegada) + ' <button class="btn-secundario receb-mini" type="button" data-rec-nova="1">Nova chegada</button>' : "Nova chegada") +
        "</div>";
      html += '<div class="receb-flags">';
      S.flags.forEach(function (f) {
        html += '<label><input type="radio" name="receb-flag" value="' + escA(f.id) + '"' + ((x.flag || "chegou") === f.id ? " checked" : "") + " /> " + esc(f.label) + "</label>";
      });
      html += "</div>";
      html += '<div class="receb-grid">';
      html +=
        '<div class="receb-campo"><label for="receb-qtd">Quantidade desta chegada</label><input type="number" id="receb-qtd" min="0" step="any" value="' +
        escA(S.editando ? x.qtd : faltam) +
        '" /></div>';
      html += '<div class="receb-campo"><label for="receb-dtChegada">Dia da chegada</label><input type="date" id="receb-dtChegada" value="' + escA(x.dtChegada || hojeISO()) + '" /></div>';
      html += '<div class="receb-campo"><label for="receb-nf">Nota fiscal</label><input type="text" id="receb-nf" maxlength="40" value="' + escA(x.nf || "") + '" /></div>';
      html +=
        '<div class="receb-campo"><label for="receb-transportadora">Transportadora</label><input type="text" id="receb-transportadora" maxlength="80" value="' +
        escA(x.transportadora || "") +
        '" /></div>';
      html += '<div class="receb-campo cheio"><label for="receb-obs">Observação</label><input type="text" id="receb-obs" maxlength="300" value="' + escA(x.obs || "") + '" /></div>';
      html +=
        '<div class="receb-campo cheio"><label for="receb-usuario">Seu nome</label><input type="text" id="receb-usuario" maxlength="60" value="' +
        escA(S.editando ? x.usuario || S.usuarioLogin : S.usuarioLogin) +
        '" /></div>';
      html += "</div>";
    }
    html += '<p id="receb-modalFeedback" style="color:var(--red-soft-text);font-size:.85rem;margin-top:10px">' + esc(msg || "") + "</p>";
    $("receb-modalBody").innerHTML = html;
    $("receb-modalRemover").style.display = S.editar && S.editando ? "" : "none";
    $("receb-modalRemover").textContent = "Excluir esta chegada";
    $("receb-modalSalvar").style.display = S.editar ? "" : "none";
    $("receb-modalSalvar").textContent = S.editando ? "Salvar correção" : "Registrar chegada";
    $("receb-modalEditar").style.display = S.editar ? "none" : "";
  }
  // editar=false: so visualiza (qualquer um, sem senha). editar=true: pede a senha (login) e libera o formulario.
  async function abrirModal(chave, editar) {
    var l = linhaPorChave(chave);
    if (!l) return;
    if (editar) {
      var ok;
      try {
        ok = await login();
      } catch (e) {
        feedback("Erro ao validar a senha: " + e.message, !0);
        return;
      }
      if (!ok) return;
    }
    S.atual = l;
    S.editar = !!editar;
    S.editando = null;
    renderModal();
    $("receb-modalFlag").classList.add("aberto");
  }
  function fecharModal() {
    $("receb-modalFlag").classList.remove("aberto");
    S.atual = null;
    S.editar = !1;
    S.editando = null;
  }
  function msgModal(texto) {
    var fb = $("receb-modalFeedback");
    if (fb) fb.textContent = texto || "";
  }
  async function salvarChegada() {
    var l = S.atual;
    if (!l || !S.editar) return;
    var radio = document.querySelector('input[name="receb-flag"]:checked');
    var qtd = $("receb-qtd").value;
    if (!radio) return msgModal("Escolha uma situação.");
    if (!qtd || Number(qtd) <= 0) return msgModal("Informe a quantidade desta chegada.");
    if (!$("receb-dtChegada").value) return msgModal("Informe o dia da chegada.");
    var corpo = {
      pedidoId: l.pedidoId,
      numItem: l.numItem,
      recId: S.editando || "",
      flag: radio.value,
      qtd: qtd,
      dtChegada: $("receb-dtChegada").value,
      nf: $("receb-nf").value,
      transportadora: $("receb-transportadora").value,
      obs: $("receb-obs").value,
      usuario: $("receb-usuario").value.trim(),
      numPedido: l.numPedido,
      fornecedor: l.fornecedor,
      codigo: l.codigo,
      descricao: l.descricao,
      unidade: l.unidade,
      qtdeBase: l.pend,
    };
    $("receb-modalSalvar").disabled = !0;
    try {
      var resp = await M.comSenha(
        "Recebimento de Material",
        "Digite a sua senha para salvar.",
        function (senha) {
          return requisitar(url("/api/recebimento/recebimento"), { method: "PUT", headers: { "Content-Type": "application/json", "X-Senha-Recebimento": senha }, body: JSON.stringify(corpo) });
        },
        OPC_SENHA,
      );
      if (!resp) return;
      S.marc[l.chave] = resp.marcacao;
      S.editando = null;
      renderModal("Chegada salva.");
      filtrar();
    } catch (e) {
      msgModal("Erro ao salvar: " + e.message);
    } finally {
      $("receb-modalSalvar").disabled = !1;
    }
  }
  async function excluirChegada() {
    var l = S.atual;
    if (!l || !S.editar || !S.editando) return;
    if (!window.confirm("Excluir esta chegada?")) return;
    try {
      var resp = await M.comSenha(
        "Recebimento de Material",
        "Digite a sua senha para excluir.",
        function (senha) {
          return requisitar(
            url("/api/recebimento/recebimento", "&pedido_id=" + encodeURIComponent(l.pedidoId) + "&num_item=" + encodeURIComponent(l.numItem) + "&rec_id=" + encodeURIComponent(S.editando)),
            { method: "DELETE", headers: { "X-Senha-Recebimento": senha } },
          );
        },
        OPC_SENHA,
      );
      if (!resp) return;
      if (resp.marcacao) S.marc[l.chave] = resp.marcacao;
      else delete S.marc[l.chave];
      S.editando = null;
      renderModal("Chegada excluída.");
      filtrar();
    } catch (e) {
      msgModal("Erro ao excluir: " + e.message);
    }
  }
  // ---- e-mail (mailto:) -------------------------------------------------------------------------
  function chegadasPendentes() {
    // [{chave, item, rec, acum}] das chegadas ainda nao enviadas; acum = recebido acumulado ate cada chegada.
    var lista = [];
    Object.keys(S.marc).forEach(function (k) {
      var item = S.marc[k];
      var acum = 0;
      ordenarRecs(item.recebimentos || []).forEach(function (r) {
        if (r.flag !== "recusado") acum += Number(r.qtd) || 0;
        if (!r.enviadoEm) lista.push({ chave: k, item: item, rec: r, acum: acum });
      });
    });
    return lista;
  }
  function montarEmail(pend) {
    var porFlag = {};
    pend.forEach(function (p) {
      (porFlag[p.rec.flag] = porFlag[p.rec.flag] || []).push(p);
    });
    var linhas = [];
    S.flags.forEach(function (f) {
      var itens = porFlag[f.id];
      if (!itens) return;
      itens.sort(function (a, b) {
        return String(a.item.numPedido).localeCompare(String(b.item.numPedido)) || a.item.numItem - b.item.numItem;
      });
      linhas.push("== " + f.label + " (" + itens.length + ") ==");
      itens.forEach(function (p) {
        var i = p.item;
        var r = p.rec;
        var partes = [
          "Pedido " + i.numPedido,
          i.fornecedor,
          i.codigo + " - " + i.descricao,
          (r.flag === "recusado" ? "recusado " : "+") + fmtq(r.qtd) + " " + i.unidade + " em " + dataBR(r.dtChegada),
        ];
        if (r.flag !== "recusado") partes.push("acumulado " + fmtq(p.acum) + " de " + fmtq(i.qtdeBase));
        if (r.nf) partes.push("NF " + r.nf);
        if (r.transportadora) partes.push("transp. " + r.transportadora);
        if (r.obs) partes.push(r.obs);
        if (r.usuario) partes.push("por " + r.usuario);
        linhas.push(partes.join(" | "));
      });
      linhas.push("");
    });
    return { assunto: "Recebimento de material - " + pend.length + " chegada(s)", linhas: linhas };
  }
  function urlMailto(assunto, linhas) {
    return "mailto:" + S.destinatarios.join(",") + "?subject=" + encodeURIComponent(assunto) + "&body=" + encodeURIComponent(linhas.join("\r\n"));
  }
  async function enviarEmail() {
    var pend = chegadasPendentes();
    if (!pend.length) return;
    var e = montarEmail(pend);
    var completo = e.linhas.join("\n");
    var linhas = e.linhas.slice();
    var cortou = !1;
    // clientes de e-mail costumam limitar o mailto: a ~2000 caracteres
    while (urlMailto(e.assunto, linhas).length > MAX_URL && linhas.length > 1) {
      linhas.pop();
      cortou = !0;
    }
    if (cortou) {
      linhas.push("(...lista cortada pelo limite do mailto: o texto completo foi copiado, cole aqui com Ctrl+V)");
      try {
        await navigator.clipboard.writeText(completo);
      } catch (err) {}
    }
    feedback(cortou ? "Lista longa: o texto completo foi copiado para a área de transferência." : "");
    window.location.href = urlMailto(e.assunto, linhas);
    setTimeout(async function () {
      if (!window.confirm("O e-mail abriu no seu programa de e-mail?\n\nDepois de ENVIAR, clique em OK para marcar estas " + pend.length + " chegada(s) como enviadas. Cancele para manter pendentes."))
        return;
      try {
        var itens = pend.map(function (p) {
          return { chave: p.chave, recId: p.rec.id };
        });
        await M.comSenha(
          "Recebimento de Material",
          "Digite a sua senha para confirmar o envio.",
          function (senha) {
            return requisitar(url("/api/recebimento/marcar-enviado"), {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Senha-Recebimento": senha },
              body: JSON.stringify({ itens: itens }),
            });
          },
          OPC_SENHA,
        );
        var dados = await requisitar(url("/api/recebimento/marcacoes"));
        S.marc = dados.marcacoes || {};
        filtrar();
      } catch (err) {
        feedback("Falha ao marcar como enviado: " + err.message, !0);
      }
    }, 1200);
  }
  // ---- carga / eventos ----------------------------------------------------------------------------
  async function carregar() {
    var meu = ++token;
    feedback("");
    $("receb-conteudo").innerHTML = '<div class="est-aviso"><i class="fa-solid fa-spinner fa-spin"></i> Carregando pedidos de compra...</div>';
    try {
      var r = await Promise.all([requisitar(url("/api/pedidos-compra/listar")), requisitar(url("/api/recebimento/marcacoes"))]);
      if (meu !== token) return;
      S.linhas = achatar(r[0].pedidos);
      S.marc = r[1].marcacoes || {};
      S.flags = r[1].flags || [];
      S.destinatarios = r[1].destinatarios || [];
      var sel = $("receb-situacao");
      var valor = sel.value;
      sel.innerHTML =
        '<option value="">Todas</option><option value="pend">Sem recebimento</option><option value="marc">Com recebimento</option><option value="parcial">Parcial</option><option value="completo">Completo</option><option value="problema">Com divergência/avaria/recusa</option><option value="naoenv">Com chegada sem e-mail enviado</option>';
      sel.value = valor || "";
      filtrar();
    } catch (e) {
      if (meu !== token) return;
      $("receb-conteudo").innerHTML = '<div class="est-aviso est-erro"><i class="fa-solid fa-triangle-exclamation"></i> ' + esc(e.message) + "</div>";
    }
  }
  function limpar() {
    $("receb-busca").value = "";
    $("receb-situacao").value = "";
    $("receb-de").value = "";
    $("receb-ate").value = "";
    filtrar();
  }
  function montar() {
    M = window.Mazi;
    EMPRESA_ID = M.empresaId();
    injetarEstilo();
    $("receb-btnVoltar").addEventListener("click", voltar);
    $("receb-btnAtualizar").addEventListener("click", carregar);
    $("receb-btnEmail").addEventListener("click", enviarEmail);
    $("receb-btnLimpar").addEventListener("click", limpar);
    $("receb-busca").addEventListener("input", filtrar);
    ["receb-situacao", "receb-de", "receb-ate"].forEach(function (id) {
      $(id).addEventListener("change", filtrar);
    });
    // clicar na linha so visualiza; a senha so e pedida pelo botao "Marcar"/"Nova chegada" e pelas acoes de edicao.
    $("receb-conteudo").addEventListener("click", function (e) {
      if (e.target.closest("#receb-btnMais")) {
        S.mostrar += LOTE;
        desenhar();
        return;
      }
      var tr = e.target.closest("tr[data-chave]");
      if (tr) abrirModal(tr.getAttribute("data-chave"), !!e.target.closest('[data-acao="marcar"]'));
    });
    $("receb-fecharModal").addEventListener("click", fecharModal);
    $("receb-modalFlag").addEventListener("click", function (e) {
      if (e.target === e.currentTarget) fecharModal();
    });
    $("receb-modalEditar").addEventListener("click", function () {
      if (S.atual) abrirModal(S.atual.chave, !0);
    });
    $("receb-modalSalvar").addEventListener("click", salvarChegada);
    $("receb-modalRemover").addEventListener("click", excluirChegada);
    $("receb-modalBody").addEventListener("click", function (e) {
      var b = e.target.closest("[data-rec-editar]");
      if (b && S.editar) {
        S.editando = b.getAttribute("data-rec-editar");
        renderModal();
        return;
      }
      if (e.target.closest("[data-rec-nova]") && S.editar) {
        S.editando = null;
        renderModal();
      }
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && $("receb-modalFlag").classList.contains("aberto")) fecharModal();
    });
    montado = !0;
  }
  function abrir() {
    if (!montado) montar();
    $("relatorios-hub").style.display = "none";
    $("relatorios-recebimento").style.display = "block";
    carregar();
  }
  function voltar() {
    token++;
    fecharModal();
    $("receb-conteudo").innerHTML = "";
    $("receb-info").textContent = "";
    feedback("");
    $("relatorios-recebimento").style.display = "none";
    $("relatorios-hub").style.display = "block";
  }
  return { abrir: abrir, voltar: voltar };
})();

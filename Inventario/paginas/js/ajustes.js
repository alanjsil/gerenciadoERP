"use strict";
// Aba "Ajustes no Focco": transferencias entre almoxarifados e acerto para mais, a partir do resultado da contagem.
// Usa os helpers de inventario.js ($, el, api, tabela, fmt, mensagem, etiqueta, empNome, depLabel, eu, dados).
(function () {
  let plano = null;
  const marcados = new Set();
  const chave = (i) => i.codItem + "\u0001" + i.mascara;
  const podeMarcar = (i) => i.movimentos.length && !i.bloqueio && !i.jaAjustado;

  function nomeEmp(id) {
    return typeof empNome === "function" ? empNome(id) : String(id);
  }
  function dep(emp, cod) {
    return typeof depLabel === "function" ? depLabel(emp, cod) : String(cod);
  }

  function montarEmpresas() {
    const sel = $("ajEmpresa");
    const ids = [1, 3, 5];
    const atual = sel.value;
    const chaveSel = ids.map(nomeEmp).join(";");
    if (sel.dataset.pronto === chaveSel) return;
    sel.replaceChildren(...ids.map((id) => el("option", { value: String(id), textContent: nomeEmp(id) })));
    sel.value = atual || "1";
    sel.dataset.pronto = chaveSel;
  }

  function textoMov(m, emp) {
    if (m.tipo === "ACE") return "Acerto +" + fmt(m.qtd) + " no " + dep(emp, m.dep);
    return "Transferir " + fmt(m.qtd) + ": " + m.de + " → " + m.para;
  }

  const MOMENTO = { ANTES: "antes da contagem", DURANTE: "durante a contagem", DEPOIS: "depois da contagem", "SEM CONTAGEM": "sem contagem" };

  function textoMovApos(m) {
    const quando = m.quando.slice(8, 10) + "/" + m.quando.slice(5, 7) + " " + m.quando.slice(11, 16);
    return quando + " · " + (m.es === "E" ? "+" : "−") + fmt(m.qtd) + (m.dep ? " no " + m.dep : "") + " · doc " + (m.doc || "—") + " · " + m.usuario + " · " + MOMENTO[m.momento];
  }

  function situacao(i) {
    if (i.jaAjustado) return etiqueta("já ajustado", "ok");
    if (i.bloqueio) return etiqueta("bloqueado: " + i.bloqueio, "aviso");
    if (!i.movimentos.length) return etiqueta("sobra sem reserva", "aviso");
    return etiqueta("a ajustar", "info");
  }

  function desenharPlano() {
    const p = plano;
    const filtro = ($("ajFiltro").value || "").trim().toLowerCase();
    const itens = p.itens.filter((i) => !filtro || (i.codItem + " " + i.mascara + " " + i.descricao).toLowerCase().includes(filtro));
    const aFazer = p.itens.filter(podeMarcar);
    const nTra = aFazer.reduce((s, i) => s + i.movimentos.filter((m) => m.tipo === "TRA").length, 0);
    const nAce = aFazer.reduce((s, i) => s + i.movimentos.filter((m) => m.tipo === "ACE").length, 0);
    $("ajInfo").textContent =
      "Banco: " +
      p.banco +
      " · saldo congelado em " +
      (p.congeladoEm || "—") +
      " · reserva: " +
      (p.reserva ? "almox " + p.reserva : "nenhuma (só acerto para mais)") +
      " · " +
      aFazer.length +
      " itens a ajustar (" +
      nTra +
      " transferências, " +
      nAce +
      " acertos) · " +
      marcados.size +
      " marcados";
    tabela(
      $("ajTabela"),
      [
        {
          titulo: "✓",
          valor: (i) => {
            const c = el("input", { type: "checkbox", checked: marcados.has(chave(i)), disabled: !podeMarcar(i) });
            c.onchange = () => {
              if (c.checked) marcados.add(chave(i));
              else marcados.delete(chave(i));
              desenharPlano();
            };
            return c;
          },
        },
        { titulo: "Código", valor: (i) => i.codItem },
        { titulo: "Máscara", valor: (i) => (i.mascara === "-" ? "" : i.mascara) },
        { titulo: "Descrição", valor: (i) => i.descricao, desc: true },
        {
          titulo: "ERP → contado",
          valor: (i) =>
            el(
              "div",
              {},
              i.linhas.map((l) => el("div", { textContent: l.dep + ": " + fmt(l.sld) + " → " + (l.final === null ? (l.situacao === "NAO CONTADO" ? "não contado" : "—") : fmt(l.final)) })),
            ),
        },
        { titulo: "Reserva", valor: (i) => (i.reserva ? fmt(i.saldoReserva) : "—"), num: true },
        {
          titulo: "O que será feito",
          valor: (i) =>
            el("div", {}, [
              ...i.movimentos.map((m) => el("div", { textContent: textoMov(m, p.empresa) })),
              ...i.semDestino.map((s) => el("div", { class: "suave", textContent: "Sobra " + fmt(s.qtd) + " no " + s.dep + " (sem reserva: baixar à mão)" })),
              ...(i.movAposCongelamento || []).map((m) => el("div", { class: "suave", textContent: "Movimentado: " + textoMovApos(m) })),
              ...(i.terceiros.length ? [el("div", { class: "suave", textContent: "Terceiros não mexe: " + i.terceiros.join(", ") })] : []),
            ]),
        },
        { titulo: "Situação", valor: situacao },
      ],
      itens,
      "Nenhuma diferença para ajustar nesta empresa.",
    );
    $("ajExecutar").disabled = !marcados.size;
    desenharHistorico();
  }

  function desenharHistorico() {
    const h = (plano && plano.historico) || [];
    tabela(
      $("ajHistorico"),
      [
        { titulo: "Quando", valor: (r) => r.quando },
        { titulo: "Código", valor: (r) => r.codItem },
        { titulo: "Máscara", valor: (r) => (r.mascara === "-" ? "" : r.mascara) },
        { titulo: "Situação", valor: (r) => etiqueta(r.situacao, r.situacao === "OK" ? "ok" : r.situacao === "ERRO" ? "erro" : "aviso") },
        {
          titulo: "Movimentos",
          valor: (r) =>
            el(
              "div",
              {},
              (r.movimentos || []).map((m) => el("div", { textContent: textoMov(m, r.empresa) + " · lanç. " + m.lcto })),
            ),
        },
        { titulo: "Mensagem", valor: (r) => r.mensagem, desc: true },
        { titulo: "Quem", valor: (r) => r.usuarioPortal + " / " + r.usuarioBanco },
        { titulo: "Banco", valor: (r) => r.banco },
      ],
      h,
      "Nenhum ajuste feito ainda.",
    );
  }

  async function calcular() {
    const emp = Number($("ajEmpresa").value);
    $("ajCalcular").disabled = true;
    mensagem($("ajMsg"), "info", "Calculando os ajustes...");
    try {
      plano = await api("/inventario/api/ajustes?empresa=" + emp + "&naoContados=" + ($("ajNaoContados").checked ? 1 : 0));
      marcados.clear();
      $("ajMsg").replaceChildren();
      desenharPlano();
    } catch (e) {
      mensagem($("ajMsg"), "erro", "Falha ao calcular: " + e.message);
    } finally {
      $("ajCalcular").disabled = false;
    }
  }

  function abrirConfirmacao() {
    if (!plano || !marcados.size) return;
    const itens = plano.itens.filter((i) => marcados.has(chave(i)));
    const nTra = itens.reduce((s, i) => s + i.movimentos.filter((m) => m.tipo === "TRA").length, 0);
    const nAce = itens.reduce((s, i) => s + i.movimentos.filter((m) => m.tipo === "ACE").length, 0);
    $("ajResumoConf").textContent =
      "Empresa " +
      nomeEmp(plano.empresa) +
      " · banco " +
      plano.banco +
      ": " +
      itens.length +
      " itens, " +
      nTra +
      " transferências e " +
      nAce +
      " acertos para mais. Data dos movimentos: hoje." +
      " Itens só com a 1ª contagem (2ª copiada) entram como conferidos: confirme que a 2ª contagem terminou.";
    $("ajSenha").value = "";
    $("ajErroConf").textContent = "";
    $("ajDialogo").showModal();
    ($("ajUsuario").value ? $("ajSenha") : $("ajUsuario")).focus();
  }

  async function executar(ev) {
    ev.preventDefault();
    const itens = plano.itens.filter((i) => marcados.has(chave(i))).map((i) => ({ codItem: i.codItem, mascara: i.mascara }));
    const corpo = {
      empresa: plano.empresa,
      itens,
      naoContados: $("ajNaoContados").checked,
      usuario: $("ajUsuario").value.trim(),
      senha: $("ajSenha").value,
    };
    if (!corpo.usuario || !corpo.senha) {
      $("ajErroConf").textContent = "Informe o usuário e a senha do banco.";
      return;
    }
    $("ajConfirmar").disabled = true;
    $("ajErroConf").textContent = "Gravando no Focco... não feche a página.";
    try {
      const r = await api("/inventario/api/ajustes/executar", { method: "POST", body: JSON.stringify(corpo) });
      $("ajSenha").value = "";
      $("ajDialogo").close();
      const erros = r.resultados.filter((x) => x.situacao === "ERRO");
      mensagem(
        $("ajMsg"),
        erros.length ? "aviso" : "ok",
        "Banco " +
          r.banco +
          ": " +
          r.resumo.OK +
          " itens ajustados, " +
          r.resumo.ERRO +
          " com erro, " +
          r.resumo.IGNORADO +
          " ignorados." +
          (erros.length
            ? " Erros: " +
              erros
                .slice(0, 5)
                .map((x) => x.codItem + " (" + x.mensagem + ")")
                .join("; ") +
              (erros.length > 5 ? "..." : "")
            : ""),
      );
      await calcular();
    } catch (e) {
      $("ajSenha").value = "";
      $("ajErroConf").textContent = e.message;
    } finally {
      corpo.senha = "";
      $("ajConfirmar").disabled = false;
    }
  }

  function iniciarAba() {
    if (!$("ajEmpresa")) return;
    const espera = setInterval(() => {
      if (typeof eu === "undefined" || !eu) return;
      clearInterval(espera);
      const pode = !!eu.editar;
      $("abaAjustes").hidden = !pode;
      if (!pode) return;
      montarEmpresas();
    }, 300);
    $("ajCalcular").onclick = calcular;
    $("ajFiltro").oninput = () => plano && desenharPlano();
    $("ajMarcarTodos").onclick = () => {
      if (!plano) return;
      const todos = plano.itens.filter(podeMarcar);
      if (todos.every((i) => marcados.has(chave(i)))) marcados.clear();
      else todos.forEach((i) => marcados.add(chave(i)));
      desenharPlano();
    };
    $("ajExecutar").onclick = abrirConfirmacao;
    $("ajForm").onsubmit = executar;
    $("ajCancelar").onclick = () => {
      $("ajSenha").value = "";
      $("ajDialogo").close();
    };
    $("ajDialogo").addEventListener("close", () => ($("ajSenha").value = ""));
  }
  iniciarAba();
})();

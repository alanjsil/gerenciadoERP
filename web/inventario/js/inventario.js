"use strict";
const $ = (id) => document.getElementById(id);
let senha = sessionStorage.getItem("inv_senha") || "";
let dados = null,
  carregando = false;

// ---- helpers de DOM (nunca innerHTML com dado do servidor) ----------------------------------------------------
function el(tag, props, filhos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === "class") e.className = v;
    else e[k] = v;
  }
  for (const f of [].concat(filhos || [])) e.append(f);
  return e;
}

const fmt = (n) => (n === null || n === undefined ? "—" : Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 3 }));
const fmtR = (n) =>
  n === null || n === undefined
    ? "—"
    : Number(n).toLocaleString("pt-BR", {
        style: "currency",
        currency: "BRL",
      });
const fmtPct = (n) =>
  n === null || n === undefined
    ? "—"
    : Number(n).toLocaleString("pt-BR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }) + "%";
const empNome = (id) => {
  const e = ((dados && dados.empresas) || []).find((x) => x.id === id);
  return id + (e && e.nome ? " · " + e.nome : "");
};
// Filtro global de empresa (seletor no fim da barra de abas): vale para todas as tabelas e para as colunas da aba 1.
const empFiltro = () => {
  const v = $("filtroEmpresa").value;
  return v === "" ? null : Number(v);
};
const daEmp = (lista) => {
  const e = empFiltro();
  return e === null ? lista || [] : (lista || []).filter((x) => x.empresa === e);
};
function montarFiltroEmpresa() {
  const sel = $("filtroEmpresa");
  const ids = [...new Set([...(dados.base || []), ...(dados.saldo || []), ...(dados.contagensPorEmpresa || []), ...(dados.porDeposito || [])].map((x) => x.empresa))].sort((a, b) => a - b);
  const chave = ids.map((id) => id + empNome(id)).join(";");
  if (sel.dataset.pronto === chave) return;
  const atual = sel.value;
  sel.replaceChildren(el("option", { value: "", textContent: "Todas" }), ...ids.map((id) => el("option", { value: String(id), textContent: empNome(id) })));
  let salva = "";
  try {
    salva = localStorage.getItem("inv_empresa") || "";
  } catch (e) {
    /* sem storage */
  }
  const quer = atual || salva;
  sel.value = ids.some((id) => String(id) === quer) ? quer : "";
  sel.dataset.pronto = chave;
}
const depLabel = (emp, cod) => {
  const d = ((dados && dados.depositos) || []).find((x) => x.empresa === emp && x.codigo === String(cod));
  return cod + (d && d.descricao ? " · " + d.descricao : "");
};

function cartao(titulo, valor, info, medio, classe) {
  return el("div", { class: "cartao" }, [
    el("div", { class: "titulo", textContent: titulo }),
    el("div", {
      class: "valor" + (medio ? " medio" : "") + (classe ? " " + classe : ""),
      textContent: valor,
    }),
    el("div", { class: "info", textContent: info || "" }),
  ]);
}

const sinal = (n) => (n > 0 ? "pos" : n < 0 ? "neg" : "");
const comSinal = (n) => (n > 0 ? "+" : "") + fmtR(n);

function mensagem(alvo, tipo, texto) {
  alvo.replaceChildren(el("div", { class: "msg " + tipo, textContent: texto }));
}

function etiqueta(texto, tipo) {
  return el("span", { class: "etiqueta " + tipo, textContent: texto });
}

// ---- tabela com cabecalho clicavel (1o clique: crescente, 2o: decrescente, 3o: volta a ordem original) ----------
// A ordem escolhida fica guardada por tabela e por coluna e sobrevive as atualizacoes automaticas do painel.
const ordens = {};

function textoCelula(c, l) {
  const v = c.valor(l);
  return v instanceof Node ? v.textContent : String(v ?? "");
}

function numeroDe(texto) {
  const n = parseFloat(
    String(texto)
      .replace(/[^\d,\-\u2212]/g, "")
      .replace("\u2212", "-")
      .replace(",", "."),
  );
  return Number.isNaN(n) ? null : n;
}

function ordenar(linhas, col, dir) {
  const itens = linhas.map((l, i) => ({
    l,
    i,
    t: textoCelula(col, l),
    n: col.num ? numeroDe(textoCelula(col, l)) : null,
  }));
  itens.sort((a, b) => {
    let r;
    if (col.num) {
      if (a.n === null && b.n === null) r = 0;
      else if (a.n === null)
        return 1; // vazios sempre no fim
      else if (b.n === null) return -1;
      else r = a.n - b.n;
    } else {
      r = a.t.localeCompare(b.t, "pt-BR", { numeric: true, sensitivity: "base" });
    }
    return (r || a.i - b.i) * (dir === "desc" ? -1 : 1) || a.i - b.i;
  });
  return itens.map((x) => x.l);
}

function tabela(alvo, colunas, linhas, vazio) {
  if (!linhas.length) {
    alvo.replaceChildren(el("div", { class: "vazio", textContent: vazio }));
    return;
  }
  const o = ordens[alvo.id];
  const colOrdem = o && colunas.find((c) => c.titulo === o.titulo);
  const visiveis = colOrdem ? ordenar(linhas, colOrdem, o.dir) : linhas;
  const thead = el(
    "thead",
    {},
    el(
      "tr",
      {},
      colunas.map((c) => {
        const ativa = colOrdem === c;
        const th = el("th", {
          class: (c.num ? "num " : "") + "ordenavel",
          textContent: c.titulo + (ativa ? (o.dir === "asc" ? " \u25B2" : " \u25BC") : ""),
          title: "Clique para ordenar",
        });
        th.onclick = () => {
          if (!ativa) ordens[alvo.id] = { titulo: c.titulo, dir: "asc" };
          else if (o.dir === "asc") ordens[alvo.id] = { titulo: c.titulo, dir: "desc" };
          else delete ordens[alvo.id];
          tabela(alvo, colunas, linhas, vazio);
        };
        return th;
      }),
    ),
  );
  const tbody = el(
    "tbody",
    {},
    visiveis.map((l) =>
      el(
        "tr",
        {},
        colunas.map((c) => {
          const v = c.valor(l);
          const td = el("td", {
            class: (c.num ? "num " : "") + (c.desc ? "desc" : ""),
          });
          td.append(v instanceof Node ? v : document.createTextNode(v === null || v === undefined ? "" : String(v)));
          return td;
        }),
      ),
    ),
  );
  alvo.replaceChildren(el("table", {}, [thead, tbody]));
}

// ---- API ------------------------------------------------------------------------------------------------------
async function api(caminho, opcoes) {
  const r = await fetch(caminho, {
    ...opcoes,
    headers: {
      "X-Senha-Inventario": senha,
      "Content-Type": "application/json",
    },
  });
  const corpo = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(corpo.detail || "Erro " + r.status);
    e.status = r.status;
    throw e;
  }
  return corpo;
}

function estado(tipo, texto) {
  $("ponto").className = "ponto " + tipo;
  $("textoEstado").textContent = texto;
}

async function atualizar() {
  if (!senha || carregando) return;
  carregando = true;
  try {
    dados = await api("/api/inventario/painel");
    $("login").hidden = true;
    $("painel").hidden = false;
    estado("vivo", "ao vivo · atualizado " + dados.geradoEm);
    desenhar();
  } catch (e) {
    if (e.status === 401 || e.status === 503) {
      sessionStorage.removeItem("inv_senha");
      senha = "";
      $("painel").hidden = true;
      $("login").hidden = false;
      $("login").textContent = e.message;
      estado("erro", "senha necessária");
    } else {
      estado("erro", "sem resposta do servidor: " + e.message);
    }
  } finally {
    carregando = false;
  }
}

function desenhar() {
  montarFiltroEmpresa();
  const base = dados.base;
  $("cartoesBase").replaceChildren(
    ...(base.length
      ? base.map((b) => cartao("Empresa " + empNome(b.empresa), fmt(b.codigos), "códigos · " + fmt(b.linhas) + " linhas · " + fmt(b.comMascara) + " com máscara"))
      : [
          el("div", {
            class: "msg aviso",
            textContent: 'A base está vazia. Use "Gerar / recarregar base" abaixo.',
          }),
        ]),
  );

  desenharResumoEmpresas();

  montarEmpresas();
  montarBotoesExportar();
  desenharSaldo();
  desenharErp();
  desenharDivergencias();
  desenharCorredores();
  tabela(
    $("tabNaoCad"),
    [
      { titulo: "Empresa", valor: (l) => empNome(l.empresa) },
      { titulo: "Depósito", valor: (l) => depLabel(l.empresa, l.deposito) },
      { titulo: "Código digitado", valor: (l) => l.codItem },
      {
        titulo: "Descrição informada",
        valor: (l) => l.descricao,
        desc: true,
      },
      { titulo: "Contagem", valor: (l) => l.contagem + "ª" },
      { titulo: "Qtd", valor: (l) => fmt(l.qtd), num: true },
      { titulo: "Lanç.", valor: (l) => l.lancamentos, num: true },
    ],
    daEmp(dados.naoCadastrados),
    "Nenhum item não cadastrado.",
  );
}

function contem(l, termo, campos) {
  if (!termo) return true;
  const textos = campos.map((c) => String(l[c] ?? ""));
  if (l.deposito !== undefined) textos.push(depLabel(l.empresa, l.deposito));
  return textos.some((t) => t.toLowerCase().includes(termo));
}

// ---- aceite manual (fechar a divergencia sem a 3a contagem) ---------------------------------------------------
const chaveItem = (l) => ({ empresa: l.empresa, deposito: String(l.deposito), codItem: l.codItem, mascara: l.mascara });
async function aceitarItem(l) {
  const dica = "1ª = " + fmt(l.qtd1) + " · 2ª = " + fmt(l.qtd2);
  const resp = prompt(
    "Aceitar sem 3ª contagem — " + l.codItem + (l.mascara !== "-" ? " (" + l.mascara + ")" : "") + "\nDepósito " + l.deposito + " · " + dica + "\n\nQuantidade final a aceitar:",
    String(l.qtd2),
  );
  if (resp === null) return;
  const qtd = Number(String(resp).trim().replace(",", "."));
  if (!Number.isFinite(qtd) || qtd < 0 || String(resp).trim() === "") {
    alert("Quantidade inválida.");
    return;
  }
  const motivo = prompt("Motivo (opcional, fica registrado):", "") || "";
  try {
    await api("/api/inventario/aceite", { method: "POST", body: JSON.stringify({ ...chaveItem(l), qtd, motivo }) });
    await atualizar();
  } catch (e) {
    alert(e.message);
  }
}

async function desfazerAceite(l) {
  if (!confirm("Desfazer o aceite de " + l.codItem + "? O item volta a aguardar a 3ª contagem.")) return;
  try {
    await api("/api/inventario/aceite/desfazer", { method: "POST", body: JSON.stringify(chaveItem(l)) });
    await atualizar();
  } catch (e) {
    alert(e.message);
  }
}

function desenharDivergencias() {
  montarSeletorDep($("filtroDepDiv"), daEmp(dados.divergencias));
  const t = $("filtroDiv").value.trim().toLowerCase();
  const dep = $("filtroDepDiv").value;
  const soPend = $("soPendentes").getAttribute("aria-pressed") === "true";
  const linhas = daEmp(dados.divergencias).filter(
    (l) => (!dep || l.empresa + "|" + l.deposito === dep) && (!soPend || l.situacao === "AGUARDA 3A") && contem(l, t, ["codItem", "mascara", "descricao", "deposito"]),
  );
  const pendentes = daEmp(dados.divergencias).filter((l) => l.situacao === "AGUARDA 3A").length;
  $("infoDiv").textContent = "mostrando " + linhas.length + " de " + daEmp(dados.divergencias).length + " · " + pendentes + " aguardando 3ª";
  tabela(
    $("tabDivergencias"),
    [
      { titulo: "Empresa", valor: (l) => empNome(l.empresa) },
      { titulo: "Depósito", valor: (l) => depLabel(l.empresa, l.deposito) },
      { titulo: "Código", valor: (l) => l.codItem },
      {
        titulo: "Máscara",
        valor: (l) => (l.mascara === "-" ? "" : l.mascara),
      },
      {
        titulo: "Descrição",
        valor: (l) => l.descricao || "",
        desc: true,
      },
      { titulo: "1ª", valor: (l) => fmt(l.qtd1), num: true },
      { titulo: "2ª", valor: (l) => fmt(l.qtd2), num: true },
      { titulo: "3ª", valor: (l) => fmt(l.qtd3), num: true },
      {
        titulo: "Dif. 1ª−2ª",
        valor: (l) => fmt(l.qtd1 - l.qtd2),
        num: true,
      },
      {
        titulo: "Situação",
        valor: (l) => (l.situacao === "AGUARDA 3A" ? etiqueta("Aguarda 3ª", "erro") : l.situacao === "ACEITO" ? etiqueta("Aceito: " + fmt(l.qtdFinal), "ok") : etiqueta("Decidido na 3ª", "aviso")),
      },
      {
        titulo: "Aceite manual",
        valor: (l) =>
          l.situacao === "ACEITO"
            ? el("span", {}, [
                l.motivo ? el("span", { class: "info", textContent: l.motivo + " ", title: "Motivo informado" }) : "",
                el("button", { type: "button", class: "sec", textContent: "Desfazer", onclick: () => desfazerAceite(l) }),
              ])
            : el("button", {
                type: "button",
                class: "sec",
                textContent: "Aceitar…",
                title: "Fechar este item sem fazer a 3ª contagem",
                onclick: () => aceitarItem(l),
              }),
      },
    ],
    linhas,
    daEmp(dados.divergencias).length ? (soPend && !pendentes ? "Nenhuma divergência pendente." : "Nenhum resultado para o filtro.") : "Nenhuma divergência até agora.",
  );
}

function desenharCorredores() {
  const t = $("filtroCor").value.trim().toLowerCase();
  const linhas = daEmp(dados.corredores).filter((l) => contem(l, t, ["corredor", "deposito", "contador"]));
  tabela(
    $("tabCorredores"),
    [
      { titulo: "Empresa", valor: (l) => empNome(l.empresa) },
      { titulo: "Depósito", valor: (l) => depLabel(l.empresa, l.deposito) },
      { titulo: "Corredor", valor: (l) => l.corredor },
      { titulo: "Contagem", valor: (l) => l.contagem + "ª" },
      { titulo: "Pessoa", valor: (l) => l.contador },
      { titulo: "Itens", valor: (l) => fmt(l.itens), num: true },
      {
        titulo: "Lançamentos",
        valor: (l) => fmt(l.lancamentos),
        num: true,
      },
      { titulo: "Último envio", valor: (l) => l.ultimoEnvio },
    ],
    linhas,
    "Nenhum lançamento recebido ainda.",
  );
}

// ---- empresas (checkboxes montados com o nome real; o que estava marcado continua marcado) --------------------
function montarEmpresas() {
  const lista = (dados.empresas && dados.empresas.length ? dados.empresas : [1, 3, 5].map((id) => ({ id, nome: "" }))).map((e) => e.id);
  for (const [alvoId, classe] of [
    ["empsBase", "empB"],
    ["empsSaldo", "empS"],
  ]) {
    const alvo = $(alvoId);
    if (alvo.dataset.pronto === lista.join(",")) continue;
    const marcadas = new Set([...alvo.querySelectorAll("input:checked")].map((c) => Number(c.value)));
    const primeira = !alvo.dataset.pronto;
    alvo.replaceChildren(
      ...lista.map((id) =>
        el("label", {}, [
          el("input", {
            type: "checkbox",
            className: classe,
            value: String(id),
            checked: primeira ? id === lista[0] : marcadas.has(id),
          }),
          " " + empNome(id),
        ]),
      ),
    );
    alvo.dataset.pronto = lista.join(",");
  }
}
const marcadas = (classe) => [...document.querySelectorAll("." + classe + ":checked")].map((c) => Number(c.value));

// ---- saldo congelado ------------------------------------------------------------------------------------------
function desenharSaldo() {
  const lista = dados.saldo || [];
  $("cartoesSaldo").replaceChildren(
    ...(lista.length
      ? lista.map((x) => cartao("Empresa " + empNome(x.empresa), fmt(x.linhas), "linhas de saldo · congelado em " + x.congeladoEm + " · " + fmt(x.itensComCusto) + " itens da base com custo", true))
      : [
          el("div", {
            class: "msg aviso",
            textContent: "O saldo do ERP ainda não foi congelado: acuracidade e diferença em R$ aparecem depois que isso for feito.",
          }),
        ]),
  );
}

// ---- resumo lado a lado, uma coluna por empresa -----------------------------------------------------------------
// Base da acuracidade: "contados" = so os itens ja avaliados (tem contagem final); "geral" = o estoque todo
// (itens avaliados + aguardam 3a + nao contados; valor do estoque total). Item nao contado nao conta como igual.
let modoAcuracidade = (() => {
  try {
    return localStorage.getItem("inv_acur") === "contados" ? "contados" : "geral";
  } catch (e) {
    return "geral";
  }
})();
const geral = () => modoAcuracidade === "geral";
const totalItens = (t) => (t.avaliados || 0) + (t.aguarda3 || 0) + (t.naoContados || 0);

function acurItens(t) {
  const base = geral() ? totalItens(t) : t.avaliados;
  return base ? Math.round((10000 * t.iguais) / base) / 100 : null;
}

function acurValor(t) {
  // Geral: o valor ainda nao conferido (nao contados + aguardam 3a) conta como nao acurado, igual aos itens.
  const base = geral() ? t.valorErp : t.valorErpAvaliado;
  const erro = t.difAbsolutaVlr + (geral() ? (t.naoContadosVlr || 0) + (t.aguarda3Vlr || 0) : 0);
  return base ? Math.round(Math.max(0, 10000 * (1 - erro / base))) / 100 : null;
}

function seletorAcuracidade() {
  const botao = (modo, texto, dica) =>
    el("button", {
      type: "button",
      class: "seg" + (modoAcuracidade === modo ? " ativo" : ""),
      title: dica,
      textContent: texto,
      onclick: () => {
        modoAcuracidade = modo;
        try {
          localStorage.setItem("inv_acur", modo);
        } catch (e) {
          /* sem storage */
        }
        desenharResumoEmpresas();
        desenharErp();
      },
    });
  return el("div", { class: "seletor-seg" }, [
    botao("geral", "Geral", "Acuracidade sobre o estoque todo: itens não contados entram na base"),
    botao("contados", "Contados", "Acuracidade só sobre os itens já avaliados (com contagem final)"),
  ]);
}

function cartoesErpEmpresa(t) {
  return [
    cartao(
      "Acuracidade por itens",
      fmtPct(acurItens(t)),
      geral() ? fmt(t.iguais) + " de " + fmt(totalItens(t)) + " itens do estoque batem com o ERP" : fmt(t.iguais) + " de " + fmt(t.avaliados) + " itens avaliados batem com o ERP",
    ),
    cartao(
      "Acuracidade por valor",
      fmtPct(acurValor(t)),
      geral() ? "sobre " + fmtR(t.valorErp) + " do estoque total (não conferido conta como erro)" : "sobre " + fmtR(t.valorErpAvaliado) + " em itens avaliados",
    ),
    cartao("Diferença líquida", comSinal(t.difLiquidaVlr), "sobra − falta", false, sinal(t.difLiquidaVlr)),
    cartao("Sobras", fmtR(t.sobraVlr), "contado a mais que o ERP", true, "pos"),
    cartao("Faltas", fmtR(t.faltaVlr), "contado a menos que o ERP", true, "neg"),
    cartao("Diferença em módulo", fmtR(t.difAbsolutaVlr), "sobras + faltas", true),
    cartao("Aguardam 3ª contagem", fmt(t.aguarda3), "ainda sem valor final", true),
    cartao("Não contados", fmt(t.naoContados), fmtR(t.naoContadosVlr) + " em estoque no ERP", true),
    cartao("Valor do estoque (ERP)", fmtR(t.valorErp), fmt(t.itensErp) + " itens com saldo", true),
  ];
}

function desenharResumoEmpresas() {
  const ids = new Set();
  for (const lista of [dados.base, dados.contagensPorEmpresa, dados.saldo, dados.situacaoPorEmpresa]) (lista || []).forEach((x) => ids.add(x.empresa));
  const filtro = empFiltro();
  const alvo = $("colunasEmpresas");
  if (!ids.size) {
    alvo.replaceChildren(el("div", { class: "msg aviso", textContent: "Nenhuma empresa com base, contagem ou saldo ainda. Use a aba Configurações." }));
    return;
  }
  const nomes = { 1: "1ª contagem", 2: "2ª contagem", 3: "3ª contagem" };
  const colunas = [...ids]
    .filter((id) => filtro === null || id === filtro)
    .sort((a, b) => a - b)
    .map((emp) => {
      const cs = [1, 2, 3].map((n) => (dados.contagensPorEmpresa || []).find((c) => c.empresa === emp && c.contagem === n) || { contagem: n, lancamentos: 0, itens: 0, pessoas: 0, ultimoEnvio: null });
      const canc = ((dados.canceladosPorEmpresa || []).find((c) => c.empresa === emp) || {}).cancelados || 0;
      const sit = Object.fromEntries((dados.situacaoPorEmpresa || []).filter((s) => s.empresa === emp).map((s) => [s.situacao, s.itens]));
      const kpi = ((dados.kpis && dados.kpis.porEmpresa) || []).find((x) => x.empresa === emp);
      return el("div", { class: "col-emp" }, [
        el("h2", { class: "emp", textContent: "Empresa " + empNome(emp) }),
        el("h3", { textContent: "Andamento das contagens" }),
        el("div", { class: "grade" }, [
          ...cs.map((c) =>
            cartao(
              nomes[c.contagem],
              fmt(c.itens),
              "itens contados · " + fmt(c.lancamentos) + " lançamentos · " + fmt(c.pessoas) + " pessoas" + (c.ultimoEnvio ? " · último envio " + c.ultimoEnvio : ""),
            ),
          ),
          cartao("Cancelados", fmt(canc), "lançamentos cancelados (ficam registrados)"),
        ]),
        el("h3", { textContent: "Situação da conferência (1ª × 2ª × 3ª)" }),
        el("div", { class: "grade" }, [
          cartao("Conferidos", fmt(sit["CONFERIDO"] || 0), "1ª = 2ª"),
          cartao("Aguardam 3ª contagem", fmt(sit["AGUARDA 3A"] || 0), "1ª ≠ 2ª, ainda sem 3ª"),
          cartao("Decididos na 3ª", fmt(sit["DECIDIDO NA 3A"] || 0), "1ª ≠ 2ª, 3ª lançada"),
          cartao("Aceitos sem 3ª", fmt(sit["ACEITO"] || 0), "1ª ≠ 2ª, fechados pelo responsável"),
        ]),
        el("h3", { class: "cab-seg" }, [el("span", { textContent: "Resultado contra o saldo do ERP" }), seletorAcuracidade()]),
        kpi ? el("div", { class: "grade" }, cartoesErpEmpresa(kpi)) : el("div", { class: "msg aviso", textContent: "Saldo do ERP desta empresa ainda não congelado (aba Configurações)." }),
      ]);
    });
  alvo.replaceChildren(...colunas);
}

// ---- resultado contra o ERP -----------------------------------------------------------------------------------
const COLUNAS_KPI = [
  { titulo: "Itens no ERP", valor: (l) => fmt(l.itensErp), num: true },
  { titulo: "Valor do estoque", valor: (l) => fmtR(l.valorErp), num: true },
  { titulo: "Avaliados", valor: (l) => fmt(l.avaliados), num: true },
  { titulo: "Iguais", valor: (l) => fmt(l.iguais), num: true },
  { titulo: "Acuracidade (itens)", valor: (l) => fmtPct(acurItens(l)), num: true },
  { titulo: "Acuracidade (valor)", valor: (l) => fmtPct(acurValor(l)), num: true },
  { titulo: "Sobra", valor: (l) => fmtR(l.sobraVlr), num: true },
  { titulo: "Falta", valor: (l) => fmtR(l.faltaVlr), num: true },
  {
    titulo: "Diferença líquida",
    valor: (l) => el("span", { class: sinal(l.difLiquidaVlr), textContent: comSinal(l.difLiquidaVlr) }),
    num: true,
  },
  { titulo: "Aguardam 3ª", valor: (l) => fmt(l.aguarda3), num: true },
  { titulo: "Não contados", valor: (l) => fmt(l.naoContados), num: true },
  { titulo: "Valor não contado", valor: (l) => fmtR(l.naoContadosVlr), num: true },
];

function desenharErp() {
  const k = dados.kpis || {};
  if (!k.total) {
    mensagem($("msgErp"), "aviso", (dados.saldo || []).length ? "Sem itens para comparar ainda." : "Congele o saldo do ERP (acima) para ver acuracidade e diferença em valor.");
    $("tabEmpresa").replaceChildren();
    $("tabDeposito").replaceChildren();
    $("tabDivErp").replaceChildren();
    $("tabNaoContados").replaceChildren();
    $("infoErp").textContent = "";
    return;
  }
  $("msgErp").replaceChildren(
    el("div", {
      class: "msg info",
      textContent:
        "Comparação da contagem final (1ª = 2ª, ou a 3ª quando divergem) com o saldo congelado. Acuracidade por itens = itens iguais ÷ base. Acuracidade por valor = 1 − (sobras + faltas em módulo) ÷ valor da base. Base ‘Contados’ = só os itens avaliados (os que aguardam a 3ª e os não contados ficam de fora); base ‘Geral’ = o estoque todo (avaliados + aguardam a 3ª + não contados), então a acuracidade só chega perto do real quando a contagem termina.",
    }),
  );
  tabela($("tabEmpresa"), [{ titulo: "Empresa", valor: (l) => empNome(l.empresa) }, ...COLUNAS_KPI], k.porEmpresa, "Sem dados."); // sem filtro de empresa: e' a comparacao entre elas
  tabela(
    $("tabDeposito"),
    [{ titulo: "Empresa", valor: (l) => empNome(l.empresa) }, { titulo: "Depósito", valor: (l) => depLabel(l.empresa, l.deposito) }, ...COLUNAS_KPI],
    daEmp(dados.porDeposito).slice().sort(cmpDep),
    "Sem dados.",
  );
  desenharDifErp();
  tabela(
    $("tabNaoContados"),
    [
      { titulo: "Empresa", valor: (l) => empNome(l.empresa) },
      { titulo: "Depósito", valor: (l) => depLabel(l.empresa, l.deposito) },
      { titulo: "Código", valor: (l) => l.codItem },
      { titulo: "Máscara", valor: (l) => (l.mascara === "-" ? "" : l.mascara) },
      { titulo: "Descrição", valor: (l) => l.descricao || "", desc: true },
      { titulo: "Saldo ERP", valor: (l) => fmt(l.sldErp), num: true },
      { titulo: "Custo", valor: (l) => fmtR(l.custo), num: true },
      { titulo: "Valor", valor: (l) => fmtR(l.valorErp), num: true },
    ],
    daEmp(dados.naoContados),
    "Nenhum item com saldo ficou sem contagem.",
  );
}

function linhasDifErp() {
  const t = $("filtroErp").value.trim().toLowerCase();
  const dep = $("filtroDepErp").value;
  return daEmp(dados.divergenciasErp).filter((l) => (!dep || l.empresa + "|" + l.deposito === dep) && contem(l, t, ["codItem", "mascara", "descricao", "deposito"]));
}

// Ordem natural dos depositos: por empresa e depois pelo numero (1, 3, 19, 22... e nao 1, 19, 22, 3).
const cmpDep = (a, b) => a.empresa - b.empresa || String(a.deposito).localeCompare(String(b.deposito), "pt-BR", { numeric: true });
// Seletor de deposito: os que tem saldo no ERP + os que aparecem nas linhas da propria tabela; o escolhido sobrevive
// as atualizacoes automaticas do painel.
function montarSeletorDep(sel, linhasExtras) {
  const vistos = new Map();
  for (const d of [...daEmp(dados.porDeposito), ...(linhasExtras || [])]) vistos.set(d.empresa + "|" + d.deposito, { empresa: d.empresa, deposito: d.deposito });
  const ordenados = [...vistos.values()].sort(cmpDep);
  const varias = new Set(ordenados.map((d) => d.empresa)).size > 1;
  const lista = ordenados.map((d) => ({ v: d.empresa + "|" + d.deposito, t: (varias ? empNome(d.empresa) + " · " : "") + depLabel(d.empresa, d.deposito) }));
  const chave = lista.map((x) => x.v + x.t).join(";");
  if (sel.dataset.pronto === chave) return;
  const atual = sel.value;
  sel.replaceChildren(el("option", { value: "", textContent: "Todos os depósitos" }), ...lista.map((x) => el("option", { value: x.v, textContent: x.t })));
  sel.value = lista.some((x) => x.v === atual) ? atual : "";
  sel.dataset.pronto = chave;
}

function desenharDifErp() {
  montarSeletorDep($("filtroDepErp"), daEmp(dados.divergenciasErp));
  const linhas = linhasDifErp();
  $("infoErp").textContent = "mostrando " + linhas.length + " de " + daEmp(dados.divergenciasErp).length + " (máx. 500, por valor)";
  tabela(
    $("tabDivErp"),
    [
      { titulo: "Empresa", valor: (l) => empNome(l.empresa) },
      { titulo: "Depósito", valor: (l) => depLabel(l.empresa, l.deposito) },
      { titulo: "Código", valor: (l) => l.codItem },
      { titulo: "Máscara", valor: (l) => (l.mascara === "-" ? "" : l.mascara) },
      { titulo: "Descrição", valor: (l) => l.descricao || "", desc: true },
      { titulo: "Saldo ERP", valor: (l) => fmt(l.sldErp), num: true },
      { titulo: "Contado", valor: (l) => fmt(l.qtdFinal), num: true },
      {
        titulo: "Dif. qtd",
        valor: (l) => el("span", { class: sinal(l.difQtd), textContent: (l.difQtd > 0 ? "+" : "") + fmt(l.difQtd) }),
        num: true,
      },
      { titulo: "Custo", valor: (l) => fmtR(l.custo), num: true },
      {
        titulo: "Dif. R$",
        valor: (l) => el("span", { class: sinal(l.difVlr), textContent: comSinal(l.difVlr) }),
        num: true,
      },
      {
        titulo: "Origem",
        valor: (l) => etiqueta(l.situacao === "CONFERIDO" ? "1ª = 2ª" : l.situacao === "ACEITO" ? "Aceito manual" : "3ª contagem", l.situacao === "CONFERIDO" ? "ok" : "aviso"),
      },
    ],
    linhas,
    daEmp(dados.divergenciasErp).length ? "Nenhum resultado para o filtro." : "Nenhuma diferença contra o ERP até agora.",
  );
}

// ---- exportacao completa (.xlsx por empresa, uma aba por deposito) ----------------------------------------------------
const LARGURAS_EXPORTACAO = [8, 10, 16, 18, 42, 8, 16, 24, 11, 10, 10, 10, 11, 12, 10, 12, 12, 28];
function nomeAba(texto, usados) {
  let base =
    String(texto)
      .replace(/[\\/?*[\]:]/g, " ")
      .trim()
      .slice(0, 31) || "Aba";
  let nome = base;
  for (let i = 2; usados.has(nome.toLowerCase()); i++) nome = base.slice(0, 31 - String(i).length - 1) + " " + i;
  usados.add(nome.toLowerCase());
  return nome;
}

// Estilos do .xlsx (chaves do ESTILOS em xlsx-simples.js): numeros com milhar, dinheiro em R$ e cor por status.
const ESTILO_STATUS = { CERTO: "st_certo", ERRADO: "st_erro", "AGUARDA 3A": "st_aguarda", "NAO CONTADO": "st_nc", "NAO CADASTRADO": "st_ncad" };
const qtdCel = (v, dif) => (v === null || v === undefined ? null : { v, s: (dif ? "dif_" : "qtd_") + (Number.isInteger(v) ? "i" : "d") });
const brlCel = (v, s) => (v === null || v === undefined ? null : { v, s: s || "brl" });
function celulasDaLinha(l, cab) {
  const col = (nome) => cab.indexOf(nome);
  const qtds = ["Saldo ERP", "1ª contagem", "2ª contagem", "3ª contagem", "Quantidade final"].map(col);
  const iDif = col("Diferença (final − ERP)");
  const iCusto = col("Custo");
  const iValor = col("Valor ERP");
  const iDifVlr = col("Diferença R$");
  const iStatus = col("Status");
  return l.map((v, i) => {
    if (qtds.includes(i)) return qtdCel(v, false);
    if (i === iDif) return qtdCel(v, true);
    if (i === iCusto) return brlCel(v, "brl4");
    if (i === iValor || i === iDifVlr) return brlCel(v);
    if (i === iStatus && ESTILO_STATUS[v]) return { v, s: ESTILO_STATUS[v] };
    return v;
  });
}
function abasDaExportacao(r) {
  const idxStatus = r.cabecalho.indexOf("Status");
  const idxDifVlr = r.cabecalho.indexOf("Diferença R$");
  const porDep = new Map();
  for (const l of r.linhas) {
    const dep = String(l[1]);
    if (!porDep.has(dep)) porDep.set(dep, []);
    porDep.get(dep).push(l);
  }
  const deps = [...porDep.keys()].sort((a, b) => a.localeCompare(b, "pt-BR", { numeric: true }));
  const STATUS = ["CERTO", "ERRADO", "AGUARDA 3A", "NAO CONTADO", "NAO CADASTRADO", "SEM SALDO ERP"];
  const resumo = deps.map((dep) => {
    const linhas = porDep.get(dep);
    const conta = (s) => linhas.filter((l) => l[idxStatus] === s).length;
    const dif = linhas.reduce((t, l) => t + (l[idxDifVlr] || 0), 0);
    return [dep, depLabel(r.empresa, dep).replace(dep + " · ", ""), linhas.length, ...STATUS.map(conta), Math.round(dif * 100) / 100];
  });
  const total = resumo.reduce((t, l) => t.map((v, i) => (i < 2 ? v : (v || 0) + (l[i] || 0))), ["", "TOTAL", ...new Array(STATUS.length + 2).fill(0)]);
  const linhasResumo = [
    ...resumo.map((l) => l.map((v, i) => (i < 2 ? v : i === l.length - 1 ? brlCel(v) : qtdCel(v, false)))),
    total.map((v, i) => (i === 1 ? { v, s: "tot_txt" } : i === 0 ? { v: "", s: "tot_txt" } : { v, s: i === total.length - 1 ? "tot_brl" : "tot_int" })),
  ];
  const usados = new Set(["resumo"]);
  return [
    { nome: "Resumo", cab: ["Depósito", "Descrição", "Itens", ...STATUS, "Diferença R$"], larg: [10, 30, 8, 10, 10, 12, 14, 16, 16, 14], linhas: linhasResumo, semGrade: true },
    ...deps.map((dep) => ({
      nome: nomeAba(dep + " " + depLabel(r.empresa, dep).replace(dep + " · ", ""), usados),
      cab: r.cabecalho,
      semGrade: true,
      larg: LARGURAS_EXPORTACAO,
      linhas: porDep.get(dep).map((l) => celulasDaLinha(l, r.cabecalho)),
    })),
  ];
}
async function baixarExportacao(empresa, botao) {
  botao.disabled = true;
  $("infoCompleto").textContent = "Gerando a lista da empresa " + empresa + "...";
  try {
    const r = await api("/api/inventario/exportar?empresa=" + empresa);
    const blob = window.XlsxSimples.montar(abasDaExportacao(r));
    const nome = "inventario-empresa-" + empresa + "-" + r.geradoEm.replace(/[-: ]/g, "").slice(0, 12) + ".xlsx";
    const a = el("a", { href: URL.createObjectURL(blob), download: nome });
    document.body.append(a);
    a.click();
    a.remove();
    $("infoCompleto").textContent = "Arquivo baixado: " + nome + " (" + fmt(r.linhas.length) + " linhas)";
  } catch (e) {
    $("infoCompleto").textContent = "Não foi possível baixar: " + e.message;
  } finally {
    botao.disabled = false;
  }
}

function montarBotoesExportar() {
  const ids = [...new Set([...(dados.base || []), ...(dados.saldo || []), ...(dados.contagensPorEmpresa || [])].map((x) => x.empresa))].sort((a, b) => a - b);
  const alvo = $("botoesExportar");
  if (alvo.dataset.pronto === ids.join(",")) return;
  alvo.replaceChildren(
    ...ids.map((id) => el("button", { type: "button", class: "principal", textContent: "Baixar Empresa " + empNome(id) + " (.xlsx)", onclick: (ev) => baixarExportacao(id, ev.currentTarget) })),
  );
  if (!ids.length) alvo.replaceChildren(el("span", { class: "info", textContent: "Nenhuma empresa com base ou saldo ainda." }));
  alvo.dataset.pronto = ids.join(",");
}

function baixarCsvErp() {
  const cab = ["empresa", "deposito", "codigo", "mascara", "descricao", "saldo_erp", "contado", "dif_qtd", "custo", "dif_valor", "origem"];
  const num = (n) => String(n ?? "").replace(".", ",");
  const txt = (v) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
  const linhas = linhasDifErp().map((l) =>
    [
      txt(l.empresa),
      txt(depLabel(l.empresa, l.deposito)),
      txt(l.codItem),
      txt(l.mascara === "-" ? "" : l.mascara),
      txt(l.descricao),
      num(l.sldErp),
      num(l.qtdFinal),
      num(l.difQtd),
      num(l.custo),
      num(l.difVlr),
      txt(l.situacao),
    ].join(";"),
  );
  const blob = new Blob(["\ufeff" + [cab.join(";"), ...linhas].join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = el("a", { href: URL.createObjectURL(blob), download: "inventario-diferencas-erp.csv" });
  document.body.append(a);
  a.click();
  a.remove();
}

// ---- eventos --------------------------------------------------------------------------------------------------
function entrar() {
  senha = $("senha").value;
  $("senha").value = "";
  if (!senha) return;
  sessionStorage.setItem("inv_senha", senha);
  $("login").textContent = "Entrando...";
  atualizar();
}

$("entrar").onclick = entrar;
$("senha").onkeydown = (e) => {
  if (e.key === "Enter") entrar();
};
$("filtroDiv").oninput = () => dados && desenharDivergencias();
$("filtroDepDiv").onchange = () => dados && desenharDivergencias();
$("filtroEmpresa").onchange = () => {
  try {
    localStorage.setItem("inv_empresa", $("filtroEmpresa").value);
  } catch (e) {
    /* sem storage */
  }
  if (dados) desenhar();
};
{
  // "So pendentes": esconde o que ja foi resolvido (decidido na 3a ou aceito); a escolha fica guardada no navegador.
  const botao = $("soPendentes");
  try {
    botao.setAttribute("aria-pressed", localStorage.getItem("inv_so_pend") === "1" ? "true" : "false");
  } catch (e) {
    /* sem storage */
  }
  botao.onclick = () => {
    const liga = botao.getAttribute("aria-pressed") !== "true";
    botao.setAttribute("aria-pressed", String(liga));
    try {
      localStorage.setItem("inv_so_pend", liga ? "1" : "0");
    } catch (e) {
      /* sem storage */
    }
    if (dados) desenharDivergencias();
  };
}
$("filtroErp").oninput = () => dados && dados.kpis && dados.kpis.total && desenharDifErp();
$("filtroDepErp").onchange = () => dados && dados.kpis && dados.kpis.total && desenharDifErp();
$("baixarErp").onclick = () => dados && baixarCsvErp();
$("filtroCor").oninput = () => dados && desenharCorredores();

$("gerar").onclick = async () => {
  const empresas = marcadas("empB");
  if (!empresas.length) return mensagem($("msgBase"), "aviso", "Marque ao menos uma empresa.");
  if (!confirm("Recarregar a base de itens das empresas " + empresas.join(", ") + "?\nAs contagens já lançadas não são alteradas.")) return;
  $("gerar").disabled = true;
  mensagem($("msgBase"), "info", "Lendo o ERP e gravando a base... pode levar alguns minutos.");
  try {
    const r = await api("/api/inventario/base/gerar", {
      method: "POST",
      body: JSON.stringify({ empresas }),
    });
    const partes = Object.entries(r.itensPorEmpresa).map(([e, v]) => "empresa " + e + ": " + fmt(v.codigos) + " códigos (" + fmt(v.comMascara) + " máscaras)");
    mensagem($("msgBase"), "ok", "Base carregada — " + partes.join(" · "));
    atualizar();
  } catch (e) {
    mensagem($("msgBase"), "erro", "Falha ao gerar a base: " + e.message);
  } finally {
    $("gerar").disabled = false;
  }
};

$("congelar").onclick = async () => {
  const empresas = marcadas("empS");
  if (!empresas.length) return mensagem($("msgSaldo"), "aviso", "Marque ao menos uma empresa.");
  if (!confirm("Congelar o saldo e o custo do ERP das empresas " + empresas.join(", ") + "?\nConfirme que o ERP está PARADO. Substitui o retrato anterior (as contagens não são alteradas).")) return;
  $("congelar").disabled = true;
  mensagem($("msgSaldo"), "info", "Lendo saldo e custo no ERP... pode levar alguns minutos.");
  try {
    const r = await api("/api/inventario/saldo/congelar", {
      method: "POST",
      body: JSON.stringify({ empresas }),
    });
    const partes = Object.entries(r.saldoPorEmpresa).map(
      ([e, v]) => "empresa " + e + ": " + fmt(v.linhas) + " linhas em " + fmt(v.depositos) + " depósitos, " + fmt(v.itens) + " itens (" + fmt(v.semCusto) + " sem custo)",
    );
    mensagem(
      $("msgSaldo"),
      r.saldoPorEmpresa && Object.values(r.saldoPorEmpresa).some((v) => v.semCusto) ? "aviso" : "ok",
      "Saldo congelado — " + partes.join(" · ") + ". Item sem custo entra com R$ 0,00 na diferença.",
    );
    atualizar();
  } catch (e) {
    mensagem($("msgSaldo"), "erro", "Falha ao congelar o saldo: " + e.message);
  } finally {
    $("congelar").disabled = false;
  }
};

setInterval(() => {
  if (!$("pausar").checked) atualizar();
}, 10000);
if (senha) atualizar();

// Abas do painel (a escolhida fica guardada no navegador).
(function () {
  const abas = document.getElementById("abas");
  if (!abas) return;
  function mostrar(id) {
    abas.querySelectorAll("button").forEach((b) => b.classList.toggle("ativa", b.dataset.aba === id));
    document.querySelectorAll(".aba").forEach((s) => (s.hidden = s.id !== id));
    try {
      localStorage.setItem("inv_aba", id);
    } catch (e) {
      /* sem storage */
    }
  }
  abas.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-aba]");
    if (b) mostrar(b.dataset.aba);
  });
  let salva = "m1";
  try {
    salva = localStorage.getItem("inv_aba") || "m1";
  } catch (e) {
    /* sem storage */
  }
  mostrar(document.getElementById(salva) ? salva : "m1");
})();

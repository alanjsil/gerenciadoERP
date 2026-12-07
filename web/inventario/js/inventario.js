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
const fmt = (n) =>
  n === null || n === undefined
    ? "—"
    : Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 3 });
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
const depLabel = (emp, cod) => {
  const d = ((dados && dados.depositos) || []).find(
    (x) => x.empresa === emp && x.codigo === String(cod),
  );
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
  alvo.replaceChildren(
    el("div", { class: "msg " + tipo, textContent: texto }),
  );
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
    String(texto).replace(/[^\d,\-\u2212]/g, "").replace("\u2212", "-").replace(",", "."),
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
      else if (a.n === null) return 1; // vazios sempre no fim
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
    alvo.replaceChildren(
      el("div", { class: "vazio", textContent: vazio }),
    );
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
          td.append(
            v instanceof Node
              ? v
              : document.createTextNode(
                  v === null || v === undefined ? "" : String(v),
                ),
          );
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
  const base = dados.base;
  $("cartoesBase").replaceChildren(
    ...(base.length
      ? base.map((b) =>
          cartao(
            "Empresa " + empNome(b.empresa),
            fmt(b.codigos),
            "códigos · " +
              fmt(b.linhas) +
              " linhas · " +
              fmt(b.comMascara) +
              " com máscara",
          ),
        )
      : [
          el("div", {
            class: "msg aviso",
            textContent:
              'A base está vazia. Use "Gerar / recarregar base" abaixo.',
          }),
        ]),
  );

  const nomes = { 1: "1ª contagem", 2: "2ª contagem", 3: "3ª contagem" };
  const cs = [1, 2, 3].map(
    (n) =>
      dados.contagens.find((c) => c.contagem === n) || {
        contagem: n,
        lancamentos: 0,
        itens: 0,
        pessoas: 0,
        ultimoEnvio: null,
      },
  );
  $("cartoesContagem").replaceChildren(
    ...cs.map((c) =>
      cartao(
        nomes[c.contagem],
        fmt(c.itens),
        "itens contados · " +
          fmt(c.lancamentos) +
          " lançamentos · " +
          fmt(c.pessoas) +
          " pessoas" +
          (c.ultimoEnvio ? " · último envio " + c.ultimoEnvio : ""),
      ),
    ),
  );
  $("cartoesContagem").append(
    cartao(
      "Cancelados",
      fmt(dados.cancelados),
      "lançamentos cancelados (ficam registrados)",
    ),
  );

  const mapa = Object.fromEntries(
    dados.situacao.map((s) => [s.situacao, s.itens]),
  );
  $("cartoesSituacao").replaceChildren(
    cartao("Conferidos", fmt(mapa["CONFERIDO"] || 0), "1ª = 2ª"),
    cartao(
      "Aguardam 3ª contagem",
      fmt(mapa["AGUARDA 3A"] || 0),
      "1ª ≠ 2ª, ainda sem 3ª",
    ),
    cartao(
      "Decididos na 3ª",
      fmt(mapa["DECIDIDO NA 3A"] || 0),
      "1ª ≠ 2ª, 3ª lançada",
    ),
  );

  montarEmpresas();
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
    dados.naoCadastrados,
    "Nenhum item não cadastrado.",
  );
}

function contem(l, termo, campos) {
  if (!termo) return true;
  const textos = campos.map((c) => String(l[c] ?? ""));
  if (l.deposito !== undefined) textos.push(depLabel(l.empresa, l.deposito));
  return textos.some((t) => t.toLowerCase().includes(termo));
}

function desenharDivergencias() {
  const t = $("filtroDiv").value.trim().toLowerCase();
  const linhas = dados.divergencias.filter((l) =>
    contem(l, t, ["codItem", "mascara", "descricao", "deposito"]),
  );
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
        valor: (l) =>
          l.situacao === "AGUARDA 3A"
            ? etiqueta("Aguarda 3ª", "erro")
            : etiqueta("Decidido na 3ª", "aviso"),
      },
    ],
    linhas,
    dados.divergencias.length
      ? "Nenhum resultado para o filtro."
      : "Nenhuma divergência até agora.",
  );
}

function desenharCorredores() {
  const t = $("filtroCor").value.trim().toLowerCase();
  const linhas = dados.corredores.filter((l) =>
    contem(l, t, ["corredor", "deposito", "contador"]),
  );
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
  const lista = (dados.empresas && dados.empresas.length
    ? dados.empresas
    : [1, 3, 5].map((id) => ({ id, nome: "" }))
  ).map((e) => e.id);
  for (const [alvoId, classe] of [["empsBase", "empB"], ["empsSaldo", "empS"]]) {
    const alvo = $(alvoId);
    if (alvo.dataset.pronto === lista.join(",")) continue;
    const marcadas = new Set(
      [...alvo.querySelectorAll("input:checked")].map((c) => Number(c.value)),
    );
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
const marcadas = (classe) =>
  [...document.querySelectorAll("." + classe + ":checked")].map((c) =>
    Number(c.value),
  );

// ---- saldo congelado ------------------------------------------------------------------------------------------
function desenharSaldo() {
  const lista = dados.saldo || [];
  $("cartoesSaldo").replaceChildren(
    ...(lista.length
      ? lista.map((x) =>
          cartao(
            "Empresa " + empNome(x.empresa),
            fmt(x.linhas),
            "linhas de saldo · congelado em " +
              x.congeladoEm +
              " · " +
              fmt(x.itensComCusto) +
              " itens da base com custo",
            true,
          ),
        )
      : [
          el("div", {
            class: "msg aviso",
            textContent:
              "O saldo do ERP ainda não foi congelado: acuracidade e diferença em R$ aparecem depois que isso for feito.",
          }),
        ]),
  );
}

// ---- resultado contra o ERP -----------------------------------------------------------------------------------
const COLUNAS_KPI = [
  { titulo: "Itens no ERP", valor: (l) => fmt(l.itensErp), num: true },
  { titulo: "Valor do estoque", valor: (l) => fmtR(l.valorErp), num: true },
  { titulo: "Avaliados", valor: (l) => fmt(l.avaliados), num: true },
  { titulo: "Iguais", valor: (l) => fmt(l.iguais), num: true },
  { titulo: "Acuracidade (itens)", valor: (l) => fmtPct(l.acuracidadeItens), num: true },
  { titulo: "Acuracidade (valor)", valor: (l) => fmtPct(l.acuracidadeValor), num: true },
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
    mensagem(
      $("msgErp"),
      "aviso",
      (dados.saldo || []).length
        ? "Sem itens para comparar ainda."
        : "Congele o saldo do ERP (acima) para ver acuracidade e diferença em valor.",
    );
    $("cartoesErp").replaceChildren();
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
        "Comparação da contagem final (1ª = 2ª, ou a 3ª quando divergem) com o saldo congelado. Acuracidade por itens = itens iguais ÷ itens avaliados. Acuracidade por valor = 1 − (sobras + faltas em módulo) ÷ valor do estoque dos itens avaliados. Itens que aguardam a 3ª e os não contados ficam fora das acuracidades.",
    }),
  );
  const t = k.total;
  $("cartoesErp").replaceChildren(
    cartao("Acuracidade por itens", fmtPct(t.acuracidadeItens), fmt(t.iguais) + " de " + fmt(t.avaliados) + " itens avaliados batem com o ERP"),
    cartao("Acuracidade por valor", fmtPct(t.acuracidadeValor), "sobre " + fmtR(t.valorErpAvaliado) + " em itens avaliados"),
    cartao("Diferença líquida", comSinal(t.difLiquidaVlr), "sobra − falta", false, sinal(t.difLiquidaVlr)),
    cartao("Sobras", fmtR(t.sobraVlr), "contado a mais que o ERP", true, "pos"),
    cartao("Faltas", fmtR(t.faltaVlr), "contado a menos que o ERP", true, "neg"),
    cartao("Diferença em módulo", fmtR(t.difAbsolutaVlr), "sobras + faltas", true),
    cartao("Aguardam 3ª contagem", fmt(t.aguarda3), "ainda sem valor final", true),
    cartao("Não contados", fmt(t.naoContados), fmtR(t.naoContadosVlr) + " em estoque no ERP", true),
    cartao("Valor do estoque (ERP)", fmtR(t.valorErp), fmt(t.itensErp) + " itens com saldo", true),
  );
  tabela(
    $("tabEmpresa"),
    [{ titulo: "Empresa", valor: (l) => empNome(l.empresa) }, ...COLUNAS_KPI],
    k.porEmpresa,
    "Sem dados.",
  );
  tabela(
    $("tabDeposito"),
    [
      { titulo: "Empresa", valor: (l) => empNome(l.empresa) },
      { titulo: "Depósito", valor: (l) => depLabel(l.empresa, l.deposito) },
      ...COLUNAS_KPI,
    ],
    dados.porDeposito,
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
    dados.naoContados,
    "Nenhum item com saldo ficou sem contagem.",
  );
}

function linhasDifErp() {
  const t = $("filtroErp").value.trim().toLowerCase();
  return dados.divergenciasErp.filter((l) =>
    contem(l, t, ["codItem", "mascara", "descricao", "deposito"]),
  );
}
function desenharDifErp() {
  const linhas = linhasDifErp();
  $("infoErp").textContent =
    "mostrando " + linhas.length + " de " + dados.divergenciasErp.length + " (máx. 500, por valor)";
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
        valor: (l) => etiqueta(l.situacao === "CONFERIDO" ? "1ª = 2ª" : "3ª contagem", l.situacao === "CONFERIDO" ? "ok" : "aviso"),
      },
    ],
    linhas,
    dados.divergenciasErp.length ? "Nenhum resultado para o filtro." : "Nenhuma diferença contra o ERP até agora.",
  );
}

function baixarCsvErp() {
  const cab = ["empresa", "deposito", "codigo", "mascara", "descricao", "saldo_erp", "contado", "dif_qtd", "custo", "dif_valor", "origem"];
  const num = (n) => String(n ?? "").replace(".", ",");
  const txt = (v) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
  const linhas = linhasDifErp().map((l) =>
    [txt(l.empresa), txt(depLabel(l.empresa, l.deposito)), txt(l.codItem), txt(l.mascara === "-" ? "" : l.mascara), txt(l.descricao), num(l.sldErp), num(l.qtdFinal), num(l.difQtd), num(l.custo), num(l.difVlr), txt(l.situacao)].join(";"),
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
$("filtroErp").oninput = () => dados && dados.kpis && dados.kpis.total && desenharDifErp();
$("baixarErp").onclick = () => dados && baixarCsvErp();
$("filtroCor").oninput = () => dados && desenharCorredores();

$("gerar").onclick = async () => {
  const empresas = marcadas("empB");
  if (!empresas.length)
    return mensagem(
      $("msgBase"),
      "aviso",
      "Marque ao menos uma empresa.",
    );
  if (
    !confirm(
      "Recarregar a base de itens das empresas " +
        empresas.join(", ") +
        "?\nAs contagens já lançadas não são alteradas.",
    )
  )
    return;
  $("gerar").disabled = true;
  mensagem(
    $("msgBase"),
    "info",
    "Lendo o ERP e gravando a base... pode levar alguns minutos.",
  );
  try {
    const r = await api("/api/inventario/base/gerar", {
      method: "POST",
      body: JSON.stringify({ empresas }),
    });
    const partes = Object.entries(r.itensPorEmpresa).map(
      ([e, v]) =>
        "empresa " +
        e +
        ": " +
        fmt(v.codigos) +
        " códigos (" +
        fmt(v.comMascara) +
        " máscaras)",
    );
    mensagem(
      $("msgBase"),
      "ok",
      "Base carregada — " + partes.join(" · "),
    );
    atualizar();
  } catch (e) {
    mensagem($("msgBase"), "erro", "Falha ao gerar a base: " + e.message);
  } finally {
    $("gerar").disabled = false;
  }
};

$("congelar").onclick = async () => {
  const empresas = marcadas("empS");
  if (!empresas.length)
    return mensagem($("msgSaldo"), "aviso", "Marque ao menos uma empresa.");
  if (
    !confirm(
      "Congelar o saldo e o custo do ERP das empresas " +
        empresas.join(", ") +
        "?\nConfirme que o ERP está PARADO. Substitui o retrato anterior (as contagens não são alteradas).",
    )
  )
    return;
  $("congelar").disabled = true;
  mensagem($("msgSaldo"), "info", "Lendo saldo e custo no ERP... pode levar alguns minutos.");
  try {
    const r = await api("/api/inventario/saldo/congelar", {
      method: "POST",
      body: JSON.stringify({ empresas }),
    });
    const partes = Object.entries(r.saldoPorEmpresa).map(
      ([e, v]) =>
        "empresa " + e + ": " + fmt(v.linhas) + " linhas em " + fmt(v.depositos) + " depósitos, " + fmt(v.itens) + " itens (" + fmt(v.semCusto) + " sem custo)",
    );
    mensagem($("msgSaldo"), r.saldoPorEmpresa && Object.values(r.saldoPorEmpresa).some((v) => v.semCusto) ? "aviso" : "ok", "Saldo congelado — " + partes.join(" · ") + ". Item sem custo entra com R$ 0,00 na diferença.");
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

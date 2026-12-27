"use strict";
const $ = (id) => document.getElementById(id);
// Acesso pelo Portal Corporativo (sessao em cookie, sistema pcp-inventario). eu = {usuario, nome, nivel, editar, gravacao}
let eu = null;
let dados = null,
  carregando = false;
const podeEditar = () => !!(eu && eu.editar && eu.gravacao);
const podeExcluir = () => !!(eu && eu.excluir && eu.gravacao);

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

// "1 · MATERIA PRIMA - A01": nome curto do depósito + onde o item foi contado.
// Externo perde a palavra "EXTERNO"; os demais ficam com as 2 primeiras palavras (3 se a 2ª for "E", "DE"...).
const depComLocal = (emp, cod, corredores) => {
  const d = ((dados && dados.depositos) || []).find((x) => x.empresa === emp && x.codigo === String(cod));
  let nome = ((d && d.descricao) || "").trim().replace(/\s+/g, " ");
  if (/^EXTER[NT]O /i.test(nome)) {
    nome = nome.slice(nome.indexOf(" ") + 1); // há cadastro escrito "EXTERTO"
  } else {
    const p = nome.split(" ");
    nome = p.slice(0, /^(E|DE|DA|DO|EM|PARA)$/i.test(p[1] || "") ? 3 : 2).join(" ");
  }
  return cod + (nome ? " · " + nome : "") + (corredores ? " - " + corredores : "");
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
      r = a.t.localeCompare(b.t, "pt-BR", {
        numeric: true,
        sensitivity: "base",
      });
    }
    return (r || a.i - b.i) * (dir === "desc" ? -1 : 1) || a.i - b.i;
  });
  return itens.map((x) => x.l);
}

// Tabelas grandes mostram no maximo POR_PAGINA linhas por vez; a pagina atual de cada uma fica aqui.
const POR_PAGINA = 100;
const paginas = {};

function tabela(alvo, colunas, linhas, vazio, paginar) {
  if (!linhas.length) {
    alvo.replaceChildren(el("div", { class: "vazio", textContent: vazio }));
    return;
  }
  const o = ordens[alvo.id];
  const colOrdem = o && colunas.find((c) => c.titulo === o.titulo);
  let visiveis = colOrdem ? ordenar(linhas, colOrdem, o.dir) : linhas;
  let rodape = null;
  if (paginar && visiveis.length > POR_PAGINA) {
    const total = Math.ceil(visiveis.length / POR_PAGINA);
    const pag = Math.min(Math.max(paginas[alvo.id] || 1, 1), total);
    paginas[alvo.id] = pag;
    const ini = (pag - 1) * POR_PAGINA;
    visiveis = visiveis.slice(ini, ini + POR_PAGINA);
    const vai = (n) => {
      paginas[alvo.id] = n;
      tabela(alvo, colunas, linhas, vazio, paginar);
    };
    const ant = el("button", { type: "button", disabled: pag <= 1 }, [el("i", { class: "fa-solid fa-chevron-left" }), " Anterior"]);
    const prox = el("button", { type: "button", disabled: pag >= total }, ["Próxima ", el("i", { class: "fa-solid fa-chevron-right" })]);
    ant.onclick = () => vai(pag - 1);
    prox.onclick = () => vai(pag + 1);
    rodape = el("div", { class: "paginacao" }, [
      ant,
      el("span", {
        textContent: "Página " + pag + " de " + total + " · linhas " + (ini + 1) + "–" + (ini + visiveis.length) + " de " + linhas.length,
      }),
      prox,
    ]);
  } else delete paginas[alvo.id];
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
          tabela(alvo, colunas, linhas, vazio, paginar);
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
        { linha: l, class: l.cancelado ? "cancelado" : "" },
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
  alvo.replaceChildren(el("table", {}, [thead, tbody]), ...(rodape ? [rodape] : []));
}

// ---- API ------------------------------------------------------------------------------------------------------
async function api(caminho, opcoes) {
  const r = await fetch(caminho, {
    ...opcoes,
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
  });
  const corpo = await r.json().catch(() => ({}));
  if (!r.ok) {
    const d = corpo.detail;
    // sessao vencida: passa pelo portal de novo (ele devolve aqui sozinho)
    if (r.status === 403 && d && typeof d === "object" && d.entrar) {
      location.href = d.entrar;
      const e = new Error(d.mensagem || "Sessão vencida.");
      e.status = 403;
      e.sessao = true;
      throw e;
    }
    const e = new Error((typeof d === "string" && d) || "Erro " + r.status);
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
  if (!eu || carregando) return;
  carregando = true;
  try {
    dados = await api("/inventario/api/painel");
    $("login").hidden = true;
    $("painel").hidden = false;
    estado("vivo", "ao vivo · atualizado " + dados.geradoEm);
    desenhar();
  } catch (e) {
    if (e.sessao) estado("erro", "sessão vencida, abrindo pelo portal...");
    else estado("erro", "sem resposta do servidor: " + e.message);
  } finally {
    carregando = false;
  }
}

// Quem esta usando e o que pode: "ver" so consulta; "editar" gera base, congela saldo e faz aceite manual.
function aplicarAcesso() {
  $("quem").textContent = eu.nome + " · " + (eu.excluir ? "pode editar e excluir" : eu.editar ? "pode editar" : "só consulta");
  $("avisoGravacao").hidden = !!eu.gravacao;
  const motivoZ = !eu.excluir ? 'Só com nível "excluir" (peça ao TI).' : !eu.gravacao ? "Gravação desativada no servidor." : "";
  $("zerar").disabled = !podeExcluir();
  $("zerar").title = motivoZ;
  const motivo = !eu.editar ? 'Seu acesso é só de consulta (peça nível "editar" ao TI).' : !eu.gravacao ? "Gravação desativada no servidor." : "";
  for (const id of ["gerar", "congelar"]) {
    $(id).disabled = !podeEditar();
    $(id).title = motivo;
  }
}

async function iniciar() {
  try {
    eu = await api("/inventario/api/eu");
  } catch (e) {
    if (!e.sessao) {
      $("login").textContent = "Não foi possível abrir o painel: " + e.message;
      estado("erro", "erro");
    }
    return;
  }
  aplicarAcesso();
  atualizar();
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
  desenharDashboard();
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
const chaveItem = (l) => ({
  empresa: l.empresa,
  deposito: String(l.deposito),
  codItem: l.codItem,
  mascara: l.mascara,
});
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
    await api("/inventario/api/aceite", {
      method: "POST",
      body: JSON.stringify({ ...chaveItem(l), qtd, motivo }),
    });
    await atualizar();
  } catch (e) {
    alert(e.message);
  }
}

async function desfazerAceite(l) {
  if (!confirm("Desfazer o aceite de " + l.codItem + "? O item volta a aguardar decisão (aceite ou 3ª contagem).")) return;
  try {
    await api("/inventario/api/aceite/desfazer", {
      method: "POST",
      body: JSON.stringify(chaveItem(l)),
    });
    await atualizar();
  } catch (e) {
    alert(e.message);
  }
}

function desenharDivergencias(voltaPrimeira) {
  if (voltaPrimeira) delete paginas.tabDivergencias;
  montarSeletorDep($("filtroDepDiv"), daEmp(dados.divergencias));
  const t = $("filtroDiv").value.trim().toLowerCase();
  const dep = $("filtroDepDiv").value;
  const soPend = $("soPendentes").getAttribute("aria-pressed") === "true";
  const linhas = daEmp(dados.divergencias).filter(
    (l) => (!dep || l.empresa + "|" + l.deposito === dep) && (!soPend || l.situacao === "AGUARDA 3A") && contem(l, t, ["codItem", "mascara", "descricao", "deposito"]),
  );
  const pendentes = daEmp(dados.divergencias).filter((l) => l.situacao === "AGUARDA 3A").length;
  $("infoDiv").textContent = "mostrando " + linhas.length + " de " + daEmp(dados.divergencias).length + " · " + pendentes + " aguardando decisão";
  tabela(
    $("tabDivergencias"),
    [
      { titulo: "Empresa", valor: (l) => empNome(l.empresa) },
      {
        titulo: "Depósito",
        valor: (l) => depComLocal(l.empresa, l.deposito, l.corredores),
      },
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
        valor: (l) => (l.situacao === "AGUARDA 3A" ? etiqueta("Aguarda decisão", "erro") : l.situacao === "ACEITO" ? etiqueta("Aceito: " + fmt(l.qtdFinal), "ok") : etiqueta("Decidido na 3ª", "aviso")),
      },
      {
        titulo: "Aceite manual",
        valor: (l) =>
          l.situacao === "ACEITO"
            ? el("span", {}, [
                l.motivo
                  ? el("span", {
                      class: "info",
                      textContent: l.motivo + " ",
                      title: "Motivo informado",
                    })
                  : "",
                podeEditar()
                  ? el("button", {
                      type: "button",
                      class: "sec",
                      textContent: "Desfazer",
                      onclick: () => desfazerAceite(l),
                    })
                  : "",
              ])
            : podeEditar()
              ? el("button", {
                  type: "button",
                  class: "sec",
                  textContent: "Aceitar…",
                  title: "Fechar este item sem fazer a 3ª contagem",
                  onclick: () => aceitarItem(l),
                })
              : "—",
      },
    ],
    linhas,
    daEmp(dados.divergencias).length ? (soPend && !pendentes ? "Nenhuma divergência pendente." : "Nenhum resultado para o filtro.") : "Nenhuma divergência até agora.",
    true,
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
    ["empsZerar", "empZ"],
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
// Valores de ajuste conforme o modo. Em "Geral" o item NÃO CONTADO entra como falta (a exportação o lança com quantidade
// final 0, diferença = -saldo); em "Contados" só valem os itens já avaliados. faltaVlr vem negativa do servidor.
const sobraM = (t) => t.sobraVlr || 0;
const faltaM = (t) => (t.faltaVlr || 0) - (geral() ? t.naoContadosVlr || 0 : 0);
const difLiqM = (t) => sobraM(t) + faltaM(t);
const difTotM = (t) => sobraM(t) - faltaM(t);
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
        desenharDashboard();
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
    cartao("Diferença líquida", comSinal(difLiqM(t)), "sobra − falta", false, sinal(difLiqM(t))),
    cartao("Sobras", fmtR(sobraM(t)), "contado a mais que o ERP", true, "pos"),
    cartao("Faltas", fmtR(faltaM(t)), geral() ? "contado a menos que o ERP + itens não contados" : "contado a menos que o ERP", true, "neg"),
    cartao("Diferença total", fmtR(difTotM(t)), "sobras + faltas, sem compensar uma com a outra", true),
    cartao("Aguardam decisão", fmt(t.aguarda3), "1ª ≠ 2ª, ainda sem aceite: sem valor final", true),
    cartao("Não contados", fmt(t.naoContados), fmtR(t.naoContadosVlr) + " em estoque no ERP", true),
    cartao("Valor do estoque (ERP)", fmtR(t.valorErp), fmt(t.itensErp) + " itens com saldo", true),
  ];
}

function desenharResumoEmpresas() {
  const ids = new Set();
  for (const lista of [dados.base, dados.contagensPorEmpresa, dados.saldo, dados.situacaoPorEmpresa]) (lista || []).forEach((x) => ids.add(x.empresa));
  const alvo = $("colunasEmpresas"); // as colunas por empresa mostram todas as empresas: o filtro de empresa não se aplica aqui
  if (!ids.size) {
    alvo.replaceChildren(
      el("div", {
        class: "msg aviso",
        textContent: "Nenhuma empresa com base, contagem ou saldo ainda. Use a aba Configurações.",
      }),
    );
    return;
  }
  const nomes = { 1: "1ª contagem", 2: "2ª contagem", 3: "3ª contagem" };
  const colunas = [...ids]
    .sort((a, b) => a - b)
    .map((emp) => {
      const cs = [1, 2, 3].map(
        (n) =>
          (dados.contagensPorEmpresa || []).find((c) => c.empresa === emp && c.contagem === n) || {
            contagem: n,
            lancamentos: 0,
            itens: 0,
            pessoas: 0,
            ultimoEnvio: null,
          },
      );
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
          cartao("Conferidos", fmt(sit["CONFERIDO"] || 0), "1ª = 2ª, ou só a 1ª (2ª copiada)"),
          cartao("Aguardam decisão", fmt(sit["AGUARDA 3A"] || 0), "1ª ≠ 2ª, sem aceite manual nem 3ª"),
          cartao("Decididos na 3ª", fmt(sit["DECIDIDO NA 3A"] || 0), "1ª ≠ 2ª, 3ª lançada"),
          cartao("Aceitos sem 3ª", fmt(sit["ACEITO"] || 0), "1ª ≠ 2ª, fechados pelo responsável"),
        ]),
        el("h3", { class: "cab-seg" }, [el("span", { textContent: "Resultado contra o saldo do ERP" }), seletorAcuracidade()]),
        kpi
          ? el("div", { class: "grade" }, cartoesErpEmpresa(kpi))
          : el("div", {
              class: "msg aviso",
              textContent: "Saldo do ERP desta empresa ainda não congelado (aba Configurações).",
            }),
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
  {
    titulo: "Acuracidade (itens)",
    valor: (l) => fmtPct(acurItens(l)),
    num: true,
  },
  {
    titulo: "Acuracidade (valor)",
    valor: (l) => fmtPct(acurValor(l)),
    num: true,
  },
  { titulo: "Sobra", valor: (l) => fmtR(sobraM(l)), num: true },
  { titulo: "Falta", valor: (l) => fmtR(faltaM(l)), num: true },
  {
    titulo: "Diferença líquida",
    valor: (l) =>
      el("span", {
        class: sinal(difLiqM(l)),
        textContent: comSinal(difLiqM(l)),
      }),
    num: true,
  },
  { titulo: "Aguardam decisão", valor: (l) => fmt(l.aguarda3), num: true },
  { titulo: "Não contados", valor: (l) => fmt(l.naoContados), num: true },
  {
    titulo: "Valor não contado",
    valor: (l) => fmtR(l.naoContadosVlr),
    num: true,
  },
];

function desenharErp() {
  const k = dados.kpis || {};
  if (!k.total) {
    mensagem($("msgErp"), "aviso", (dados.saldo || []).length ? "Sem itens para comparar ainda." : "Congele o saldo do ERP (aba Configurações) para ver acuracidade e diferença em valor.");
    $("tabEmpresa").replaceChildren();
    $("tabDeposito").replaceChildren();
    $("tabDivErp").replaceChildren();
    $("tabNaoContados").replaceChildren();
    ncChave = null;
    ncLinhas = [];
    $("infoErp").textContent = "";
    $("infoNc").textContent = "";
    return;
  }
  $("msgErp").replaceChildren(
    el("div", {
      class: "msg info",
      textContent:
        "Comparação da contagem final (1ª = 2ª; só a 1ª quando não houve 2ª, que é copiada; aceite manual ou 3ª quando divergem) com o saldo congelado. Acuracidade por itens = itens iguais ÷ base. Acuracidade por valor = 1 − (sobras + faltas, somadas sem compensar uma com a outra) ÷ valor da base. Base ‘Contados’ = só os itens avaliados (os que aguardam decisão e os não contados ficam de fora); base ‘Geral’ = o estoque todo (avaliados + aguardam decisão + não contados), então a acuracidade só chega perto do real quando a contagem termina.",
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
  desenharNaoContados();
}

// A lista vem do servidor ja filtrada por empresa/deposito (sem corte); so e' buscada de novo quando o filtro ou as
// quantidades de nao contados mudam, e nao a cada atualizacao do painel.
let ncLinhas = [];
let ncChave = null; // filtro + quantidades da lista carregada (ou em carregamento)

async function desenharNaoContados() {
  const sel = $("filtroDepNc");
  montarSeletorDep(sel);
  const [empSel, depSel] = sel.value ? sel.value.split("|") : [empFiltro(), ""];
  const q = new URLSearchParams();
  if (empSel !== null) q.set("empresa", empSel);
  if (depSel) q.set("deposito", depSel);
  const resumo = daEmp(dados.porDeposito).filter((d) => !sel.value || d.empresa + "|" + d.deposito === sel.value);
  const chave = JSON.stringify([q.toString(), resumo.map((d) => [d.empresa, d.deposito, d.naoContados, d.naoContadosVlr]), (dados.saldo || []).map((s) => s.congeladoEm)]);
  if (chave === ncChave) return mostrarNaoContados();
  ncChave = chave;
  $("infoNc").textContent = "carregando...";
  try {
    const r = await api("/inventario/api/nao-contados?" + q);
    if (chave !== ncChave) return; // o filtro mudou enquanto carregava
    ncLinhas = r.itens;
    mostrarNaoContados();
  } catch (e) {
    if (chave !== ncChave) return;
    ncChave = null; // tenta de novo na proxima atualizacao
    ncLinhas = [];
    $("tabNaoContados").replaceChildren();
    $("infoNc").textContent = "falha ao carregar a lista: " + e.message;
  }
}

function mostrarNaoContados() {
  $("infoNc").textContent = fmt(ncLinhas.length) + (ncLinhas.length === 1 ? " item não contado" : " itens não contados") + " (maior valor primeiro)";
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
    ncLinhas,
    $("filtroDepNc").value ? "Nenhum item não contado no depósito escolhido." : "Nenhum item com saldo ficou sem contagem.",
    true,
  );
}

function linhasDifErp() {
  const t = $("filtroErp").value.trim().toLowerCase();
  const dep = $("filtroDepErp").value;
  return daEmp(dados.divergenciasErp).filter((l) => (!dep || l.empresa + "|" + l.deposito === dep) && contem(l, t, ["codItem", "mascara", "descricao", "deposito"]));
}

// Ordem natural dos depositos: por empresa e depois pelo numero (1, 3, 19, 22... e nao 1, 19, 22, 3).
const cmpDep = (a, b) =>
  a.empresa - b.empresa ||
  String(a.deposito).localeCompare(String(b.deposito), "pt-BR", {
    numeric: true,
  });
// Seletor de deposito: os que tem saldo no ERP + os que aparecem nas linhas da propria tabela; o escolhido sobrevive
// as atualizacoes automaticas do painel.
function montarSeletorDep(sel, linhasExtras) {
  const vistos = new Map();
  for (const d of [...daEmp(dados.porDeposito), ...(linhasExtras || [])])
    vistos.set(d.empresa + "|" + d.deposito, {
      empresa: d.empresa,
      deposito: d.deposito,
    });
  const ordenados = [...vistos.values()].sort(cmpDep);
  const varias = new Set(ordenados.map((d) => d.empresa)).size > 1;
  const lista = ordenados.map((d) => ({
    v: d.empresa + "|" + d.deposito,
    t: (varias ? empNome(d.empresa) + " · " : "") + depLabel(d.empresa, d.deposito),
  }));
  const chave = lista.map((x) => x.v + x.t).join(";");
  if (sel.dataset.pronto === chave) return;
  const atual = sel.value;
  sel.replaceChildren(el("option", { value: "", textContent: "Todos os depósitos" }), ...lista.map((x) => el("option", { value: x.v, textContent: x.t })));
  sel.value = lista.some((x) => x.v === atual) ? atual : "";
  sel.dataset.pronto = chave;
}

function desenharDifErp(voltaPrimeira) {
  if (voltaPrimeira) delete paginas.tabDivErp;
  montarSeletorDep($("filtroDepErp"), daEmp(dados.divergenciasErp));
  const linhas = linhasDifErp();
  $("infoErp").textContent = "mostrando " + linhas.length + " de " + daEmp(dados.divergenciasErp).length + " (máx. 500, por valor)";
  tabela(
    $("tabDivErp"),
    [
      { titulo: "Empresa", valor: (l) => empNome(l.empresa) },
      {
        titulo: "Depósito",
        valor: (l) => depComLocal(l.empresa, l.deposito, l.corredores),
      },
      { titulo: "Código", valor: (l) => l.codItem },
      { titulo: "Máscara", valor: (l) => (l.mascara === "-" ? "" : l.mascara) },
      { titulo: "Descrição", valor: (l) => l.descricao || "", desc: true },
      { titulo: "Saldo ERP", valor: (l) => fmt(l.sldErp), num: true },
      { titulo: "Contado", valor: (l) => fmt(l.qtdFinal), num: true },
      {
        titulo: "Dif. qtd",
        valor: (l) =>
          el("span", {
            class: sinal(l.difQtd),
            textContent: (l.difQtd > 0 ? "+" : "") + fmt(l.difQtd),
          }),
        num: true,
      },
      { titulo: "Custo", valor: (l) => fmtR(l.custo), num: true },
      {
        titulo: "Dif. R$",
        valor: (l) =>
          el("span", {
            class: sinal(l.difVlr),
            textContent: comSinal(l.difVlr),
          }),
        num: true,
      },
      {
        titulo: "Origem",
        valor: (l) =>
          etiqueta(
            l.situacao === "CONFERIDO" ? (l.copiada2 === "S" ? "Só 1ª (2ª copiada)" : "1ª = 2ª") : l.situacao === "ACEITO" ? "Aceito manual" : "3ª contagem",
            l.situacao === "CONFERIDO" && l.copiada2 !== "S" ? "ok" : "aviso",
          ),
      },
    ],
    linhas,
    daEmp(dados.divergenciasErp).length ? "Nenhum resultado para o filtro." : "Nenhuma diferença contra o ERP até agora.",
    true,
  );
}

// ---- Dashboard: comparativos entre depositos, percentuais, ajustes e top 10 (tudo calculado no navegador, com o que o
// painel ja recebe: porDeposito, kpis e divergenciasErp) -----------------------------------------------------------
const pct1 = (n) =>
  n === null || n === undefined
    ? "—"
    : Number(n).toLocaleString("pt-BR", {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }) + "%";

const ICONES_PAINEL = {
  Situação: "chart-pie",
  Andamento: "bars-progress",
  "Acuracidade por itens": "bullseye",
  "Acuracidade por valor": "coins",
  Ajuste: "scale-balanced",
  "Top 10": "ranking-star",
};
const fa = (nome, extra) => el("i", { class: "fa-solid fa-" + nome + (extra ? " " + extra : "") });
function dashPainel(titulo, sub, filhos, largo) {
  const chave = Object.keys(ICONES_PAINEL).find((k) => titulo.startsWith(k));
  const h3 = el("h3", {}, [chave ? fa(ICONES_PAINEL[chave]) : "", " " + titulo]);
  return el("div", { class: "dash-painel" + (largo ? " largo" : "") }, [h3, el("div", { class: "sub", textContent: sub || "" }), ...[].concat(filhos)]);
}

const NS = "http://www.w3.org/2000/svg";
function svg(tag, attrs, filhos) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    // var(--x) não funciona em atributo de apresentação em todo navegador: vai para o style
    if ((k === "fill" || k === "stroke") && String(v).startsWith("var(")) e.style.setProperty(k, v);
    else e.setAttribute(k, v);
  }
  for (const f of [].concat(filhos || [])) e.append(f);
  return e;
}
const COR = {
  ok: "var(--green)",
  erro: "var(--red)",
  aviso: "var(--yellow)",
  nc: "var(--text2)",
  prim: "var(--accent)",
};
const corAcur = (v) => (v === null || v === undefined ? COR.nc : v >= 98 ? COR.ok : v >= 90 ? COR.aviso : COR.erro);

// Anel de progresso (0-100) com o valor no centro.
function anel(pct, cor, texto, tam) {
  const r = 42,
    c = 2 * Math.PI * r,
    v = Math.max(0, Math.min(100, pct || 0));
  return svg(
    "svg",
    {
      viewBox: "0 0 100 100",
      width: tam || 96,
      height: tam || 96,
      class: "anel",
    },
    [
      svg("circle", {
        cx: 50,
        cy: 50,
        r,
        fill: "none",
        stroke: "var(--border)",
        "stroke-width": 11,
      }),
      svg("circle", {
        cx: 50,
        cy: 50,
        r,
        fill: "none",
        stroke: cor,
        "stroke-width": 11,
        "stroke-linecap": "round",
        "stroke-dasharray": (c * v) / 100 + " " + c,
        transform: "rotate(-90 50 50)",
      }),
      svg(
        "text",
        {
          x: 50,
          y: 56,
          "text-anchor": "middle",
          "font-size": 19,
          "font-weight": 700,
          fill: "var(--text)",
        },
        [document.createTextNode(texto)],
      ),
    ],
  );
}

// Rosca: segs = [{valor, cor, dica}]; centro = [linha grande, linha pequena]
function rosca(segs, centro) {
  const r = 70,
    c = 2 * Math.PI * r,
    tot = segs.reduce((s, x) => s + x.valor, 0) || 1;
  let acum = 0;
  const fatias = segs
    .filter((x) => x.valor > 0)
    .map((x) => {
      const len = (c * x.valor) / tot;
      const e = svg(
        "circle",
        {
          cx: 100,
          cy: 100,
          r,
          fill: "none",
          stroke: x.cor,
          "stroke-width": 30,
          "stroke-dasharray": Math.max(0, len - (segs.filter((y) => y.valor > 0).length > 1 ? 1.5 : 0)) + " " + c,
          "stroke-dashoffset": -acum,
          transform: "rotate(-90 100 100)",
          class: "fatia",
        },
        [svg("title", {}, [document.createTextNode(x.dica || "")])],
      );
      acum += len;
      return e;
    });
  return svg("svg", { viewBox: "0 0 200 200", class: "rosca" }, [
    svg("circle", {
      cx: 100,
      cy: 100,
      r,
      fill: "none",
      stroke: "var(--border)",
      "stroke-width": 30,
    }),
    ...fatias,
    svg(
      "text",
      {
        x: 100,
        y: 102,
        "text-anchor": "middle",
        "font-size": 30,
        "font-weight": 700,
        fill: "var(--text)",
      },
      [document.createTextNode(centro[0])],
    ),
    svg(
      "text",
      {
        x: 100,
        y: 124,
        "text-anchor": "middle",
        "font-size": 12,
        fill: "var(--text2)",
      },
      [document.createTextNode(centro[1])],
    ),
  ]);
}

// Cartao de KPI com icone; "visual" (opcional) e' um anel que fica a direita.
function kpi(icone, cor, titulo, valor, info, classeValor, visual) {
  return el("div", { class: "kpi", style: "--cor:" + cor }, [
    el("div", { class: "kpi-icone" }, [fa(icone)]),
    el("div", { class: "kpi-corpo" }, [
      el("div", { class: "kpi-titulo", textContent: titulo }),
      el("div", {
        class: "kpi-valor " + (classeValor || ""),
        textContent: valor,
      }),
      el("div", { class: "kpi-info", textContent: info || "" }),
    ]),
    visual || "",
  ]);
}

// Uma linha de barra: segmentos = [{pct (0-100), cls, dica}]
function barraLinha(rotulo, segmentos, valorTexto, dica) {
  const barra = el(
    "div",
    { class: "barra", title: dica || "" },
    segmentos
      .filter((x) => x.pct > 0)
      .map((x) =>
        el("i", {
          class: x.cls,
          style: "width:" + Math.min(100, x.pct) + "%",
          title: x.dica || dica || "",
        }),
      ),
  );
  return el("div", { class: "barra-linha" }, [el("span", { class: "rot", title: rotulo, textContent: rotulo }), barra, el("span", { class: "val", textContent: valorTexto })]);
}

function legenda(itens) {
  return el(
    "div",
    { class: "legenda" },
    itens.map((x) => el("span", {}, [el("i", { class: "c-" + x[0] }), x[1]])),
  );
}

function desenharDashboard() {
  const alvo = $("dashboard");
  if (!alvo) return;
  const k = dados.kpis || {};
  if (!k.total) {
    alvo.replaceChildren(
      el("div", {
        class: "msg aviso",
        textContent: (dados.saldo || []).length ? "Sem itens para comparar ainda." : "Congele o saldo do ERP (aba Configurações) para ver o dashboard.",
      }),
    );
    return;
  }
  const filtro = empFiltro();
  const t = filtro === null ? k.total : (k.porEmpresa || []).find((x) => x.empresa === filtro);
  const deps = daEmp(dados.porDeposito).slice().sort(cmpDep);
  if (!t || !deps.length) {
    alvo.replaceChildren(
      el("div", {
        class: "msg aviso",
        textContent: "Sem dados desta empresa ainda.",
      }),
    );
    return;
  }
  const ativos = deps; // todos os depósitos aparecem, inclusive os ainda sem contagem
  const notaOcultos = "";
  const vazio = () =>
    el("div", {
      class: "dash-vazio",
      textContent: "Nenhum depósito com contagem final ainda.",
    });
  const rotDep = (d) => (filtro === null ? "E" + d.empresa + " · " : "") + depLabel(d.empresa, d.deposito);
  const total = totalItens(t);
  const errados = Math.max(0, (t.avaliados || 0) - (t.iguais || 0));
  const pcT = (n) => (total ? (100 * n) / total : 0);
  const pctAjuste = t.valorErp ? (100 * difTotM(t)) / t.valorErp : null;
  const concluido = total ? (100 * (t.avaliados || 0)) / total : null;

  const cab = el("div", { class: "dash-cab" }, [el("h2", {}, [fa("gauge-high"), " Dashboard" + (filtro === null ? "" : " — empresa " + empNome(filtro))]), seletorAcuracidade()]);

  const ai = acurItens(t),
    av = acurValor(t);
  // Em "Geral" os não contados já estão nas Faltas; aqui fica só o que ainda depende de decisão (aceite ou 3ª).
  const naoConf = geral() ? t.aguarda3Vlr || 0 : (t.naoContadosVlr || 0) + (t.aguarda3Vlr || 0);
  const cartoes = el("div", { class: "kpis" }, [
    kpi("bullseye", corAcur(ai), "Acuracidade por itens", fmtPct(ai), fmt(t.iguais) + " de " + fmt(geral() ? total : t.avaliados) + " itens batem com o ERP", "", anel(ai, corAcur(ai), pct1(ai))),
    kpi("coins", corAcur(av), "Acuracidade por valor", fmtPct(av), "sobre " + fmtR(geral() ? t.valorErp : t.valorErpAvaliado), "", anel(av, corAcur(av), pct1(av))),
    kpi("list-check", COR.prim, "Contagem concluída", fmtPct(concluido), fmt(t.avaliados) + " de " + fmt(total) + " itens com resultado final", "", anel(concluido, COR.prim, pct1(concluido))),
    kpi("wallet", difLiqM(t) >= 0 ? COR.ok : COR.erro, "Ajuste líquido a lançar", comSinal(difLiqM(t)), "sobras − faltas", sinal(difLiqM(t))),
    kpi("arrow-trend-up", COR.ok, "Sobras", fmtR(sobraM(t)), "ajuste de entrada", "pos"),
    kpi("arrow-trend-down", COR.erro, "Faltas", fmtR(faltaM(t)), geral() ? "ajuste de saída (inclui não contados)" : "ajuste de saída", "neg"),
    kpi("scale-balanced", COR.prim, "Ajuste total (sobras + faltas)", fmtR(difTotM(t)), (pctAjuste === null ? "" : fmtPct(pctAjuste) + " do estoque · ") + "sem compensar sobra com falta"),
    kpi(
      "hourglass-half",
      COR.aviso,
      geral() ? "Aguardam decisão (valor)" : "Valor ainda não conferido",
      fmtR(naoConf),
      geral() ? fmt(t.aguarda3 || 0) + " itens sem valor final, fora das faltas" : fmt((t.naoContados || 0) + (t.aguarda3 || 0)) + " itens (não contados + aguardam decisão)",
    ),
  ]);

  // 1) situacao dos itens: rosca + legenda com icones
  const fatiasSit = [
    { chave: "Certos", icone: "circle-check", cor: COR.ok, valor: t.iguais },
    { chave: "Errados", icone: "circle-xmark", cor: COR.erro, valor: errados },
    {
      chave: "Aguardam decisão",
      icone: "rotate",
      cor: COR.aviso,
      valor: t.aguarda3 || 0,
    },
    {
      chave: "Não contados",
      icone: "box-open",
      cor: COR.nc,
      valor: t.naoContados || 0,
    },
  ];
  const statusLinhas = [
    el("div", { class: "rosca-caixa" }, [
      rosca(
        fatiasSit.map((f) => ({
          valor: f.valor,
          cor: f.cor,
          dica: f.chave + ": " + fmt(f.valor) + " (" + pct1(pcT(f.valor)) + ")",
        })),
        [fmt(total), "itens"],
      ),
      el(
        "ul",
        { class: "rosca-leg" },
        fatiasSit.map((f) =>
          el("li", { style: "--cor:" + f.cor }, [
            el("span", { class: "leg-icone" }, [fa(f.icone)]),
            el("span", { class: "leg-nome", textContent: f.chave }),
            el("span", { class: "leg-qtd", textContent: fmt(f.valor) }),
            el("span", { class: "leg-pct", textContent: pct1(pcT(f.valor)) }),
          ]),
        ),
      ),
    ]),
  ];

  // 2) acuracidade por deposito (pior primeiro)
  const barrasAcur = (campo, rotulo) =>
    ativos
      .map((d) => ({ d, v: campo(d) }))
      .sort((a, b) => (a.v === null) - (b.v === null) || a.v - b.v)
      .map(({ d, v }) =>
        barraLinha(
          rotDep(d),
          [
            {
              pct: v || 0,
              cls: v === null ? "c-nc" : v >= 98 ? "c-ok" : v >= 90 ? "c-aviso" : "c-erro",
            },
          ],
          pct1(v),
          rotulo + ": " + fmtPct(v),
        ),
      );
  const base = geral() ? "estoque todo" : "só itens avaliados";

  // 3) ajuste (R$) por deposito: sobra x falta, maior primeiro; mostra o peso no ajuste total
  const maiorAj = Math.max(1, ...ativos.map((d) => difTotM(d)));
  const totAj = ativos.reduce((s, d) => s + difTotM(d), 0);
  const barrasAjuste = ativos
    .slice()
    .sort((a, b) => difTotM(b) - difTotM(a))
    .map((d) => {
      const sob = sobraM(d),
        fal = -faltaM(d),
        mod = sob + fal;
      return barraLinha(
        rotDep(d),
        [
          {
            pct: (100 * sob) / maiorAj,
            cls: "c-ok",
            dica: "Sobra " + fmtR(sob),
          },
          {
            pct: (100 * fal) / maiorAj,
            cls: "c-erro",
            dica: "Falta " + fmtR(-fal),
          },
        ],
        fmtR(mod) + (totAj ? " · " + pct1((100 * mod) / totAj) : ""),
        "Sobra " + fmtR(sob) + " · Falta " + fmtR(-fal) + " · líquido " + comSinal(sob - fal),
      );
    });

  // 4) andamento por deposito (itens avaliados / aguardam 3a / nao contados)
  const barrasAndamento = ativos
    .map((d) => ({ d, tot: totalItens(d) }))
    .sort((a, b) => (a.d.avaliados || 0) / (a.tot || 1) - (b.d.avaliados || 0) / (b.tot || 1))
    .map(({ d, tot }) =>
      barraLinha(
        rotDep(d),
        [
          {
            pct: tot ? (100 * (d.avaliados || 0)) / tot : 0,
            cls: "c-prim",
            dica: "Avaliados: " + fmt(d.avaliados),
          },
          {
            pct: tot ? (100 * (d.aguarda3 || 0)) / tot : 0,
            cls: "c-aviso",
            dica: "Aguardam decisão: " + fmt(d.aguarda3),
          },
          {
            pct: tot ? (100 * (d.naoContados || 0)) / tot : 0,
            cls: "c-nc",
            dica: "Não contados: " + fmt(d.naoContados),
          },
        ],
        pct1(tot ? (100 * (d.avaliados || 0)) / tot : null) + " · " + fmt(tot),
      ),
    );

  // 5) top 10 itens com maior diferenca em valor (divergenciasErp ja vem ordenada por |R$|)
  const top = daEmp(dados.divergenciasErp)
    .filter((l) => l.difVlr)
    .slice()
    .sort((a, b) => Math.abs(b.difVlr) - Math.abs(a.difVlr))
    .slice(0, 10);
  const tabTop = el("div", { class: "tabela" });
  tabela(
    tabTop,
    [
      { titulo: "#", valor: (l) => top.indexOf(l) + 1, num: true },
      { titulo: "Depósito", valor: (l) => rotDep(l) },
      { titulo: "Código", valor: (l) => l.codItem },
      { titulo: "Máscara", valor: (l) => (l.mascara === "-" ? "" : l.mascara) },
      { titulo: "Descrição", valor: (l) => l.descricao || "", desc: true },
      { titulo: "Saldo ERP", valor: (l) => fmt(l.sldErp), num: true },
      { titulo: "Contado", valor: (l) => fmt(l.qtdFinal), num: true },
      {
        titulo: "Dif. qtd",
        valor: (l) =>
          el("span", {
            class: sinal(l.difQtd),
            textContent: (l.difQtd > 0 ? "+" : "") + fmt(l.difQtd),
          }),
        num: true,
      },
      {
        titulo: "Dif. %",
        valor: (l) => (l.sldErp ? fmtPct((100 * l.difQtd) / l.sldErp) : "—"),
        num: true,
      },
      {
        titulo: "Dif. R$",
        valor: (l) =>
          el("span", {
            class: sinal(l.difVlr),
            textContent: comSinal(l.difVlr),
          }),
        num: true,
      },
    ],
    top,
    "Nenhuma diferença em valor até agora.",
  );
  const somaTop = top.reduce((s, l) => s + Math.abs(l.difVlr), 0);

  alvo.replaceChildren(
    cab,
    cartoes,
    el("div", { class: "dash-grade" }, [
      dashPainel("Situação dos itens", "Quantidade de itens por resultado (base: estoque todo)", statusLinhas),
      dashPainel("Andamento por depósito", "Quanto de cada depósito já tem resultado final (menos concluído primeiro)" + notaOcultos, [
        ...(barrasAndamento.length ? barrasAndamento : [vazio()]),
        legenda([
          ["prim", "Avaliados"],
          ["aviso", "Aguardam decisão"],
          ["nc", "Não contados"],
        ]),
      ]),
      dashPainel(
        "Acuracidade por itens (%)",
        "Itens que batem com o ERP, base: " + base + " — verde ≥ 98%, amarelo ≥ 90% (pior primeiro)" + notaOcultos,
        barrasAcur((d) => acurItens(d), "Itens"),
      ),
      dashPainel(
        "Acuracidade por valor (%)",
        "1 − ajuste total ÷ valor, base: " + base + " (pior primeiro)" + notaOcultos,
        barrasAcur((d) => acurValor(d), "Valor"),
      ),
      dashPainel(
        "Ajuste em R$ por depósito",
        "Sobra + falta de cada depósito (sem compensar uma com a outra) e a parte dele no ajuste total (maior primeiro)" + notaOcultos,
        [
          ...(barrasAjuste.length ? barrasAjuste : [vazio()]),
          legenda([
            ["ok", "Sobra (entrada)"],
            ["erro", "Falta (saída)"],
          ]),
        ],
        true,
      ),
      dashPainel(
        "Top 10 itens com maior diferença em R$",
        top.length ? "Somam " + fmtR(somaTop) + " (sobras e faltas somadas)" + (difTotM(t) ? " (" + pct1((100 * somaTop) / difTotM(t)) + " do ajuste total)" : "") : "",
        tabTop,
        true,
      ),
    ]),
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
const ESTILO_STATUS = {
  CERTO: "st_certo",
  ERRADO: "st_erro",
  "AGUARDA DECISAO": "st_aguarda",
  "NAO CONTADO": "st_nc",
  "NAO CADASTRADO": "st_ncad",
};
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
  const STATUS = ["CERTO", "ERRADO", "AGUARDA DECISAO", "NAO CONTADO", "NAO CADASTRADO", "SEM SALDO ERP"];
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
    {
      nome: "Resumo",
      cab: ["Depósito", "Descrição", "Itens", ...STATUS, "Diferença R$"],
      larg: [10, 30, 8, 10, 10, 17, 14, 16, 16, 14],
      linhas: linhasResumo,
      semGrade: true,
    },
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
    const r = await api("/inventario/api/exportar?empresa=" + empresa);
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
    ...ids.map((id) =>
      el("button", {
        type: "button",
        class: "principal",
        textContent: "Baixar Empresa " + empNome(id) + " (.xlsx)",
        onclick: (ev) => baixarExportacao(id, ev.currentTarget),
      }),
    ),
  );
  if (!ids.length)
    alvo.replaceChildren(
      el("span", {
        class: "info",
        textContent: "Nenhuma empresa com base ou saldo ainda.",
      }),
    );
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
  const blob = new Blob(["\ufeff" + [cab.join(";"), ...linhas].join("\r\n")], {
    type: "text/csv;charset=utf-8",
  });
  const a = el("a", {
    href: URL.createObjectURL(blob),
    download: "inventario-diferencas-erp.csv",
  });
  document.body.append(a);
  a.click();
  a.remove();
}

// ---- eventos --------------------------------------------------------------------------------------------------
$("tema").onclick = () => {
  // mesmo tema do Gerenciador (localStorage "mazi_tema"): escuro por padrao
  const claro = document.documentElement.getAttribute("data-theme") !== "light";
  if (claro) document.documentElement.setAttribute("data-theme", "light");
  else document.documentElement.removeAttribute("data-theme");
  try {
    localStorage.setItem("mazi_tema", claro ? "light" : "dark");
  } catch (e) {
    /* sem storage */
  }
};
$("filtroDiv").oninput = () => dados && desenharDivergencias(true);
$("filtroDepDiv").onchange = () => dados && desenharDivergencias(true);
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
    if (dados) desenharDivergencias(true);
  };
}
$("filtroErp").oninput = () => dados && dados.kpis && dados.kpis.total && desenharDifErp(true);
$("filtroDepErp").onchange = () => dados && dados.kpis && dados.kpis.total && desenharDifErp(true);
$("baixarErp").onclick = () => dados && baixarCsvErp();

// ---- edicao de um lancamento (quantidade e/ou deposito) dentro do detalhe do item ---------------------------------
let edicao = null; // {item, lanc, lista, restoManual, consulta}

function celulaContador(x) {
  const marca = x.substituido ? " (substituído)" : x.cancelado ? " (cancelado)" : "";
  const info = x.substituido || x.edicao;
  const base = el("div", { textContent: x.contador + marca });
  if (!info) return base;
  return el("div", {}, [
    base,
    el("div", {
      class: "suave det-motivo",
      textContent: "editado por " + info.usuario + ": " + info.motivo,
      title: info.quando,
    }),
  ]);
}

function fecharEdicao() {
  edicao = null;
  $("detEdicao").hidden = true;
  $("detEdicao").reset();
  $("edInfo").replaceChildren();
}

function abrirEdicao(item, lanc, lista) {
  edicao = { item, lanc, lista, restoManual: false, consulta: 0 };
  $("detMsg").replaceChildren();
  const deps = ((dados && dados.depositos) || []).filter((d) => d.empresa === item.empresa);
  if (!deps.some((d) => d.codigo === String(item.deposito))) deps.push({ empresa: item.empresa, codigo: String(item.deposito) });
  deps.sort((a, b) => String(a.codigo).localeCompare(String(b.codigo), "pt-BR", { numeric: true }));
  $("edDep").replaceChildren(...deps.map((d) => el("option", { value: d.codigo, textContent: depLabel(item.empresa, d.codigo) })));
  $("edDep").value = String(item.deposito);
  $("edQtd").value = lanc.qtd;
  $("edTitulo").textContent = "Editar: " + lanc.contagem + "ª contagem · corredor " + lanc.corredor + " · " + lanc.contador + " · " + fmt(lanc.qtd);
  $("detEdicao").hidden = false;
  ajustarEdicao();
  $("edDep").focus();
  $("detEdicao").scrollIntoView({ block: "nearest" });
}

// Mostra o campo "fica no deposito atual" quando muda o deposito e avisa do que ja existe no destino.
async function ajustarEdicao() {
  if (!edicao) return;
  const { item, lanc, lista } = edicao;
  const destino = $("edDep").value;
  const mudou = destino !== String(item.deposito);
  $("edRestoCampo").hidden = !mudou;
  $("edResto").required = mudou;
  $("edQtdRotulo").textContent = mudou ? "Vai para o novo depósito" : "Quantidade";
  $("edRestoRotulo").textContent = "Fica no depósito " + item.deposito;
  if (mudou && !edicao.restoManual) {
    const resto = Math.round((lanc.qtd - Number($("edQtd").value || 0)) * 1000) / 1000;
    $("edResto").value = Math.max(0, resto);
  }

  const avisos = [];
  const outras = [...new Set(lista.filter((x) => !x.cancelado && x.contagem !== lanc.contagem).map((x) => x.contagem + "ª"))];
  if (outras.length)
    avisos.push(
      el("div", {
        class: "msg aviso",
        textContent: "Este item também tem " + outras.join(" e ") + " contagem no depósito " + item.deposito + ". Só esta linha será alterada: confira se precisa editar as outras.",
      }),
    );
  const desenhar = (extra) => $("edInfo").replaceChildren(...(extra ? [extra] : []), ...avisos);
  const vez = ++edicao.consulta;
  if (!mudou) return desenhar();
  desenhar(el("div", { class: "msg info", textContent: "Consultando o depósito de destino..." }));
  let texto, tipo;
  try {
    const q = new URLSearchParams({ empresa: item.empresa, deposito: destino, codItem: item.codItem, mascara: item.mascara });
    const r = await api("/inventario/api/contagens-item?" + q);
    const soma = {};
    for (const x of r.lancamentos || []) if (!x.cancelado) soma[x.contagem] = (soma[x.contagem] || 0) + x.qtd;
    const partes = Object.keys(soma).map((n) => n + "ª contagem: " + fmt(soma[n]));
    tipo = partes.length ? "aviso" : "info";
    texto = partes.length
      ? "Atenção: este item já foi contado no depósito " + destino + " (" + partes.join(" · ") + "). A quantidade movida SOMA com essa."
      : "Nenhuma contagem deste item no depósito " + destino + ".";
  } catch (e) {
    tipo = "erro";
    texto = "Não foi possível consultar o depósito de destino: " + e.message;
  }
  if (edicao && edicao.consulta === vez) desenhar(el("div", { class: "msg " + tipo, textContent: texto }));
}

$("edDep").onchange = () => {
  if (edicao) edicao.restoManual = false;
  ajustarEdicao();
};
$("edQtd").oninput = () => {
  if (!edicao || $("edRestoCampo").hidden || edicao.restoManual) return;
  const resto = Math.round((edicao.lanc.qtd - Number($("edQtd").value || 0)) * 1000) / 1000;
  $("edResto").value = Math.max(0, resto);
};
$("edResto").oninput = () => edicao && (edicao.restoManual = true);
$("edCancelar").onclick = fecharEdicao;
$("detEdicao").onsubmit = async (ev) => {
  ev.preventDefault();
  if (!edicao) return;
  const { item, lanc } = edicao;
  const destino = $("edDep").value;
  const mudou = destino !== String(item.deposito);
  if (!$("edMotivo").value.trim()) return mensagem($("detMsg"), "aviso", "Informe o motivo da edição.");
  $("edSalvar").disabled = true;
  try {
    const r = await api("/inventario/api/lancamento/editar", {
      method: "POST",
      body: JSON.stringify({
        idLocal: lanc.idLocal,
        deposito: destino,
        qtd: Number($("edQtd").value),
        resto: mudou ? Number($("edResto").value) : null,
        motivo: $("edMotivo").value.trim(),
      }),
    });
    await abrirDetalheItem(item);
    const desfeitos = r.aceitesDesfeitos || [];
    mensagem(
      $("detMsg"),
      desfeitos.length ? "aviso" : "ok",
      "Lançamento atualizado." +
        (mudou ? " O que foi movido aparece no depósito " + destino + "." : "") +
        (desfeitos.length ? " O aceite manual do depósito " + desfeitos.join(" e ") + " foi desfeito: confira se precisa aceitar de novo." : ""),
    );
    atualizar();
  } catch (e) {
    mensagem($("detMsg"), "erro", "Não foi possível salvar: " + e.message);
  } finally {
    $("edSalvar").disabled = false;
  }
};

// Duplo clique numa linha de "Diferenças contra o ERP": quem contou, em que corredor, quando e quanto.
async function abrirDetalheItem(l) {
  const dlg = $("detDialogo");
  const mascara = l.mascara === "-" ? "" : l.mascara;
  $("detTitulo").textContent = l.codItem + (mascara ? " · " + mascara : "") + (l.descricao ? " — " + l.descricao : "");
  $("detSub").textContent = empNome(l.empresa) + " · depósito " + depLabel(l.empresa, l.deposito);
  $("detTotais").textContent = "";
  fecharEdicao();
  $("detMsg").replaceChildren();
  $("detTabela").replaceChildren(el("div", { class: "vazio", textContent: "Carregando..." }));
  delete ordens.detTabela;
  if (!dlg.open) dlg.showModal();
  try {
    const q = new URLSearchParams({
      empresa: l.empresa,
      deposito: l.deposito,
      codItem: l.codItem,
      mascara: l.mascara,
    });
    const r = await api("/inventario/api/contagens-item?" + q);
    const lista = r.lancamentos || [];
    tabela(
      $("detTabela"),
      [
        { titulo: "Contagem", valor: (x) => x.contagem + "ª" },
        { titulo: "Corredor", valor: (x) => x.corredor },
        { titulo: "Quantidade", valor: (x) => fmt(x.qtd), num: true },
        { titulo: "Quem contou", valor: (x) => celulaContador(x) },
        { titulo: "Quando", valor: (x) => x.registrado },
        { titulo: "Enviado", valor: (x) => x.enviado },
        { titulo: "Aparelho", valor: (x) => x.dispositivo || "" },
        ...(podeEditar()
          ? [
              {
                titulo: "Ação",
                valor: (x) => {
                  if (x.cancelado) return "";
                  const b = el("button", { type: "button", class: "sec pequeno" }, [fa("pen"), " Editar"]);
                  b.onclick = () => abrirEdicao(l, x, lista);
                  return b;
                },
              },
            ]
          : []),
      ],
      lista,
      "Nenhum lançamento encontrado.",
    );
    const soma = {};
    for (const x of lista) if (!x.cancelado) soma[x.contagem] = (soma[x.contagem] || 0) + x.qtd;
    $("detTotais").textContent =
      Object.keys(soma)
        .map((n) => "Total da " + n + "ª contagem: " + fmt(soma[n]))
        .join(" · ") + (lista.some((x) => x.cancelado) ? " (cancelados não entram)" : "");
  } catch (e) {
    $("detTabela").replaceChildren(el("div", { class: "vazio", textContent: e.message }));
  }
}
$("tabDivErp").ondblclick = (ev) => {
  const tr = ev.target.closest("tbody tr");
  if (tr && tr.linha) abrirDetalheItem(tr.linha);
};
$("detFechar").onclick = () => $("detDialogo").close();
$("detDialogo").onclick = (ev) => {
  if (ev.target === ev.currentTarget && !edicao) ev.currentTarget.close(); // clique no fundo escuro (nao com edicao aberta)
};
$("filtroDepNc").onchange = () => {
  delete paginas.tabNaoContados;
  if (dados && dados.kpis && dados.kpis.total) desenharNaoContados();
};
$("filtroCor").oninput = () => dados && desenharCorredores();

$("gerar").onclick = async () => {
  const empresas = marcadas("empB");
  if (!empresas.length) return mensagem($("msgBase"), "aviso", "Marque ao menos uma empresa.");
  if (!confirm("Recarregar a base de itens das empresas " + empresas.join(", ") + "?\nAs contagens já lançadas não são alteradas.")) return;
  $("gerar").disabled = true;
  mensagem($("msgBase"), "info", "Lendo o ERP e gravando a base... pode levar alguns minutos.");
  try {
    const r = await api("/inventario/api/base/gerar", {
      method: "POST",
      body: JSON.stringify({ empresas }),
    });
    const partes = Object.entries(r.itensPorEmpresa).map(([e, v]) => "empresa " + e + ": " + fmt(v.codigos) + " códigos (" + fmt(v.comMascara) + " máscaras)");
    mensagem($("msgBase"), "ok", "Base carregada — " + partes.join(" · "));
    atualizar();
  } catch (e) {
    mensagem($("msgBase"), "erro", "Falha ao gerar a base: " + e.message);
  } finally {
    $("gerar").disabled = !podeEditar();
  }
};

$("congelar").onclick = async () => {
  const empresas = marcadas("empS");
  if (!empresas.length) return mensagem($("msgSaldo"), "aviso", "Marque ao menos uma empresa.");
  if (!confirm("Congelar o saldo e o custo do ERP das empresas " + empresas.join(", ") + "?\nConfirme que o ERP está PARADO. Substitui o retrato anterior (as contagens não são alteradas).")) return;
  $("congelar").disabled = true;
  mensagem($("msgSaldo"), "info", "Lendo saldo e custo no ERP... pode levar alguns minutos.");
  try {
    const r = await api("/inventario/api/saldo/congelar", {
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
    $("congelar").disabled = !podeEditar();
  }
};

$("zerar").onclick = async () => {
  const empresas = marcadas("empZ");
  if (empresas.length !== 1) return mensagem($("msgZerar"), "aviso", "Marque uma única empresa.");
  const emp = empresas[0];
  if (!confirm("ZERAR o inventário da empresa " + emp + "?\nApaga contagens, aceites, saldo congelado e base. Não tem como desfazer.")) return;
  const texto = prompt("Para confirmar, digite ZERAR (empresa " + emp + "):");
  if (texto === null) return;
  $("zerar").disabled = true;
  try {
    const r = await api("/inventario/api/zerar", {
      method: "POST",
      body: JSON.stringify({ empresa: emp, confirmacao: texto }),
    });
    const partes = Object.entries(r.apagados || {}).map(([t, n]) => t.replace("INV_", "").toLowerCase() + ": " + fmt(n));
    mensagem($("msgZerar"), r.aviso ? "aviso" : "ok", "Empresa " + emp + " zerada — " + partes.join(" · ") + (r.aviso ? ". " + r.aviso : ""));
    atualizar();
  } catch (e) {
    mensagem($("msgZerar"), "erro", "Falha ao zerar: " + e.message);
  } finally {
    $("zerar").disabled = !podeExcluir();
  }
};

setInterval(() => {
  if (!$("pausar").checked) atualizar();
}, 10000);
iniciar();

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

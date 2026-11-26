// Relatórios > PPCP > Posição das Máquinas: grade Estoque / OF / Vendas / Desejado / Projeção por máquina,
// com drill por máscara. Estoque só do depósito escolhido (padrão: "Expedição máquinas"); o Desejado é
// digitado aqui e gravado no servidor (data/calendario-maquinas/<empresa>/desejado.json, com senha).
window.RelatorioPosicaoMaquinas = (function () {
  "use strict";
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var M = null;
  var montado = false;
  var dados = null; // resposta de /posicao
  var almoxs = []; // [{id, cod, descricao}]
  var almoxId = "";
  var expandidos = {}; // cod -> true
  var token = 0;
  var ordenacao = null; // {k, asc}; null = ordem da lista do Calendário de Máquinas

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
  function lsChave() {
    return "mazi_posmaq_almox_" + M.empresaId();
  }
  function lerLS(k) {
    try {
      return window.localStorage.getItem(k) || "";
    } catch (e) {
      return "";
    }
  }
  function gravarLS(k, v) {
    try {
      window.localStorage.setItem(k, v);
    } catch (e) {
      /* sem storage: só não lembra a escolha */
    }
  }
  function feedback(t, erro) {
    var el = $("posmaq-feedback");
    el.textContent = t || "";
    el.style.color = erro ? "var(--red)" : "";
  }

  // ---- carga ----------------------------------------------------------------------------------------
  async function carregarDepositos() {
    var res = await M.fetchComTimeout(API_BASE + "/api/estoque/almoxarifados?empresa_id=" + M.empresaId());
    var j = await res.json();
    if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
    almoxs = j.almoxarifados || [];
    var salvo = lerLS(lsChave());
    var escolhido = almoxs.filter(function (a) {
      return String(a.id) === salvo;
    })[0];
    if (!escolhido) {
      // padrão: o depósito "Expedição máquinas"
      escolhido = almoxs.filter(function (a) {
        var d = norm(a.descricao);
        return d.indexOf("EXPEDI") >= 0 && d.indexOf("MAQUINA") >= 0;
      })[0];
    }
    almoxId = escolhido ? String(escolhido.id) : "";
    var sel = $("posmaq-almox");
    sel.innerHTML =
      (almoxId ? "" : '<option value="">Selecione o depósito…</option>') +
      almoxs
        .map(function (a) {
          return '<option value="' + esc(a.id) + '">' + esc(a.cod + " - " + a.descricao) + "</option>";
        })
        .join("");
    sel.value = almoxId;
  }
  async function carregar() {
    var meu = ++token;
    if (!almoxId) {
      dados = null;
      desenhar();
      feedback("Escolha o depósito para ver o estoque.", true);
      return;
    }
    feedback("Carregando…");
    try {
      var res = await M.fetchComTimeout(API_BASE + "/api/calendario-maquinas/posicao?empresa_id=" + M.empresaId() + "&almox_id=" + encodeURIComponent(almoxId));
      var j = await res.json();
      if (meu !== token) return;
      if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
      dados = j;
      feedback("");
      desenhar();
    } catch (e) {
      if (meu !== token) return;
      feedback("Erro ao carregar: " + e.message, true);
    }
  }

  // ---- desenho --------------------------------------------------------------------------------------
  function classeProj(v) {
    return v < 0 ? "posmaq-fora" : "posmaq-dentro";
  }
  function celProj(v) {
    return '<td class="num posmaq-proj ' + classeProj(v) + '">' + fmt(v) + "</td>";
  }
  function unica(m) {
    // máquina sem máscaras: a própria linha da máquina é a editável
    return m.mascaras.length === 1 && m.mascaras[0].tmascId === 0;
  }
  function inputDesejado(cod, l) {
    return (
      '<input class="posmaq-input" type="text" inputmode="decimal" data-cod="' +
      esc(cod) +
      '" data-t="' +
      l.tmascId +
      '" data-masc="' +
      esc(l.mascara || "") +
      '" value="' +
      (l.desejado ? fmt(l.desejado) : "") +
      '" placeholder="0" title="Quantidade que você quer ter em estoque (Enter para gravar)" />'
    );
  }
  function linhasDaMaquina(m, masks) {
    var html = "";
    var u = unica(m);
    var aberto = !!expandidos[m.cod];
    var seta = u ? '<i class="fa-solid fa-minus posmaq-seta vazia"></i>' : '<i class="fa-solid fa-chevron-' + (aberto ? "down" : "right") + ' posmaq-seta"></i>';
    html +=
      '<tr class="posmaq-maq' +
      (u ? "" : " posmaq-expande") +
      '" data-maq="' +
      esc(m.cod) +
      '">' +
      "<td>" +
      seta +
      " <strong>" +
      esc(m.cod) +
      "</strong></td>" +
      "<td>" +
      esc(m.descricao || "") +
      "</td>" +
      '<td class="num">' +
      fmt(m.estoque) +
      "</td>" +
      '<td class="num">' +
      fmt(m.ofAberta) +
      "</td>" +
      '<td class="num">' +
      fmt(m.vendas) +
      "</td>" +
      '<td class="num posmaq-des">' +
      (u ? inputDesejado(m.cod, m.mascaras[0]) : fmt(m.desejado)) +
      "</td>" +
      celProj(m.projecao) +
      "</tr>";
    if (!u && aberto) {
      masks.forEach(function (l) {
        html +=
          '<tr class="posmaq-masc" data-maq="' +
          esc(m.cod) +
          '" data-t="' +
          l.tmascId +
          '">' +
          '<td class="posmaq-recuo">↳ ' +
          esc(l.mascara || "(sem máscara)") +
          "</td>" +
          "<td></td>" +
          '<td class="num">' +
          fmt(l.estoque) +
          "</td>" +
          '<td class="num">' +
          fmt(l.ofAberta) +
          "</td>" +
          '<td class="num">' +
          fmt(l.vendas) +
          "</td>" +
          '<td class="num posmaq-des">' +
          inputDesejado(m.cod, l) +
          "</td>" +
          celProj(l.projecao) +
          "</tr>";
      });
    }
    return html;
  }
  var FILTROS = {
    comPedidos: function (l) {
      return l.vendas > 0;
    },
    semPedidos: function (l) {
      return !(l.vendas > 0);
    },
    negativa: function (l) {
      return l.projecao < 0;
    },
    zerada: function (l) {
      return l.projecao === 0;
    },
    positiva: function (l) {
      return l.projecao > 0;
    },
    comOf: function (l) {
      return l.ofAberta > 0;
    },
    estoqueZero: function (l) {
      return !(l.estoque > 0);
    },
  };
  function predicado() {
    return FILTROS[$("posmaq-filtro").value] || null;
  }
  function comparar(k, asc) {
    return function (a, b) {
      var x = a[k];
      var y = b[k];
      var r;
      if (typeof x === "number" && typeof y === "number") r = x - y;
      else r = String(x || "").localeCompare(String(y || ""), "pt-BR", { numeric: true });
      return asc ? r : -r;
    };
  }
  function chaveMascara(k) {
    // nas linhas de máscara, "Máquina"/"Descrição" ordenam pelo nome da máscara
    return k === "cod" || k === "descricao" ? "mascara" : k;
  }
  function visiveis() {
    // Máquina aparece se ela (ou alguma máscara) passa no filtro; aberta, mostra só as máscaras que passam.
    var termo = norm($("posmaq-busca").value.trim());
    var f = predicado();
    var lista = ((dados && dados.maquinas) || [])
      .filter(function (m) {
        return !termo || norm(m.cod + " " + (m.descricao || "")).indexOf(termo) >= 0;
      })
      .map(function (m) {
        var masks = f ? m.mascaras.filter(f) : m.mascaras.slice();
        return { m: m, masks: masks };
      })
      .filter(function (x) {
        return x.masks.length > 0;
      });
    if (ordenacao) {
      lista.sort(function (a, b) {
        return comparar(ordenacao.k, ordenacao.asc)(a.m, b.m);
      });
      lista.forEach(function (x) {
        x.masks.sort(comparar(chaveMascara(ordenacao.k), ordenacao.asc));
      });
    }
    return lista;
  }
  function marcarOrdenacao() {
    var ths = $("posmaq-thead").querySelectorAll("th[data-k]");
    for (var i = 0; i < ths.length; i++) {
      var th = ths[i];
      var velha = th.querySelector(".posmaq-ord");
      if (velha) th.removeChild(velha);
      if (ordenacao && th.getAttribute("data-k") === ordenacao.k) {
        var sp = document.createElement("span");
        sp.className = "posmaq-ord";
        sp.textContent = ordenacao.asc ? "▲" : "▼";
        th.appendChild(sp);
      }
    }
  }
  function desenhar() {
    var tb = $("posmaq-tbody");
    if (!dados) {
      tb.innerHTML = '<tr><td colspan="7" class="maq-tabela-vazia">Sem dados.</td></tr>';
      $("posmaq-resumo").innerHTML = "";
      return;
    }
    var todas = dados.maquinas || [];
    var lista = visiveis();
    var tot = { estoque: 0, ofAberta: 0, vendas: 0, desejado: 0, projecao: 0 };
    lista.forEach(function (x) {
      Object.keys(tot).forEach(function (k) {
        tot[k] += x.m[k];
      });
    });
    marcarOrdenacao();
    tb.innerHTML = lista.length
      ? lista
          .map(function (x) {
            return linhasDaMaquina(x.m, x.masks);
          })
          .join("") +
        '<tr class="posmaq-total"><td colspan="2">Total (' +
        lista.length +
        " máquinas)</td>" +
        '<td class="num">' +
        fmt(tot.estoque) +
        '</td><td class="num">' +
        fmt(tot.ofAberta) +
        '</td><td class="num">' +
        fmt(tot.vendas) +
        '</td><td class="num">' +
        fmt(tot.desejado) +
        "</td>" +
        celProj(tot.projecao) +
        "</tr>"
      : '<tr><td colspan="7" class="maq-tabela-vazia">Nenhuma máquina para mostrar.</td></tr>';
    // conta por máquina+máscara (a máquina pode estar positiva no total e ter uma máscara negativa)
    var linhasTodas = [];
    todas.forEach(function (m) {
      m.mascaras.forEach(function (l) {
        linhasTodas.push(l);
      });
    });
    var fora = linhasTodas.filter(function (l) {
      return l.projecao < 0;
    }).length;
    $("posmaq-resumo").innerHTML =
      '<div class="maq-stat"><div class="maq-stat-nome">Máquinas</div><div class="maq-stat-valor">' +
      todas.length +
      "</div></div>" +
      '<div class="maq-stat"><div class="maq-stat-nome">Máq.+máscara dentro do planejado</div><div class="maq-stat-valor ok">' +
      (linhasTodas.length - fora) +
      "</div></div>" +
      '<div class="maq-stat"><div class="maq-stat-nome">Máq.+máscara fora do planejado</div><div class="maq-stat-valor' +
      (fora ? " posmaq-fora" : "") +
      '">' +
      fora +
      "</div></div>";
  }

  // ---- edição do Desejado ---------------------------------------------------------------------------
  function achar(cod, t) {
    var m = ((dados && dados.maquinas) || []).filter(function (x) {
      return x.cod === cod;
    })[0];
    if (!m) return {};
    var l = m.mascaras.filter(function (x) {
      return x.tmascId === t;
    })[0];
    return { m: m, l: l };
  }
  function recalcular(m) {
    m.mascaras.forEach(function (l) {
      l.projecao = l.estoque + l.ofAberta - l.vendas - l.desejado;
    });
    ["estoque", "ofAberta", "vendas", "desejado", "projecao"].forEach(function (k) {
      m[k] = m.mascaras.reduce(function (a, l) {
        return a + l[k];
      }, 0);
    });
  }
  function lerNumero(txt) {
    var s = String(txt || "")
      .trim()
      .replace(/\./g, "")
      .replace(",", ".");
    if (s === "") return { vazio: true };
    var n = Number(s);
    return isFinite(n) && n >= 0 ? { n: n } : null;
  }
  async function gravarDesejado(inp) {
    var cod = inp.getAttribute("data-cod");
    var t = Number(inp.getAttribute("data-t")) || 0;
    var alvo = achar(cod, t);
    if (!alvo.l) return;
    var lido = lerNumero(inp.value);
    if (!lido) {
      feedback("Quantidade inválida em " + cod + ".", true);
      inp.value = alvo.l.desejado ? fmt(alvo.l.desejado) : "";
      return;
    }
    var novo = lido.vazio ? 0 : lido.n;
    if (novo === alvo.l.desejado) {
      inp.value = novo ? fmt(novo) : "";
      return;
    }
    try {
      var r = await M.comSenha("Salvar desejado", "Alterar o estoque desejado exige senha.", async function (senha) {
        var res = await M.fetchComTimeout(API_BASE + "/api/calendario-maquinas/desejado?empresa_id=" + M.empresaId(), {
          method: "PUT",
          headers: { "X-Senha-Faturamento": senha || "", "Content-Type": "application/json" },
          body: JSON.stringify({ itens: [{ cod: cod, tmascId: t, mascara: inp.getAttribute("data-masc") || null, qtde: lido.vazio ? null : lido.n }] }),
        });
        var j = await res.json();
        if (res.status === 401) {
          var e401 = new Error("Senha incorreta.");
          e401.senhaInvalida = true;
          throw e401;
        }
        if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
        return j;
      });
      if (!r) {
        inp.value = alvo.l.desejado ? fmt(alvo.l.desejado) : ""; // cancelou a senha
        return;
      }
      alvo.l.desejado = novo;
      recalcular(alvo.m);
      feedback("");
      desenhar();
    } catch (e) {
      feedback("Erro ao salvar: " + e.message, true);
      inp.value = alvo.l.desejado ? fmt(alvo.l.desejado) : "";
    }
  }

  // ---- ciclo de vida --------------------------------------------------------------------------------
  function montar() {
    M = window.Mazi;
    $("posmaq-btnVoltar").addEventListener("click", voltar);
    $("posmaq-btnAtualizar").addEventListener("click", carregar);
    $("posmaq-busca").addEventListener("input", desenhar);
    $("posmaq-filtro").addEventListener("change", desenhar);
    $("posmaq-thead").addEventListener("click", function (ev) {
      var th = ev.target.closest("th[data-k]");
      if (!th) return;
      var k = th.getAttribute("data-k");
      // 1º clique: crescente (texto) ou decrescente (números); 2º inverte; 3º volta à ordem da lista
      var numerica = k !== "cod" && k !== "descricao";
      if (!ordenacao || ordenacao.k !== k) ordenacao = { k: k, asc: !numerica };
      else if (ordenacao.asc === !numerica) ordenacao = { k: k, asc: numerica };
      else ordenacao = null;
      desenhar();
    });
    $("posmaq-almox").addEventListener("change", function () {
      almoxId = $("posmaq-almox").value;
      if (almoxId) gravarLS(lsChave(), almoxId);
      carregar();
    });
    var tb = $("posmaq-tbody");
    tb.addEventListener("click", function (ev) {
      if (ev.target.closest("input")) return;
      var tr = ev.target.closest("tr.posmaq-expande");
      if (!tr) return;
      var cod = tr.getAttribute("data-maq");
      expandidos[cod] = !expandidos[cod];
      desenhar();
    });
    tb.addEventListener("keydown", function (ev) {
      if (ev.target.classList.contains("posmaq-input") && ev.key === "Enter") ev.target.blur();
    });
    tb.addEventListener("change", function (ev) {
      if (ev.target.classList.contains("posmaq-input")) gravarDesejado(ev.target);
    });
    montado = true;
  }
  async function abrir() {
    if (!montado) montar();
    $("relatorios-hub").style.display = "none";
    $("relatorios-posmaq").style.display = "block";
    feedback("");
    try {
      await carregarDepositos();
    } catch (e) {
      feedback("Erro ao listar os depósitos: " + e.message, true);
      return;
    }
    carregar();
  }
  function voltar() {
    token++;
    feedback("");
    $("relatorios-posmaq").style.display = "none";
    $("relatorios-hub").style.display = "block";
  }
  return { abrir: abrir, voltar: voltar };
})();

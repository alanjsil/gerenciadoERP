window.RelatorioEstoque = (function () {
  "use strict";
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var PREFIXO = "/api/estoque-analise/";
  var TIMEOUT_PESADO = 660000;
  var CLASSES = ["MP", "MD", "EMB", "CONS", "PA", "PE", "OUT"];
  var COMPRAVEIS = ["MP", "MD", "EMB", "CONS"];
  var MOEDA = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var CAMPOS_SOMA = ["N_ITENS", "EST_INI", "EST_ATUAL", "EF_QTDE", "EF_PRECO", "COMPRAS", "SAIDAS", "PARADO", "PARADO_INI", "EXCESSO", "EVIT_90", "EVIT_180", "AVAL_90", "DEP_900"];
  var FAIXAS = [
    { k: "A_0-90", s: "A", nome: "0-90 dias", cor: "--est-i-a" },
    { k: "B_91-180", s: "B", nome: "91-180 dias", cor: "--est-i-b" },
    { k: "C_181-365", s: "C", nome: "181-365 dias", cor: "--est-i-c" },
    { k: "D_+365", s: "D", nome: "+365 dias", cor: "--est-i-d" },
    { k: "E_nunca", s: "E", nome: "Nunca saiu", cor: "--est-i-e" },
  ];
  var METR = [
    { k: "v1", nome: "Estoque atual", campo: "EST_ATUAL" },
    { k: "parado", nome: "Sem movimento (parado)", campo: "PARADO" },
    { k: "excesso", nome: "Além do necessário (excesso)", campo: "EXCESSO" },
    { k: "evit90", nome: "Compras que o estoque já cobria (90d)", campo: "EVIT_90" },
    { k: "compras", nome: "Compras no período", campo: "COMPRAS" },
  ];
  FAIXAS.forEach(function (f) {
    CAMPOS_SOMA.push("IDADE_INI_" + f.s, "IDADE_FIM_" + f.s);
  });
  var M = null;
  var EMPRESA_ID = null;
  var montado = !1;
  var S = { par: null, meta: null, cats: [], comp: null, tot: null, cat: "", grp: "", metrica: "v1", aba: "est", cfMeses: null, mes: null, mesCat: "", mesGrp: "", mc: [], mf: null };
  var cargaToken = 0;
  var drillToken = 0;
  var listaToken = 0;
  var itemToken = 0;
  var topToken = 0;
  var cfToken = 0;
  var mesToken = 0;
  var graficos = {};
  var pendentes = {};
  var chartCarregando = !1;
  var geracao = 0;
  var loadingAtivos = 0;
  function $(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    return M.esc(s === null || s === undefined ? "" : s);
  }
  function escA(s) {
    return esc(s).replace(/"/g, "&quot;");
  }
  function num(v) {
    var n = Number(v);
    return isFinite(n) ? n : 0;
  }
  function css(nome) {
    return getComputedStyle(document.documentElement).getPropertyValue(nome).trim();
  }
  function fmt(v) {
    return v == null ? "" : Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 0 });
  }
  function fmt2(v) {
    return v == null ? "" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtq(v) {
    return v == null ? "" : Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 3 });
  }
  function brl(v) {
    return v == null ? "" : MOEDA.format(Number(v));
  }
  function pct(v) {
    return v == null ? "" : fmt2(v) + "%";
  }
  function dataBR(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || "");
    return m ? m[3] + "/" + m[2] + "/" + m[1] : s || "";
  }
  function dataHoraBR(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2})/.exec(s || "");
    return m ? m[3] + "/" + m[2] + "/" + m[1] + " " + m[4] : dataBR(s);
  }
  function mesBR(s) {
    var m = /^(\d{4})-(\d{2})/.exec(s || "");
    return m ? m[2] + "/" + m[1] : s || "";
  }
  function mil(v) {
    var a = Math.abs(v);
    if (a >= 1e6) return (v / 1e6).toFixed(1).replace(".", ",") + " mi";
    if (a >= 1e3) return fmt(v / 1e3) + " mil";
    return fmt(v);
  }
  function hojeISO() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function linhasComoObjetos(resp) {
    var cols = (resp && resp.columns) || [];
    return ((resp && resp.rows) || []).map(function (linha) {
      var o = {};
      cols.forEach(function (c, i) {
        o[c] = linha[i];
      });
      return o;
    });
  }
  function feedback(texto, erro) {
    var el = $("estoque-feedback");
    el.textContent = texto || "";
    el.classList.toggle("est-erro", !!erro);
  }
  function blocoErro(msg) {
    return '<div class="est-aviso est-erro"><i class="fa-solid fa-triangle-exclamation"></i> ' + esc(msg) + "</div>";
  }
  function blocoCarregando(msg) {
    return '<div class="est-aviso"><i class="fa-solid fa-spinner fa-spin"></i> ' + esc(msg || "Carregando...") + "</div>";
  }
  function carregando(msg) {
    loadingAtivos++;
    M.showLoading(msg);
    return geracao;
  }
  function fimCarregando(g) {
    if (g !== geracao) return;
    if (loadingAtivos > 0) loadingAtivos--;
    if (loadingAtivos === 0) M.hideLoading();
  }
  function urlApi(rota, params) {
    var qs = new URLSearchParams({ empresa_id: String(EMPRESA_ID) });
    Object.keys(params || {}).forEach(function (k) {
      var v = params[k];
      if (v !== null && v !== undefined && v !== "") qs.set(k, String(v));
    });
    return API_BASE + PREFIXO + rota + "?" + qs.toString();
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
      throw new Error(msg || "HTTP " + res.status);
    }
    if (corpo === null) throw new Error("Resposta inválida do servidor.");
    return corpo;
  }
  function api(rota, params, opcoes) {
    opcoes = opcoes || {};
    var f = {};
    if (opcoes.pesado) f.timeoutMs = TIMEOUT_PESADO;
    return requisitar(urlApi(rota, params), f);
  }
  async function apiFaturadoMensal() {
    var linhas = linhasComoObjetos(await api("faturado-mensal", { meses: 12 }));
    var porMes = {};
    linhas.forEach(function (r) {
      porMes[String(r.MES)] = num(r.VALOR);
    });
    return porMes;
  }
  function P(extra) {
    var o = {};
    Object.keys(S.par || {}).forEach(function (k) {
      o[k] = S.par[k];
    });
    Object.keys(extra || {}).forEach(function (k) {
      o[k] = extra[k];
    });
    return o;
  }
  function mesclar(a, b) {
    Object.keys(b || {}).forEach(function (k) {
      var v = b[k];
      if (v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object" && !Array.isArray(a[k])) {
        mesclar(a[k], v);
      } else {
        a[k] = v;
      }
    });
    return a;
  }
  function opcoes(extra, clicavel) {
    var txt = css("--text2");
    var grade = css("--border");
    var o = { responsive: !0, maintainAspectRatio: !1, plugins: { legend: { labels: { color: txt } } }, scales: { x: {}, y: {} } };
    mesclar(o, extra || {});
    if (o.scales === null) delete o.scales;
    if (o.scales) {
      Object.keys(o.scales).forEach(function (k) {
        var s = o.scales[k];
        s.ticks = s.ticks || {};
        if (!s.ticks.color) s.ticks.color = txt;
        s.grid = s.grid || {};
        if (!s.grid.color && s.grid.drawOnChartArea !== !1) s.grid.color = grade;
        if (s.title && s.title.display && !s.title.color) s.title.color = txt;
      });
    }
    if (clicavel) {
      o.onHover = function (e, els) {
        if (e.native && e.native.target) e.native.target.style.cursor = els.length ? "pointer" : "default";
      };
    }
    return o;
  }
  function chart(id, cfg) {
    var el = $(id);
    if (!el) return;
    if (!window.Chart) {
      pendentes[id] = cfg;
      carregarChart();
      return;
    }
    if (graficos[id]) graficos[id].destroy();
    graficos[id] = new window.Chart(el, cfg);
  }
  function carregarChart() {
    if (chartCarregando) return;
    chartCarregando = !0;
    M.carregarScript(M.LIBS.chart).then(
      function () {
        chartCarregando = !1;
        var p = pendentes;
        pendentes = {};
        Object.keys(p).forEach(function (id) {
          chart(id, p[id]);
        });
      },
      function (e) {
        chartCarregando = !1;
        console.error(e);
        feedback("Falha ao carregar a biblioteca de gráficos.", !0);
      },
    );
  }
  function destruir(ids) {
    (ids || Object.keys(graficos)).forEach(function (id) {
      if (graficos[id]) {
        graficos[id].destroy();
        delete graficos[id];
      }
      delete pendentes[id];
    });
    if (!ids) pendentes = {};
  }
  function redimensionar() {
    Object.keys(graficos).forEach(function (id) {
      graficos[id].resize();
    });
  }
  function corClasse(cat) {
    return css("--est-" + String(cat).toLowerCase()) || css("--accent");
  }
  function tipValor(campo) {
    return {
      callbacks: {
        label: function (c) {
          var v = campo === "x" ? c.parsed.x : c.parsed.y;
          return (c.dataset.label || c.label) + ": " + brl(v);
        },
      },
    };
  }
  function configBarraH(labels, dados, cores, onclick) {
    return {
      type: "bar",
      data: { labels: labels, datasets: [{ data: dados, backgroundColor: cores }] },
      options: opcoes(
        {
          indexAxis: "y",
          plugins: {
            legend: { display: !1 },
            tooltip: {
              callbacks: {
                label: function (c) {
                  return brl(c.parsed.x);
                },
              },
            },
          },
          scales: {
            x: {
              ticks: {
                callback: function (v) {
                  return mil(v);
                },
              },
            },
          },
          onClick: function (e, els) {
            if (els.length && onclick) onclick(els[0].index);
          },
        },
        !!onclick,
      ),
    };
  }
  function tabela(cab, linhas, clicavel) {
    return (
      '<div class="tabela-grupos-wrap est-scroll"><table class="tabela-grupos est-tabela"><thead><tr>' +
      cab
        .map(function (c) {
          return '<th class="' + (c.l ? "" : "text-right") + '">' + esc(c.t) + "</th>";
        })
        .join("") +
      "</tr></thead><tbody>" +
      linhas
        .map(function (l, i) {
          return (
            '<tr class="' +
            (clicavel ? "linha-grupo" : "") +
            '" data-i="' +
            i +
            '">' +
            l
              .map(function (v, j) {
                var c = cab[j];
                return '<td class="' + (c.l ? "" : "text-right") + (c.c ? " " + c.c : "") + '">' + esc(v) + "</td>";
              })
              .join("") +
            "</tr>"
          );
        })
        .join("") +
      "</tbody></table></div>"
    );
  }
  function ligarLinhas(raiz, fn) {
    if (!raiz) return;
    raiz.onclick = function (e) {
      var tr = e.target.closest ? e.target.closest("tr[data-i]") : null;
      if (tr && raiz.contains(tr) && tr.classList.contains("linha-grupo")) fn(Number(tr.dataset.i));
    };
  }
  var CAB_ITENS = [
    { t: "Item", l: !0 },
    { t: "Descrição", l: !0, c: "est-desc" },
    { t: "Máscara", l: !0 },
    { t: "Qtde atual" },
    { t: "Estoque início" },
    { t: "Estoque atual" },
    { t: "Saída/mês" },
    { t: "Cobert. (m)" },
    { t: "Dias s/ saída" },
    { t: "Parado" },
    { t: "Excesso" },
    { t: "Compras" },
    { t: "Dep. 900" },
  ];
  function linhaItem(x) {
    return [
      x.COD_ITEM,
      x.DESCRICAO,
      x.MASCARA,
      fmtq(x.QTDE_ATUAL),
      brl(x.EST_INI),
      brl(x.EST_ATUAL),
      fmtq(x.SAIDA_MES),
      x.COBERTURA_MESES == null || num(x.COBERTURA_MESES) >= 999 ? "-" : fmt2(x.COBERTURA_MESES),
      x.DIAS_SEM_SAIDA == null ? "nunca" : fmt(x.DIAS_SEM_SAIDA),
      brl(x.PARADO),
      brl(x.EXCESSO),
      brl(x.COMPRAS),
      brl(x.DEP_900),
    ];
  }
  function tabItens(itens) {
    return tabela(CAB_ITENS, itens.map(linhaItem), !0);
  }
  function ajuda(txt) {
    return txt ? ' <i class="fa-solid fa-circle-question est-ajuda" style="cursor:help;opacity:.65;font-size:.85em" title="' + escA(txt) + '"></i>' : "";
  }
  function conclusao(html) {
    return '<div class="est-dica est-conclusao" style="font-size:1rem;line-height:1.5;border-left:4px solid var(--accent);padding:10px 14px;margin-bottom:12px">' + html + "</div>";
  }
  function maisDetalhes(titulo, corpo) {
    return (
      '<details class="est-mais" style="margin:8px 0 12px"><summary style="cursor:pointer;color:var(--text2)">' + esc(titulo) + '</summary><div style="margin-top:8px">' + corpo + "</div></details>"
    );
  }
  function kpi(titulo, valor, cls, sub, aj) {
    return (
      '<div class="faturamento-resumo-card est-kpi ' +
      (cls || "") +
      '" title="' +
      escA(valor) +
      '"><span class="faturamento-resumo-label">' +
      esc(titulo) +
      ajuda(aj) +
      '</span><span class="faturamento-resumo-valor">' +
      esc(valor) +
      "</span>" +
      (sub ? '<span class="est-kpi-sub">' + sub + "</span>" : "") +
      "</div>"
    );
  }
  function box(titulo, icone, corpo, dica, aj) {
    return '<div class="est-box"><h3><i class="fa-solid ' + icone + '"></i> ' + esc(titulo) + ajuda(aj) + (dica ? " <small>" + esc(dica) + "</small>" : "") + "</h3>" + corpo + "</div>";
  }
  function canvas(id, rotulo, altura) {
    return '<div class="est-cv"' + (altura ? ' style="height:' + altura + 'px"' : "") + '><canvas id="' + id + '" role="img" aria-label="' + escA(rotulo) + '"></canvas></div>';
  }
  function nomeClasse(c) {
    var n = String(c.NOME || "");
    return n.indexOf(c.CAT) === 0 ? n : c.CAT + " - " + n;
  }
  function somar(lista) {
    var t = {};
    CAMPOS_SOMA.forEach(function (c) {
      t[c] = lista.reduce(function (s, x) {
        return s + num(x[c]);
      }, 0);
    });
    return t;
  }
  function prepararResumo(resp) {
    var linhas = linhasComoObjetos(resp).map(function (r) {
      var o = {};
      Object.keys(r).forEach(function (k) {
        o[k] = k === "CAT" || k === "NOME" ? r[k] : num(r[k]);
      });
      return o;
    });
    S.cats = CLASSES.map(function (c) {
      return linhas.filter(function (r) {
        return r.CAT === c;
      })[0];
    }).filter(Boolean);
    S.comp = somar(
      S.cats.filter(function (x) {
        return COMPRAVEIS.indexOf(x.CAT) !== -1;
      }),
    );
    S.tot = somar(S.cats);
    S.meta = { dt_ini: resp.dt_ini, dt_fim: resp.dt_fim, cobertura: resp.cobertura, limite: resp.limite, gerado_em: resp.gerado_em, n_itens: resp.n_itens };
  }
  function lerParametros() {
    var p = { dt_ini: $("estoque-dtIni").value, dt_fim: $("estoque-dtFim").value, cobertura: $("estoque-cobertura").value, limite: $("estoque-limite").value };
    if (!p.dt_ini || !p.dt_fim) return { erro: "Informe a data inicial e a final." };
    if (p.dt_ini >= p.dt_fim) return { erro: "A data inicial deve ser anterior à final." };
    if (!(num(p.cobertura) > 0)) return { erro: "Informe a cobertura em meses." };
    if (!(num(p.limite) > 0)) return { erro: "Informe os dias para considerar parado." };
    return { p: p };
  }
  async function carregar(atualizar) {
    var lido = lerParametros();
    if (lido.erro) {
      feedback(lido.erro, !0);
      return;
    }
    feedback("");
    var meu = ++cargaToken;
    drillToken++;
    topToken++;
    listaToken++;
    itemToken++;
    S.par = lido.p;
    var g = carregando("Consultando o Oracle... (a primeira consulta pode levar alguns minutos)");
    try {
      var resp = await api("resumo", P({ atualizar: atualizar ? 1 : 0 }), { pesado: !0 });
      if (meu !== cargaToken) return;
      prepararResumo(resp);
      S.cat = "";
      S.grp = "";
      $("estoque-info").textContent = dataBR(S.meta.dt_ini) + " a " + dataBR(S.meta.dt_fim) + " | " + fmt(S.meta.n_itens) + " itens | gerado " + dataHoraBR(S.meta.gerado_em);
      renderEst();
      renderPE();
      S.cfMeses = null;
      if (S.aba === "cf") carregarCF();
    } catch (e) {
      if (meu !== cargaToken) return;
      destruir();
      $("estoque-painel-est").innerHTML = blocoErro(e.message);
      $("estoque-painel-pe").innerHTML = "";
      $("estoque-info").textContent = "";
      feedback("Erro: " + e.message, !0);
    } finally {
      fimCarregando(g);
    }
  }
  function renderEst() {
    var c = S.comp;
    var t = S.tot;
    var v = c.EST_ATUAL - c.EST_INI;
    destruir(["estoque-cEst", "estoque-cIdade", "estoque-cDrill"]);
    var topEst = S.cats
      .filter(function (x) {
        return COMPRAVEIS.indexOf(x.CAT) !== -1;
      })
      .sort(function (x, y) {
        return y.EST_ATUAL - x.EST_ATUAL;
      })[0];
    var varPct = c.EST_INI ? (100 * v) / c.EST_INI : 0;
    $("estoque-painel-est").innerHTML =
      conclusao(
        "O estoque de materiais (o que a empresa compra) está em <b>" +
          esc(brl(c.EST_ATUAL)) +
          "</b>, " +
          (v > 0 ? "<b>" + esc(pct(Math.abs(varPct))) + " a mais</b>" : "<b>" + esc(pct(Math.abs(varPct))) + " a menos</b>") +
          " do que em " +
          esc(dataBR(S.meta.dt_ini)) +
          (topEst ? ". A maior parte está em <b>" + esc(nomeClasse(topEst)) + "</b> (" + esc(brl(topEst.EST_ATUAL)) + ", " + esc(pct((100 * topEst.EST_ATUAL) / (c.EST_ATUAL || 1))) + ")" : "") +
          ". Para saber <b>o que está sobrando</b>, veja a aba <i>O que está sobrando?</i>",
      ) +
      '<div class="est-kpis">' +
      kpi(
        "Estoque de materiais - atual",
        brl(c.EST_ATUAL),
        "",
        '<span class="' + (v > 0 ? "est-neg" : "est-pos") + '">' + (v > 0 ? "+" : "") + esc(brl(v)) + " (" + (v > 0 ? "+" : "") + esc(pct(varPct)) + ") desde o início do período</span>",
        "Valor em R$ do que foi comprado para produzir: matéria-prima, material direto, embalagem e consumo.",
      ) +
      kpi(
        "Estoque de materiais - início",
        brl(c.EST_INI),
        "",
        "em " + esc(dataBR(S.meta.dt_ini)) + " | " + esc(pct((100 * c.EST_INI) / (t.EST_INI || 1))) + " do total da época",
        "Mesmo cálculo, na data inicial do período, para comparar.",
      ) +
      kpi(
        "Estoque total (todas as classes)",
        brl(t.EST_ATUAL),
        "",
        "materiais = " + esc(pct((100 * c.EST_ATUAL) / (t.EST_ATUAL || 1))) + " do total | início " + esc(brl(t.EST_INI)),
        "Soma de todas as classes, incluindo produto acabado e em elaboração.",
      ) +
      "</div>" +
      maisDetalhes(
        "Ver mais detalhes (efeito quantidade/preço e depósito 900)",
        '<div class="est-kpis">' +
          kpi("Efeito quantidade", brl(c.EF_QTDE), "", esc(pct((100 * c.EF_QTDE) / (c.EST_INI || 1))) + " do estoque inicial", "Quanto da variação do estoque veio de ter mais ou menos unidades.") +
          kpi("Efeito preço", brl(c.EF_PRECO), "", esc(pct((100 * c.EF_PRECO) / (c.EST_INI || 1))) + " do estoque inicial", "Quanto da variação do estoque veio de mudança de preço dos itens.") +
          kpi(
            "Depósito 900 (já incluído no total)",
            brl(t.DEP_900),
            "",
            esc(pct((100 * t.DEP_900) / (t.EST_ATUAL || 1))) + " do total | posição atual",
            "Valor que está no depósito 900. Já faz parte do estoque total, não é somado a ele.",
          ) +
          "</div>",
      ) +
      '<div class="est-grid">' +
      box("Estoque por classificação: início x atual", "fa-chart-column", canvas("estoque-cEst", "Estoque por classe: início e atual"), "(clique para detalhar)") +
      box("Idade do estoque atual (dias sem saída)", "fa-chart-pie", canvas("estoque-cIdade", "Idade do estoque atual dos compráveis"), "(clique para ver os itens)") +
      "</div>" +
      '<div class="est-box est-box-cheio"><h3><i class="fa-solid fa-layer-group"></i> Drill-down: classificação &gt; grupo &gt; item</h3>' +
      '<div class="est-bc" id="estoque-bc"></div>' +
      '<div class="est-grid"><div>' +
      canvas("estoque-cDrill", "Detalhamento por classe, grupo ou item") +
      '</div><div id="estoque-drillTab"></div></div></div>';
    var cats = S.cats.filter(function (x) {
      return x.EST_INI || x.EST_ATUAL;
    });
    chart("estoque-cEst", {
      type: "bar",
      data: {
        labels: cats.map(function (x) {
          return x.CAT;
        }),
        datasets: [
          {
            label: "Início",
            data: cats.map(function (x) {
              return x.EST_INI;
            }),
            backgroundColor: css("--est-neutro"),
          },
          {
            label: "Atual",
            data: cats.map(function (x) {
              return x.EST_ATUAL;
            }),
            backgroundColor: css("--accent"),
          },
        ],
      },
      options: opcoes(
        {
          plugins: { tooltip: tipValor("y") },
          scales: {
            y: {
              ticks: {
                callback: function (v) {
                  return mil(v);
                },
              },
            },
          },
          onClick: function (e, els) {
            if (!els.length) return;
            S.cat = cats[els[0].index].CAT;
            S.grp = "";
            drill();
          },
        },
        !0,
      ),
    });
    chart("estoque-cIdade", {
      type: "doughnut",
      data: {
        labels: FAIXAS.map(function (f) {
          return f.nome;
        }),
        datasets: [
          {
            data: FAIXAS.map(function (f) {
              return c["IDADE_FIM_" + f.s];
            }),
            backgroundColor: FAIXAS.map(function (f) {
              return css(f.cor);
            }),
            borderColor: css("--card"),
          },
        ],
      },
      options: opcoes(
        {
          plugins: {
            legend: { position: "bottom" },
            tooltip: {
              callbacks: {
                label: function (x) {
                  return x.label + ": " + brl(x.parsed);
                },
              },
            },
          },
          scales: null,
          onClick: function (e, els) {
            if (!els.length) return;
            var f = FAIXAS[els[0].index];
            listaItens({ cat: COMPRAVEIS.join(","), faixa: f.k, ref: "fim", titulo: "Compráveis com " + f.nome });
          },
        },
        !0,
      ),
    });
    var bc = $("estoque-bc");
    bc.onclick = function (e) {
      var b = e.target.closest ? e.target.closest("button[data-nav]") : null;
      if (!b) return;
      if (b.dataset.nav === "raiz") {
        S.cat = "";
        S.grp = "";
      } else if (b.dataset.nav === "cat") {
        S.grp = "";
      }
      drill();
    };
    bc.onchange = function (e) {
      if (e.target.id === "estoque-selMetrica") {
        S.metrica = e.target.value;
        drill();
      }
    };
    drill();
  }
  function metricaAtual() {
    return METR.filter(function (m) {
      return m.k === S.metrica;
    })[0];
  }
  function htmlBreadcrumb() {
    var h = '<button type="button" class="est-link" data-nav="raiz"><i class="fa-solid fa-house"></i> Classes</button>';
    if (S.cat) h += ' <span>&gt;</span> <button type="button" class="est-link" data-nav="cat">' + esc(S.cat) + "</button>";
    if (S.grp) h += " <span>&gt;</span> <b>" + esc(S.grp) + "</b>";
    h +=
      '<span class="est-bc-metrica">Métrica: <select id="estoque-selMetrica">' +
      METR.map(function (m) {
        return '<option value="' + m.k + '"' + (m.k === S.metrica ? " selected" : "") + ">" + esc(m.nome) + "</option>";
      }).join("") +
      "</select></span>";
    return h;
  }
  async function drill() {
    var meu = ++drillToken;
    $("estoque-bc").innerHTML = htmlBreadcrumb();
    var m = metricaAtual().campo;
    var tab = $("estoque-drillTab");
    if (!S.cat) {
      var L = S.cats.filter(function (x) {
        return x[m] || x.EST_ATUAL;
      });
      chart(
        "estoque-cDrill",
        configBarraH(
          L.map(function (x) {
            return x.CAT;
          }),
          L.map(function (x) {
            return x[m];
          }),
          L.map(function (x) {
            return corClasse(x.CAT);
          }),
          function (i) {
            S.cat = L[i].CAT;
            drill();
          },
        ),
      );
      tab.innerHTML = tabela(
        [{ t: "Classe", l: !0 }, { t: "Itens c/ saldo" }, { t: "Estoque início" }, { t: "Estoque atual" }, { t: "% do estoque" }, { t: "Parado" }, { t: "Excesso" }, { t: "Compra evit. 90d" }],
        L.map(function (x) {
          return [nomeClasse(x), fmt(x.N_ITENS), brl(x.EST_INI), brl(x.EST_ATUAL), pct((100 * x.EST_ATUAL) / (S.tot.EST_ATUAL || 1)), brl(x.PARADO), brl(x.EXCESSO), brl(x.EVIT_90)];
        }),
        !0,
      );
      ligarLinhas(tab, function (i) {
        S.cat = L[i].CAT;
        drill();
      });
      return;
    }
    destruir(["estoque-cDrill"]);
    tab.onclick = null;
    tab.innerHTML = blocoCarregando("Consultando " + (S.grp ? "itens" : "grupos") + "...");
    var cor = corClasse(S.cat);
    try {
      if (!S.grp) {
        var rg = await api("grupos", P({ cat: S.cat }), { pesado: !0 });
        if (meu !== drillToken) return;
        var g = linhasComoObjetos(rg)
          .map(function (x) {
            return {
              GRUPO: x.GRUPO,
              DESCRICAO: x.DESCRICAO,
              N_ITENS: num(x.N_ITENS),
              EST_INI: num(x.EST_INI),
              EST_ATUAL: num(x.EST_ATUAL),
              PARADO: num(x.PARADO),
              EXCESSO: num(x.EXCESSO),
              COMPRAS: num(x.COMPRAS),
              EVIT_90: num(x.EVIT_90),
            };
          })
          .filter(function (x) {
            return x[m] || x.EST_ATUAL;
          })
          .sort(function (a, b) {
            return b[m] - a[m];
          });
        var somaGrp = g.reduce(function (acc, x) {
          return acc + x.EST_ATUAL;
        }, 0);
        var top = g.slice(0, 25);
        var abre = function (i) {
          if (top[i].GRUPO == null) return;
          S.grp = String(top[i].GRUPO);
          drill();
        };
        chart(
          "estoque-cDrill",
          configBarraH(
            top.map(function (x) {
              return x.GRUPO == null ? "(sem grupo)" : String(x.GRUPO);
            }),
            top.map(function (x) {
              return x[m];
            }),
            top.map(function () {
              return cor;
            }),
            abre,
          ),
        );
        tab.innerHTML = tabela(
          [{ t: "Grupo", l: !0 }, { t: "Descrição", l: !0, c: "est-desc" }, { t: "Itens" }, { t: "Estoque início" }, { t: "Estoque atual" }, { t: "% da classe" }, { t: "Parado" }, { t: "Excesso" }],
          g.map(function (x) {
            return [x.GRUPO, x.DESCRICAO, fmt(x.N_ITENS), brl(x.EST_INI), brl(x.EST_ATUAL), pct((100 * x.EST_ATUAL) / (somaGrp || 1)), brl(x.PARADO), brl(x.EXCESSO)];
          }),
          !0,
        );
        ligarLinhas(tab, function (i) {
          if (g[i].GRUPO == null) return;
          S.grp = String(g[i].GRUPO);
          drill();
        });
      } else {
        var ri = await api("itens", P({ cat: S.cat, grp: S.grp, ordem: S.metrica, max: 300 }), { pesado: !0 });
        if (meu !== drillToken) return;
        var it = linhasComoObjetos(ri);
        var topI = it.slice(0, 25);
        chart(
          "estoque-cDrill",
          configBarraH(
            topI.map(function (x) {
              return x.COD_ITEM;
            }),
            topI.map(function (x) {
              return num(x[m]);
            }),
            topI.map(function () {
              return cor;
            }),
            function (i) {
              itemModal(topI[i]);
            },
          ),
        );
        tab.innerHTML =
          '<div class="est-dica">' +
          esc(fmt(ri.total != null ? ri.total : it.length)) +
          " itens (mostrando " +
          esc(fmt(it.length)) +
          "). Clique em uma linha para abrir o histórico do item.</div>" +
          tabItens(it);
        ligarLinhas(tab, function (i) {
          itemModal(it[i]);
        });
      }
    } catch (e) {
      if (meu !== drillToken) return;
      tab.innerHTML = blocoErro(e.message);
    }
  }
  function abrirModal(id) {
    $(id).classList.add("aberto");
  }
  function fecharModal(id) {
    $(id).classList.remove("aberto");
    if (id === "estoque-modalHistorico") destruir(["estoque-cItem"]);
  }
  async function listaItens(f) {
    var meu = ++listaToken;
    var g = carregando("Consultando itens...");
    try {
      var resp = await api("itens", P({ cat: f.cat, grp: f.grp, faixa: f.faixa, ref: f.ref || "fim", ordem: f.ordem || "v1", max: 300 }), { pesado: !0 });
      if (meu !== listaToken) return;
      var it = linhasComoObjetos(resp);
      $("estoque-modalListaTitulo").innerHTML = '<i class="fa-solid fa-list" style="color: var(--accent)"></i> ' + esc(f.titulo || "Itens");
      var corpo = $("estoque-modalListaBody");
      corpo.innerHTML =
        '<div class="est-dica">' +
        esc(fmt(resp.total != null ? resp.total : it.length)) +
        " itens (mostrando " +
        esc(fmt(it.length)) +
        "). Clique em um item para ver o histórico.</div>" +
        tabItens(it);
      ligarLinhas(corpo, function (i) {
        itemModal(it[i]);
      });
      abrirModal("estoque-modalLista");
    } catch (e) {
      if (meu === listaToken) feedback("Erro: " + e.message, !0);
    } finally {
      fimCarregando(g);
    }
  }
  async function itemModal(x) {
    var meu = ++itemToken;
    var g = carregando("Consultando histórico do item...");
    try {
      var par = P({ itestq_id: x.ID });
      if (x.MASC_ID !== null && x.MASC_ID !== undefined) par.masc = x.MASC_ID;
      var resp = await api("item", par, { pesado: !0 });
      if (meu !== itemToken) return;
      var itens = linhasComoObjetos(resp.item);
      var it = itens[0] || x;
      var deps = linhasComoObjetos(resp.depositos);
      var lanc = linhasComoObjetos(resp.lancamentos);
      var serie = linhasComoObjetos(resp.serie);
      $("estoque-modalHistoricoTitulo").innerHTML = '<i class="fa-solid fa-box" style="color: var(--accent)"></i> ' + esc(it.COD_ITEM) + (it.MASCARA ? " (" + esc(it.MASCARA) + ")" : "");
      $("estoque-modalHistoricoBody").innerHTML =
        "<div>" +
        esc(it.DESCRICAO) +
        " &nbsp;|&nbsp; Classe " +
        esc(it.CAT) +
        " &nbsp;|&nbsp; Grupo " +
        esc(it.GRUPO) +
        "</div>" +
        '<div class="est-kpis est-kpis-modal">' +
        kpi("Qtde atual", fmtq(it.QTDE_ATUAL)) +
        kpi("Estoque atual", brl(it.EST_ATUAL)) +
        kpi("Estoque início", brl(it.EST_INI)) +
        kpi("Última saída", dataBR(it.ULT_SAIDA) || "nunca", "est-kpi-lar", it.DIAS_SEM_SAIDA != null ? esc(fmt(it.DIAS_SEM_SAIDA)) + " dias" : "") +
        kpi("Última compra", dataBR(it.ULT_COMPRA) || "-") +
        kpi("Excesso", brl(it.EXCESSO), "est-kpi-verm") +
        "</div>" +
        '<div class="est-grid">' +
        box("Saldo e movimentos (36 meses)", "fa-chart-line", canvas("estoque-cItem", "Saldo, compras, consumo e vendas do item")) +
        '<div class="est-box"><h3><i class="fa-solid fa-warehouse"></i> Saldo por depósito (atual)</h3>' +
        tabela(
          [{ t: "Depósito", l: !0 }, { t: "Descrição", l: !0 }, { t: "Qtde" }],
          deps.map(function (z) {
            return [z.COD_ALMOX, z.DESCRICAO, fmtq(z.QTDE)];
          }),
          !1,
        ) +
        '<h3 class="est-sub"><i class="fa-solid fa-clock-rotate-left"></i> Últimos lançamentos</h3>' +
        tabela(
          [{ t: "Data", l: !0 }, { t: "Tipo", l: !0 }, { t: "Qtde" }, { t: "Valor" }, { t: "Saldo qtde" }],
          lanc.slice(0, 60).map(function (m) {
            return [dataBR(m.DT), (m.SIGLA || "") + " " + (m.ES || ""), fmtq(m.QTDE), brl(m.VALOR), fmtq(m.SALDO_QTDE)];
          }),
          !1,
        ) +
        "</div></div>";
      abrirModal("estoque-modalHistorico");
      chart("estoque-cItem", {
        type: "bar",
        data: {
          labels: serie.map(function (z) {
            return mesBR(z.MES);
          }),
          datasets: [
            {
              type: "line",
              label: "Saldo (qtde)",
              data: serie.map(function (z) {
                return num(z.SALDO);
              }),
              borderColor: css("--accent"),
              backgroundColor: css("--accent"),
              yAxisID: "y2",
              tension: 0,
              pointRadius: 2,
            },
            {
              type: "bar",
              label: "Compras",
              data: serie.map(function (z) {
                return num(z.COMPRAS);
              }),
              backgroundColor: css("--green"),
            },
            {
              type: "bar",
              label: "Consumo",
              data: serie.map(function (z) {
                return -num(z.CONSUMO);
              }),
              backgroundColor: css("--cm-terceiro"),
            },
            {
              type: "bar",
              label: "Vendas",
              data: serie.map(function (z) {
                return -num(z.VENDAS);
              }),
              backgroundColor: css("--red"),
            },
          ],
        },
        options: opcoes({ scales: { y: { title: { display: !0, text: "Movimento" } }, y2: { position: "right", grid: { drawOnChartArea: !1 }, title: { display: !0, text: "Saldo" } } } }),
      });
    } catch (e) {
      if (meu === itemToken) feedback("Erro: " + e.message, !0);
    } finally {
      fimCarregando(g);
    }
  }
  function renderPE() {
    var c = S.comp;
    var meta = S.meta;
    var cats = S.cats.filter(function (x) {
      return COMPRAVEIS.indexOf(x.CAT) !== -1;
    });
    destruir(["estoque-cPE", "estoque-cIdade2", "estoque-cEvit", "estoque-cTop"]);
    var pctPar = (100 * c.PARADO) / (c.EST_ATUAL || 1);
    var topPar = cats.slice().sort(function (x, y) {
      return y.PARADO - x.PARADO;
    })[0];
    var L = num(meta.limite);
    var CB = num(meta.cobertura);
    $("estoque-painel-pe").innerHTML =
      conclusao(
        "<b>" +
          esc(brl(c.PARADO)) +
          "</b> (" +
          esc(pct(pctPar)) +
          " do estoque de materiais) não tem nenhuma saída há mais de " +
          L +
          " dias, e outros <b>" +
          esc(brl(c.EXCESSO)) +
          "</b> estão acima do que seria usado em " +
          CB +
          " meses." +
          (topPar && topPar.PARADO > 0 ? " O maior valor parado está em <b>" + esc(nomeClasse(topPar)) + "</b> (" + esc(brl(topPar.PARADO)) + ")." : "") +
          '<div style="margin-top:8px"><b>O que fazer:</b><ul style="margin:4px 0 0 20px">' +
          "<li><b>Parado:</b> confirmar se o item ainda é usado. Se não for, bloquear novas compras e avaliar devolução, venda ou baixa. Comece pela tabela Itens para agir primeiro, logo abaixo.</li>" +
          "<li><b>Excesso:</b> não comprar mais esses itens até o estoque cobrir menos de " +
          CB +
          " meses de consumo.</li>" +
          "<li><b>Compras que o estoque já cobria:</b> revisar lote mínimo e ponto de pedido dos itens com maior valor, para não repetir a compra.</li></ul></div>",
      ) +
      '<div class="est-kpis">' +
      kpi(
        "Sem movimento há mais de " + num(meta.limite) + " dias",
        brl(c.PARADO),
        "est-kpi-verm",
        esc(pct(pctPar)) + " do estoque | início " + esc(brl(c.PARADO_INI)),
        "Itens com saldo que não tiveram nenhuma saída (consumo ou venda) no prazo indicado. Dinheiro parado na prateleira.",
      ) +
      kpi(
        "Além do necessário (mais de " + num(meta.cobertura) + " meses de consumo)",
        brl(c.EXCESSO),
        "est-kpi-lar",
        esc(pct((100 * c.EXCESSO) / (c.EST_ATUAL || 1))) + " do estoque | só itens que ainda são usados",
        "Parte do saldo que passa do consumo médio mensal x meses de cobertura. Vale só para itens que ainda giram.",
      ) +
      kpi(
        "Compras que o estoque já cobria (90 dias)",
        brl(c.EVIT_90),
        "est-kpi-verm",
        esc(pct((100 * c.EVIT_90) / (c.AVAL_90 || 1))) + " dos " + esc(brl(c.AVAL_90)) + " comprados e avaliados",
        "Compras (notas de entrada) feitas quando o saldo já era suficiente para os 90 dias seguintes de consumo. Ou seja, poderiam ter sido evitadas.",
      ) +
      "</div>" +
      maisDetalhes(
        "Ver mais detalhes (180 dias e compras do período)",
        '<div class="est-kpis">' +
          kpi(
            "Compras que o estoque já cobria (180 dias)",
            brl(c.EVIT_180),
            "est-kpi-verm",
            esc(pct((100 * c.EVIT_180) / (c.COMPRAS || 1))) + " das compras do período",
            "Mesmo critério, olhando os 180 dias seguintes.",
          ) +
          kpi(
            "Compras no período",
            brl(c.COMPRAS),
            "",
            "Saídas " + esc(brl(c.SAIDAS)) + " | compras = " + esc(pct((100 * c.COMPRAS) / (c.SAIDAS || 1))) + " das saídas",
            "Total comprado no período e total que saiu do estoque.",
          ) +
          "</div>",
      ) +
      '<div class="est-box est-box-cheio"><h3><i class="fa-solid fa-list-check"></i> Itens para agir primeiro (compráveis)' +
      ajuda("Os itens de maior valor parado ou em excesso, com a ação sugerida. Clique em uma linha para ver o histórico do item.") +
      '</h3><div id="estoque-acoes">' +
      blocoCarregando("Buscando os itens de maior valor...") +
      "</div></div>" +
      '<div class="est-grid">' +
      box("Parado e excesso por classe", "fa-triangle-exclamation", canvas("estoque-cPE", "Parado e excesso por classe"), "(clique para ver os itens)") +
      box("Idade do estoque: início x atual", "fa-calendar-days", canvas("estoque-cIdade2", "Idade do estoque no início e atual"), "(clique na faixa)") +
      box("Compras do período x compra evitável", "fa-cart-shopping", canvas("estoque-cEvit", "Compras do período e compra evitável"), "(clique para ver os itens)") +
      "</div>";
    var labels = cats.map(function (x) {
      return x.CAT;
    });
    chart("estoque-cPE", {
      type: "bar",
      data: {
        labels: labels,
        datasets: [
          {
            label: "Sem movimento (parado)",
            data: cats.map(function (x) {
              return x.PARADO;
            }),
            backgroundColor: css("--red"),
          },
          {
            label: "Além do necessário (excesso)",
            data: cats.map(function (x) {
              return x.EXCESSO;
            }),
            backgroundColor: css("--cm-terceiro"),
          },
        ],
      },
      options: opcoes(
        {
          plugins: { tooltip: tipValor("y") },
          scales: {
            y: {
              ticks: {
                callback: function (v) {
                  return mil(v);
                },
              },
            },
          },
          onClick: function (e, els) {
            if (!els.length) return;
            var k = cats[els[0].index].CAT;
            var par = els[0].datasetIndex === 0;
            listaItens({ cat: k, ordem: par ? "parado" : "excesso", titulo: k + " - maiores " + (par ? "parados" : "excessos") });
          },
        },
        !0,
      ),
    });
    chart("estoque-cIdade2", {
      type: "bar",
      data: {
        labels: ["Início", "Atual"],
        datasets: FAIXAS.map(function (f) {
          return { label: f.nome, data: [c["IDADE_INI_" + f.s], c["IDADE_FIM_" + f.s]], backgroundColor: css(f.cor) };
        }),
      },
      options: opcoes(
        {
          plugins: { tooltip: tipValor("y") },
          scales: {
            x: { stacked: !0 },
            y: {
              stacked: !0,
              ticks: {
                callback: function (v) {
                  return mil(v);
                },
              },
            },
          },
          onClick: function (e, els) {
            if (!els.length) return;
            var f = FAIXAS[els[0].datasetIndex];
            var ref = els[0].index ? "fim" : "ini";
            listaItens({ cat: COMPRAVEIS.join(","), faixa: f.k, ref: ref, titulo: "Compráveis " + f.nome + " (" + (ref === "fim" ? "atual" : "início") + ")" });
          },
        },
        !0,
      ),
    });
    chart("estoque-cEvit", {
      type: "bar",
      data: {
        labels: labels,
        datasets: [
          {
            label: "Compras",
            data: cats.map(function (x) {
              return x.COMPRAS;
            }),
            backgroundColor: css("--accent"),
          },
          {
            label: "Estoque já cobria (90d)",
            data: cats.map(function (x) {
              return x.EVIT_90;
            }),
            backgroundColor: css("--red"),
          },
          {
            label: "Estoque já cobria (180d)",
            data: cats.map(function (x) {
              return x.EVIT_180;
            }),
            backgroundColor: css("--cm-terceiro"),
          },
        ],
      },
      options: opcoes(
        {
          plugins: { tooltip: tipValor("y") },
          scales: {
            y: {
              ticks: {
                callback: function (v) {
                  return mil(v);
                },
              },
            },
          },
          onClick: function (e, els) {
            if (!els.length) return;
            var k = cats[els[0].index].CAT;
            listaItens({ cat: k, ordem: "evit90", titulo: k + " - compras evitáveis" });
          },
        },
        !0,
      ),
    });
    topParados();
  }
  function acaoSugerida(x, cb) {
    var par = num(x.PARADO);
    var exc = num(x.EXCESSO);
    if (par >= exc && par > 0) {
      return x.DIAS_SEM_SAIDA == null ? "Nunca saiu: bloquear compras e avaliar devolução ou baixa" : "Parado: bloquear compras e avaliar devolução, venda ou baixa";
    }
    if (exc > 0) return "Excesso: não comprar até cobrir menos de " + cb + " meses";
    return "Acompanhar";
  }
  async function topParados() {
    var meu = ++topToken;
    var alvo = $("estoque-acoes");
    try {
      var rs = await Promise.all([
        api("itens", P({ cat: COMPRAVEIS.join(","), ordem: "parado", max: 15 }), { pesado: !0 }),
        api("itens", P({ cat: COMPRAVEIS.join(","), ordem: "excesso", max: 15 }), { pesado: !0 }),
      ]);
      if (meu !== topToken) return;
      var vistos = {};
      var t = [];
      rs.forEach(function (r) {
        linhasComoObjetos(r).forEach(function (x) {
          var k = String(x.COD_ITEM) + "|" + String(x.MASCARA == null ? "" : x.MASCARA);
          if (vistos[k]) return;
          vistos[k] = 1;
          x.VALOR_ACAO = Math.max(num(x.PARADO), num(x.EXCESSO));
          if (x.VALOR_ACAO > 0) t.push(x);
        });
      });
      t.sort(function (a, b) {
        return b.VALOR_ACAO - a.VALOR_ACAO;
      });
      t = t.slice(0, 20);
      var cb = num(S.meta.cobertura);
      var base = (S.comp && S.comp.EST_ATUAL) || 1;
      if (!t.length) {
        alvo.innerHTML = '<div class="est-dica">Nenhum item parado ou em excesso com os parâmetros atuais.</div>';
        return;
      }
      alvo.innerHTML = tabela(
        [{ t: "Item", l: !0 }, { t: "Descrição", l: !0, c: "est-desc" }, { t: "Saldo atual" }, { t: "Dias sem saída" }, { t: "Valor a tratar" }, { t: "% do estoque" }, { t: "Ação sugerida", l: !0 }],
        t.map(function (x) {
          return [
            x.COD_ITEM + (x.MASCARA ? " (" + x.MASCARA + ")" : ""),
            x.DESCRICAO,
            brl(x.EST_ATUAL),
            x.DIAS_SEM_SAIDA == null ? "nunca" : fmt(x.DIAS_SEM_SAIDA),
            brl(x.VALOR_ACAO),
            pct((100 * x.VALOR_ACAO) / base),
            acaoSugerida(x, cb),
          ];
        }),
        !0,
      );
      ligarLinhas(alvo, function (i) {
        itemModal(t[i]);
      });
    } catch (e) {
      if (meu !== topToken) return;
      if (alvo) alvo.innerHTML = blocoErro("Lista de itens indisponível: " + e.message);
    }
  }
  function somaCompraveis(m) {
    return COMPRAVEIS.reduce(function (s, k) {
      return s + m.cats[k];
    }, 0);
  }
  function montarMeses(compras, porMes) {
    return compras.map(function (r) {
      var cats = {};
      CLASSES.forEach(function (k) {
        cats[k] = num(r[k]);
      });
      return { mes: String(r.MES), parcial: num(r.PARCIAL) === 1, cats: cats, faturado: num(porMes[r.MES]) };
    });
  }
  async function carregarCF() {
    var meu = ++cfToken;
    var alvo = $("estoque-cfConteudo");
    destruir(["estoque-cCF", "estoque-cRazao", "estoque-cMesC", "estoque-cMesF"]);
    alvo.innerHTML = blocoCarregando("Carregando compras e faturado mensais...");
    try {
      var r = await Promise.all([api("compras-mensal", { meses: 12 }), apiFaturadoMensal()]);
      if (meu !== cfToken) return;
      S.cfMeses = montarMeses(linhasComoObjetos(r[0]), r[1]);
      renderCF();
    } catch (e) {
      if (meu !== cfToken) return;
      alvo.innerHTML = blocoErro(e.message);
    }
  }
  function renderCF() {
    var m = S.cfMeses;
    destruir(["estoque-cCF", "estoque-cRazao", "estoque-cMesC", "estoque-cMesF"]);
    var tc = m.reduce(function (s, x) {
      return s + somaCompraveis(x);
    }, 0);
    var tmp = m.reduce(function (s, x) {
      return s + x.cats.MP;
    }, 0);
    var tf = m.reduce(function (s, x) {
      return s + (x.faturado || 0);
    }, 0);
    var parcial = m.some(function (x) {
      return x.parcial;
    });
    var kpis =
      kpi("Faturado (12 meses)", brl(tf), "est-kpi-verde", "", "Total faturado nos últimos 12 meses.") +
      kpi("Compras de materiais (12 meses)", brl(tc), "", "", "Compras de matéria-prima, material direto, embalagem e consumo.") +
      kpi(
        "Compras de materiais / Faturado",
        pct((100 * tc) / (tf || 1)),
        "est-kpi-lar",
        "de cada R$ 100 faturados, R$ " + esc(fmt2((100 * tc) / (tf || 1))) + " foram para compras",
        "Quanto se compra de material para cada real faturado. Quanto menor, melhor.",
      ) +
      kpi("Só matéria-prima / Faturado", pct((100 * tmp) / (tf || 1)), "est-kpi-lar", "", "Mesma conta, só com matéria-prima.");
    var fechados = m.filter(function (x) {
      return !x.parcial && x.faturado;
    });
    var piorMes = fechados.slice().sort(function (x, y) {
      return somaCompraveis(y) / y.faturado - somaCompraveis(x) / x.faturado;
    })[0];
    var concl = conclusao(
      "Nos últimos 12 meses foram comprados <b>" +
        esc(brl(tc)) +
        "</b> em materiais para faturar <b>" +
        esc(brl(tf)) +
        "</b>: <b>" +
        esc(pct((100 * tc) / (tf || 1))) +
        "</b> do faturamento virou compra." +
        (piorMes
          ? " O mês em que mais se comprou em relação ao faturado foi <b>" +
            esc(mesBR(piorMes.mes)) +
            "</b> (" +
            esc(pct((100 * somaCompraveis(piorMes)) / piorMes.faturado)) +
            "). Clique no mês nos gráficos para ver o que foi comprado."
          : ""),
    );
    var cabTab = [{ t: "Mês", l: !0 }, { t: "Faturado" }, { t: "MP" }, { t: "MD" }, { t: "EMB" }, { t: "CONS" }, { t: "Total materiais" }, { t: "MP/Fat." }, { t: "Materiais/Fat." }];
    var linhasTab = m.map(function (x) {
      var comp = somaCompraveis(x);
      return [
        mesBR(x.mes) + (x.parcial ? " *" : ""),
        brl(x.faturado),
        brl(x.cats.MP),
        brl(x.cats.MD),
        brl(x.cats.EMB),
        brl(x.cats.CONS),
        brl(comp),
        x.faturado ? pct((100 * x.cats.MP) / x.faturado) : "-",
        x.faturado ? pct((100 * comp) / x.faturado) : "-",
      ];
    });
    $("estoque-cfConteudo").innerHTML =
      concl +
      '<div class="est-kpis">' +
      kpis +
      "</div>" +
      '<div class="est-dica"><i class="fa-solid fa-circle-info"></i> Clique em uma barra, ponto ou linha de um mês para detalhar as compras (classe &gt; grupo &gt; item)' +
      " e o faturado por cliente." +
      (parcial ? " O último mês é parcial (*)." : "") +
      "</div>" +
      '<div class="est-grid' +
      '">' +
      box("Compras por classe x Faturado", "fa-chart-column", canvas("estoque-cCF", "Compras mensais por classe e faturado")) +
      box("Compras / Faturado (%)", "fa-percent", canvas("estoque-cRazao", "Razão entre compras e faturado")) +
      "</div>" +
      '<div class="est-box est-box-cheio" id="estoque-mesBox"><h3 id="estoque-mesTit"><i class="fa-solid fa-magnifying-glass-chart"></i> Detalhe do mês</h3>' +
      '<div id="estoque-mesBody" class="est-dica">Selecione um mês nos gráficos ou na tabela.</div></div>' +
      '<div id="estoque-tabMeses">' +
      tabela(cabTab, linhasTab, !0) +
      "</div>";
    var lb = m.map(function (x) {
      return mesBR(x.mes) + (x.parcial ? "*" : "");
    });
    var clk = function (e, els) {
      if (els.length) mesDrill(m[els[0].index].mes);
    };
    /** @type {any[]} */
    var ds = COMPRAVEIS.map(function (k) {
      return {
        type: "bar",
        label: k,
        data: m.map(function (x) {
          return x.cats[k];
        }),
        backgroundColor: corClasse(k),
        stack: "c",
      };
    });
    {
      ds.push({
        type: "line",
        label: "Faturado",
        data: m.map(function (x) {
          return x.faturado;
        }),
        borderColor: css("--green"),
        backgroundColor: css("--green"),
        tension: 0,
        borderWidth: 3,
        pointRadius: 4,
      });
    }
    chart("estoque-cCF", {
      type: "bar",
      data: { labels: lb, datasets: ds },
      options: opcoes(
        {
          plugins: { tooltip: tipValor("y") },
          scales: {
            x: { stacked: !0 },
            y: {
              stacked: !0,
              ticks: {
                callback: function (v) {
                  return mil(v);
                },
              },
            },
          },
          onClick: clk,
        },
        !0,
      ),
    });
    {
      chart("estoque-cRazao", {
        type: "line",
        data: {
          labels: lb,
          datasets: [
            {
              label: "MP / Faturado",
              data: m.map(function (x) {
                return x.faturado ? (100 * x.cats.MP) / x.faturado : null;
              }),
              borderColor: css("--accent"),
              backgroundColor: css("--accent"),
              tension: 0,
            },
            {
              label: "Compráveis / Faturado",
              data: m.map(function (x) {
                return x.faturado ? (100 * somaCompraveis(x)) / x.faturado : null;
              }),
              borderColor: css("--cm-terceiro"),
              backgroundColor: css("--cm-terceiro"),
              tension: 0,
            },
          ],
        },
        options: opcoes(
          {
            plugins: {
              tooltip: {
                callbacks: {
                  label: function (c) {
                    return c.dataset.label + ": " + pct(c.parsed.y);
                  },
                },
              },
            },
            scales: {
              y: {
                ticks: {
                  callback: function (v) {
                    return v + "%";
                  },
                },
              },
            },
            onClick: clk,
          },
          !0,
        ),
      });
    }
    ligarLinhas($("estoque-tabMeses"), function (i) {
      mesDrill(m[i].mes);
    });
  }
  function agrupa(arr, fk, fv) {
    var o = Object.create(null);
    var ordem = [];
    arr.forEach(function (x) {
      var k = fk(x);
      if (!o[k]) {
        o[k] = { k: k, v: 0, qtde: 0, lanc: 0, n: 0, ex: x };
        ordem.push(k);
      }
      o[k].v += fv(x);
      o[k].qtde += num(x.QTDE);
      o[k].lanc += num(x.LANCAMENTOS);
      o[k].n++;
    });
    return ordem
      .map(function (k) {
        return o[k];
      })
      .sort(function (a, b) {
        return b.v - a.v;
      });
  }
  async function mesDrill(mes) {
    var meu = ++mesToken;
    S.mes = mes;
    S.mesCat = "";
    S.mesGrp = "";
    $("estoque-mesTit").innerHTML = '<i class="fa-solid fa-magnifying-glass-chart"></i> Detalhe de ' + esc(mesBR(mes));
    destruir(["estoque-cMesC", "estoque-cMesF"]);
    $("estoque-mesBody").className = "";
    $("estoque-mesBody").innerHTML = blocoCarregando("Carregando o mês...");
    $("estoque-mesTit").scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      var r = await Promise.all([api("compras-mes", { mes: mes }), api("faturado-mes", { mes: mes })]);
      if (meu !== mesToken) return;
      S.mc = linhasComoObjetos(r[0]);
      S.mf = linhasComoObjetos(r[1]);
      renderMes();
    } catch (e) {
      if (meu !== mesToken) return;
      $("estoque-mesBody").innerHTML = blocoErro(e.message);
    }
  }
  function renderMes() {
    destruir(["estoque-cMesC", "estoque-cMesF"]);
    var c = S.mc;
    var bc = '<button type="button" class="est-link" data-nav="raiz">Compras do mês</button>';
    if (S.mesCat) bc += ' <span>&gt;</span> <button type="button" class="est-link" data-nav="cat">' + esc(S.mesCat) + "</button>";
    if (S.mesGrp) bc += " <span>&gt;</span> <b>" + esc(S.mesGrp) + "</b>";
    var L;
    var cab;
    var linha;
    var desce = !0;
    var valor = function (x) {
      return num(x.VALOR);
    };
    if (!S.mesCat) {
      L = agrupa(
        c,
        function (x) {
          return x.CLASSE;
        },
        valor,
      );
      cab = [{ t: "Classe", l: !0 }, { t: "Lançamentos" }, { t: "Valor NF" }];
      linha = function (l) {
        return [l.k, fmt(l.lanc), brl(l.v)];
      };
    } else if (!S.mesGrp) {
      L = agrupa(
        c.filter(function (x) {
          return String(x.CLASSE) === S.mesCat;
        }),
        function (x) {
          return x.GRUPO;
        },
        valor,
      );
      cab = [{ t: "Grupo", l: !0 }, { t: "Descrição", l: !0, c: "est-desc" }, { t: "Valor NF" }];
      linha = function (l) {
        return [l.k, l.ex.GRUPO_DESC, brl(l.v)];
      };
    } else {
      L = agrupa(
        c.filter(function (x) {
          return String(x.CLASSE) === S.mesCat && String(x.GRUPO) === S.mesGrp;
        }),
        function (x) {
          return x.COD_ITEM;
        },
        valor,
      );
      cab = [{ t: "Item", l: !0 }, { t: "Descrição", l: !0, c: "est-desc" }, { t: "Qtde" }, { t: "Valor NF" }];
      linha = function (l) {
        return [l.k, l.ex.DESCRICAO, fmtq(l.qtde), brl(l.v)];
      };
      desce = !1;
    }
    var top = L.slice(0, 20);
    var Ltab = L.slice(0, 200);
    var cor = S.mesCat ? corClasse(S.mesCat) : css("--accent");
    var nivelAbaixo = function (i) {
      if (!desce) return;
      var k = L[i].k;
      if (!S.mesCat) S.mesCat = String(k);
      else S.mesGrp = String(k);
      renderMes();
    };
    var dir;
    var fat = null;
    if (S.mf) {
      fat = agrupa(
        S.mf,
        function (x) {
          return x.CLIENTE;
        },
        valor,
      ).slice(0, 15);
      dir =
        '<div><div class="est-bc"><b>Faturado do mês por cliente (top 15)</b> <span>| ' +
        esc(fmt(S.mf.length)) +
        " notas</span></div>" +
        canvas("estoque-cMesF", "Faturado do mês por cliente", 260) +
        tabela(
          [{ t: "Cliente", l: !0 }, { t: "Notas" }, { t: "Valor" }],
          fat.map(function (l) {
            return [l.k, fmt(l.n), brl(l.v)];
          }),
          !1,
        ) +
        "</div>";
    }
    var corpo = $("estoque-mesBody");
    corpo.className = "";
    corpo.innerHTML =
      '<div class="est-grid' +
      '"><div><div class="est-bc" id="estoque-mesBc">' +
      bc +
      "</div>" +
      canvas("estoque-cMesC", "Compras do mês", 260) +
      '<div id="estoque-mesTab">' +
      tabela(cab, Ltab.map(linha), desce) +
      "</div></div>" +
      dir +
      "</div>";
    $("estoque-mesBc").onclick = function (e) {
      var b = e.target.closest ? e.target.closest("button[data-nav]") : null;
      if (!b) return;
      if (b.dataset.nav === "raiz") {
        S.mesCat = "";
        S.mesGrp = "";
      } else {
        S.mesGrp = "";
      }
      renderMes();
    };
    ligarLinhas($("estoque-mesTab"), nivelAbaixo);
    chart(
      "estoque-cMesC",
      configBarraH(
        top.map(function (l) {
          return String(l.k);
        }),
        top.map(function (l) {
          return l.v;
        }),
        top.map(function () {
          return cor;
        }),
        desce ? nivelAbaixo : null,
      ),
    );
    if (fat) {
      chart(
        "estoque-cMesF",
        configBarraH(
          fat.map(function (l) {
            return String(l.k).slice(0, 28);
          }),
          fat.map(function (l) {
            return l.v;
          }),
          fat.map(function () {
            return css("--green");
          }),
          null,
        ),
      );
    }
  }
  function setAba(aba) {
    S.aba = aba;
    ["est", "pe", "cf"].forEach(function (a) {
      $("estoque-painel-" + a).style.display = a === aba ? "" : "none";
    });
    var botoes = document.querySelectorAll("#estoque-abas .modal-tab");
    for (var i = 0; i < botoes.length; i++) {
      botoes[i].classList.toggle("ativo", botoes[i].dataset.aba === aba);
    }
    if (aba === "cf" && !S.cfMeses) carregarCF();
    redimensionar();
  }
  function montar() {
    M = window.Mazi;
    EMPRESA_ID = M.empresaId();
    $("estoque-btnVoltar").addEventListener("click", voltar);
    $("estoque-btnAplicar").addEventListener("click", function () {
      carregar(!1);
    });
    $("estoque-btnRecarregar").addEventListener("click", function () {
      carregar(!0);
    });
    $("estoque-abas").addEventListener("click", function (e) {
      var b = e.target.closest ? e.target.closest(".modal-tab") : null;
      if (b && b.dataset.aba) setAba(b.dataset.aba);
    });
    ["estoque-modalLista", "estoque-modalHistorico"].forEach(function (id) {
      $(id).addEventListener("click", function (e) {
        if (e.target === e.currentTarget) fecharModal(id);
      });
    });
    $("estoque-fecharModalLista").addEventListener("click", function () {
      fecharModal("estoque-modalLista");
    });
    $("estoque-fecharModalHistorico").addEventListener("click", function () {
      fecharModal("estoque-modalHistorico");
    });
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      if ($("estoque-modalHistorico").classList.contains("aberto")) fecharModal("estoque-modalHistorico");
      else if ($("estoque-modalLista").classList.contains("aberto")) fecharModal("estoque-modalLista");
    });
    montado = !0;
  }
  async function abrir() {
    if (!montado) montar();
    $("relatorios-hub").style.display = "none";
    $("relatorios-estoque").style.display = "block";
    S.cfMeses = null;
    $("estoque-cfConteudo").innerHTML = "";
    setAba("est");
    feedback("");
    var meu = ++cargaToken;
    try {
      var cfg = await api("config", {});
      if (meu !== cargaToken) return;
      $("estoque-dtIni").value = String(cfg.dt_ini || "").slice(0, 10);
      $("estoque-dtFim").value = String(cfg.dt_fim || "").slice(0, 10);
      $("estoque-cobertura").value = cfg.cobertura != null ? cfg.cobertura : 3;
      $("estoque-limite").value = cfg.limite != null ? cfg.limite : 180;
    } catch (e) {
      if (meu !== cargaToken) return;
      var hoje = hojeISO();
      $("estoque-dtIni").value = hoje.slice(0, 4) + "-01-01";
      $("estoque-dtFim").value = hoje;
      $("estoque-cobertura").value = 3;
      $("estoque-limite").value = 180;
      feedback("Erro ao ler a configuração: " + e.message, !0);
      return;
    }
    carregar(!1);
  }
  function voltar() {
    cargaToken++;
    drillToken++;
    listaToken++;
    itemToken++;
    topToken++;
    cfToken++;
    mesToken++;
    geracao++;
    loadingAtivos = 0;
    M.hideLoading();
    S.cfMeses = null;
    fecharModal("estoque-modalLista");
    fecharModal("estoque-modalHistorico");
    destruir();
    $("estoque-painel-est").innerHTML = "";
    $("estoque-painel-pe").innerHTML = "";
    $("estoque-cfConteudo").innerHTML = "";
    $("estoque-info").textContent = "";
    feedback("");
    $("relatorios-estoque").style.display = "none";
    $("relatorios-hub").style.display = "block";
  }
  return { abrir: abrir, voltar: voltar };
})();

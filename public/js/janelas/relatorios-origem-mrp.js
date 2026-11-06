/* Relatorios > Perfil do Item > Origem das Demandas do MRP.
 * Para cada compra planejada (OCP) ou ordem de fabricacao planejada (OFP) do ultimo calculo de um plano de MRP,
 * mostra QUEM gerou a necessidade: da OF que consome ate o produto final / pedido / demanda de topo.
 * Dados: GET /api/perfil-item/origem-mrp (main.py, regiao "Origem das demandas do MRP").
 * A TPERFIL_ITENS nao grava a ligacao OF filha -> OF pai; o servidor a infere por item + data. */
window.RelatorioOrigemMrp = (function () {
  "use strict";
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var PAGINA = 200;
  var CHAVE_PLANO = "mazi_omrp_plano";
  var CHAVE_TIPO = "mazi_omrp_tipo";
  var PLANO_OFICIAL = "10"; // plano oficial de MRP: padrao quando o usuario ainda nao escolheu outro
  // textos que mudam conforme o assunto: compra planejada (OCP) ou fabricacao planejada (OFP)
  var ROT = {
    OCP: {
      total: "Compras planejadas (OCP)",
      itens: "Materiais distintos",
      item: "Material",
      abaMat: "Por material",
      ini: "Emissão",
      fim: "Entrega",
      estq: "Reposição de estoque (sem OF)",
      estqCel: "sem OF – reposição",
      infoN: "compras planejadas (OCP)",
      prodCol: "Materiais (OCP)",
      subQtde: "Qtde OCP",
      vazio: "Nenhuma compra planejada com esses filtros.",
      apos: "o OCP",
      gerou: "o OCP",
      semDem: "Nenhuma demanda no dia da entrega: o OCP veio de reposição de estoque (ponto de pedido / estoque de segurança).",
      sheetMat: "Materiais",
    },
    OFP: {
      total: "Ordens planejadas (OFP)",
      itens: "Itens distintos",
      item: "Item",
      abaMat: "Por item",
      ini: "Início",
      fim: "Fim",
      estq: "Reposição de estoque (sem demanda)",
      estqCel: "sem demanda – reposição",
      infoN: "ordens planejadas (OFP)",
      prodCol: "Itens (OFP)",
      subQtde: "Qtde OFP",
      vazio: "Nenhuma ordem planejada com esses filtros.",
      apos: "a ordem",
      gerou: "a ordem",
      semDem: "Nenhuma demanda na data de fim da OFP: o MRP planejou a ordem para reposição de estoque (ponto de pedido / estoque de segurança).",
      sheetMat: "Itens",
    },
  };
  var ROT_ORIGEM = { OF: "OF", PEDIDO: "Pedido", DEMANDA: "Demanda DE/DP", ESTOQUE: "Estoque" };
  var M = null;
  var montado = !1;
  var planosOk = !1;
  var cargaToken = 0;
  var timerBusca = null;
  var S = {
    tipo: "OCP",
    dados: null,
    ocps: [],
    filtrados: [],
    aba: "mat",
    pag: 0,
    ordem: { k: "dt_fim", d: 1 },
    abertos: new Set(),
    abertosProd: new Set(),
    colapsados: new Set(),
  };

  /* ============ utilidades ============ */
  function $(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmtData(iso) {
    return iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4) : "";
  }
  function fmtNum(n) {
    return n == null ? "" : Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 3 });
  }
  function norm(s) {
    return String(s == null ? "" : s)
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase();
  }
  function R() {
    return ROT[S.tipo];
  }
  function lerPref(k) {
    try {
      return localStorage.getItem(k);
    } catch (e) {
      return null;
    }
  }
  function gravarPref(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch (e) {}
  }
  function feedback(t, erro) {
    var el = $("omrp-feedback");
    el.textContent = t || "";
    el.style.color = erro ? "var(--red)" : "";
  }
  function vazio(texto) {
    $("omrp-conteudo").innerHTML = '<div class="omrp-vazio">' + esc(texto) + "</div>";
  }
  async function getJSON(caminho) {
    var res = await M.fetchComTimeout(API_BASE + caminho, { timeoutMs: 120000 });
    var j = null;
    try {
      j = await res.json();
    } catch (e) {}
    if (!res.ok) throw new Error((j && (j.detail || j.error || j.message)) || "Erro " + res.status);
    return j;
  }

  /* ============ carga ============ */
  async function carregarPlanos() {
    var sel = $("omrp-plano");
    var data = await getJSON("/api/perfil-item/planos?empresa_id=" + M.empresaId());
    var rows = data.rows || [];
    sel.innerHTML = rows
      .map(function (r) {
        return '<option value="' + esc(r[0]) + '">' + esc(r[1]) + " - " + esc(r[2]) + "</option>";
      })
      .join("");
    var salvo = lerPref(CHAVE_PLANO);
    var existe = function (id) {
      return rows.some(function (r) {
        return String(r[0]) === id;
      });
    };
    if (salvo && existe(salvo)) sel.value = salvo;
    else if (existe(PLANO_OFICIAL)) sel.value = PLANO_OFICIAL;
    planosOk = !0;
  }
  async function carregar(forcar) {
    var plano = $("omrp-plano").value;
    if (!plano) return;
    gravarPref(CHAVE_PLANO, plano);
    var meu = ++cargaToken;
    var tipoCarga = S.tipo;
    $("omrp-btnExcel").disabled = !0;
    $("omrp-pager").innerHTML = "";
    feedback("");
    vazio("Lendo o plano " + plano + "… planos grandes podem levar alguns segundos.");
    try {
      var d = await getJSON("/api/perfil-item/origem-mrp?plano=" + encodeURIComponent(plano) + "&tipo=" + S.tipo + "&empresa_id=" + M.empresaId() + (forcar ? "&forcar=1" : ""));
      if (meu !== cargaToken || tipoCarga !== S.tipo) return;
      S.dados = d;
      S.ocps = d.itens || [];
      S.abertos.clear();
      S.abertosProd.clear();
      S.colapsados.clear();
      montarFamilias();
      $("omrp-btnExcel").disabled = !1;
      $("omrp-info").textContent = "Plano " + plano + " · lido em " + d.gerado_em + " · " + fmtNum(d.count) + " " + R().infoN + " em " + fmtNum(d.linhas_plano) + " linhas do plano";
      aplicar();
    } catch (e) {
      if (meu !== cargaToken) return;
      S.dados = null;
      S.ocps = [];
      S.filtrados = [];
      $("omrp-kpis").innerHTML = "";
      $("omrp-info").textContent = "";
      vazio("Sem dados.");
      feedback("Erro ao carregar: " + e.message, !0);
    }
  }

  /* ============ derivados ============ */
  // chave de topo ("OFM.123" ou "DC:ref") -> como exibir
  function itemTopo(k) {
    if (k.indexOf(":") !== -1) {
      var partes = k.split(":");
      var tp = partes.shift();
      var ref = partes.join(":");
      var nome = tp === "DC" ? "Pedido de venda" : tp === "DE" ? "Demanda de estoque (DE)" : tp === "DP" ? "Demanda planejada (DP)" : tp === "DI" ? "Demanda DI" : "Demanda " + tp;
      return { key: k, kind: "dem", cod: nome, desc: ref || "(sem referência)", rotulo: ref ? nome + " " + ref : nome, grupo: tp === "DC" ? "Pedido " + ref : nome };
    }
    var o = S.dados.ofs[k];
    if (!o) return { key: k, kind: "of", cod: "?", desc: k, rotulo: k, grupo: k };
    return {
      key: k,
      kind: "of",
      cod: o.cod || "?",
      desc: o.desc || "",
      rotulo: (o.cod || "?") + " – " + (o.desc || ""),
      grupo: (o.cod || "?") + "|" + (o.desc || ""),
      inferido: o.topo_inferido,
      ref: k,
    };
  }
  function textoBusca(o) {
    if (o._t) return o._t;
    var partes = [o.cod_item, o.descricao, o.ref, o.classe, o.gerador];
    // toda a cadeia de OFs acima (nao so o 1o e o ultimo nivel): achar pela maquina mesmo com pedido no topo
    var vistos = {};
    (function subir(k) {
      var g = S.dados.ofs[k];
      if (!g || vistos[k]) return;
      vistos[k] = !0;
      partes.push(g.cod, g.desc);
      g.pais.forEach(function (p) {
        if (p.of) subir(p.of);
      });
    })(o.chave || o.gerador);
    if (o.dem) partes.push(o.dem.tipo, o.dem.ref);
    o.topos.forEach(function (t) {
      var i = itemTopo(t);
      partes.push(t, i.cod, i.desc);
    });
    o._t = norm(partes.join(" "));
    return o._t;
  }
  function topoInferido(o) {
    return (
      o.origem === "OF" &&
      o.topos.some(function (t) {
        return t.indexOf(":") === -1 && S.dados.ofs[t] && S.dados.ofs[t].topo_inferido;
      })
    );
  }
  function montarFamilias() {
    var vistos = {};
    S.ocps.forEach(function (o) {
      vistos[(o.cod_item || "").slice(0, 6)] = !0;
    });
    var fams = Object.keys(vistos).sort();
    var sel = $("omrp-familia");
    var atual = sel.value;
    sel.innerHTML =
      '<option value="">Todas</option>' +
      fams
        .map(function (f) {
          return "<option>" + esc(f) + "</option>";
        })
        .join("");
    if (fams.indexOf(atual) !== -1) sel.value = atual;
  }

  /* ============ filtros / ordenação / KPIs ============ */
  function aplicar() {
    if (!S.dados) return;
    var termos = norm($("omrp-busca").value.trim());
    termos = termos ? termos.split(/\s+/) : [];
    var fam = $("omrp-familia").value;
    var org = $("omrp-origem").value;
    var de = $("omrp-de").value;
    var ate = $("omrp-ate").value;
    S.filtrados = S.ocps.filter(function (o) {
      if (fam && (o.cod_item || "").indexOf(fam) !== 0) return !1;
      if (org === "INFERIDO") {
        if (!topoInferido(o)) return !1;
      } else if (org && o.origem !== org) return !1;
      if (de && (!o.dt_fim || o.dt_fim < de)) return !1;
      if (ate && (!o.dt_fim || o.dt_fim > ate)) return !1;
      if (termos.length) {
        var t = textoBusca(o);
        for (var i = 0; i < termos.length; i++) if (t.indexOf(termos[i]) === -1) return !1;
      }
      return !0;
    });
    var k = S.ordem.k;
    var d = S.ordem.d;
    function val(o) {
      if (k === "gerador") return (S.dados.ofs[o.gerador] && S.dados.ofs[o.gerador].cod) || o.gerador || "";
      return o[k] == null ? "" : o[k];
    }
    S.filtrados.sort(function (a, b) {
      var x = val(a);
      var y = val(b);
      return (x < y ? -1 : x > y ? 1 : 0) * d || (a.cod_item < b.cod_item ? -1 : 1);
    });
    S.pag = 0;
    renderKpis();
    render();
  }
  function renderKpis() {
    var f = S.filtrados;
    var itens = new Set(
      f.map(function (o) {
        return o.cod_item;
      }),
    );
    var topos = new Set();
    f.forEach(function (o) {
      o.topos.forEach(function (t) {
        topos.add(itemTopo(t).grupo);
      });
    });
    var semOF = f.filter(function (o) {
      return o.origem === "ESTOQUE";
    }).length;
    var inf = f.filter(topoInferido).length;
    var cards = [
      { n: fmtNum(f.length), l: R().total, cls: "" },
      { n: fmtNum(itens.size), l: R().itens, cls: "" },
      { n: fmtNum(topos.size), l: "Produtos finais / demandas de topo", cls: "est-kpi-verde" },
      { n: fmtNum(semOF), l: R().estq, cls: "" },
      { n: fmtNum(inf), l: "Com topo não identificado", cls: "est-kpi-lar" },
    ];
    $("omrp-kpis").innerHTML = cards
      .map(function (c) {
        return '<div class="faturamento-resumo-card est-kpi ' + c.cls + '"><span class="faturamento-resumo-label">' + c.l + '</span><span class="faturamento-resumo-valor">' + c.n + "</span></div>";
      })
      .join("");
  }

  /* ============ renderização ============ */
  function badgeOrigem(origem) {
    return '<span class="omrp-badge omrp-b-' + esc(origem) + '">' + esc(ROT_ORIGEM[origem] || origem) + "</span>";
  }
  function celPrimeiroNivel(o) {
    if (o.origem === "OF") {
      var g = S.dados.ofs[o.gerador] || {};
      return '<span class="grupo-codigo">' + esc(o.gerador) + '</span><br><span class="omrp-mut">' + esc(g.cod || "") + " " + esc(g.desc || "") + "</span>";
    }
    if (o.dem) return '<span class="grupo-codigo">' + esc(o.dem.tipo) + " " + esc(o.dem.ref || "") + "</span>";
    return '<span class="omrp-mut">—</span>';
  }
  function celTopos(o) {
    if (o.origem === "ESTOQUE") return '<span class="omrp-mut">' + R().estqCel + "</span>";
    var unicos = new Map();
    o.topos.forEach(function (t) {
      var i = itemTopo(t);
      unicos.set(i.grupo, i);
    });
    var itens = Array.from(unicos.values());
    var vis = itens
      .slice(0, 2)
      .map(function (i) {
        return '<span class="omrp-topo" title="' + esc(i.rotulo) + '">' + esc(i.kind === "of" ? i.cod + " " + i.desc : i.rotulo) + "</span>";
      })
      .join("");
    var mais = itens.length > 2 ? '<span class="omrp-mut"> +' + (itens.length - 2) + "</span>" : "";
    var av = topoInferido(o) ? ' <span class="omrp-badge omrp-b-warn" title="Nenhuma demanda pai na mesma data da OF: o topo pode estar mais acima">topo?</span>' : "";
    return vis + mais + av;
  }
  // folha da arvore: demanda que nao e' OF (pedido de venda, DE/DP/DI); sempre e' topo
  function folhaDem(f, nivel) {
    var nome = f.dem === "DC" ? "Pedido de venda" : "Demanda " + f.dem;
    return (
      '<li><div class="omrp-no"><span class="omrp-tgl"></span><span class="omrp-nivel">' +
      nivel +
      'º nível</span><span class="omrp-badge omrp-b-' +
      (f.dem === "DC" ? "PEDIDO" : "DEMANDA") +
      '">' +
      esc(nome) +
      '</span><span class="grupo-codigo">' +
      esc(f.ref || "") +
      '</span><span class="omrp-mut">qtde ' +
      fmtNum(f.qtde) +
      '</span> <span class="omrp-badge omrp-b-top">topo</span></div></li>'
    );
  }
  function arvoreHTML(chave, ancestrais, nivel) {
    var o = S.dados.ofs[chave];
    if (!o) return '<li><div class="omrp-no"><span class="grupo-codigo">' + esc(chave) + "</span></div></li>";
    var filhos = [];
    o.pais.forEach(function (p) {
      if (p.of) {
        if (!ancestrais.has(p.of)) filhos.push({ of: p.of, qtde: p.qtde });
      } else filhos.push(p);
    });
    var id = "n:" + chave;
    var fechado = S.colapsados.has(id);
    var marca = filhos.length ? '<span class="omrp-tgl" data-n="' + esc(id) + '">' + (fechado ? "▸" : "▾") + "</span>" : '<span class="omrp-tgl"></span>';
    var ehTopo = !filhos.length;
    var h =
      '<li><div class="omrp-no">' +
      marca +
      '<span class="omrp-nivel">' +
      nivel +
      'º nível</span><span class="grupo-codigo">' +
      esc(chave) +
      "</span><span>" +
      esc(o.cod || "") +
      " – " +
      esc(o.desc || "") +
      '</span><span class="omrp-mut">qtde OF ' +
      fmtNum(o.qtde) +
      " · fim " +
      fmtData(o.dt_fim) +
      "</span>" +
      (ehTopo ? ' <span class="omrp-badge omrp-b-top">topo</span>' : "") +
      (o.topo_inferido
        ? ' <span class="omrp-badge omrp-b-warn" title="Nenhuma demanda pai encontrada na mesma data de fim da OF (OF antiga, adiantada ou com data ajustada)">pai não identificado</span>'
        : "") +
      "</div>";
    if (filhos.length && !fechado) {
      var novos = new Set(Array.from(ancestrais));
      novos.add(chave);
      h +=
        "<ul>" +
        filhos
          .map(function (f) {
            return f.of ? arvoreHTML(f.of, novos, nivel + 1) : folhaDem(f, nivel + 1);
          })
          .join("") +
        "</ul>";
    }
    return h + "</li>";
  }
  // Rotulo da ordem assunto: OFP mostra a chave ("OFP.123"); OCP mostra "OCP <numero>"
  function rotuloOrdem(o) {
    return o.chave || "OCP " + o.ref;
  }
  function detalheMat(o) {
    var corpo;
    if (o.chave && o.origem !== "ESTOQUE") {
      // OFP: o assunto e' a propria ordem; os 1os niveis sao todos os seus pais (OFs e demandas na data de fim)
      var pais = (S.dados.ofs[o.chave] && S.dados.ofs[o.chave].pais) || [];
      corpo =
        '<ul class="omrp-tree">' +
        pais
          .map(function (p) {
            return p.of ? arvoreHTML(p.of, new Set([o.chave]), 1) : folhaDem(p, 1);
          })
          .join("") +
        "</ul>";
    } else if (o.origem === "OF") corpo = '<ul class="omrp-tree">' + arvoreHTML(o.gerador, new Set(), 1) + "</ul>";
    else if (o.dem)
      corpo =
        '<div class="omrp-no">' +
        badgeOrigem(o.origem) +
        ' <span class="grupo-codigo">' +
        esc(o.dem.tipo) +
        " " +
        esc(o.dem.ref || "") +
        '</span> <span class="omrp-mut">demanda direta de ' +
        fmtNum(o.dem.qtde) +
        " " +
        esc(o.um || "") +
        " – não há OF acima</span></div>";
    else corpo = '<div class="omrp-mut">' + R().semDem + "</div>";
    return (
      '<div class="omrp-minihead">' +
      esc(rotuloOrdem(o)) +
      " · " +
      fmtNum(o.qtde) +
      " " +
      esc(o.um || "") +
      " · " +
      R().ini.toLowerCase() +
      " " +
      fmtData(o.dt_inicio) +
      " · " +
      R().fim.toLowerCase() +
      " " +
      fmtData(o.dt_fim) +
      " · classe " +
      esc(o.classe || "—") +
      " · saldo projetado após " +
      R().apos +
      " " +
      fmtNum(o.estq_projetado) +
      (o.qtde_dem != null ? " · demanda que gerou " + R().gerou + ": " + fmtNum(o.qtde_dem) : "") +
      "</div>" +
      corpo
    );
  }
  function th(k, rot, cls) {
    var a = S.ordem.k === k ? (S.ordem.d > 0 ? "▲" : "▼") : "";
    return '<th class="' + (cls || "") + '" data-k="' + k + '">' + rot + ' <span class="omrp-seta">' + a + "</span></th>";
  }
  function renderMat() {
    var f = S.filtrados;
    if (!f.length) {
      vazio(R().vazio);
      $("omrp-pager").innerHTML = "";
      return;
    }
    var ini = S.pag * PAGINA;
    var fatia = f.slice(ini, ini + PAGINA);
    var h =
      '<table class="tabela-grupos"><thead><tr><th></th>' +
      th("cod_item", "Código") +
      th("descricao", R().item) +
      "<th>UM</th>" +
      th("qtde", "Qtde", "text-right") +
      th("dt_inicio", R().ini) +
      th("dt_fim", R().fim) +
      th("origem", "Origem") +
      th("gerador", "1º nível (OF que consome)") +
      "<th>Último nível (produto final)</th></tr></thead><tbody>";
    fatia.forEach(function (o) {
      var ab = S.abertos.has(o.id);
      h +=
        '<tr class="linha-grupo' +
        (ab ? " expandida" : "") +
        '" data-id="' +
        o.id +
        '"><td><i class="fa-solid fa-chevron-right grupo-toggle"></i></td><td class="grupo-codigo omrp-nw">' +
        esc(o.cod_item) +
        "</td><td>" +
        esc(o.descricao) +
        "</td><td>" +
        esc(o.um || "") +
        '</td><td class="text-right omrp-nw">' +
        fmtNum(o.qtde) +
        '</td><td class="omrp-nw">' +
        fmtData(o.dt_inicio) +
        '</td><td class="omrp-nw">' +
        fmtData(o.dt_fim) +
        "</td><td>" +
        badgeOrigem(o.origem) +
        "</td><td>" +
        celPrimeiroNivel(o) +
        "</td><td>" +
        celTopos(o) +
        "</td></tr>";
      if (ab) h += '<tr class="omrp-det"><td colspan="10">' + detalheMat(o) + "</td></tr>";
    });
    $("omrp-conteudo").innerHTML = h + "</tbody></table>";
    var tot = Math.ceil(f.length / PAGINA);
    $("omrp-pager").innerHTML =
      tot > 1
        ? "<span>" +
          (ini + 1) +
          "–" +
          Math.min(ini + PAGINA, f.length) +
          " de " +
          fmtNum(f.length) +
          '</span><button class="btn-secundario" id="omrp-pPrev" type="button"' +
          (S.pag === 0 ? " disabled" : "") +
          '><i class="fa-solid fa-chevron-left"></i> Anterior</button><button class="btn-secundario" id="omrp-pNext" type="button"' +
          (S.pag >= tot - 1 ? " disabled" : "") +
          '>Próxima <i class="fa-solid fa-chevron-right"></i></button>'
        : "";
  }

  /* agrupamento por produto final / demanda de topo */
  function agruparProdutos(lista) {
    var g = new Map();
    lista.forEach(function (o) {
      var tops = o.origem === "ESTOQUE" ? [{ key: "EST", grupo: R().estq, kind: "est", cod: "—", desc: R().estq, rotulo: "Reposição de estoque" }] : o.topos.map(itemTopo);
      var vistos = new Set();
      tops.forEach(function (t) {
        if (vistos.has(t.grupo)) return;
        vistos.add(t.grupo);
        if (!g.has(t.grupo)) g.set(t.grupo, { info: t, ofs: new Set(), mats: [] });
        var e = g.get(t.grupo);
        e.mats.push(o);
        if (t.kind === "of")
          o.topos.forEach(function (k) {
            if (itemTopo(k).grupo === t.grupo) e.ofs.add(k);
          });
      });
    });
    return Array.from(g.entries())
      .map(function (par) {
        return { grupo: par[0], info: par[1].info, ofs: par[1].ofs, mats: par[1].mats };
      })
      .sort(function (a, b) {
        return b.mats.length - a.mats.length || (a.info.cod < b.info.cod ? -1 : 1);
      });
  }
  function renderProd() {
    var grupos = agruparProdutos(S.filtrados);
    $("omrp-pager").innerHTML = "";
    if (!grupos.length) {
      vazio("Nada para agrupar com esses filtros.");
      return;
    }
    var h = '<table class="tabela-grupos"><thead><tr><th></th><th>Produto final / demanda de topo</th><th>OFs de topo</th><th class="text-right">' + R().prodCol + "</th></tr></thead><tbody>";
    grupos.forEach(function (g) {
      var ab = S.abertosProd.has(g.grupo);
      var i = g.info;
      var nome =
        i.kind === "of"
          ? '<span class="grupo-codigo">' + esc(i.cod) + "</span> – " + esc(i.desc)
          : i.kind === "est"
            ? '<span class="omrp-badge omrp-b-ESTOQUE">' + esc(R().estq) + "</span>"
            : '<span class="omrp-badge omrp-b-' + (i.cod.indexOf("Pedido") === 0 ? "PEDIDO" : "DEMANDA") + '">' + esc(i.cod) + "</span> " + esc(i.desc);
      var ofs = Array.from(g.ofs);
      h +=
        '<tr class="linha-grupo' +
        (ab ? " expandida" : "") +
        '" data-g="' +
        esc(g.grupo) +
        '"><td><i class="fa-solid fa-chevron-right grupo-toggle"></i></td><td>' +
        nome +
        "</td><td>" +
        (ofs.length ? ofs.slice(0, 4).map(esc).join(", ") + (ofs.length > 4 ? " +" + (ofs.length - 4) : "") : "—") +
        '</td><td class="text-right">' +
        fmtNum(g.mats.length) +
        "</td></tr>";
      if (ab) {
        h +=
          '<tr class="omrp-det"><td colspan="4"><table class="omrp-sub"><thead><tr><th>Código</th><th>' +
          R().item +
          '</th><th>UM</th><th class="text-right">' +
          R().subQtde +
          "</th><th>" +
          R().fim +
          "</th><th>1º nível (OF que consome)</th></tr></thead><tbody>" +
          g.mats
            .map(function (o) {
              return (
                '<tr><td class="grupo-codigo omrp-nw">' +
                esc(o.cod_item) +
                "</td><td>" +
                esc(o.descricao) +
                "</td><td>" +
                esc(o.um || "") +
                '</td><td class="text-right omrp-nw">' +
                fmtNum(o.qtde) +
                '</td><td class="omrp-nw">' +
                fmtData(o.dt_fim) +
                "</td><td>" +
                celPrimeiroNivel(o) +
                "</td></tr>"
              );
            })
            .join("") +
          "</tbody></table></td></tr>";
      }
    });
    $("omrp-conteudo").innerHTML = h + "</tbody></table>";
  }
  function render() {
    $("omrp-nota").textContent =
      S.aba === "prod"
        ? "Um mesmo OCP pode atender mais de um produto final (a OF é compartilhada); a quantidade não é rateada entre eles."
        : "Clique numa linha para ver a cadeia completa. O pai de cada OF é inferido por item + data de fim (a tabela não grava a ligação direta).";
    if (S.aba === "prod") renderProd();
    else renderMat();
  }

  /* ============ exportação para Excel ============ */
  // todas as subidas da OF geradora ate cada topo
  function caminhos(chave, max) {
    var out = [];
    (function dfs(k, trilha) {
      if (out.length >= max) return;
      var o = S.dados.ofs[k];
      var t = trilha.concat([{ of: k }]);
      var pais = ((o && o.pais) || []).filter(function (p) {
        return (
          !p.of ||
          (p.of !== k &&
            !trilha.some(function (x) {
              return x.of === p.of;
            }))
        );
      });
      if (!pais.length) {
        out.push(t);
        return;
      }
      pais.forEach(function (p) {
        if (p.of) dfs(p.of, t);
        else out.push(t.concat([{ dem: p.dem, ref: p.ref, qtde: p.qtde }]));
      });
    })(chave, []);
    return out;
  }
  function data(iso) {
    return iso ? { d: iso } : "";
  }
  function exportarExcel() {
    var f = S.filtrados;
    if (!f.length) return;
    var OFS = S.dados.ofs;
    var r = R();
    var ofp = S.tipo === "OFP";
    var abaMat = {
      nome: r.sheetMat,
      cab: [
        "Código",
        r.item,
        "UM",
        "Classe",
        "Qtde " + (ofp ? "OFP" : "OCP"),
        r.ini,
        r.fim,
        "Origem",
        ofp ? "OFP" : "OCP",
        "1º nível – OF",
        "1º nível – Item",
        "1º nível – Descrição",
        "Último nível – OF / demanda",
        "Último nível – Item",
        "Último nível – Descrição",
        "Observação",
      ],
      larg: [14, 44, 6, 13, 11, 11, 11, 14, 11, 16, 15, 32, 24, 18, 34, 46],
      linhas: [],
    };
    var abaCad = {
      nome: "Cadeia completa",
      cab: ["Código", r.item, ofp ? "OFP" : "OCP", "Qtde " + (ofp ? "OFP" : "OCP"), r.fim, "Caminho", "Nível", "OF / demanda", "Item", "Descrição", "Qtde OF", "Fim da OF", "Observação"],
      larg: [14, 40, 11, 11, 11, 9, 7, 16, 16, 38, 10, 11, 40],
      linhas: [],
    };
    f.forEach(function (o) {
      var obs = "";
      var p1 = ["", "", ""];
      var ult = ["", "", ""];
      if (o.origem === "OF") {
        var g = OFS[o.gerador] || {};
        p1 = [o.gerador, g.cod || "", g.desc || ""];
        var ts = o.topos.map(function (k) {
          if (k.indexOf(":") !== -1) {
            var i = itemTopo(k);
            return [i.rotulo, i.cod, i.desc];
          }
          var t = OFS[k] || {};
          return [k, t.cod || "", t.desc || ""];
        });
        ult = [
          ts
            .map(function (t) {
              return t[0];
            })
            .join("\n"),
          ts
            .map(function (t) {
              return t[1];
            })
            .join("\n"),
          ts
            .map(function (t) {
              return t[2];
            })
            .join("\n"),
        ];
        if (topoInferido(o)) obs = "Pai não identificado na mesma data de fim da OF – conferir no pegging.";
        else if (o.topos.length === 1 && o.topos[0] === o.gerador) obs = "OFM: 1º e último nível coincidem.";
      } else if (o.dem) {
        p1 = [(o.dem.tipo + " " + (o.dem.ref || "")).trim(), "", ""];
        ult = [p1[0], "", ""];
        obs = o.origem === "PEDIDO" ? "Demanda direta de pedido de venda." : "Demanda sem OF (DE/DP/DI).";
      } else {
        p1 = ["—", "—", "—"];
        ult = ["—", "—", "—"];
        obs = "Sem OF demandante: reposição de estoque (ponto de pedido / estoque de segurança).";
      }
      abaMat.linhas.push([o.cod_item, o.descricao, o.um || "", o.classe || "", o.qtde, data(o.dt_inicio), data(o.dt_fim), ROT_ORIGEM[o.origem] || o.origem, o.chave || o.ref].concat(p1, ult, [obs]));
      if (o.origem === "OF" || (ofp && o.chave && o.origem !== "ESTOQUE")) {
        caminhos(ofp ? o.chave : o.gerador, 200).forEach(function (cam, ci) {
          if (ofp) cam = cam.slice(1); // a raiz e' a propria OFP (assunto), nao um nivel acima
          cam.forEach(function (n, ni) {
            if (n.of) {
              var x = OFS[n.of] || {};
              abaCad.linhas.push([
                o.cod_item,
                o.descricao,
                o.chave || o.ref,
                o.qtde,
                data(o.dt_fim),
                ci + 1,
                ni + 1,
                n.of,
                x.cod || "",
                x.desc || "",
                x.qtde == null ? "" : x.qtde,
                data(x.dt_fim),
                ni === cam.length - 1 ? (x.topo_inferido ? "Topo – pai não identificado" : "Topo") : "",
              ]);
            } else {
              abaCad.linhas.push([
                o.cod_item,
                o.descricao,
                o.chave || o.ref,
                o.qtde,
                data(o.dt_fim),
                ci + 1,
                ni + 1,
                (n.dem + " " + (n.ref || "")).trim(),
                "",
                "",
                n.qtde == null ? "" : n.qtde,
                "",
                "Topo (demanda que não é OF)",
              ]);
            }
          });
        });
      }
    });
    var abaProd = {
      nome: "Por produto final",
      cab: ["Produto final / demanda de topo", "Código", "Descrição", "OFs de topo", "Qtde de " + r.prodCol, r.item + " – código", r.item + " – descrição", "UM", r.subQtde, r.fim, "1º nível – OF"],
      larg: [34, 16, 36, 26, 12, 14, 44, 6, 11, 11, 16],
      linhas: [],
    };
    agruparProdutos(f).forEach(function (g) {
      g.mats.forEach(function (o) {
        abaProd.linhas.push([
          g.info.rotulo,
          g.info.cod,
          g.info.desc,
          Array.from(g.ofs).join(", "),
          g.mats.length,
          o.cod_item,
          o.descricao,
          o.um || "",
          o.qtde,
          data(o.dt_fim),
          o.gerador || (o.dem ? (o.dem.tipo + " " + (o.dem.ref || "")).trim() : ""),
        ]);
      });
    });
    var blob = window.XlsxSimples.montar([abaMat, abaCad, abaProd]);
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "origem_demandas_" + S.tipo + "_MRP_plano" + S.dados.plano + "_" + new Date().toISOString().slice(0, 10) + ".xlsx";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () {
      URL.revokeObjectURL(a.href);
    }, 4000);
  }

  /* ============ abrir / voltar ============ */
  function limparFiltros() {
    $("omrp-busca").value = "";
    $("omrp-familia").value = "";
    $("omrp-origem").value = "";
    $("omrp-de").value = "";
    $("omrp-ate").value = "";
    aplicar();
  }
  function aplicarRotulos() {
    var r = R();
    $("omrp-abaMat").innerHTML = '<i class="fa-solid fa-boxes-stacked"></i> ' + r.abaMat;
    $("omrp-lblDe").textContent = r.fim + " de";
    $("omrp-busca").placeholder = S.tipo === "OFP" ? "Buscar código, item, OF ou produto final..." : "Buscar código, material, OF ou produto final...";
    Array.prototype.forEach.call($("omrp-tipos").querySelectorAll(".modal-tab"), function (b) {
      b.classList.toggle("ativo", b.getAttribute("data-tipo") === S.tipo);
    });
  }
  function trocarTipo(tipo) {
    if (!ROT[tipo] || tipo === S.tipo) return;
    S.tipo = tipo;
    gravarPref(CHAVE_TIPO, tipo);
    S.dados = null;
    S.ocps = [];
    S.filtrados = [];
    S.pag = 0;
    aplicarRotulos();
    carregar(!1);
  }
  function trocarAba(aba) {
    S.aba = aba;
    Array.prototype.forEach.call($("omrp-abas").querySelectorAll(".modal-tab"), function (b) {
      b.classList.toggle("ativo", b.getAttribute("data-aba") === aba);
    });
    render();
  }
  function montar() {
    M = window.Mazi;
    $("omrp-btnVoltar").addEventListener("click", voltar);
    $("omrp-btnAtualizar").addEventListener("click", function () {
      carregar(!0);
    });
    $("omrp-btnExcel").addEventListener("click", exportarExcel);
    $("omrp-btnLimpar").addEventListener("click", limparFiltros);
    $("omrp-plano").addEventListener("change", function () {
      carregar(!1);
    });
    $("omrp-busca").addEventListener("input", function () {
      clearTimeout(timerBusca);
      timerBusca = setTimeout(aplicar, 220);
    });
    ["omrp-familia", "omrp-origem", "omrp-de", "omrp-ate"].forEach(function (id) {
      $(id).addEventListener("change", aplicar);
    });
    $("omrp-tipos").addEventListener("click", function (ev) {
      var b = ev.target.closest(".modal-tab");
      if (b) trocarTipo(b.getAttribute("data-tipo"));
    });
    $("omrp-abas").addEventListener("click", function (ev) {
      var b = ev.target.closest(".modal-tab");
      if (b) trocarAba(b.getAttribute("data-aba"));
    });
    $("omrp-conteudo").addEventListener("click", function (ev) {
      var tgl = ev.target.closest(".omrp-tgl[data-n]");
      if (tgl) {
        var nid = tgl.getAttribute("data-n");
        if (S.colapsados.has(nid)) S.colapsados.delete(nid);
        else S.colapsados.add(nid);
        render();
        return;
      }
      var cab = ev.target.closest("th[data-k]");
      if (cab) {
        var k = cab.getAttribute("data-k");
        S.ordem = { k: k, d: S.ordem.k === k ? -S.ordem.d : 1 };
        aplicar();
        return;
      }
      var tr = ev.target.closest("tr.linha-grupo");
      if (!tr) return;
      if (tr.getAttribute("data-id")) {
        var id = Number(tr.getAttribute("data-id"));
        if (S.abertos.has(id)) S.abertos.delete(id);
        else S.abertos.add(id);
      } else {
        var g = tr.getAttribute("data-g");
        if (S.abertosProd.has(g)) S.abertosProd.delete(g);
        else S.abertosProd.add(g);
      }
      render();
    });
    $("omrp-pager").addEventListener("click", function (ev) {
      var btn = ev.target.closest("button");
      if (!btn || btn.disabled) return;
      if (btn.id === "omrp-pPrev") S.pag--;
      else if (btn.id === "omrp-pNext") S.pag++;
      else return;
      renderMat();
      $("omrp-conteudo").scrollIntoView();
    });
    montado = !0;
  }
  async function abrir() {
    if (!montado) {
      montar();
      var t = lerPref(CHAVE_TIPO);
      if (ROT[t]) S.tipo = t;
      aplicarRotulos();
    }
    $("relatorios-hub").style.display = "none";
    $("relatorios-origem-mrp").style.display = "block";
    feedback("");
    try {
      if (!planosOk) await carregarPlanos();
    } catch (e) {
      vazio("Sem dados.");
      feedback("Não consegui listar os planos: " + e.message, !0);
      return;
    }
    if (!S.dados) carregar(!1);
  }
  function voltar() {
    cargaToken++;
    feedback("");
    $("relatorios-origem-mrp").style.display = "none";
    $("relatorios-hub").style.display = "block";
  }
  return { abrir: abrir, voltar: voltar };
})();

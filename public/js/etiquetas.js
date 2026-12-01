// Página /etiquetas (aberta pela Análise de Ordens): imprime uma etiqueta por componente (demanda DD) da OF,
// com um QR assinado pelo servidor ("MZ1|E..|D..|O..|S..") que o APK de baixa lê. A quantidade impressa é só
// informativa (pode ser editada aqui); o APK sempre busca o pendente atual no servidor antes de consumir.
// Fonte: GET /api/etiquetas/ordem?num_ordem=&empresa_id=. Adaptado do antigo projeto Etiquetas/ (porta 1667).
(function () {
  "use strict";
  var $ = function (id) {
    return document.getElementById(id);
  };
  var dados = null; // {cabecalho, itens}

  function empresaId() {
    var q = new URLSearchParams(location.search).get("empresa_id");
    if (q && /^\d+$/.test(q)) return q;
    try {
      return localStorage.getItem("mazi_empresa_id") || "1";
    } catch (e) {
      return "1";
    }
  }

  /* ---- preferências ficam salvas neste navegador (mesma chave do antigo projeto Etiquetas) ---- */
  try {
    var p = JSON.parse(localStorage.getItem("etq_prefs") || "{}");
    if (p.larg) $("larg").value = p.larg;
    if (p.alt) $("alt").value = p.alt;
    if (p.rot) $("rot").value = p.rot;
    if (p.margem !== undefined && p.margem !== "") $("margem").value = p.margem;
    if (localStorage.getItem("etq_cfg_aberto") === "1") $("bloco-imp").open = true;
  } catch (e) {
    /* sem storage: segue com o padrão */
  }
  $("bloco-imp").addEventListener("toggle", function () {
    try {
      localStorage.setItem("etq_cfg_aberto", $("bloco-imp").open ? "1" : "0");
    } catch (e) {}
  });
  function salvarPrefs() {
    try {
      localStorage.setItem("etq_prefs", JSON.stringify({ larg: $("larg").value, alt: $("alt").value, rot: $("rot").value, margem: $("margem").value }));
    } catch (e) {}
  }

  function msg(texto, erro) {
    var el = $("msg");
    el.textContent = texto || "";
    el.className = "msg" + (erro ? " erro" : "");
  }
  function fmt(n) {
    return Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 3 });
  }

  /* ---- busca ---- */
  async function buscar(num) {
    msg("Buscando…");
    $("btn-buscar").disabled = true;
    try {
      var r = await fetch("/api/etiquetas/ordem?num_ordem=" + encodeURIComponent(num) + "&empresa_id=" + encodeURIComponent(empresaId()));
      var j = await r.json().catch(function () {
        return {};
      });
      if (!r.ok) throw new Error(j.detail || "Erro " + r.status);
      dados = j;
      msg("");
      document.title = "Etiquetas OF " + j.cabecalho.numOrdem;
      mostrarOrdem();
    } catch (e) {
      dados = null;
      limparTudo();
      msg(e.message, true);
    } finally {
      $("btn-buscar").disabled = false;
    }
  }

  function limparTudo() {
    $("folha").innerHTML = "";
    atualizarBotoes();
    $("bloco-ordem").hidden = $("bloco-comp").hidden = $("bloco-imp").hidden = true;
    $("vazio").hidden = false;
  }

  function linhaResumo(dl, rotulo, valor) {
    var dt = document.createElement("dt");
    dt.textContent = rotulo;
    var dd = document.createElement("dd");
    dd.textContent = valor;
    dl.append(dt, dd);
  }

  function mostrarOrdem() {
    var c = dados.cabecalho;
    $("folha").innerHTML = ""; // ordem nova: seleção anterior não vale mais
    var dl = $("resumo");
    dl.innerHTML = "";
    linhaResumo(dl, "OF", c.numOrdem + " (" + (c.tipoOrdem || "-") + ")");
    linhaResumo(dl, "Produto", c.codItem);
    linhaResumo(dl, "Descrição", c.descricao || "-");
    if (c.mascara) linhaResumo(dl, "Máscara", c.mascara);
    linhaResumo(dl, "Situação", c.final ? "encerrada" : "aberta");
    linhaResumo(dl, "Quantidade", fmt(c.qtde) + " (pendente " + fmt(c.qtdePendente) + ")");
    $("bloco-ordem").hidden = false;

    var lista = $("lista-comp");
    lista.innerHTML = "";
    $("bloco-comp").hidden = false;
    if (!dados.itens.length) {
      lista.textContent = "Esta ordem não tem componentes (demandas) no ERP.";
      $("bloco-imp").hidden = true;
      atualizarBotoes();
      $("vazio").hidden = false;
      return;
    }

    dados.itens.forEach(function (it) {
      // quantidade que vai na etiqueta: o que ainda falta consumir; se já foi tudo, o total da demanda
      it.qtdEtq = Number((it.qtdePendente > 0 ? it.qtdePendente : it.qtde).toFixed(3));
      var box = document.createElement("div");
      box.className = "comp" + (it.qtdePendente > 0 ? "" : " consumido");
      var cod = document.createElement("span");
      cod.className = "cod";
      cod.textContent = it.codItem;
      if (!(it.qtdePendente > 0)) {
        var tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = "consumido";
        cod.append(tag);
      }
      var desc = document.createElement("span");
      desc.className = "desc";
      desc.textContent = it.descricao + (it.mascara ? " — " + it.mascara : "");
      var lin = document.createElement("div");
      lin.className = "qtd-linha";
      var txt = document.createElement("span");
      txt.textContent = "Total " + fmt(it.qtde) + " " + it.um + ", pendente " + fmt(it.qtdePendente);
      var campo = document.createElement("input");
      campo.type = "number";
      campo.min = "0";
      campo.step = "any";
      campo.value = it.qtdEtq;
      campo.setAttribute("aria-label", "Quantidade na etiqueta de " + it.codItem);
      campo.addEventListener("input", function () {
        var v = parseFloat(campo.value);
        it.qtdEtq = isNaN(v) ? null : v;
        desenhar();
      });
      lin.append(txt, campo);
      box.append(cod, desc, lin);
      lista.append(box);
    });
    $("bloco-imp").hidden = false;
    desenhar();
  }

  /* ---- desenho das etiquetas ---- */
  function limitar(el, min, max) {
    var v = parseInt(el.value, 10);
    if (isNaN(v)) v = min;
    return Math.max(min, Math.min(max, v));
  }

  function desenhar() {
    if (!dados || !dados.itens.length) return;
    var larg = limitar($("larg"), 30, 300);
    var alt = limitar($("alt"), 20, 300);
    var copias = limitar($("copias"), 1, 50);
    var rot = $("rot").value; // "cw", "ccw" ou "0"
    var girar = rot !== "0";
    var pw = girar ? alt : larg; // papel que a impressora enxerga
    var ph = girar ? larg : alt;

    var raiz = document.documentElement.style;
    raiz.setProperty("--w", larg + "mm");
    raiz.setProperty("--h", alt + "mm");
    raiz.setProperty("--k", Math.min(larg / 100, alt / 50).toFixed(3));
    var m = parseFloat($("margem").value);
    if (isNaN(m) || m < 0) m = 0;
    m = Math.min(m, Math.min(larg, alt) / 2 - 5);
    var esc = Math.min((larg - 2 * m) / larg, (alt - 2 * m) / alt);
    raiz.setProperty("--s", esc.toFixed(4));
    raiz.setProperty("--ox", ((larg - larg * esc) / 2).toFixed(2) + "mm");
    raiz.setProperty("--oy", ((alt - alt * esc) / 2).toFixed(2) + "mm");
    raiz.setProperty("--pw", pw + "mm");
    raiz.setProperty("--ph", ph + "mm");
    $("estilo-pagina").textContent = "@page { size: " + pw + "mm " + ph + "mm; margin: 0; }";
    $("info-papel").textContent = "Papel enviado à impressora: " + pw + " × " + ph + " mm.";

    var folha = $("folha");
    var antes = Array.prototype.map.call(folha.querySelectorAll(".pg"), function (e) {
      return e.classList.contains("sel");
    });
    folha.innerHTML = "";
    var frag = document.createDocumentFragment();
    dados.itens.forEach(function (it) {
      var qtdTxt = it.qtdEtq === null || isNaN(it.qtdEtq) ? "" : fmt(it.qtdEtq);
      var qr = criarQr(it.qr);
      for (var i = 0; i < copias; i++) {
        var pg = document.createElement("div");
        pg.className = "pg" + (girar ? " " + rot : "");
        pg.tabIndex = 0;
        pg.setAttribute("role", "button");
        pg.setAttribute("aria-pressed", "false");
        pg.append(criarEtiqueta(it, qtdTxt, qr));
        frag.append(pg);
      }
    });
    folha.append(frag);
    $("vazio").hidden = true;

    var paginas = folha.querySelectorAll(".pg");
    if (antes.length === paginas.length) {
      paginas.forEach(function (pg, i) {
        if (antes[i]) alternar(pg, true);
      });
    } else if (paginas.length === 1) {
      alternar(paginas[0], true);
    }
    atualizarBotoes();
  }

  // SVG do QR (texto já assinado pelo servidor). Correção "M": aguenta etiqueta um pouco riscada/amassada.
  function criarQr(texto) {
    if (!window.qrcode) return "";
    try {
      var q = window.qrcode(0, "M");
      q.addData(texto);
      q.make();
      return q.createSvgTag({ cellSize: 2, margin: 0, scalable: true });
    } catch (e) {
      return "";
    }
  }

  function criarEtiqueta(it, qtdTxt, qrSvg) {
    var c = dados.cabecalho;
    var el = document.createElement("div");
    el.className = "et";

    var topo = document.createElement("div");
    topo.className = "et-topo";
    var esq = document.createElement("div");
    esq.className = "et-esq";
    var of = document.createElement("span");
    of.textContent = "OF " + c.numOrdem;
    var pe = document.createElement("span");
    pe.className = "et-pe";
    pe.textContent = "Para o produto " + c.codItem;
    esq.append(of, pe);
    var qtd = document.createElement("div");
    qtd.className = "et-qtd";
    var rot = document.createElement("small");
    rot.textContent = "Qtde" + (it.um ? " " + it.um : "");
    qtd.append(rot, document.createTextNode(qtdTxt));
    topo.append(esq, qtd);

    var corpo = document.createElement("div");
    corpo.className = "et-corpo";
    var texto = document.createElement("div");
    texto.className = "et-texto";
    var cod = document.createElement("div");
    cod.className = "et-cod";
    cod.textContent = it.codItem;
    var desc = document.createElement("div");
    desc.className = "et-desc";
    desc.textContent = it.descricao;
    var bloco = document.createElement("div");
    bloco.append(cod, desc);
    if (it.mascara) {
      var masc = document.createElement("div");
      masc.className = "et-masc";
      masc.textContent = it.mascara;
      bloco.append(masc);
    }
    var falta = document.createElement("div");
    falta.className = "et-falta";
    var ft = document.createElement("span");
    ft.textContent = "Falta:";
    falta.append(ft, document.createElement("i"));
    texto.append(bloco, falta);
    corpo.append(texto);

    if (qrSvg) {
      var qr = document.createElement("div");
      qr.className = "et-qr";
      qr.innerHTML = qrSvg; // SVG gerado localmente pela biblioteca, sem dado de usuário fora do path
      var id = document.createElement("span");
      id.textContent = "D" + it.demandaId;
      qr.append(id);
      corpo.append(qr);
    }
    el.append(topo, corpo);
    return el;
  }

  /* ---- seleção na prévia ---- */
  function alternar(pg, ligar) {
    var novo = ligar === undefined ? !pg.classList.contains("sel") : ligar;
    pg.classList.toggle("sel", novo);
    pg.setAttribute("aria-pressed", novo ? "true" : "false");
  }
  function atualizarBotoes() {
    var total = $("folha").querySelectorAll(".pg").length;
    var sel = $("folha").querySelectorAll(".pg.sel").length;
    $("btn-imprimir").disabled = total < 1;
    $("btn-imprimir").textContent = total < 1 ? "Imprimir todas" : "Imprimir todas (" + total + ")";
    $("btn-imprimir-sel").disabled = sel < 1;
    $("btn-imprimir-sel").textContent = sel > 1 ? "Imprimir " + sel + " selecionadas" : "Imprimir selecionada";
    $("dica-sel").hidden = total < 2;
  }
  $("folha").addEventListener("click", function (ev) {
    var pg = ev.target.closest(".pg");
    if (!pg) return;
    alternar(pg);
    atualizarBotoes();
  });
  $("folha").addEventListener("keydown", function (ev) {
    if (ev.key !== " " && ev.key !== "Enter") return;
    var pg = ev.target.closest(".pg");
    if (!pg) return;
    ev.preventDefault();
    alternar(pg);
    atualizarBotoes();
  });

  /* ---- impressão: todas ou só as selecionadas ---- */
  function limparMarcas() {
    $("folha").classList.remove("so-sel");
    $("folha")
      .querySelectorAll(".pg.ultimo")
      .forEach(function (e) {
        e.classList.remove("ultimo");
      });
  }
  function imprimir(soSelecionadas) {
    var folha = $("folha");
    limparMarcas();
    if (soSelecionadas) {
      var marcadas = folha.querySelectorAll(".pg.sel");
      if (!marcadas.length) return;
      folha.classList.add("so-sel");
      marcadas[marcadas.length - 1].classList.add("ultimo"); // sem página em branco no fim
    }
    window.addEventListener("afterprint", limparMarcas, { once: true });
    window.print();
    limparMarcas();
  }

  /* ---- eventos ---- */
  $("form-busca").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var num = $("ordem").value.replace(/\D/g, "");
    if (!num) {
      msg("Digite o número da OF.", true);
      return;
    }
    var u = new URLSearchParams(location.search);
    u.set("ordem", num);
    u.set("empresa_id", empresaId());
    history.replaceState(null, "", "?" + u.toString());
    buscar(num);
  });
  ["larg", "alt", "margem", "rot", "copias"].forEach(function (id) {
    $(id).addEventListener("input", function () {
      salvarPrefs();
      desenhar();
    });
  });
  $("btn-imprimir").addEventListener("click", function () {
    imprimir(false);
  });
  $("btn-imprimir-sel").addEventListener("click", function () {
    imprimir(true);
  });

  /* abre direto com ?ordem=22370043&empresa_id=1 */
  var q = new URLSearchParams(location.search).get("ordem");
  if (q && /^\d+$/.test(q)) {
    $("ordem").value = q;
    buscar(q);
  } else {
    $("ordem").focus();
  }
})();

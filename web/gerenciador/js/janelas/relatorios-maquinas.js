window.RelatorioMaquinas = (function () {
  "use strict";
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var COLUNAS = [
    { k: "numOrdem", nome: "Ordem", num: true },
    { k: "codItem", nome: "Código" },
    { k: "descricao", nome: "Descrição" },
    { k: "qtdePendenteGravacao", nome: "Qtd pendente", num: true },
    { k: "fabricado", nome: "Fabricado", num: true },
    { k: "planoDia", nome: "Plano (dia)" },
    { k: "valorPlan", nome: "Valor planejado", num: true },
    { k: "status", nome: "Status" },
  ];
  var COLUNAS_PRECO = [
    { k: "avista", nome: "À vista" },
    { k: "p3", nome: "1+3" },
    { k: "p6", nome: "1+6" },
    { k: "p9", nome: "1+9" },
    { k: "p12", nome: "1+12" },
  ];
  var JANELA_RITMO = 20; // dias úteis usados no ritmo de produção
  var M = null;
  var montado = false;
  var ano = 0;
  var mes = 0; // 0-11
  var dados = null; // resposta de /dados
  var snaps = []; // metadados dos snaps (mais recente primeiro)
  var snapId = null; // snap exibido
  var modo = "comparar"; // planejado | realizado | comparar
  var unidade = "un"; // un | brl (só gráficos)
  var ordemPorId = {};
  var porDia = {}; // "YYYY-MM-DD" -> [{ordem, qtde, antes, rel}]  (apontamento de ordem do snap)
  var porDiaFora = {}; // "YYYY-MM-DD" -> [apontamento fora do snap]
  var planoPorDia = {}; // "YYYY-MM-DD" -> [{ordem, qtde}]  (plano = prazo do ERP gravado no snap)
  var semPrazo = []; // ordens do snap sem prazo (não entram no calendário planejado)
  var fora = []; // apontamentos fora do plano
  var feriados = {}; // "YYYY-MM-DD" -> nome (config compartilhada da Carga Máquina)
  var precos = { coluna: "avista", vigencia: null, porCod: {} }; // preço unitário por código do ERP
  var ordenacao = { k: "codItem", asc: true };
  var cargaToken = 0;
  var graficos = {};
  var cfg = { salvos: [], itens: [], token: 0, timerSug: null, montado: false };
  var prc = { salvo: "", coluna: "avista", vigencia: "", itens: [], token: 0 };
  function $(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    return window.Mazi.esc(s === null || s === undefined ? "" : s);
  }
  function css(nome) {
    return getComputedStyle(document.documentElement).getPropertyValue(nome).trim();
  }
  function fmt(v) {
    return v == null ? "" : Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
  }
  function moeda(v) {
    return Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
  }
  function moedaK(v) {
    v = Number(v || 0);
    if (Math.abs(v) >= 1e6) return "R$ " + (v / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + " mi";
    if (Math.abs(v) >= 1e3) return "R$ " + Math.round(v / 1e3).toLocaleString("pt-BR") + " mil";
    return "R$ " + Math.round(v).toLocaleString("pt-BR");
  }
  function lerLS(chave, padrao) {
    try {
      return window.localStorage.getItem(chave) || padrao;
    } catch (e) {
      return padrao;
    }
  }
  function gravarLS(chave, valor) {
    try {
      window.localStorage.setItem(chave, valor);
    } catch (e) {
      /* sem storage: só não lembra a escolha */
    }
  }
  function dataBR(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || "");
    return m ? m[3] + "/" + m[2] + "/" + m[1] : s || "";
  }
  function dataHoraBR(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2})/.exec(s || "");
    return m ? m[3] + "/" + m[2] + "/" + m[1] + " " + m[4] : dataBR(s);
  }
  function feedback(t, erro) {
    var el = $("maq-feedback");
    el.textContent = t || "";
    el.style.color = erro ? "var(--red)" : "";
  }
  function iso(d) {
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function hojeISO() {
    return iso(new Date());
  }
  function ehDiaUtil(d) {
    var dow = d.getDay();
    return dow !== 0 && dow !== 6 && !feriados[iso(d)];
  }
  function proximoDiaUtil(s) {
    // "YYYY-MM-DD" -> o próprio dia se útil, senão o próximo dia útil (calendário só mostra seg-sex).
    var d = new Date(s + "T00:00:00");
    for (var i = 0; i < 15 && !ehDiaUtil(d); i++) d.setDate(d.getDate() + 1);
    return iso(d);
  }
  function diasEntre(a, b) {
    return Math.round((new Date(b + "T00:00:00").getTime() - new Date(a + "T00:00:00").getTime()) / 86400000);
  }
  function comSenha(titulo, texto, acao) {
    return window.Mazi.comSenha(titulo, texto, acao);
  }
  async function chamarApi(metodo, caminho, senha, corpo) {
    var opcoes = { method: metodo, headers: { "X-Senha-Faturamento": senha || "" } };
    if (corpo !== undefined) {
      opcoes.headers["Content-Type"] = "application/json";
      opcoes.body = JSON.stringify(corpo);
    }
    var res = await window.Mazi.fetchComTimeout(API_BASE + caminho, opcoes);
    var j = await res.json();
    if (res.status === 401) {
      var e401 = new Error("Senha incorreta.");
      e401.senhaInvalida = true;
      throw e401;
    }
    if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
    return j;
  }

  // ---- Preços (estimativa de faturamento) -------------------------------------------------------
  function montarPrecos(j) {
    // Um preço por código do ERP: entre variantes (DEHM32T 400/500/600) vale a marcada como padrão.
    var coluna = (j && j.colunaReferencia) || "avista";
    var porErp = {};
    ((j && j.itens) || []).forEach(function (it) {
      var cod = it.codErp || it.cod;
      var p = it.precos && it.precos[coluna];
      if (!cod || p == null) return;
      if (!porErp[cod] || (it.padrao && !porErp[cod].padrao)) porErp[cod] = { preco: p, padrao: !!it.padrao };
    });
    precos = { coluna: coluna, vigencia: (j && j.vigencia) || null, porCod: {} };
    Object.keys(porErp).forEach(function (c) {
      precos.porCod[c] = porErp[c].preco;
    });
  }
  function preco(cod) {
    var p = precos.porCod[cod];
    return p == null ? null : p;
  }
  function valor(cod, qtde) {
    var p = preco(cod);
    return p == null ? 0 : p * (qtde || 0);
  }
  function nomeColunaPreco() {
    var c = COLUNAS_PRECO.filter(function (x) {
      return x.k === precos.coluna;
    })[0];
    return c ? c.nome : precos.coluna;
  }
  function notaPreco() {
    return "tabela" + (precos.vigencia ? " de " + dataBR(precos.vigencia) : "") + " · " + nomeColunaPreco() + " · sem frete e sem IPI";
  }
  function codigosSemPreco() {
    var vistos = {};
    var lista = [];
    ((dados && dados.ordens) || []).forEach(function (o) {
      if (preco(o.codItem) == null && !vistos[o.codItem]) {
        vistos[o.codItem] = true;
        lista.push(o.codItem);
      }
    });
    fora.forEach(function (f) {
      if (preco(f.codItem) == null && !vistos[f.codItem]) {
        vistos[f.codItem] = true;
        lista.push(f.codItem);
      }
    });
    return lista.sort();
  }

  // ---- Indexação ---------------------------------------------------------------------------------
  function planoDia(o) {
    // O plano de uma ordem é o prazo do ERP (dtFinal) gravado no snap. Prazo já vencido na gravação
    // vira "dia da gravação" (marcado); fim de semana/feriado vai para o próximo dia útil.
    if (!o.dtFinal) return null;
    var g = String(o.gravadoEm || "").slice(0, 10);
    var d = o.dtFinal;
    var venc = false;
    if (g && d < g) {
      d = g;
      venc = true;
    }
    return { dia: proximoDiaUtil(d), venc: venc };
  }
  function indexar() {
    ordemPorId = {};
    porDia = {};
    porDiaFora = {};
    planoPorDia = {};
    semPrazo = [];
    var ordens = (dados && dados.ordens) || [];
    ordens.forEach(function (o) {
      o.fabricado = 0;
      o.status = o.final === 1 ? "Concluída" : o.final === 0 ? "Em aberto" : "Não encontrada";
      o.tipoAtual = o.tipoOrdemAtual || o.tipoOrdem;
      o.valorPlan = valor(o.codItem, o.qtdePendenteGravacao);
      var p = planoDia(o);
      o.planoDia = p ? p.dia : null;
      o.planoVenc = p ? p.venc : false;
      ordemPorId[o.id] = o;
      if (p) (planoPorDia[p.dia] = planoPorDia[p.dia] || []).push({ ordem: o, qtde: o.qtdePendenteGravacao || 0 });
      else semPrazo.push(o);
    });
    ((dados && dados.producao) || []).forEach(function (p) {
      var o = ordemPorId[p.ordemId];
      if (!o || !p.data) return;
      var antes = p.data < String(o.gravadoEm || "").slice(0, 10);
      if (!antes) o.fabricado += p.qtde || 0;
      var rel = !o.planoDia || p.data === o.planoDia ? "ok" : p.data < o.planoDia ? "adi" : "atr";
      (porDia[p.data] = porDia[p.data] || []).push({ ordem: o, qtde: p.qtde || 0, antes: antes, rel: rel });
    });
    fora = (dados && dados.foraDoPlano) || [];
    fora.forEach(function (f) {
      if (f.data) (porDiaFora[f.data] = porDiaFora[f.data] || []).push(f);
    });
    var info = "Nenhum snap ainda. Dê um nome e clique em Novo snap.";
    if (dados && dados.snap) {
      info = ordens.length + " ordens · criado " + dataHoraBR(dados.snap.criadoEm) + " · atualizado " + dataHoraBR(dados.snap.atualizadoEm);
    }
    $("maq-info").textContent = info;
  }
  function fabricadoNoDia(k) {
    return (porDia[k] || []).reduce(function (s, p) {
      return s + (p.antes ? 0 : p.qtde);
    }, 0);
  }
  function foraNoDia(k) {
    return (porDiaFora[k] || []).reduce(function (s, f) {
      return s + f.qtde;
    }, 0);
  }
  function planejadoNoDia(k) {
    return (planoPorDia[k] || []).reduce(function (s, p) {
      return s + p.qtde;
    }, 0);
  }
  function valorFabricadoNoDia(k) {
    return (porDia[k] || []).reduce(function (s, p) {
      return s + (p.antes ? 0 : valor(p.ordem.codItem, p.qtde));
    }, 0);
  }
  function valorForaNoDia(k) {
    return (porDiaFora[k] || []).reduce(function (s, f) {
      return s + valor(f.codItem, f.qtde);
    }, 0);
  }
  function valorPlanejadoNoDia(k) {
    return (planoPorDia[k] || []).reduce(function (s, p) {
      return s + valor(p.ordem.codItem, p.qtde);
    }, 0);
  }

  // ---- Aderência plano x realizado por máquina ---------------------------------------------------
  function aderencia() {
    var m = {};
    function linha(cod) {
      return (m[cod] = m[cod] || { cod: cod, plan: 0, noPlano: 0, acima: 0, fora: 0, falta: 0 });
    }
    ((dados && dados.ordens) || []).forEach(function (o) {
      var c = linha(o.codItem);
      var pend = o.qtdePendenteGravacao || 0;
      c.plan += pend;
      c.noPlano += Math.min(o.fabricado, pend);
      c.acima += Math.max(0, o.fabricado - pend);
      c.falta += Math.max(0, pend - o.fabricado);
    });
    fora.forEach(function (f) {
      linha(f.codItem).fora += f.qtde;
    });
    return Object.keys(m)
      .map(function (c) {
        return m[c];
      })
      .sort(function (a, b) {
        return valor(b.cod, b.plan + b.fora) - valor(a.cod, a.plan + a.fora) || b.plan + b.fora - (a.plan + a.fora);
      });
  }

  // ---- Desenho ------------------------------------------------------------------------------------
  function desenharResumo() {
    var ag = aderencia();
    var plan = 0;
    var noPlano = 0;
    var acima = 0;
    var vPlan = 0;
    var vReal = 0;
    ag.forEach(function (c) {
      plan += c.plan;
      noPlano += c.noPlano;
      acima += c.acima;
      vPlan += valor(c.cod, c.plan);
      vReal += valor(c.cod, c.noPlano + c.acima);
    });
    var totFora = fora.reduce(function (s, f) {
      return s + f.qtde;
    }, 0);
    var vFora = fora.reduce(function (s, f) {
      return s + valor(f.codItem, f.qtde);
    }, 0);
    var nOrdens = ((dados && dados.ordens) || []).length;
    var cards = [
      { nome: "Ordens no snap", valor: nOrdens, sub: dados && dados.snap ? esc(dados.snap.nome || "") : "" },
      { nome: "Planejado", valor: fmt(plan) + " un", sub: moeda(vPlan) },
      { nome: "Fabricado no plano", valor: fmt(noPlano + acima) + " un", sub: moeda(vReal), cls: "ok" },
      { nome: "Atendimento", valor: plan > 0 ? Math.round((100 * noPlano) / plan) + "%" : "–", sub: acima > 0 ? fmt(acima) + " un acima da qtd da ordem" : "" },
      { nome: "Fora do plano", valor: fmt(totFora) + " un", sub: moeda(vFora), cls: totFora > 0 ? "alerta" : "" },
    ];
    $("maq-resumo").innerHTML = cards
      .map(function (c) {
        return (
          '<div class="maq-stat"><div class="maq-stat-nome">' +
          c.nome +
          '</div><div class="maq-stat-valor' +
          (c.cls ? " " + c.cls : "") +
          '">' +
          c.valor +
          "</div>" +
          (c.sub ? '<div class="maq-stat-sub">' + c.sub + "</div>" : "") +
          "</div>"
        );
      })
      .join("");
  }
  function desenharLegenda() {
    function item(cls, texto) {
      return '<span><span class="maq-chip-amostra ' + cls + '"></span>' + texto + "</span>";
    }
    var h = "";
    if (modo !== "realizado") h += item("plano", "Planejado: prazo do ERP gravado no snap × qtd pendente");
    if (modo !== "planejado") {
      h += item("ok", "Fabricado no dia planejado");
      if (modo === "comparar") h += item("adi", "Fabricado antes do dia planejado") + item("atr", "Fabricado depois do dia planejado");
      h += item("fora", "Fora do plano (ordem que não está no snap)");
      h += item("antes", "Antes da gravação (não conta)");
    }
    $("maq-legenda").innerHTML = h;
    Array.prototype.forEach.call(document.querySelectorAll("#maq-modo button"), function (b) {
      b.classList.toggle("ativo", b.getAttribute("data-modo") === modo);
    });
  }
  function semanasDoMes() {
    var semanas = [];
    var atual = null;
    var dias = new Date(ano, mes + 1, 0).getDate();
    for (var d = 1; d <= dias; d++) {
      var dt = new Date(ano, mes, d);
      var dow = dt.getDay();
      if (dow === 0 || dow === 6) continue;
      if (!atual || dow === 1) {
        atual = [null, null, null, null, null];
        semanas.push(atual);
      }
      atual[dow - 1] = iso(dt);
    }
    return semanas;
  }
  function chip(cls, cod, qtde, titulo) {
    return '<div class="maq-chip ' + cls + '" title="' + esc(titulo) + '"><span class="maq-chip-cod">' + esc(cod) + '</span><span class="maq-chip-qtd">' + fmt(qtde) + "</span></div>";
  }
  function chipsPlano(k) {
    var grupos = {};
    var ordemChaves = [];
    (planoPorDia[k] || []).forEach(function (p) {
      var g = grupos[p.ordem.codItem];
      if (!g) {
        g = grupos[p.ordem.codItem] = { qtde: 0, ordens: [], venc: false };
        ordemChaves.push(p.ordem.codItem);
      }
      g.qtde += p.qtde;
      g.ordens.push(p.ordem.numOrdem);
      if (p.ordem.planoVenc) g.venc = true;
    });
    return ordemChaves
      .map(function (cod) {
        var g = grupos[cod];
        var v = valor(cod, g.qtde);
        var t = cod + " · planejado " + fmt(g.qtde) + " un" + (v ? " · " + moeda(v) : "") + " · ordem " + g.ordens.join(", ") + (g.venc ? " · prazo já vencido na gravação do snap" : "");
        return chip("plano", cod, g.qtde, t);
      })
      .join("");
  }
  function chipsReal(k) {
    var rotulo = { ok: "no dia planejado", adi: "antes do dia planejado", atr: "depois do dia planejado", antes: "antes da gravação (não conta)" };
    var grupos = {};
    var chaves = [];
    (porDia[k] || []).forEach(function (p) {
      var cls = p.antes ? "antes" : p.rel;
      var chave = p.ordem.codItem + "|" + cls;
      if (!grupos[chave]) {
        grupos[chave] = { cod: p.ordem.codItem, cls: cls, qtde: 0, ordens: [] };
        chaves.push(chave);
      }
      grupos[chave].qtde += p.qtde;
      grupos[chave].ordens.push(p.ordem.numOrdem);
    });
    var h = chaves
      .map(function (chave) {
        var g = grupos[chave];
        var v = g.cls === "antes" ? 0 : valor(g.cod, g.qtde);
        var t = g.cod + " · fabricado " + fmt(g.qtde) + " un" + (v ? " · " + moeda(v) : "") + " · ordem " + g.ordens.join(", ") + " · " + rotulo[g.cls];
        return chip(g.cls, g.cod, g.qtde, t);
      })
      .join("");
    var gf = {};
    var cf = [];
    (porDiaFora[k] || []).forEach(function (f) {
      if (!gf[f.codItem]) {
        gf[f.codItem] = { qtde: 0, ordens: [] };
        cf.push(f.codItem);
      }
      gf[f.codItem].qtde += f.qtde;
      gf[f.codItem].ordens.push(f.numOrdem + (f.tipoOrdem ? " " + f.tipoOrdem : ""));
    });
    return (
      h +
      cf
        .map(function (cod) {
          var v = valor(cod, gf[cod].qtde);
          return chip("fora", cod, gf[cod].qtde, cod + " · FORA DO PLANO " + fmt(gf[cod].qtde) + " un" + (v ? " · " + moeda(v) : "") + " · ordem " + gf[cod].ordens.join(", "));
        })
        .join("")
    );
  }
  function desenharCalendario() {
    $("maq-mes").value = ano + "-" + String(mes + 1).padStart(2, "0");
    var hoje = hojeISO();
    var h = "";
    semanasDoMes().forEach(function (semana) {
      h += '<div class="maq-semana">';
      semana.forEach(function (k) {
        if (!k) {
          h += '<div class="maq-dia fora"></div>';
          return;
        }
        var chips = (modo !== "realizado" ? chipsPlano(k) : "") + (modo !== "planejado" ? chipsReal(k) : "");
        var pl = planejadoNoDia(k);
        var re = fabricadoNoDia(k) + foraNoDia(k);
        var totais = "";
        if (modo !== "realizado" && pl) totais += '<div class="maq-dia-total">plano ' + fmt(pl) + " un · " + moedaK(valorPlanejadoNoDia(k)) + "</div>";
        if (modo !== "planejado" && re) totais += '<div class="maq-dia-total">real ' + fmt(re) + " un · " + moedaK(valorFabricadoNoDia(k) + valorForaNoDia(k)) + "</div>";
        var feriado = feriados[k];
        h +=
          '<div class="maq-dia' +
          (chips ? "" : " vazio") +
          (k === hoje ? " hoje" : "") +
          (feriado ? " feriado" : "") +
          '">' +
          '<div class="maq-dia-topo"><span class="maq-dia-num">' +
          Number(k.slice(8, 10)) +
          "</span>" +
          (feriado ? '<span class="maq-feriado" title="' + esc(feriado) + '">feriado</span>' : "") +
          "</div>" +
          (chips ? '<div class="maq-chips">' + chips + "</div>" : "") +
          totais +
          "</div>";
      });
      h += "</div>";
    });
    $("maq-calendario").innerHTML = h;
    var avisoSem = semPrazo.length ? semPrazo.length + " ordem(ns) do snap sem prazo no ERP não aparecem no calendário planejado (veja a tabela)." : "";
    $("maq-semPrazo").textContent = avisoSem;
  }
  function desenharTabela() {
    var ordens = ((dados && dados.ordens) || []).slice();
    var k = ordenacao.k;
    var dir = ordenacao.asc ? 1 : -1;
    ordens.sort(function (a, b) {
      var va = a[k] == null ? "" : a[k];
      var vb = b[k] == null ? "" : b[k];
      return va < vb ? -dir : va > vb ? dir : 0;
    });
    $("maq-thead").innerHTML =
      "<tr>" +
      COLUNAS.map(function (c) {
        var seta = c.k === k ? (ordenacao.asc ? " ▲" : " ▼") : "";
        return '<th data-k="' + c.k + '"' + (c.num ? ' class="num"' : "") + ">" + c.nome + seta + "</th>";
      }).join("") +
      "</tr>";
    $("maq-tbody").innerHTML = ordens.length
      ? ordens
          .map(function (o) {
            var badge = o.final === 1 ? "ok" : o.final === 0 ? "aberta" : "erro";
            var plano = o.planoDia ? dataBR(o.planoDia) + (o.planoVenc ? " · vencida na gravação" : "") : "sem prazo";
            return (
              "<tr>" +
              '<td class="num">' +
              esc(o.numOrdem) +
              ' <span class="maq-tipo">' +
              esc(o.tipoAtual) +
              "</span></td>" +
              '<td class="maq-mono">' +
              esc(o.codItem) +
              "</td>" +
              "<td>" +
              esc(o.descricao) +
              "</td>" +
              '<td class="num">' +
              fmt(o.qtdePendenteGravacao) +
              "</td>" +
              '<td class="num">' +
              fmt(o.fabricado) +
              "</td>" +
              "<td>" +
              plano +
              "</td>" +
              '<td class="num">' +
              (preco(o.codItem) == null ? "sem preço" : moeda(o.valorPlan)) +
              "</td>" +
              '<td><span class="maq-badge ' +
              badge +
              '">' +
              o.status +
              "</span></td>" +
              "</tr>"
            );
          })
          .join("")
      : '<tr><td colspan="' + COLUNAS.length + '" class="maq-tabela-vazia">Nenhuma ordem no snap.</td></tr>';
  }
  function ritmoRecente() {
    var d = new Date();
    var dias = 0;
    var soma = 0;
    var valorSoma = 0;
    var guarda = 0;
    while (dias < JANELA_RITMO && guarda++ < 120) {
      if (ehDiaUtil(d)) {
        var k = iso(d);
        soma += fabricadoNoDia(k) + foraNoDia(k);
        valorSoma += valorFabricadoNoDia(k) + valorForaNoDia(k);
        dias++;
      }
      d.setDate(d.getDate() - 1);
    }
    return dias ? { un: soma / dias, brl: valorSoma / dias } : { un: 0, brl: 0 };
  }
  function calcularKpis() {
    var ordens = (dados && dados.ordens) || [];
    var hoje = hojeISO();
    var abertas = ordens.filter(function (o) {
      return o.final === 0;
    });
    var concluidas = ordens.filter(function (o) {
      return o.final === 1;
    }).length;
    var atrasadas = abertas.filter(function (o) {
      return o.dtFinal && o.dtFinal < hoje;
    }).length;
    var idade = abertas.length
      ? abertas.reduce(function (s, o) {
          return s + (o.dtEmissao ? diasEntre(o.dtEmissao, hoje) : 0);
        }, 0) / abertas.length
      : 0;
    var saldo = abertas.reduce(function (s, o) {
      return s + Math.max(0, (o.qtdePendenteGravacao || 0) - o.fabricado);
    }, 0);
    var ritmo = ritmoRecente().un;
    return { abertas: abertas.length, concluidas: concluidas, atrasadas: atrasadas, idade: idade, saldo: saldo, ritmo: ritmo, diasParaZerar: ritmo > 0 ? Math.ceil(saldo / ritmo) : null };
  }
  function htmlKpis(cards) {
    return cards
      .map(function (c) {
        return (
          '<div class="maq-kpi' +
          (c.cls ? " " + c.cls : "") +
          '"><div class="maq-kpi-topo"><i class="fa-solid ' +
          c.ic +
          '"></i>' +
          c.nome +
          "</div>" +
          '<div class="maq-kpi-valor">' +
          c.valor +
          '</div><div class="maq-kpi-sub">' +
          c.sub +
          "</div></div>"
        );
      })
      .join("");
  }
  function desenharKpis() {
    var k = calcularKpis();
    $("maq-kpis").innerHTML = htmlKpis([
      { ic: "fa-folder-open", nome: "Ordens em aberto", valor: k.abertas, sub: k.concluidas + " concluída(s) desde a gravação" },
      { ic: "fa-triangle-exclamation", nome: "Atrasadas", valor: k.atrasadas, sub: "prazo do ERP (data final) vencido", cls: k.atrasadas ? "alerta" : "" },
      { ic: "fa-calendar-day", nome: "Idade média", valor: fmt(Math.round(k.idade)) + " d", sub: "das abertas, desde a emissão" },
      { ic: "fa-gauge", nome: "Ritmo", valor: fmt(Math.round(k.ritmo * 10) / 10) + " un/dia", sub: "plano + fora do plano, últimos " + JANELA_RITMO + " dias úteis" },
      {
        ic: "fa-flag-checkered",
        nome: "Previsão p/ zerar",
        valor: k.diasParaZerar == null ? "–" : k.diasParaZerar + " d úteis",
        sub: k.diasParaZerar == null ? "sem produção recente para estimar" : fmt(k.saldo) + " un restantes no ritmo atual",
      },
    ]);
  }
  function desenharFaturamento() {
    // Estimativa = quantidade × preço de tabela (Configurações > Calendário de Máquinas > Tabela de preços).
    var prefixo = ano + "-" + String(mes + 1).padStart(2, "0");
    var vPlan = 0;
    var vReal = 0;
    var vFora = 0;
    var dias = new Date(ano, mes + 1, 0).getDate();
    for (var d = 1; d <= dias; d++) {
      var k = prefixo + "-" + String(d).padStart(2, "0");
      vPlan += valorPlanejadoNoDia(k);
      vReal += valorFabricadoNoDia(k);
      vFora += valorForaNoDia(k);
    }
    var saldoV = ((dados && dados.ordens) || []).reduce(function (s, o) {
      return o.final === 0 ? s + valor(o.codItem, Math.max(0, (o.qtdePendenteGravacao || 0) - o.fabricado)) : s;
    }, 0);
    var ritmoV = ritmoRecente().brl;
    var nomeMes = new Date(ano, mes, 1).toLocaleDateString("pt-BR", { month: "long" });
    $("maq-fat").innerHTML = htmlKpis([
      { ic: "fa-bullseye", nome: "Planejado em " + nomeMes, valor: moedaK(vPlan), sub: moeda(vPlan) + " · ordens do snap com prazo no mês" },
      { ic: "fa-sack-dollar", nome: "Realizado em " + nomeMes, valor: moedaK(vReal), sub: moeda(vReal) + " · produção das ordens do snap" },
      { ic: "fa-circle-exclamation", nome: "Fora do plano em " + nomeMes, valor: moedaK(vFora), sub: moeda(vFora) + " · ordens que não estavam no snap", cls: vFora ? "alerta" : "" },
      { ic: "fa-hourglass-half", nome: "A produzir (saldo do snap)", valor: moedaK(saldoV), sub: moeda(saldoV) + " nas ordens ainda abertas" },
      { ic: "fa-gauge", nome: "Ritmo financeiro", valor: moedaK(ritmoV) + "/dia", sub: "média dos últimos " + JANELA_RITMO + " dias úteis (plano + fora)" },
    ]);
    var sem = codigosSemPreco();
    $("maq-fatNota").innerHTML =
      "Valorização pelo preço unitário da " +
      esc(notaPreco()) +
      ". Produção valorizada é uma estimativa de faturamento, não o faturamento emitido." +
      (sem.length ? ' <span class="maq-vencido">Sem preço cadastrado (não entram na soma): ' + esc(sem.join(", ")) + ".</span>" : "");
  }
  function desenharParadas() {
    var hoje = hojeISO();
    var lista = ((dados && dados.ordens) || [])
      .filter(function (o) {
        return o.final === 0 && o.fabricado === 0;
      })
      .sort(function (a, b) {
        return (a.dtFinal || "") < (b.dtFinal || "") ? -1 : 1;
      });
    if (!lista.length) {
      $("maq-paradas").innerHTML = '<div class="maq-vazio"><i class="fa-solid fa-circle-check"></i> Toda ordem aberta já teve produção desde a gravação.</div>';
      return;
    }
    $("maq-paradas").innerHTML =
      '<div class="maq-tabela-wrap"><table class="maq-tabela"><thead><tr><th class="num">Ordem</th><th>Código</th><th class="num">Pendente</th><th class="num">Dias sem produção</th><th>Prazo do ERP</th></tr></thead><tbody>' +
      lista
        .map(function (o) {
          var vencido = o.dtFinal && o.dtFinal < hoje;
          return (
            '<tr><td class="num">' +
            esc(o.numOrdem) +
            '</td><td class="maq-mono">' +
            esc(o.codItem) +
            '</td><td class="num">' +
            fmt(o.qtdePendenteGravacao) +
            "</td>" +
            '<td class="num">' +
            diasEntre(String(o.gravadoEm).slice(0, 10), hoje) +
            "</td>" +
            '<td class="' +
            (vencido ? "maq-vencido" : "") +
            '">' +
            dataBR(o.dtFinal) +
            (vencido ? " · vencido" : "") +
            "</td></tr>"
          );
        })
        .join("") +
      "</tbody></table></div>";
  }
  function desenharAderencia() {
    var ag = aderencia();
    if (!ag.length) {
      $("maq-aderencia").innerHTML = '<div class="maq-vazio">Sem dados.</div>';
      return;
    }
    var tot = { plan: 0, noPlano: 0, acima: 0, fora: 0, falta: 0, vPlan: 0, vReal: 0, vFalta: 0 };
    var linhas = ag
      .map(function (c) {
        var vPlan = valor(c.cod, c.plan);
        var vReal = valor(c.cod, c.noPlano + c.acima + c.fora);
        var vFalta = valor(c.cod, c.falta);
        tot.plan += c.plan;
        tot.noPlano += c.noPlano;
        tot.acima += c.acima;
        tot.fora += c.fora;
        tot.falta += c.falta;
        tot.vPlan += vPlan;
        tot.vReal += vReal;
        tot.vFalta += vFalta;
        var sp = preco(c.cod) == null;
        return (
          '<tr><td class="maq-mono">' +
          esc(c.cod) +
          "</td>" +
          '<td class="num">' +
          fmt(c.plan) +
          "</td>" +
          '<td class="num">' +
          fmt(c.noPlano) +
          "</td>" +
          '<td class="num' +
          (c.acima ? " maq-vencido" : "") +
          '">' +
          (c.acima ? fmt(c.acima) : "") +
          "</td>" +
          '<td class="num' +
          (c.fora ? " maq-vencido" : "") +
          '">' +
          (c.fora ? fmt(c.fora) : "") +
          "</td>" +
          '<td class="num">' +
          fmt(c.falta) +
          "</td>" +
          '<td class="num">' +
          (c.plan > 0 ? Math.round((100 * c.noPlano) / c.plan) + "%" : "–") +
          "</td>" +
          '<td class="num">' +
          (sp ? "sem preço" : moeda(vPlan)) +
          "</td>" +
          '<td class="num">' +
          (sp ? "" : moeda(vReal)) +
          "</td>" +
          '<td class="num">' +
          (sp ? "" : moeda(vFalta)) +
          "</td></tr>"
        );
      })
      .join("");
    $("maq-aderencia").innerHTML =
      '<div class="maq-tabela-wrap"><table class="maq-tabela"><thead><tr><th>Máquina</th><th class="num">Planejado</th><th class="num">No plano</th><th class="num">Acima da ordem</th><th class="num">Fora do plano</th><th class="num">Falta</th><th class="num">Atend.</th><th class="num">R$ planejado</th><th class="num">R$ realizado</th><th class="num">R$ a produzir</th></tr></thead><tbody>' +
      linhas +
      '<tr class="maq-total"><td>Total</td><td class="num">' +
      fmt(tot.plan) +
      '</td><td class="num">' +
      fmt(tot.noPlano) +
      '</td><td class="num">' +
      fmt(tot.acima) +
      '</td><td class="num">' +
      fmt(tot.fora) +
      '</td><td class="num">' +
      fmt(tot.falta) +
      '</td><td class="num">' +
      (tot.plan > 0 ? Math.round((100 * tot.noPlano) / tot.plan) + "%" : "–") +
      '</td><td class="num">' +
      moeda(tot.vPlan) +
      '</td><td class="num">' +
      moeda(tot.vReal) +
      '</td><td class="num">' +
      moeda(tot.vFalta) +
      "</td></tr>" +
      "</tbody></table></div>";
  }
  function motivoFora(f) {
    var d = String((dados && dados.snap && dados.snap.criadoEm) || "").slice(0, 10);
    return f.dtEmissao && d && f.dtEmissao > d ? "Ordem emitida depois do snap" : "Ordem existente que não entrou no snap";
  }
  function desenharFora() {
    var desde = dados && dados.snap ? dataBR(String(dados.snap.criadoEm).slice(0, 10)) : "";
    if (!fora.length) {
      $("maq-fora").innerHTML = '<div class="maq-vazio"><i class="fa-solid fa-circle-check"></i> Nenhum apontamento fora do plano' + (desde ? " desde " + desde : "") + ".</div>";
      return;
    }
    var lista = fora.slice().sort(function (a, b) {
      return a.data < b.data ? 1 : a.data > b.data ? -1 : 0;
    });
    $("maq-fora").innerHTML =
      '<div class="maq-tabela-wrap"><table class="maq-tabela"><thead><tr><th>Dia</th><th class="num">Ordem</th><th>Código</th><th class="num">Qtde</th><th class="num">Valor</th><th>Situação</th><th>Motivo</th></tr></thead><tbody>' +
      lista
        .map(function (f) {
          var v = valor(f.codItem, f.qtde);
          return (
            "<tr><td>" +
            dataBR(f.data) +
            '</td><td class="num">' +
            esc(f.numOrdem) +
            ' <span class="maq-tipo">' +
            esc(f.tipoOrdem) +
            '</span></td><td class="maq-mono">' +
            esc(f.codItem) +
            '</td><td class="num">' +
            fmt(f.qtde) +
            '</td><td class="num">' +
            (preco(f.codItem) == null ? "sem preço" : moeda(v)) +
            "</td>" +
            '<td><span class="maq-badge ' +
            (f.final === 1 ? "ok" : "aberta") +
            '">' +
            (f.final === 1 ? "Encerrada" : "Em aberto") +
            "</span></td><td>" +
            motivoFora(f) +
            "</td></tr>"
          );
        })
        .join("") +
      "</tbody></table></div>";
  }
  function grafico(id, config) {
    // Espera as fontes: o Chart.js mede os rótulos ao desenhar e cortaria o texto se a
    // IBM Plex Mono chegasse depois.
    Promise.all([window.Mazi.carregarScript(window.Mazi.LIBS.chart), document.fonts ? document.fonts.load("11px 'IBM Plex Mono'").catch(function () {}) : null]).then(
      function () {
        if (graficos[id]) graficos[id].destroy();
        graficos[id] = new window.Chart($(id), config);
      },
      function () {
        feedback("Falha ao carregar a biblioteca de gráficos.", true);
      },
    );
  }
  function opcoesBase() {
    var texto = css("--text2");
    var grade = css("--border");
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 300 },
      plugins: { legend: { labels: { color: texto, boxWidth: 12 } } },
      scales: {
        x: { ticks: { color: texto }, grid: { color: grade } },
        y: { ticks: { color: texto }, grid: { color: grade }, beginAtZero: true },
      },
    };
  }
  function desenharGraficoMes() {
    var nomeMes = new Date(ano, mes, 1).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
    $("maq-graficoMesNome").textContent = "· " + nomeMes.charAt(0).toUpperCase() + nomeMes.slice(1) + (unidade === "brl" ? " · R$" : " · unidades");
    var brl = unidade === "brl";
    var rotulos = [];
    var noPlano = [];
    var foraP = [];
    var acReal = [];
    var acPlan = [];
    var somaReal = 0;
    var somaPlan = 0;
    var hoje = hojeISO();
    var dias = new Date(ano, mes + 1, 0).getDate();
    for (var d = 1; d <= dias; d++) {
      var dt = new Date(ano, mes, d);
      if (!ehDiaUtil(dt)) continue;
      var k = iso(dt);
      var qp = brl ? valorFabricadoNoDia(k) : fabricadoNoDia(k);
      var qf = brl ? valorForaNoDia(k) : foraNoDia(k);
      var pl = brl ? valorPlanejadoNoDia(k) : planejadoNoDia(k);
      somaReal += qp + qf;
      somaPlan += pl;
      rotulos.push(String(d).padStart(2, "0"));
      noPlano.push(qp);
      foraP.push(qf);
      acReal.push(k <= hoje ? somaReal : null);
      acPlan.push(somaPlan);
    }
    var o = opcoesBase();
    var fmtTick = brl
      ? function (v) {
          return moedaK(v);
        }
      : undefined;
    o.scales.x.stacked = true;
    o.scales.y.stacked = true;
    o.scales.y.title = { display: true, text: "no dia", color: css("--text2") };
    if (fmtTick) o.scales.y.ticks.callback = fmtTick;
    o.scales.y1 = {
      position: "right",
      beginAtZero: true,
      title: { display: true, text: "acumulado", color: css("--green") },
      ticks: { color: css("--green"), callback: fmtTick },
      grid: { display: false },
    };
    grafico("maq-chartMes", {
      data: {
        labels: rotulos,
        datasets: [
          { type: "bar", label: "Fabricado (plano)", data: noPlano, backgroundColor: css("--accent"), borderRadius: 3, yAxisID: "y", stack: "dia", order: 3 },
          { type: "bar", label: "Fora do plano", data: foraP, backgroundColor: css("--red"), borderRadius: 3, yAxisID: "y", stack: "dia", order: 3 },
          { type: "line", label: "Acumulado realizado", data: acReal, borderColor: css("--green"), backgroundColor: css("--green"), pointRadius: 2, tension: 0.2, yAxisID: "y1", order: 1 },
          {
            type: "line",
            label: "Acumulado planejado",
            data: acPlan,
            borderColor: css("--yellow"),
            backgroundColor: css("--yellow"),
            borderDash: [6, 4],
            pointRadius: 0,
            tension: 0.2,
            yAxisID: "y1",
            order: 2,
          },
        ],
      },
      options: o,
    });
  }
  function desenharGraficoMaquinas() {
    var brl = unidade === "brl";
    var ag = aderencia();
    function v(c, q) {
      return brl ? valor(c, q) : q;
    }
    var cods = ag.map(function (c) {
      return c.cod;
    });
    $("maq-chartMaquinasArea").style.height = Math.max(220, cods.length * 24 + 70) + "px";
    var o = opcoesBase();
    o.indexAxis = "y";
    o.scales.x.stacked = true;
    o.scales.y.stacked = true;
    if (brl)
      o.scales.x.ticks.callback = function (x) {
        return moedaK(x);
      };
    o.scales.y.ticks.font = { family: "'IBM Plex Mono', Consolas, monospace", size: 11 };
    o.layout = { padding: { left: 8 } };
    grafico("maq-chartMaquinas", {
      type: "bar",
      data: {
        labels: cods,
        datasets: [
          {
            label: "Fabricado (plano)",
            data: ag.map(function (c) {
              return v(c.cod, c.noPlano + c.acima);
            }),
            backgroundColor: css("--green"),
            borderRadius: 3,
          },
          {
            label: "Fora do plano",
            data: ag.map(function (c) {
              return v(c.cod, c.fora);
            }),
            backgroundColor: css("--red"),
            borderRadius: 3,
          },
          {
            label: "Falta",
            data: ag.map(function (c) {
              return v(c.cod, c.falta);
            }),
            backgroundColor: css("--border"),
            borderRadius: 3,
          },
        ],
      },
      options: o,
    });
  }
  function desenharIndicadores() {
    desenharFaturamento();
    desenharKpis();
    desenharGraficoMes();
    desenharGraficoMaquinas();
    desenharAderencia();
    desenharFora();
    desenharParadas();
  }
  function desenhar() {
    desenharResumo();
    desenharLegenda();
    desenharCalendario();
    desenharTabela();
    desenharIndicadores();
  }
  function mover(delta) {
    var d = new Date(ano, mes + delta, 1);
    ano = d.getFullYear();
    mes = d.getMonth();
    desenharCalendario();
    desenharFaturamento();
    desenharGraficoMes();
  }

  // ---- Carga de dados ----------------------------------------------------------------------------
  async function carregarFeriados() {
    try {
      var lista = await window.CargaComum.configGet(M, "feriados", []);
      feriados = {};
      (lista || []).forEach(function (f) {
        if (f && f.data) feriados[f.data] = f.nome || "Feriado";
      });
    } catch (e) {
      feriados = {};
    }
  }
  async function carregarPrecos() {
    try {
      var res = await M.fetchComTimeout(API_BASE + "/api/calendario-maquinas/precos?empresa_id=" + M.empresaId());
      var j = await res.json();
      if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
      montarPrecos(j);
    } catch (e) {
      montarPrecos(null);
      feedback("Preços indisponíveis (estimativa em R$ fica zerada): " + e.message, true);
    }
  }
  function chaveSnapLS() {
    return "mazi_maq_snap_" + M.empresaId();
  }
  function desenharSeletorSnap() {
    var sel = $("maq-snap");
    sel.innerHTML = snaps.length
      ? snaps
          .map(function (s) {
            return (
              '<option value="' +
              esc(s.id) +
              '"' +
              (s.id === snapId ? " selected" : "") +
              ">" +
              esc((s.nome || s.id) + " · " + dataBR(String(s.criadoEm || "").slice(0, 10)) + " · " + s.totalOrdens + " ord.") +
              "</option>"
            );
          })
          .join("")
      : '<option value="">(nenhum snap)</option>';
    $("maq-btnAtualizar").disabled = !snapId;
    $("maq-btnExcluir").disabled = !snapId;
  }
  async function carregarSnaps(escolher) {
    var res = await M.fetchComTimeout(API_BASE + "/api/calendario-maquinas/snaps?empresa_id=" + M.empresaId());
    var j = await res.json();
    if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
    snaps = j.snaps || [];
    var ids = snaps.map(function (s) {
      return s.id;
    });
    var salvo = lerLS(chaveSnapLS(), null);
    if (escolher && ids.indexOf(escolher) >= 0) snapId = escolher;
    else if (ids.indexOf(snapId) < 0) snapId = salvo && ids.indexOf(salvo) >= 0 ? salvo : ids[0] || null;
    if (snapId) gravarLS(chaveSnapLS(), snapId);
    desenharSeletorSnap();
  }
  async function carregar() {
    var meu = ++cargaToken;
    M.showLoading();
    try {
      if (!snapId) {
        dados = null;
      } else {
        var res = await M.fetchComTimeout(API_BASE + "/api/calendario-maquinas/dados?empresa_id=" + M.empresaId() + "&snap_id=" + encodeURIComponent(snapId));
        var j = await res.json();
        if (meu !== cargaToken) return;
        if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
        dados = j;
      }
    } catch (e) {
      if (meu !== cargaToken) return;
      dados = null;
      feedback("Erro ao carregar: " + e.message, true);
    } finally {
      if (meu === cargaToken) M.hideLoading();
    }
    if (meu !== cargaToken) return;
    indexar();
    desenhar();
  }
  async function gerar(acumularNoSnap) {
    var meu = ++cargaToken;
    var nome = $("maq-snapNome").value.trim();
    var qs = "?empresa_id=" + M.empresaId() + (acumularNoSnap ? "&snap_id=" + encodeURIComponent(acumularNoSnap) : "&nome=" + encodeURIComponent(nome));
    try {
      var r = await comSenha(acumularNoSnap ? "Atualizar snap" : "Novo snap", "Gravar as ordens abertas das máquinas exige senha.", async function (senha) {
        M.showLoading("Gravando ordens abertas...");
        try {
          return await chamarApi("POST", "/api/calendario-maquinas/gerar" + qs, senha);
        } finally {
          M.hideLoading();
        }
      });
      if (!r || meu !== cargaToken) return;
      $("maq-snapNome").value = "";
      await carregarSnaps(r.snap.id);
      await carregar();
      feedback(
        acumularNoSnap
          ? r.novas
            ? r.novas + " ordem(ns) nova(s) acrescentada(s) ao snap · " + r.total + " no total."
            : "Nenhuma ordem aberta nova · " + r.total + " no total."
          : 'Snap "' + r.snap.nome + '" criado com ' + r.total + " ordem(ns).",
      );
    } catch (e) {
      if (meu === cargaToken) feedback("Erro ao gravar o snap: " + e.message, true);
    }
  }
  async function excluirSnap() {
    if (!snapId) return;
    var atual = snaps.filter(function (s) {
      return s.id === snapId;
    })[0];
    if (!window.confirm('Excluir o snap "' + ((atual && atual.nome) || snapId) + '"? O arquivo vai para a pasta de excluídos do servidor.')) return;
    try {
      var r = await comSenha("Excluir snap", "Excluir um snap exige senha.", function (senha) {
        return chamarApi("DELETE", "/api/calendario-maquinas/snaps/" + encodeURIComponent(snapId) + "?empresa_id=" + M.empresaId(), senha);
      });
      if (!r) return;
      snapId = null;
      await carregarSnaps();
      await carregar();
      feedback("Snap excluído.");
    } catch (e) {
      feedback("Erro ao excluir: " + e.message, true);
    }
  }
  function montar() {
    M = window.Mazi;
    $("maq-btnVoltar").addEventListener("click", voltar);
    $("maq-prev").addEventListener("click", function () {
      mover(-1);
    });
    $("maq-next").addEventListener("click", function () {
      mover(1);
    });
    $("maq-btnGerar").addEventListener("click", function () {
      gerar();
    });
    $("maq-btnAtualizar").addEventListener("click", function () {
      if (snapId) gerar(snapId);
    });
    $("maq-btnExcluir").addEventListener("click", excluirSnap);
    $("maq-snap").addEventListener("change", function () {
      snapId = this.value || null;
      if (snapId) gravarLS(chaveSnapLS(), snapId);
      desenharSeletorSnap();
      carregar();
    });
    $("maq-modo").addEventListener("click", function (ev) {
      var b = ev.target.closest("button[data-modo]");
      if (!b) return;
      modo = b.getAttribute("data-modo");
      gravarLS("mazi_maq_modo", modo);
      desenharLegenda();
      desenharCalendario();
    });
    $("maq-unidade").addEventListener("change", function () {
      unidade = this.value === "brl" ? "brl" : "un";
      gravarLS("mazi_maq_unidade", unidade);
      desenharGraficoMes();
      desenharGraficoMaquinas();
    });
    $("maq-mes").addEventListener("change", function () {
      var m = /^(\d{4})-(\d{2})$/.exec(this.value);
      if (!m) return;
      ano = Number(m[1]);
      mes = Number(m[2]) - 1;
      desenharCalendario();
      desenharFaturamento();
      desenharGraficoMes();
    });
    $("maq-thead").addEventListener("click", function (ev) {
      var th = ev.target.closest("th[data-k]");
      if (!th) return;
      var k = th.getAttribute("data-k");
      ordenacao = { k: k, asc: ordenacao.k === k ? !ordenacao.asc : true };
      desenharTabela();
    });
    montado = true;
  }
  async function abrir() {
    if (!montado) montar();
    M.carregarCSS(M.LIBS.fontes);
    var hoje = new Date();
    ano = hoje.getFullYear();
    mes = hoje.getMonth();
    var m0 = lerLS("mazi_maq_modo", "comparar");
    modo = m0 === "planejado" || m0 === "realizado" ? m0 : "comparar";
    unidade = lerLS("mazi_maq_unidade", "un") === "brl" ? "brl" : "un";
    $("maq-unidade").value = unidade;
    feedback("");
    $("relatorios-hub").style.display = "none";
    $("relatorios-maquinas").style.display = "block";
    dados = null;
    indexar();
    desenhar();
    await Promise.all([
      carregarFeriados(),
      carregarPrecos(),
      carregarSnaps().catch(function (e) {
        feedback("Erro ao listar os snaps: " + e.message, true);
      }),
    ]);
    carregar();
  }
  function voltar() {
    cargaToken++;
    M.hideLoading();
    feedback("");
    Object.keys(graficos).forEach(function (id) {
      graficos[id].destroy();
    });
    graficos = {};
    $("relatorios-maquinas").style.display = "none";
    $("relatorios-hub").style.display = "block";
  }

  // ---- Configurações > Calendário de Máquinas: lista de máquinas --------------------------------------
  function cfgFeedback(t, erro) {
    var el = $("maq-cfgFeedback");
    el.textContent = t || "";
    el.style.color = erro ? "var(--red)" : "";
  }
  function cfgAlterado() {
    var a = cfg.itens
      .map(function (i) {
        return i.cod;
      })
      .sort()
      .join("|");
    var b = cfg.salvos
      .map(function (i) {
        return i.cod;
      })
      .sort()
      .join("|");
    return a !== b;
  }
  function cfgDesenhar() {
    var itens = cfg.itens.slice().sort(function (a, b) {
      return a.cod < b.cod ? -1 : 1;
    });
    $("maq-cfgLista").innerHTML = itens.length
      ? itens
          .map(function (i) {
            return (
              '<div class="maq-cfg-item"><span class="maq-mono">' +
              esc(i.cod) +
              '</span><span class="maq-cfg-desc">' +
              esc(i.descricao || "") +
              "</span>" +
              '<button type="button" class="maq-cfg-remover" data-cod="' +
              esc(i.cod) +
              '" title="Remover"><i class="fa-solid fa-xmark"></i></button></div>'
            );
          })
          .join("")
      : '<div class="maq-vazio">Nenhuma máquina na lista.</div>';
    $("maq-cfgContagem").textContent = itens.length + " máquina(s)" + (cfgAlterado() ? " · alterações não salvas" : "");
    prcAviso();
  }
  async function cfgCarregar() {
    var meu = ++cfg.token;
    cfgFeedback("Carregando...");
    try {
      var j = await chamarApi("GET", "/api/calendario-maquinas/itens?empresa_id=" + window.Mazi.empresaId());
      if (meu !== cfg.token) return;
      cfg.salvos = j.itens || [];
      cfg.itens = cfg.salvos.slice();
      cfgFeedback("");
    } catch (e) {
      if (meu === cfg.token) cfgFeedback("Erro ao carregar a lista: " + e.message, true);
    }
    cfgDesenhar();
  }
  function cfgEsconderSugestoes() {
    $("maq-cfgSugestoes").style.display = "none";
    $("maq-cfgSugestoes").innerHTML = "";
  }
  function cfgAdicionar(it) {
    if (
      !cfg.itens.some(function (i) {
        return i.cod === it.cod_item;
      })
    ) {
      cfg.itens.push({ cod: it.cod_item, descricao: it.descricao });
    }
    $("maq-cfgBusca").value = "";
    cfgEsconderSugestoes();
    cfgDesenhar();
  }
  async function cfgBuscarSugestoes() {
    var termo = $("maq-cfgBusca").value.trim();
    if (termo.length < 2) {
      cfgEsconderSugestoes();
      return;
    }
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/estoque/itens-sugestao?termo=" + encodeURIComponent(termo) + "&empresa_id=" + window.Mazi.empresaId());
      var data = await res.json();
      if ($("maq-cfgBusca").value.trim() !== termo) return;
      var itens = (res.ok && data.itens) || [];
      var caixa = $("maq-cfgSugestoes");
      if (!itens.length) {
        caixa.innerHTML = '<div class="maq-cfg-sug vazio">Nenhum item com esse código.</div>';
        caixa.style.display = "block";
        return;
      }
      caixa.innerHTML = "";
      itens.forEach(function (it) {
        var jaNaLista = cfg.itens.some(function (i) {
          return i.cod === it.cod_item;
        });
        var op = document.createElement("div");
        op.className = "maq-cfg-sug" + (jaNaLista ? " ja" : "");
        op.innerHTML = '<b class="maq-mono">' + esc(it.cod_item) + "</b> <span>" + esc(it.descricao || "") + "</span>" + (jaNaLista ? ' <i class="fa-solid fa-check"></i>' : "");
        op.addEventListener("mousedown", function (e) {
          e.preventDefault();
          cfgAdicionar(it);
        });
        caixa.appendChild(op);
      });
      caixa.style.display = "block";
    } catch (e) {
      cfgEsconderSugestoes();
    }
  }
  async function cfgSalvar() {
    try {
      var j = await comSenha("Salvar máquinas", "Alterar a lista de máquinas exige senha.", function (senha) {
        return chamarApi("PUT", "/api/calendario-maquinas/itens?empresa_id=" + window.Mazi.empresaId(), senha, {
          itens: cfg.itens.map(function (i) {
            return i.cod;
          }),
        });
      });
      if (!j) return;
      cfg.salvos = j.itens || [];
      cfg.itens = cfg.salvos.slice();
      cfgDesenhar();
      cfgFeedback("Lista salva. Vale a partir do próximo snap.");
    } catch (e) {
      cfgFeedback("Erro ao salvar: " + e.message, true);
    }
  }

  // ---- Configurações > Calendário de Máquinas: tabela de preços (JSON no servidor) -------------------
  function prcFeedback(t, erro) {
    var el = $("maq-prcFeedback");
    el.textContent = t || "";
    el.style.color = erro ? "var(--red)" : "";
  }
  function prcEstado() {
    return JSON.stringify({ c: prc.coluna, v: prc.vigencia || "", i: prc.itens });
  }
  function prcVazio() {
    return { cod: "", codErp: "", descricao: "", ipi: 0, ncm: "", padrao: false, precos: { avista: null, p3: null, p6: null, p9: null, p12: null } };
  }
  function prcAviso() {
    var el = $("maq-prcAviso");
    if (!el) return;
    var cobertos = {};
    var variantes = {};
    prc.itens.forEach(function (it) {
      var cod = (it.codErp || it.cod || "").trim();
      if (!cod || it.precos[prc.coluna] == null) return;
      cobertos[cod] = true;
      variantes[cod] = variantes[cod] || { n: 0, padrao: false };
      variantes[cod].n++;
      if (it.padrao) variantes[cod].padrao = true;
    });
    var msgs = [];
    var sem = cfg.itens
      .map(function (i) {
        return i.cod;
      })
      .filter(function (c) {
        return !cobertos[c];
      });
    if (sem.length) msgs.push("Máquinas acompanhadas sem preço (ficam fora da estimativa): " + sem.join(", ") + ".");
    var semPadrao = Object.keys(variantes).filter(function (c) {
      return variantes[c].n > 1 && !variantes[c].padrao;
    });
    if (semPadrao.length) msgs.push("Marque a variante padrão de: " + semPadrao.join(", ") + " (sem isso vale a primeira da lista).");
    el.innerHTML = msgs.length ? '<i class="fa-solid fa-triangle-exclamation"></i> ' + esc(msgs.join(" ")) : "";
    var alterado = prcEstado() !== prc.salvo;
    $("maq-prcContagem").textContent = prc.itens.length + " item(ns)" + (alterado ? " · alterações não salvas" : "");
  }
  function prcInput(i, campo, valorCampo, tipo) {
    return (
      '<input type="' +
      (tipo || "text") +
      '" data-i="' +
      i +
      '" data-f="' +
      campo +
      '" value="' +
      esc(valorCampo == null ? "" : valorCampo) +
      '"' +
      (tipo === "number" ? ' step="0.01" min="0"' : "") +
      " />"
    );
  }
  function prcDesenhar() {
    $("maq-prcColuna").value = prc.coluna;
    $("maq-prcVigencia").value = prc.vigencia || "";
    $("maq-prcLista").innerHTML = prc.itens.length
      ? prc.itens
          .map(function (it, i) {
            return (
              "<tr>" +
              "<td>" +
              prcInput(i, "cod", it.cod) +
              "</td>" +
              "<td>" +
              prcInput(i, "codErp", it.codErp) +
              "</td>" +
              "<td>" +
              prcInput(i, "descricao", it.descricao) +
              "</td>" +
              COLUNAS_PRECO.map(function (c) {
                return '<td class="num">' + prcInput(i, "precos." + c.k, it.precos[c.k], "number") + "</td>";
              }).join("") +
              '<td class="maq-prc-centro"><input type="checkbox" data-i="' +
              i +
              '" data-f="padrao"' +
              (it.padrao ? " checked" : "") +
              ' title="Variante usada na estimativa quando há mais de um item com o mesmo código do ERP" /></td>' +
              '<td class="maq-prc-centro"><button type="button" class="maq-cfg-remover maq-prc-remover" data-i="' +
              i +
              '" title="Remover"><i class="fa-solid fa-xmark"></i></button></td>' +
              "</tr>"
            );
          })
          .join("")
      : '<tr><td colspan="10" class="maq-tabela-vazia">Nenhum preço cadastrado.</td></tr>';
    prcAviso();
  }
  function prcNormalizar(j) {
    prc.coluna = (j && j.colunaReferencia) || "avista";
    prc.vigencia = (j && j.vigencia) || "";
    prc.itens = ((j && j.itens) || []).map(function (it) {
      var v = prcVazio();
      v.cod = it.cod || "";
      v.codErp = it.codErp || "";
      v.descricao = it.descricao || "";
      v.ipi = it.ipi || 0;
      v.ncm = it.ncm || "";
      v.padrao = !!it.padrao;
      COLUNAS_PRECO.forEach(function (c) {
        v.precos[c.k] = it.precos && it.precos[c.k] != null ? it.precos[c.k] : null;
      });
      return v;
    });
    prc.salvo = prcEstado();
  }
  async function prcCarregar() {
    var meu = ++prc.token;
    prcFeedback("Carregando...");
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/calendario-maquinas/precos?empresa_id=" + window.Mazi.empresaId());
      var j = await res.json();
      if (meu !== prc.token) return;
      if (!res.ok) throw new Error((j && j.detail) || "Erro " + res.status);
      prcNormalizar(j);
      prcFeedback("");
    } catch (e) {
      if (meu === prc.token) prcFeedback("Erro ao carregar os preços: " + e.message, true);
    }
    prcDesenhar();
  }
  function prcCorpo() {
    return { vigencia: prc.vigencia || null, colunaReferencia: prc.coluna, itens: prc.itens };
  }
  async function prcSalvar() {
    try {
      var j = await comSenha("Salvar preços", "Alterar a tabela de preços exige senha.", function (senha) {
        return chamarApi("PUT", "/api/calendario-maquinas/precos?empresa_id=" + window.Mazi.empresaId(), senha, prcCorpo());
      });
      if (!j) return;
      prcNormalizar(j);
      montarPrecos(j);
      prcDesenhar();
      prcFeedback("Preços salvos. O Calendário de Máquinas usa os novos valores ao abrir.");
    } catch (e) {
      prcFeedback("Erro ao salvar: " + e.message, true);
    }
  }
  function prcBaixar() {
    var blob = new Blob([JSON.stringify(prcCorpo(), null, 2)], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "precos-maquinas-" + window.Mazi.empresaId() + ".json";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 500);
  }
  function montarPrecosConfig() {
    var lista = $("maq-prcLista");
    lista.addEventListener("input", function (e) {
      var t = e.target;
      var i = t.getAttribute("data-i");
      var f = t.getAttribute("data-f");
      if (i == null || !f || f === "padrao") return;
      var it = prc.itens[Number(i)];
      if (!it) return;
      if (f.indexOf("precos.") === 0) it.precos[f.slice(7)] = t.value === "" ? null : Number(t.value);
      else it[f] = t.value;
      prcAviso();
    });
    lista.addEventListener("change", function (e) {
      var t = e.target;
      if (t.getAttribute("data-f") !== "padrao") return;
      var it = prc.itens[Number(t.getAttribute("data-i"))];
      if (!it) return;
      it.padrao = t.checked;
      var cod = (it.codErp || "").trim();
      if (t.checked && cod) {
        prc.itens.forEach(function (o) {
          if (o !== it && (o.codErp || "").trim() === cod) o.padrao = false;
        });
      }
      prcDesenhar();
    });
    lista.addEventListener("click", function (e) {
      var b = e.target.closest(".maq-prc-remover");
      if (!b) return;
      prc.itens.splice(Number(b.getAttribute("data-i")), 1);
      prcDesenhar();
    });
    $("maq-prcColuna").addEventListener("change", function () {
      prc.coluna = this.value;
      prcAviso();
    });
    $("maq-prcVigencia").addEventListener("change", function () {
      prc.vigencia = this.value;
      prcAviso();
    });
    $("maq-prcAdicionar").addEventListener("click", function () {
      prc.itens.push(prcVazio());
      prcDesenhar();
      var campos = lista.querySelectorAll('input[data-f="cod"]');
      if (campos.length) campos[campos.length - 1].focus();
    });
    $("maq-prcSalvar").addEventListener("click", prcSalvar);
    $("maq-prcDescartar").addEventListener("click", function () {
      prcCarregar();
    });
    $("maq-prcBaixar").addEventListener("click", prcBaixar);
  }
  function montarConfig() {
    if (cfg.montado) return;
    cfg.montado = true;
    $("maq-cfgBusca").addEventListener("input", function () {
      clearTimeout(cfg.timerSug);
      cfg.timerSug = setTimeout(cfgBuscarSugestoes, 200);
    });
    $("maq-cfgBusca").addEventListener("blur", function () {
      setTimeout(cfgEsconderSugestoes, 150);
    });
    $("maq-cfgBusca").addEventListener("keydown", function (e) {
      if (e.key === "Escape") cfgEsconderSugestoes();
    });
    $("maq-cfgLista").addEventListener("click", function (e) {
      var b = e.target.closest(".maq-cfg-remover");
      if (!b) return;
      var cod = b.getAttribute("data-cod");
      cfg.itens = cfg.itens.filter(function (i) {
        return i.cod !== cod;
      });
      cfgDesenhar();
    });
    $("maq-cfgSalvar").addEventListener("click", cfgSalvar);
    $("maq-cfgDescartar").addEventListener("click", function () {
      cfg.itens = cfg.salvos.slice();
      cfgFeedback("");
      cfgDesenhar();
    });
    montarPrecosConfig();
    window.Mazi.carregarCSS(window.Mazi.LIBS.fontes);
    cfgCarregar();
    prcCarregar();
  }
  return { abrir: abrir, voltar: voltar, montarConfig: montarConfig };
})();

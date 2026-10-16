window.Janelas = window.Janelas || {};
window.Janelas.estrutura = (function () {
  var M = null;
  var API_BASE =
    window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var EMPRESA_ID = window.Mazi.empresaId();
  var carregando = false;

  var state = {
    produtos: [],
    componentes: [],
    linhas: [],
    produtosFiltrados: [],
    paginaAtual: 1,
    itensPorPagina: 20,
    filtroTipo: "todos",
    busca: "",
    sortCol: "codigo",
    sortAsc: true,
    processando: false,
    modalAtualId: null,
    modalHistorico: [],
    buscaSoCodigo: false,
  };

  function $(id) {
    return document.getElementById(id);
  }

  function esc(s) {
    return M.esc(s);
  }

  function debounce(fn, delay) {
    var t;
    return function () {
      var args = arguments;
      clearTimeout(t);
      t = setTimeout(function () {
        fn.apply(null, args);
      }, delay);
    };
  }

  function aplicarDadosCarregados(produtos, reportInfo) {
    state.produtos = produtos;
    state.linhas = reportInfo || [];
    state.componentes = [];
    produtos.forEach(function (p) {
      p.componentes.forEach(function (c) {
        state.componentes.push(c);
      });
    });
  }

  function renderizarEstrutura() {
    state.paginaAtual = 1;
    filtrar();
  }

  function mostrarStatus(msg, erro) {
    $("estrutura-dashboard").style.display = "none";
    $("estrutura-uploadScreen").style.display = "flex";
    $("estrutura-statusMsg").textContent = msg;
    $("estrutura-progressWrap").style.display = erro ? "none" : "flex";
    $("estrutura-btnTentarNovamente").style.display = erro
      ? "inline-block"
      : "none";
  }

  async function carregarRoteirosDoBanco() {
    try {
      var res = await window.Mazi.fetchComTimeout(
        API_BASE + "/api/roteiros/listar?empresa_id=" + EMPRESA_ID,
      );
      var data = await res.json();
      if (!res.ok)
        throw new Error(data.detail || "Erro ao consultar roteiros no banco.");
      var roteiros = data.roteiros || [];
      if (window.Mazi) {
        await window.Mazi.dbSubstituirStore("roteiros", roteiros);
        window.Mazi.construirIndices("roteiros", roteiros);
      }
    } catch (e) {
      // Roteiro e informacao complementar (aba "Roteiro" do modal) - se falhar,
      // nao trava a tela de estrutura, so fica sem essa aba preenchida.
      console.error("Falha ao carregar roteiros:", e);
    }
  }

  // Cache primeiro: ver o comentario equivalente em estoque.js.
  var tsDados = null;
  var dadosDoBanco = false;

  function exibirProdutos(produtos, ts) {
    aplicarDadosCarregados(produtos, [
      "Empresa: " + window.Mazi.empresaNome(),
      "Produtos carregados: " + produtos.length,
    ]);
    tsDados = ts;
    $("estrutura-uploadScreen").style.display = "none";
    $("estrutura-dashboard").style.display = "block";
    renderizarEstrutura();
  }

  async function carregarDoCache() {
    var c = await window.Mazi.cacheLer("estrutura");
    if (!c || dadosDoBanco || state.produtos.length) return;
    exibirProdutos(c.registros, c.ts);
    window.Mazi.cacheStatus(
      "estrutura-headerDate",
      c.ts,
      carregando ? "atualizando" : "ok",
    );
  }

  async function carregarDoBanco() {
    if (carregando) return;
    carregando = true;
    if (state.produtos.length)
      window.Mazi.cacheStatus("estrutura-headerDate", tsDados, "atualizando");
    else mostrarStatus("Consultando estrutura de produtos no banco...", false);
    try {
      var res = await window.Mazi.fetchComTimeout(
        API_BASE + "/api/estrutura/listar?empresa_id=" + EMPRESA_ID,
      );
      var data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Erro ao consultar o banco.");
      var produtos = data.produtos || [];
      var agora = Date.now();
      dadosDoBanco = true;
      exibirProdutos(produtos, agora);
      window.Mazi.cacheStatus("estrutura-headerDate", agora, "ok");
      if (window.Mazi) {
        try {
          await window.Mazi.dbSubstituirStore("estrutura", produtos);
          window.Mazi.cacheMarcar("estrutura", agora);
        } catch (e) {}
        window.Mazi.construirIndices("estrutura", produtos);
      }
      // Roteiro so preenche a aba "Roteiro" do modal: carrega depois de a
      // tela ja estar desenhada (antes a tela esperava por ele tambem).
      await carregarRoteirosDoBanco();
    } catch (e) {
      console.error(e);
      var msg = e && e.message ? e.message : String(e);
      if (state.produtos.length)
        window.Mazi.cacheStatus("estrutura-headerDate", tsDados, "erro", msg);
      else mostrarStatus("Erro ao consultar o banco: " + msg, true);
    } finally {
      carregando = false;
    }
  }

  function filtrar() {
    var termo = $("estrutura-busca").value.trim().toLowerCase();
    var filtrados = state.produtos.filter(function (p) {
      if (termo && state.buscaSoCodigo) {
        if (p.codigo.toLowerCase().indexOf(termo) === -1) return false;
      } else {
        var matchProduto = termo === "" || p.busca.indexOf(termo) !== -1;
        var matchComponente =
          termo !== "" &&
          p.componentes.some(function (c) {
            return (
              c.codigo.toLowerCase().indexOf(termo) !== -1 ||
              c.descricao.toLowerCase().indexOf(termo) !== -1
            );
          });
        if (!matchProduto && !matchComponente) return false;
      }
      if (state.filtroTipo === "F" && p.totalFabricados === 0) return false;
      if (state.filtroTipo === "C" && p.totalComprados === 0) return false;
      return true;
    });
    state.produtosFiltrados = filtrados;
    ordenarProdutos(filtrados);
    var totalPaginas = Math.max(
      1,
      Math.ceil(filtrados.length / state.itensPorPagina),
    );
    if (state.paginaAtual < 1) state.paginaAtual = 1;
    if (state.paginaAtual > totalPaginas) state.paginaAtual = totalPaginas;
    var inicio = (state.paginaAtual - 1) * state.itensPorPagina;
    var pagina = filtrados.slice(inicio, inicio + state.itensPorPagina);
    renderTabelaGrupos(pagina);
    renderPaginacao(filtrados.length);
  }

  function ordensDoProduto(p) {
    var mascaraIdProduto = p.mascaraItemIdP || "";
    return (M.MaziIndex.ordensPorItem.get(p.codigo) || []).filter(function (o) {
      return (o.mascaraId || "") === mascaraIdProduto;
    });
  }

  function ordenarProdutos(produtos) {
    var campo = state.sortCol;
    var dir = state.sortAsc ? 1 : -1;
    produtos.sort(function (a, b) {
      var va, vb;
      switch (campo) {
        case "codigo":
          va = a.codigo.toLowerCase();
          vb = b.codigo.toLowerCase();
          break;
        case "descricao":
          va = (a.descricao || "").toLowerCase();
          vb = (b.descricao || "").toLowerCase();
          break;
        case "unidade":
          va = (a.unidade || "").toLowerCase();
          vb = (b.unidade || "").toLowerCase();
          break;
        case "mascara":
          va = (a.mascara || "").toLowerCase();
          vb = (b.mascara || "").toLowerCase();
          break;
        case "comp":
          va = a.componentes.length;
          vb = b.componentes.length;
          break;
        case "ops":
          va = ordensDoProduto(a).length;
          vb = ordensDoProduto(b).length;
          break;
        default:
          va = a.codigo.toLowerCase();
          vb = b.codigo.toLowerCase();
      }
      if (typeof va === "string") return dir * va.localeCompare(vb, "pt-BR");
      return dir * (va - vb);
    });
  }

  function badgeTipoHtml(tipo) {
    if (tipo === "F")
      return '<span class="badge badge-f"><i class="fa-solid fa-industry"></i> Fabricado</span>';
    if (tipo === "C")
      return '<span class="badge badge-c"><i class="fa-solid fa-cart-shopping"></i> Comprado</span>';
    return (
      '<span class="badge" style="background:var(--bg);color:var(--text2);border:1px solid var(--border)">' +
      esc(tipo) +
      "</span>"
    );
  }

  // Fantasma e' do vinculo pai->filho (TCAD_EST_ITE.TP_ESTRUTURA = 'F'), nao do item.
  function badgeFantasmaHtml(fantasma) {
    return fantasma
      ? ' <span class="badge badge-fant" title="Fantasma neste vínculo: não gera necessidade nem desce na explosão do MRP"><i class="fa-solid fa-ghost"></i> Fantasma</span>'
      : "";
  }

  function renderTabelaGrupos(pagina) {
    var tbody = $("estrutura-tbodyGrupos");
    var termo = $("estrutura-busca").value.trim().toLowerCase();
    if (!pagina.length) {
      tbody.innerHTML =
        '<tr><td colspan="7" class="sem-resultado"><i class="fa-solid fa-inbox" style="font-size:28px;opacity:.5"></i><p style="margin-top:10px">Nenhum produto encontrado com os filtros atuais.</p></td></tr>';
      return;
    }
    var html = "";
    pagina.forEach(function (p) {
      var componenteEncontrado = null;
      if (termo && !state.buscaSoCodigo) {
        componenteEncontrado = p.componentes.find(function (c) {
          return (
            c.codigo.toLowerCase().indexOf(termo) !== -1 ||
            c.descricao.toLowerCase().indexOf(termo) !== -1
          );
        });
      }
      var roteiroLinha = M.MaziIndex.roteirosPorCodigo.get(p.codigo);
      var primeiraOperacao =
        roteiroLinha && roteiroLinha.operacoes.length
          ? roteiroLinha.operacoes[0]
          : null;
      var qtdOrdens = ordensDoProduto(p).length;
      html += '<tr class="linha-grupo" data-id="' + esc(p.id) + '">';
      html += '<td class="grupo-codigo">' + esc(p.codigo) + "</td>";
      html += "<td>" + esc(p.descricao);
      if (p.mascara) {
        html +=
          ' <span class="badge" title="Máscara/configuração" style="background:var(--bg);color:var(--text2);border:1px solid var(--border)">' +
          esc(p.mascara) +
          "</span>";
      }
      if (componenteEncontrado) {
        html +=
          '<div class="comp-hint"><i class="fa-solid fa-link"></i> Contém componente: <b>' +
          esc(componenteEncontrado.codigo) +
          "</b></div>";
      }
      html += "</td>";
      html += "<td>" + esc(p.unidade) + "</td>";
      html +=
        '<td class="text-right"><span class="contagem-chip">' +
        p.componentes.length +
        "</span></td>";
      html += '<td><div class="badges-mini" style="margin-top:0">';
      html +=
        '<span class="badge badge-f" style="font-size:11px"><i class="fa-solid fa-industry"></i> ' +
        p.totalFabricados +
        " Fab.</span>";
      html +=
        '<span class="badge badge-c" style="font-size:11px"><i class="fa-solid fa-cart-shopping"></i> ' +
        p.totalComprados +
        " Comp.</span>";
      html += "</div></td>";
      html +=
        "<td>" +
        (primeiraOperacao
          ? '<span class="badge badge-roteiro"><i class="fa-solid fa-route"></i> ' +
            esc(primeiraOperacao.operacao) +
            "</span>"
          : "&mdash;") +
        "</td>";
      html +=
        '<td class="text-right">' +
        (qtdOrdens
          ? '<span class="contagem-chip">' + qtdOrdens + "</span>"
          : "&mdash;") +
        "</td>";
      html += "</tr>";
    });
    tbody.innerHTML = html;
    document
      .querySelectorAll("#estrutura-resultadoTabela thead th[data-campo]")
      .forEach(function (th) {
        th.classList.remove("sorted-asc", "sorted-desc");
        if (th.dataset.campo === state.sortCol)
          th.classList.add(state.sortAsc ? "sorted-asc" : "sorted-desc");
      });
  }

  function renderPaginacao(total) {
    var totalPaginas = Math.max(1, Math.ceil(total / state.itensPorPagina));
    $("estrutura-pagInfo").textContent =
      "Página " +
      state.paginaAtual +
      " de " +
      totalPaginas +
      " (" +
      total +
      " produtos)";
    $("estrutura-btnPagAnterior").disabled = state.paginaAtual <= 1;
    $("estrutura-btnPagProxima").disabled = state.paginaAtual >= totalPaginas;
  }

  function painelAtivoId() {
    var tabAtivo = document.querySelector(
      "#estrutura-modalDetalheTabs .modal-tab.ativo",
    );
    return tabAtivo ? tabAtivo.dataset.painel : "estrutura-painelExplosao";
  }

  function linhaVoltarHtml() {
    return state.modalHistorico.length
      ? '<div class="modal-voltar-linha"><a href="#" class="link-modal-voltar"><i class="fa-solid fa-arrow-left"></i> Voltar</a></div>'
      : "";
  }

  function renderPainelExplosao(prod) {
    var html = linhaVoltarHtml();
    html +=
      '<div class="tabela-grupos-wrap"><table class="comp-tabela" style="border:none;border-radius:0;margin:0"><thead><tr><th>Código</th><th>Descrição</th><th>Unidade</th><th>Qtde</th><th>Tipo</th></tr></thead><tbody>';
    if (!prod.componentes.length) {
      html +=
        '<tr><td colspan="5" style="text-align:center;color:var(--text2);padding:20px">Nenhum componente</td></tr>';
    } else {
      prod.componentes.forEach(function (c) {
        var temEstrutura = state.produtos.some(function (p) {
          return p.codigo.toLowerCase() === c.codigo.toLowerCase();
        });
        html +=
          "<tr>" +
          '<td><a href="#" class="link-item-codigo" data-codigo="' +
          esc(c.codigo) +
          '" title="' +
          (temEstrutura
            ? "Ver estrutura deste item"
            : "Ver onde este item é usado") +
          '">' +
          esc(c.codigo) +
          "</a></td>" +
          "<td>" +
          esc(c.descricao) +
          "</td>" +
          "<td>" +
          esc(c.unidade) +
          "</td>" +
          "<td>" +
          c.quantidade +
          "</td>" +
          "<td>" +
          badgeTipoHtml(c.tipoItem) +
          badgeFantasmaHtml(c.fantasma) +
          "</td>" +
          "</tr>";
      });
    }
    html += "</tbody></table></div>";
    $("estrutura-painelExplosao").innerHTML = html;
  }

  function renderPainelImplosao(codigo) {
    var html = linhaVoltarHtml();
    var paisEncontrados = state.produtos.filter(function (p) {
      return p.componentes.some(function (c) {
        return c.codigo.toLowerCase() === codigo.toLowerCase();
      });
    });
    if (!paisEncontrados.length) {
      html +=
        '<div class="vazio-aviso">Este item não é componente de nenhum produto principal carregado.</div>';
    } else {
      html +=
        '<div class="tabela-grupos-wrap"><table class="comp-tabela" style="border:none;border-radius:0;margin:0"><thead><tr><th>Código</th><th>Descrição</th><th>Ação</th></tr></thead><tbody>';
      paisEncontrados.forEach(function (p) {
        html +=
          "<tr>" +
          '<td><a href="#" class="link-item-pai" data-id="' +
          esc(p.id) +
          '" title="Ver quem usa este item">' +
          esc(p.codigo) +
          "</a></td>" +
          "<td>" +
          esc(p.descricao) +
          "</td>" +
          '<td><button class="btn-header btn-ver-explosao-pai" data-id="' +
          esc(p.id) +
          '">Ver Estrutura</button></td>' +
          "</tr>";
      });
      html += "</tbody></table></div>";
    }
    $("estrutura-painelImplosao").innerHTML = html;
  }

  function renderPainelOrdens(prod) {
    var ordensItem = ordensDoProduto(prod)
      .slice()
      .sort(function (a, b) {
        return (b.dtFinalTs || 0) - (a.dtFinalTs || 0);
      });
    var html = "";
    if (!ordensItem.length) {
      html =
        '<div class="vazio-aviso">Nenhuma ordem de produção em aberto para este item.</div>';
    } else {
      html =
        '<div class="tabela-grupos-wrap"><table class="comp-tabela" style="border:none;border-radius:0;margin:0"><thead><tr><th>Nº Ordem</th><th>Situação</th><th class="text-right">Qtd. Pendente</th><th>Previsão</th></tr></thead><tbody>';
      ordensItem.forEach(function (o) {
        html +=
          "<tr><td>" +
          esc(o.numOrdem) +
          "</td><td>" +
          esc(o.situacao) +
          '</td><td class="text-right">' +
          Number(o.qtdePendente || 0).toLocaleString("pt-BR") +
          "</td><td>" +
          esc(o.dtFinal) +
          "</td></tr>";
      });
      html += "</tbody></table></div>";
    }
    $("estrutura-painelOrdens").innerHTML = html;
  }

  function renderPainelRoteiro(codigo) {
    var roteiroItem = M.MaziIndex.roteirosPorCodigo.get(codigo);
    var html = "";
    if (!M.MaziIndex.roteirosPorCodigo.size) {
      html =
        '<div class="vazio-aviso">Não foi possível carregar os roteiros de engenharia do banco.</div>';
    } else if (!roteiroItem || !roteiroItem.operacoes.length) {
      html =
        '<div class="vazio-aviso">Nenhum roteiro de engenharia cadastrado para este item.</div>';
    } else {
      html =
        '<div class="tabela-grupos-wrap"><table class="comp-tabela" style="border:none;border-radius:0;margin:0"><thead><tr><th>Seq.</th><th>Operação</th><th>Centro de Trabalho</th><th class="text-right">Tempo Padrão</th></tr></thead><tbody>';
      roteiroItem.operacoes.forEach(function (o) {
        html +=
          "<tr><td>" +
          esc(o.seq) +
          "</td><td>" +
          esc(o.operacao) +
          "</td><td>" +
          esc(o.centroTrabalho) +
          '</td><td class="text-right">' +
          Number(o.tempo || 0).toLocaleString("pt-BR") +
          (o.unidMed ? " " + esc(o.unidMed) : "") +
          "</td></tr>";
      });
      html += "</tbody></table></div>";
    }
    $("estrutura-painelRoteiro").innerHTML = html;
  }

  function explodirEstruturaCompletaParaImpressao(prod) {
    var alertasCiclo = [];
    var produtosPorCodigo = new Map();
    var produtosPorCodigoMascara = new Map();
    state.produtos.forEach(function (p) {
      if (!produtosPorCodigo.has(p.codigo)) produtosPorCodigo.set(p.codigo, p);
      produtosPorCodigoMascara.set(
        p.codigo + "|" + (p.mascaraItemIdP || ""),
        p,
      );
    });
    function resolverProduto(codigo, mascaraId) {
      mascaraId = mascaraId || "";
      var exato = produtosPorCodigoMascara.get(codigo + "|" + mascaraId);
      if (exato) return exato;
      return produtosPorCodigo.get(codigo);
    }
    function explodir(
      codigo,
      mascaraId,
      descricao,
      unidade,
      quantidade,
      tipoItem,
      fantasma,
      nivel,
      caminho,
    ) {
      var produto = resolverProduto(codigo, mascaraId);
      var ciclo = caminho.has(codigo);
      var nodo = {
        codigo: codigo,
        descricao: descricao || (produto && produto.descricao) || "",
        unidade: unidade || (produto && produto.unidade) || "",
        quantidade: quantidade,
        tipoItem: tipoItem || (produto ? "F" : "C"),
        fantasma: !!fantasma,
        nivel: nivel,
        ciclo: ciclo,
        filhos: [],
      };
      if (ciclo) {
        alertasCiclo.push(codigo);
        return nodo;
      }
      if (produto && produto.componentes && produto.componentes.length) {
        var novoCaminho = new Set(caminho);
        novoCaminho.add(codigo);
        produto.componentes.forEach(function (c) {
          nodo.filhos.push(
            explodir(
              c.codigo,
              c.mascaraIdFilho,
              c.descricao,
              c.unidade,
              c.quantidade,
              c.tipoItem,
              c.fantasma,
              nivel + 1,
              novoCaminho,
            ),
          );
        });
      }
      return nodo;
    }
    var raiz = explodir(
      prod.codigo,
      prod.mascaraItemIdP,
      prod.descricao,
      prod.unidade,
      1,
      "F",
      false,
      0,
      new Set(),
    );
    function achatar(nodo, fatorAcumulado, lista) {
      var qtdeAcumulada =
        Math.round(fatorAcumulado * nodo.quantidade * 10000) / 10000;
      lista.push({
        nivel: nodo.nivel,
        codigo: nodo.codigo,
        descricao: nodo.descricao,
        unidade: nodo.unidade,
        quantidadeUnit: nodo.quantidade,
        quantidadeAcumulada: qtdeAcumulada,
        tipoItem: nodo.tipoItem,
        fantasma: nodo.fantasma,
        ciclo: nodo.ciclo,
      });
      nodo.filhos.forEach(function (f) {
        achatar(f, qtdeAcumulada, lista);
      });
      return lista;
    }
    return { linhas: achatar(raiz, 1, []), alertasCiclo: alertasCiclo };
  }

  function imprimirEstruturaCompleta(prod) {
    if (!prod) return;
    var resultado = explodirEstruturaCompletaParaImpressao(prod);
    var linhas = resultado.linhas;
    var alertasCiclo = resultado.alertasCiclo;
    var linhasHtml = linhas
      .map(function (l) {
        var recuo = 14 * l.nivel;
        var tipoLabel =
          l.tipoItem === "F"
            ? "Fabricado"
            : l.tipoItem === "C"
              ? "Comprado"
              : l.tipoItem || "";
        if (l.fantasma) tipoLabel += " (Fantasma)";
        return (
          "<tr" +
          (l.ciclo ? ' style="color:#b91c1c;font-weight:700"' : "") +
          ">" +
          '<td style="padding-left:' +
          (10 + recuo) +
          'px">' +
          (l.nivel === 0 ? "" : "&#8627; ") +
          esc(l.codigo) +
          (l.ciclo ? " (estrutura circular — interrompido)" : "") +
          "</td>" +
          "<td>" +
          esc(l.descricao) +
          "</td>" +
          "<td>" +
          esc(l.unidade) +
          "</td>" +
          '<td style="text-align:right">' +
          l.quantidadeUnit +
          "</td>" +
          '<td style="text-align:right">' +
          l.quantidadeAcumulada +
          "</td>" +
          "<td>" +
          esc(tipoLabel) +
          "</td>" +
          "</tr>"
        );
      })
      .join("");
    var agora = new Date().toLocaleString("pt-BR");
    var html =
      "<!doctype html><html lang='pt-BR'><head><meta charset='UTF-8'><title>Estrutura — " +
      esc(prod.codigo) +
      "</title><style>" +
      "@page{size:A4;margin:15mm}" +
      "body{font-family:Arial,Helvetica,sans-serif;color:#111;font-size:11px}" +
      "h1{font-size:15px;margin:0 0 2px 0}" +
      ".sub{color:#555;font-size:11px;margin-bottom:14px}" +
      "table{width:100%;border-collapse:collapse}" +
      "th,td{border-bottom:1px solid #ddd;padding:5px 6px;text-align:left}" +
      "th{background:#f2f2f2;font-size:10px;text-transform:uppercase;letter-spacing:.03em}" +
      ".aviso{background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;padding:8px 10px;border-radius:4px;margin-bottom:12px;font-size:11px;-webkit-print-color-adjust:exact;print-color-adjust:exact}" +
      "</style></head><body>" +
      "<h1>Estrutura completa — " +
      esc(prod.codigo) +
      " — " +
      esc(prod.descricao) +
      "</h1>" +
      "<div class='sub'>Todos os níveis · Gerado em " +
      agora +
      " · " +
      linhas.length +
      " item(ns)</div>" +
      (alertasCiclo.length
        ? "<div class='aviso'>Estrutura circular detectada em: " +
          esc(alertasCiclo.join(", ")) +
          ". A explosão desses ramos foi interrompida pra evitar loop infinito.</div>"
        : "") +
      "<table><thead><tr><th>Código</th><th>Descrição</th><th>Unid.</th><th>Qtde/pai</th><th>Qtde acum.</th><th>Tipo</th></tr></thead><tbody>" +
      linhasHtml +
      "</tbody></table></body></html>";
    var janela = window.open("", "_blank");
    if (!janela) {
      alert(
        "O navegador bloqueou a janela de impressão. Permita pop-ups pra este site e tente novamente.",
      );
      return;
    }
    janela.document.open();
    janela.document.write(html);
    janela.document.close();
    janela.onload = function () {
      janela.focus();
      janela.print();
    };
  }

  function abrirModalProduto(id, manterHistorico, painelPadrao) {
    var prod = state.produtos.find(function (p) {
      return String(p.id) === String(id);
    });
    if (!prod) return;
    if (!manterHistorico) state.modalHistorico = [];
    state.modalAtualId = prod.id;
    $("estrutura-modalDetalheTitulo").innerHTML =
      '<i class="fa-solid fa-cubes" style="color:var(--accent)"></i> ' +
      esc(prod.codigo) +
      " &mdash; " +
      esc(prod.descricao);
    renderPainelExplosao(prod);
    renderPainelImplosao(prod.codigo);
    renderPainelOrdens(prod);
    renderPainelRoteiro(prod.codigo);
    var painelAlvo = painelPadrao || "estrutura-painelExplosao";
    document
      .querySelectorAll("#estrutura-modalDetalheTabs .modal-tab")
      .forEach(function (t) {
        t.classList.toggle("ativo", t.dataset.painel === painelAlvo);
      });
    document
      .querySelectorAll("#estrutura-modalDetalhe .modal-painel")
      .forEach(function (p) {
        p.classList.toggle("ativo", p.id === painelAlvo);
      });
    $("estrutura-modalDetalhe").classList.add("aberto");
  }

  function abrirComponente(codigo) {
    var prod = state.produtos.find(function (p) {
      return p.codigo.toLowerCase() === codigo.toLowerCase();
    });
    if (prod) {
      state.modalHistorico.push({
        id: state.modalAtualId,
        painel: painelAtivoId(),
      });
      abrirModalProduto(prod.id, true);
    } else {
      abrirOndeUsado(codigo);
    }
  }

  function abrirOndeUsado(codigoComponente) {
    $("estrutura-modalDetalhe").classList.remove("aberto");
    var paisEncontrados = state.produtos.filter(function (p) {
      return p.componentes.some(function (c) {
        return c.codigo.toLowerCase() === codigoComponente.toLowerCase();
      });
    });
    renderModalOndeUsado(codigoComponente, paisEncontrados);
  }

  function renderModalOndeUsado(codigo, listaPais) {
    $("estrutura-modalOndeUsadoTitulo").innerHTML =
      '<i class="fa-solid fa-link" style="color:var(--accent)"></i> Onde o item <b>' +
      esc(codigo) +
      "</b> é usado";
    var html = "";
    if (!listaPais.length) {
      html =
        '<p style="text-align:center;color:var(--text2);padding:20px;">Este item não é componente de nenhum produto principal carregado.</p>';
    } else {
      html =
        '<div class="tabela-grupos-wrap"><table class="comp-tabela" style="border:none;border-radius:0;margin:0"><thead><tr><th>Produto Pai (Código)</th><th>Descrição do Pai</th><th>Ação</th></tr></thead><tbody>';
      listaPais.forEach(function (p) {
        html +=
          "<tr>" +
          "<td>" +
          esc(p.codigo) +
          "</td>" +
          "<td>" +
          esc(p.descricao) +
          "</td>" +
          '<td><button class="btn-header btn-ver-pai" data-id="' +
          p.id +
          '">Ver Estrutura</button></td>' +
          "</tr>";
      });
      html += "</tbody></table></div>";
    }
    $("estrutura-modalOndeUsadoBody").innerHTML = html;
    $("estrutura-modalOndeUsado").classList.add("aberto");
  }

  function montar() {
    M = window.Mazi;
    $("estrutura-btnReset").addEventListener("click", carregarDoBanco);
    $("estrutura-btnTentarNovamente").addEventListener(
      "click",
      carregarDoBanco,
    );
    var filtrarComDebounce = debounce(function () {
      state.paginaAtual = 1;
      filtrar();
    }, 300);
    $("estrutura-busca").addEventListener("input", filtrarComDebounce);
    $("estrutura-toggleSoCodigo").addEventListener("click", function () {
      state.buscaSoCodigo = !state.buscaSoCodigo;
      this.classList.toggle("ativo", state.buscaSoCodigo);
      $("estrutura-busca").placeholder = state.buscaSoCodigo
        ? "Buscar só no código..."
        : "";
      state.paginaAtual = 1;
      filtrar();
    });
    document
      .querySelectorAll("#janela-estrutura .atalhos .atalho")
      .forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.filtroTipo = btn.dataset.tipo;
          document
            .querySelectorAll("#janela-estrutura .atalhos .atalho")
            .forEach(function (b) {
              b.classList.remove("ativo");
            });
          btn.classList.add("ativo");
          state.paginaAtual = 1;
          filtrar();
        });
      });
    $("estrutura-btnPagAnterior").addEventListener("click", function () {
      state.paginaAtual--;
      filtrar();
      $("estrutura-resultadoTabela").scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
    $("estrutura-btnPagProxima").addEventListener("click", function () {
      state.paginaAtual++;
      filtrar();
      $("estrutura-resultadoTabela").scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
    $("estrutura-selectItensPorPagina").addEventListener(
      "change",
      function (e) {
        state.itensPorPagina = Number(e.target.value);
        state.paginaAtual = 1;
        filtrar();
      },
    );
    $("estrutura-tbodyGrupos").addEventListener("click", function (e) {
      var linha = e.target.closest("tr.linha-grupo");
      if (linha) abrirModalProduto(linha.dataset.id);
    });
    document
      .querySelectorAll("#estrutura-resultadoTabela thead th[data-campo]")
      .forEach(function (th) {
        th.addEventListener("click", function () {
          var campo = th.dataset.campo;
          if (state.sortCol === campo) {
            state.sortAsc = !state.sortAsc;
          } else {
            state.sortCol = campo;
            state.sortAsc = true;
          }
          state.paginaAtual = 1;
          filtrar();
        });
      });
    $("estrutura-fecharModalDetalhe").addEventListener("click", function () {
      $("estrutura-modalDetalhe").classList.remove("aberto");
    });
    $("estrutura-btnImprimirEstrutura").addEventListener("click", function () {
      var prod = state.produtos.find(function (p) {
        return String(p.id) === String(state.modalAtualId);
      });
      imprimirEstruturaCompleta(prod);
    });
    $("estrutura-modalDetalhe").addEventListener("click", function (e) {
      if (e.target === e.currentTarget)
        e.currentTarget.classList.remove("aberto");
    });
    document
      .querySelectorAll("#estrutura-modalDetalheTabs .modal-tab")
      .forEach(function (tab) {
        tab.addEventListener("click", function () {
          document
            .querySelectorAll("#estrutura-modalDetalheTabs .modal-tab")
            .forEach(function (t) {
              t.classList.remove("ativo");
            });
          tab.classList.add("ativo");
          document
            .querySelectorAll("#estrutura-modalDetalhe .modal-painel")
            .forEach(function (p) {
              p.classList.remove("ativo");
            });
          $(tab.dataset.painel).classList.add("ativo");
        });
      });
    $("estrutura-modalDetalheBody").addEventListener("click", function (e) {
      var link = e.target.closest(".link-item-codigo");
      if (link) {
        e.preventDefault();
        abrirComponente(link.dataset.codigo);
        return;
      }
      var linkPai = e.target.closest(".link-item-pai");
      if (linkPai) {
        e.preventDefault();
        state.modalHistorico.push({
          id: state.modalAtualId,
          painel: painelAtivoId(),
        });
        abrirModalProduto(linkPai.dataset.id, true, "estrutura-painelImplosao");
        return;
      }
      var btnVerPai = e.target.closest(".btn-ver-explosao-pai");
      if (btnVerPai) {
        e.preventDefault();
        state.modalHistorico.push({
          id: state.modalAtualId,
          painel: painelAtivoId(),
        });
        abrirModalProduto(
          btnVerPai.dataset.id,
          true,
          "estrutura-painelExplosao",
        );
        return;
      }
      var voltar = e.target.closest(".link-modal-voltar");
      if (voltar) {
        e.preventDefault();
        var anterior = state.modalHistorico.pop();
        if (anterior)
          abrirModalProduto(
            anterior.id,
            state.modalHistorico.length > 0,
            anterior.painel,
          );
      }
    });
    $("estrutura-fecharModalOndeUsado").addEventListener("click", function () {
      $("estrutura-modalOndeUsado").classList.remove("aberto");
    });
    $("estrutura-modalOndeUsado").addEventListener("click", function (e) {
      if (e.target === e.currentTarget)
        e.currentTarget.classList.remove("aberto");
    });
    $("estrutura-modalOndeUsadoBody").addEventListener("click", function (e) {
      var btn = e.target.closest(".btn-ver-pai");
      if (btn) {
        $("estrutura-modalOndeUsado").classList.remove("aberto");
        abrirModalProduto(btn.dataset.id);
      }
    });
    $("estrutura-btnInfo").addEventListener("click", function () {
      var linhas = state.linhas || [];
      if (!linhas.length) {
        $("estrutura-modalInfoBody").innerHTML =
          '<p style="color:var(--text2)">Nenhuma informação disponível.</p>';
      } else {
        var html = "";
        linhas.forEach(function (t) {
          html += '<div class="info-linha">' + esc(t) + "</div>";
        });
        $("estrutura-modalInfoBody").innerHTML = html;
      }
      $("estrutura-modalInfo").classList.add("aberto");
    });
    $("estrutura-fecharModalInfo").addEventListener("click", function () {
      $("estrutura-modalInfo").classList.remove("aberto");
    });
    $("estrutura-modalInfo").addEventListener("click", function (e) {
      if (e.target === e.currentTarget)
        e.currentTarget.classList.remove("aberto");
    });
    carregarDoBanco();
    carregarDoCache();
  }

  function ativar() {
    if (state.produtos.length) {
      filtrar();
    }
  }

  function desativar() {
    $("estrutura-modalDetalhe").classList.remove("aberto");
    $("estrutura-modalOndeUsado").classList.remove("aberto");
    $("estrutura-modalInfo").classList.remove("aberto");
  }

  return {
    montar: montar,
    ativar: ativar,
    desativar: desativar,
    recarregar: carregarDoBanco,
  };
})();

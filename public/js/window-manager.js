(function () {
  window.Janelas = window.Janelas || {};
  var TITULOS = {
    estoque: "Estoque",
    analiseordens: "Análise de Ordens",
    ordens: "Ordens de Produção",
    pdcompra: "Pedidos de Compra",
    pdvenda: "Pedidos de Venda",
    estrutura: "Estrutura",
    cargamaquina: "Carga Máquina",
    relatorios: "Relatórios",
    config: "Configurações",
  };
  var WindowManager = {
    atual: null,
    ativarJanela: function (nome) {
      if (!document.getElementById("janela-" + nome)) return;
      if (this.atual === nome) return;
      var anterior = this.atual;
      document.querySelectorAll(".janela").forEach(function (el) {
        el.style.display = "none";
      });
      var alvo = document.getElementById("janela-" + nome);
      alvo.style.display = "block";
      var mod = window.Janelas[nome];
      if (mod) {
        if (!mod._montado && typeof mod.montar === "function") {
          mod.montar();
          mod._montado = true;
        }
        if (typeof mod.ativar === "function") mod.ativar();
      }
      if (anterior && anterior !== nome && window.Janelas[anterior] && typeof window.Janelas[anterior].desativar === "function") {
        window.Janelas[anterior].desativar();
      }
      this.atual = nome;
      localStorage.setItem("mazi_janela_atual", nome);
      document.title = TITULOS[nome] || "Gerenciador MAZI";
      atualizarSidebarAtiva(nome);
    },
  };
  window.WindowManager = WindowManager;
  function atualizarSidebarAtiva(nome) {
    document.querySelectorAll(".sidebar-item").forEach(function (btn) {
      btn.classList.toggle("ativo", btn.dataset.janela === nome);
    });
  }
  async function atualizarBadges() {
    if (!window.Mazi) return;
    var tipos = {
      estoque: "estoque",
      ordens: "ordens",
      estrutura: "estrutura",
      pdvenda: "pedidosVenda",
      pdcompra: "pedidosCompra",
      cargamaquina: "cargaMaquinaSnapshot",
    };
    // janelas sem carga de dados: sempre prontas (bolinha verde fixa)
    ["relatorios", "config"].forEach(function (n) {
      var d = document.getElementById("dot-" + n);
      if (d) d.classList.add("carregado");
    });
    for (var nomeJanela in tipos) {
      var dot = document.getElementById("dot-" + nomeJanela);
      if (!dot) continue;
      try {
        var tem = await window.Mazi.storeTemDados(tipos[nomeJanela]);
        dot.classList.toggle("carregado", !!tem);
      } catch (e) {}
    }
  }
  window.atualizarBadgesSidebar = atualizarBadges;
  document.querySelectorAll(".sidebar-item").forEach(function (btn) {
    btn.addEventListener("click", function () {
      WindowManager.ativarJanela(btn.dataset.janela);
    });
  });
  var appShell = document.getElementById("appShell");
  var btnToggle = document.getElementById("btnToggleSidebar");
  var ESTADO_KEY = "mazi_menu_estado";
  if (localStorage.getItem(ESTADO_KEY) === "retraido") appShell.classList.add("retraido");
  btnToggle.addEventListener("click", function () {
    appShell.classList.toggle("retraido");
    localStorage.setItem(ESTADO_KEY, appShell.classList.contains("retraido") ? "retraido" : "expandido");
  });
  (function () {
    var trigger = document.getElementById("contatoTrigger");
    var popover = document.getElementById("contatoPopover");
    if (!trigger || !popover) return;
    trigger.addEventListener("click", function (e) {
      e.stopPropagation();
      popover.hidden = !popover.hidden;
    });
    trigger.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        popover.hidden = !popover.hidden;
      }
    });
    document.addEventListener("click", function (e) {
      if (!popover.hidden && !popover.contains(e.target) && e.target !== trigger) {
        popover.hidden = true;
      }
    });
  })();
  (function () {
    function textoCelula(tr, idx) {
      var td = tr.children[idx];
      return td ? td.textContent.trim() : "";
    }
    function valorNumerico(texto) {
      if (texto === "" || texto === "—" || texto === "-") return null;
      var limpo = texto.replace(/[^\d,.-]/g, "");
      if (limpo.indexOf(",") !== -1) limpo = limpo.replace(/\./g, "").replace(",", ".");
      var n = parseFloat(limpo);
      return isNaN(n) ? null : n;
    }
    document.addEventListener("click", function (e) {
      var th = e.target.closest(".comp-tabela th, .apont-tabela th");
      if (!th) return;
      var table = th.closest("table");
      var tbody = table && table.querySelector("tbody");
      if (!tbody) return;
      var headers = Array.prototype.slice.call(th.parentElement.children);
      var col = headers.indexOf(th);
      if (col === -1) return;
      var numerico = th.classList.contains("text-right");
      var asc = table.dataset.sortCol === String(col) ? table.dataset.sortAsc !== "true" : true;
      var linhas = Array.prototype.slice.call(tbody.querySelectorAll("tr"));
      linhas.sort(function (a, b) {
        var ta = textoCelula(a, col);
        var tb = textoCelula(b, col);
        if (numerico) {
          var va = valorNumerico(ta);
          var vb = valorNumerico(tb);
          if (va === null && vb === null) return 0;
          if (va === null) return 1;
          if (vb === null) return -1;
          return asc ? va - vb : vb - va;
        }
        return asc ? ta.localeCompare(tb, "pt-BR") : tb.localeCompare(ta, "pt-BR");
      });
      linhas.forEach(function (tr) {
        tbody.appendChild(tr);
      });
      table.dataset.sortCol = col;
      table.dataset.sortAsc = asc;
      headers.forEach(function (h, i) {
        h.classList.remove("sorted-asc", "sorted-desc");
        if (i === col) h.classList.add(asc ? "sorted-asc" : "sorted-desc");
      });
    });
  })();
  // Auto-atualizacao: a cada 30 min recarrega do banco (mesmo efeito do botao
  // "Atualizar") as janelas de carga em massa que ja foram abertas nesta
  // sessao. As que ainda nao foram abertas nao precisam: o montar() delas ja
  // busca do banco na primeira abertura. Roda uma janela por vez (await), pra
  // nao disparar as 5 consultas pesadas juntas no Oracle. Com a aba do
  // navegador escondida, adia ate o usuario voltar (uma unica vez, mesmo que
  // varios ciclos tenham passado). Cada carregarDoBanco ja ignora a chamada se
  // aquela janela estiver no meio de uma carga (flag "carregando").
  var AUTO_REFRESH_MS = 30 * 60 * 1000;
  var JANELAS_AUTO_REFRESH = ["estoque", "ordens", "estrutura", "pdvenda", "pdcompra"];
  var autoRefreshPendente = false;
  var autoRefreshRodando = false;
  async function autoRefresh() {
    if (document.hidden) {
      autoRefreshPendente = true;
      return;
    }
    if (autoRefreshRodando) return;
    autoRefreshRodando = true;
    autoRefreshPendente = false;
    try {
      for (var i = 0; i < JANELAS_AUTO_REFRESH.length; i++) {
        var mod = window.Janelas[JANELAS_AUTO_REFRESH[i]];
        if (!mod || !mod._montado || typeof mod.recarregar !== "function") continue;
        try {
          await mod.recarregar();
        } catch (e) {
          console.error("[auto-refresh] " + JANELAS_AUTO_REFRESH[i], e);
        }
      }
    } finally {
      autoRefreshRodando = false;
    }
  }
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && autoRefreshPendente) autoRefresh();
  });
  // Mostra ate quando vao os dados do ERP e avisa se a base parou de receber movimento.
  // Falha na consulta nao vira alerta: a tela so deixa de mostrar a data.
  async function atualizarDataDadosErp() {
    var M = window.Mazi;
    var dataEl = document.getElementById("erpDadosData");
    var avisoEl = document.getElementById("erpDadosAviso");
    if (!M || !dataEl || !avisoEl) return;
    try {
      var resp = await M.fetchComTimeout("/api/erp/ultimo-dado?empresa_id=" + encodeURIComponent(M.empresaId()));
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      var d = await resp.json();
      if (!d.ultimoDado) throw new Error("sem dados");
      var dataBr = d.ultimoDado.split("-").reverse().join("/");
      dataEl.textContent = "Dados do ERP até " + dataBr;
      dataEl.classList.toggle("alerta", !!d.alerta);
      dataEl.hidden = false;
      avisoEl.textContent = d.alerta ? "Atenção: o último movimento do ERP nesta base é de " + dataBr + " (há " + d.diasSemDado + " dias). Saldos, atrasos e cálculos podem estar desatualizados." : "";
      avisoEl.hidden = !d.alerta;
    } catch (e) {
      console.warn("[dados do ERP] " + e.message);
      dataEl.hidden = true;
      avisoEl.hidden = true;
    }
  }
  function iniciarShell() {
    var JANELAS_VALIDAS = ["estoque", "analiseordens", "ordens", "estrutura", "cargamaquina", "pdvenda", "pdcompra", "relatorios", "config"];
    var salva = localStorage.getItem("mazi_janela_atual");
    var inicial = salva && JANELAS_VALIDAS.indexOf(salva) !== -1 ? salva : "estoque";
    WindowManager.ativarJanela(inicial);
    atualizarBadges();
    setInterval(autoRefresh, AUTO_REFRESH_MS);
    atualizarDataDadosErp();
    setInterval(atualizarDataDadosErp, AUTO_REFRESH_MS);
  }
  window.iniciarShell = iniciarShell;
})();

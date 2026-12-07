window.LoginFocco = (function () {
  "use strict";
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:8000" : "";
  var CHAVE = "mazi_focco_sessao";
  var CHAVE_ULTIMO = "mazi_focco_ultimo_login";
  var sessao = lerSessao();
  var modalPronto = null;
  var pendente = null;
  var resolverModal = null;
  var chips = [];
  var timerChips = null;
  function $(id) {
    return document.getElementById(id);
  }
  function lerSessao() {
    try {
      var s = JSON.parse(sessionStorage.getItem(CHAVE) || "null");
      if (s && s.token && s.exp > Date.now()) return s;
    } catch (e) {}
    return null;
  }
  function gravarSessao(s) {
    sessao = s;
    try {
      if (s) sessionStorage.setItem(CHAVE, JSON.stringify(s));
      else sessionStorage.removeItem(CHAVE);
    } catch (e) {}
    atualizarChips();
  }
  function ativa() {
    if (sessao && sessao.exp <= Date.now()) gravarSessao(null);
    return !!sessao;
  }
  function carregarModal() {
    if (!modalPronto) {
      modalPronto = fetch(API_BASE + "/api/login-focco/modal", { cache: "no-store" })
        .then(function (r) {
          if (!r.ok) throw new Error("Não foi possível carregar a tela de login (" + r.status + ").");
          return r.text();
        })
        .then(function (html) {
          var d = document.createElement("div");
          d.innerHTML = html;
          while (d.firstChild) document.body.appendChild(d.firstChild);
          ligarModal();
        })
        .catch(function (e) {
          modalPronto = null;
          throw e;
        });
    }
    return modalPronto;
  }
  function erroModal(t) {
    $("focco-loginErro").textContent = t || "";
  }
  function fecharModal(valor) {
    $("focco-modalLogin").classList.remove("show");
    $("focco-senha").value = "";
    var r = resolverModal;
    resolverModal = null;
    pendente = null;
    if (r) r(valor);
  }
  function ligarModal() {
    $("focco-fecharLogin").addEventListener("click", function () {
      fecharModal(null);
    });
    $("focco-modalLogin").addEventListener("click", function (ev) {
      if (ev.target === this) fecharModal(null);
    });
    $("focco-formLogin").addEventListener("submit", entrar);
  }
  async function entrar(ev) {
    ev.preventDefault();
    var usuario = $("focco-usuario").value.trim();
    var senha = $("focco-senha").value;
    if (!usuario || !senha) return erroModal("Informe usuário e senha.");
    var btn = $("focco-btnEntrar");
    btn.disabled = !0;
    erroModal("");
    try {
      var res = await window.Mazi.fetchComTimeout(API_BASE + "/api/login-focco", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ usuario: usuario, senha: senha }),
        timeoutMs: 30000,
      });
      var j = await res.json().catch(function () {
        return {};
      });
      if (!res.ok) {
        erroModal(j.detail || "Erro " + res.status + " ao entrar.");
        $("focco-senha").value = "";
        $("focco-senha").focus();
        return;
      }
      try {
        localStorage.setItem(CHAVE_ULTIMO, j.login || usuario);
      } catch (e) {}
      gravarSessao({ token: j.token, login: j.login, nome: j.nome, exp: Date.now() + (j.ttlSegundos || 7200) * 1000 });
      fecharModal(sessao);
    } catch (e) {
      erroModal(e && e.isTimeout ? "O servidor demorou a responder." : "Não foi possível falar com o servidor.");
    } finally {
      btn.disabled = !1;
    }
  }
  function garantir(opcoes) {
    if (ativa()) return Promise.resolve(sessao);
    if (pendente) return pendente;
    opcoes = opcoes || {};
    pendente = carregarModal()
      .then(function () {
        return new Promise(function (resolve) {
          resolverModal = resolve;
          $("focco-loginTitulo").textContent = opcoes.titulo || "Login do Focco";
          $("focco-loginTexto").textContent = opcoes.texto || "Entre com seu usuário e senha do FoccoERP.";
          erroModal("");
          var ultimo = "";
          try {
            ultimo = localStorage.getItem(CHAVE_ULTIMO) || "";
          } catch (e) {}
          $("focco-usuario").value = ultimo;
          $("focco-senha").value = "";
          $("focco-modalLogin").classList.add("show");
          setTimeout(function () {
            $(ultimo ? "focco-senha" : "focco-usuario").focus();
          }, 50);
        });
      })
      .catch(function (e) {
        pendente = null;
        throw e;
      });
    return pendente;
  }
  function abrirTela(fn, opcoes) {
    garantir(opcoes)
      .then(function (s) {
        if (s) fn();
      })
      .catch(function (e) {
        window.alert((e && e.message) || "Não foi possível abrir o login.");
      });
  }
  async function fetchAutenticado(url, opcoes, repetiu) {
    var s = await garantir();
    if (!s) {
      var e = new Error("Login cancelado.");
      e.cancelado = !0;
      throw e;
    }
    var o = Object.assign({}, opcoes || {});
    o.headers = Object.assign({}, o.headers || {}, { "X-Focco-Token": s.token });
    var res = await window.Mazi.fetchComTimeout(url, o);
    if (res.status === 401 && !repetiu) {
      gravarSessao(null);
      return fetchAutenticado(url, opcoes, !0);
    }
    return res;
  }
  function sair() {
    var token = sessao && sessao.token;
    gravarSessao(null);
    if (token) {
      fetch(API_BASE + "/api/login-focco/sair", { method: "POST", headers: { "X-Focco-Token": token } }).catch(function () {});
    }
  }
  function restante() {
    var min = Math.max(0, Math.floor((sessao.exp - Date.now()) / 60000));
    return Math.floor(min / 60) + "h" + String(min % 60).padStart(2, "0");
  }
  function desenharChip(c) {
    if (!ativa()) {
      c.el.className = "focco-chip focco-expirada";
      c.el.innerHTML = '<i class="fa-solid fa-user-lock"></i> Sessão encerrada <small>(faça login ao gravar)</small>';
      return;
    }
    c.el.className = "focco-chip";
    c.el.innerHTML = '<i class="fa-solid fa-user-check"></i> <b></b> <small></small> <button type="button" class="focco-sair">Sair</button>';
    c.el.querySelector("b").textContent = sessao.login;
    c.el.querySelector("small").textContent = "· " + restante();
    c.el.title = (sessao.nome || sessao.login) + " — sessão do Focco vale por mais " + restante();
  }
  function atualizarChips() {
    chips.forEach(desenharChip);
  }
  function chip(el, aoSair) {
    var c = { el: el, aoSair: aoSair };
    chips.push(c);
    el.addEventListener("click", function (ev) {
      if (!ev.target.closest(".focco-sair")) return;
      sair();
      if (c.aoSair) c.aoSair();
    });
    if (!timerChips) timerChips = setInterval(atualizarChips, 30000);
    desenharChip(c);
  }
  return {
    garantir: garantir,
    abrirTela: abrirTela,
    fetch: fetchAutenticado,
    chip: chip,
    sair: sair,
    login: function () {
      return ativa() ? sessao.login : "";
    },
    nome: function () {
      return ativa() ? sessao.nome : "";
    },
  };
})();

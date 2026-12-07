(function () {
  "use strict";
  var $ = function (id) {
    return document.getElementById(id);
  };
  var dados = [];
  var sort = { k: "emissaoIso", dir: -1 };
  var empresa = 1;
  var tokenReq = 0;
  var controleMapa = {};

  function aplicarControle() {
    dados.forEach(function (o) {
      var c = controleMapa[o.numOrdem] || {};
      o.pcp = c.pcp && c.pcp.em ? "1" : "";
    });
  }
  // Check "PCP" do Controle de Ordens (somente leitura)
  function buscarControle(meu) {
    return fetch("/api/controle-ordens?empresa_id=" + encodeURIComponent(empresa), { cache: "no-store" })
      .then(function (r) {
        return r.ok ? r.json() : /** @type {any} */ ({});
      })
      .then(function (j) {
        if (meu !== tokenReq) return;
        controleMapa = j.ordens || {};
        aplicarControle();
        desenhar();
      })
      .catch(function () {});
  }

  function lerEmpresa() {
    try {
      var p = new URLSearchParams(location.search).get("empresa");
      if (p && +p > 0) return +p;
      var v = localStorage.getItem("mazi_empresa_id");
      if (v && +v > 0) return +v;
    } catch (e) {}
    return 1;
  }
  function salvarEmpresa(v) {
    try {
      localStorage.setItem("mazi_empresa_id", String(v));
    } catch (e) {}
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      }[c];
    });
  }
  function norm(s) {
    return String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "");
  }

  function filtrados() {
    var termo = norm($("q").value.trim());
    var tipo = $("tipo").value;
    var lista = dados.filter(function (o) {
      if (tipo && o.tipoOrdem !== tipo) return false;
      if (!termo) return true;
      return norm(o.numOrdem + " " + o.codItem + " " + o.descricao + " " + o.usuarioCompleto).indexOf(termo) >= 0;
    });
    var k = sort.k,
      d = sort.dir;
    lista.sort(function (a, b) {
      var x = a[k],
        y = b[k];
      var r =
        typeof x === "number" && typeof y === "number"
          ? x - y
          : String(x).localeCompare(String(y), "pt-BR", {
              numeric: true,
            });
      if (r === 0 && k !== "emissaoIso") r = String(a.emissaoIso).localeCompare(String(b.emissaoIso));
      return r * d;
    });
    return lista;
  }

  function desenhar() {
    var lista = filtrados();
    $("stat").textContent = lista.length + " de " + dados.length + " ordens";
    document.querySelectorAll("th").forEach(function (th) {
      var on = th.dataset.k === sort.k;
      th.classList.toggle("on", on);
      th.querySelector(".ar").textContent = on ? (sort.dir > 0 ? "▲" : "▼") : "";
    });
    if (!lista.length) {
      $("tb").innerHTML = '<tr><td colspan="8" class="msg">Nenhuma ordem encontrada.</td></tr>';
      return;
    }
    var h = [];
    for (var i = 0; i < lista.length; i++) {
      var o = lista[i];
      h.push(
        '<tr><td><span class="tag ' +
          esc(o.tipoOrdem) +
          '">' +
          esc(o.tipoOrdem) +
          "</span></td>" +
          '<td class="num">' +
          esc(o.numOrdem) +
          "</td>" +
          '<td class="cod">' +
          esc(o.codItem) +
          "</td>" +
          '<td class="desc">' +
          esc(o.descricao) +
          "</td>" +
          "<td>" +
          esc(o.dtEmissao) +
          "</td>" +
          "<td>" +
          esc(o.hrEmissao) +
          "</td>" +
          '<td title="' +
          esc(o.usuarioCompleto) +
          '">' +
          esc(o.usuario) +
          "</td>" +
          (o.pcp ? '<td class="pcp-ok" title="Enviada pelo PCP">\u2714</td>' : "<td></td>") +
          "</tr>",
      );
    }
    $("tb").innerHTML = h.join("");
  }

  function carregar() {
    var meu = ++tokenReq;
    var btn = $("rec");
    btn.disabled = true;
    $("atu").textContent = "Atualizando…";
    fetch("/api/ordens-producao/abertas-emissao?empresa_id=" + encodeURIComponent(empresa), { cache: "no-store" })
      .then(function (r) {
        return r
          .json()
          .catch(function () {
            return {};
          })
          .then(function (j) {
            if (!r.ok) throw new Error(j.detail || "Erro " + r.status);
            return j;
          });
      })
      .then(function (j) {
        if (meu !== tokenReq) return;
        dados = j.ordens || [];
        aplicarControle();
        buscarControle(meu);
        $("atu").textContent = "Atualizado às " + new Date().toLocaleTimeString("pt-BR");
        desenhar();
      })
      .catch(function (e) {
        if (meu !== tokenReq) return;
        $("atu").textContent = "";
        if (!dados.length) {
          $("tb").innerHTML = '<tr><td colspan="8" class="msg err">Não foi possível carregar: ' + esc(e.message) + "</td></tr>";
        } else {
          $("atu").textContent = "Falha ao atualizar (" + e.message + "), mostrando dados anteriores.";
        }
      })
      .then(function () {
        if (meu === tokenReq) btn.disabled = false;
      });
  }

  function carregarEmpresas() {
    fetch("/api/empresas")
      .then(function (r) {
        return r.ok ? r.json() : [];
      })
      .then(function (lista) {
        if (!Array.isArray(lista) || !lista.length) lista = [{ id: empresa, nome: "Empresa " + empresa }];
        $("emp").innerHTML = lista
          .map(function (e) {
            return '<option value="' + esc(e.id) + '"' + (e.id === empresa ? " selected" : "") + ">" + esc(e.nome || "Empresa " + e.id) + "</option>";
          })
          .join("");
      })
      .catch(function () {
        $("emp").innerHTML = '<option value="' + empresa + '">Empresa ' + empresa + "</option>";
      });
  }

  empresa = lerEmpresa();
  document.querySelectorAll("th").forEach(function (th) {
    th.addEventListener("click", function () {
      var k = th.dataset.k;
      if (sort.k === k) sort.dir = -sort.dir;
      else {
        sort.k = k;
        sort.dir = k === "emissaoIso" || k === "numOrdem" ? -1 : 1;
      }
      desenhar();
    });
  });
  $("q").addEventListener("input", desenhar);
  $("tipo").addEventListener("change", desenhar);
  $("rec").addEventListener("click", carregar);
  $("emp").addEventListener("change", function () {
    empresa = +$("emp").value || 1;
    salvarEmpresa(empresa);
    dados = [];
    controleMapa = {};
    $("tb").innerHTML = '<tr><td colspan="8" class="msg">Carregando…</td></tr>';
    carregar();
  });
  setInterval(
    function () {
      if (!document.hidden) carregar();
    },
    5 * 60 * 1000,
  );
  carregarEmpresas();
  carregar();
})();

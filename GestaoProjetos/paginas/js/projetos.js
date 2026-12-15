/* Gestão de Projetos (/projetos): sistema independente. Dados e login vêm da API /api/projetos (SQLite próprio). */
(function () {
  "use strict";

  var DIA = 86400000;
  var CORES = ["var(--accent)", "var(--green)", "var(--yellow)", "var(--red)", "var(--blue-soft-text)"];
  var ST_PROJ = { planejado: "Planejado", andamento: "Em andamento", pausado: "Pausado", concluido: "Concluído" };
  var COR_PROJ = { planejado: "var(--text2)", andamento: "var(--accent)", pausado: "var(--yellow)", concluido: "var(--green)" };
  var ST_ACAO = { aberta: "Aberta", andamento: "Em andamento", concluida: "Concluída" };
  var COR_ACAO = { aberta: "var(--text2)", andamento: "var(--accent)", concluida: "var(--green)" };
  var ICO_ACAO = { aberta: "", andamento: "▶", concluida: "✓" };
  var PERM = { gestor: "Gestor", editor: "Editor", leitor: "Leitor" };
  var MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

  var S = { sessao: null, lista: null, det: null, filtros: { resp: "", status: "", ocultar: false } };

  /* ---------- utilidades ---------- */
  function $(id) {
    return document.getElementById(id);
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function pad(n) {
    return (n < 10 ? "0" : "") + n;
  }
  function hoje() {
    var d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  function pd(s) {
    if (!s) return null;
    var p = s.split("-");
    return new Date(+p[0], +p[1] - 1, +p[2]);
  }
  function iso(d) {
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }
  function addDias(d, n) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  }
  function difDias(a, b) {
    return Math.round((a - b) / DIA);
  }
  function br(s) {
    var d = pd(s);
    return d ? pad(d.getDate()) + "/" + pad(d.getMonth() + 1) + "/" + d.getFullYear() : "—";
  }
  function brCurto(s) {
    var d = pd(s);
    return d ? pad(d.getDate()) + "/" + pad(d.getMonth() + 1) : "—";
  }
  function brHora(s) {
    return s ? br(s.slice(0, 10)) + " " + s.slice(11, 16) : "nunca";
  }
  function iniciais(n) {
    var p = String(n || "?")
      .trim()
      .split(/\s+/);
    return ((p[0] || "?")[0] + (p.length > 1 ? p[p.length - 1][0] : "")).toUpperCase();
  }
  function corPor(id) {
    return CORES[Math.abs(Number(id) || 0) % CORES.length];
  }
  function avatar(id, nome) {
    return '<span class="avatar" style="--c:' + corPor(id) + '" title="' + esc(nome || "") + '">' + esc(nome ? iniciais(nome) : "–") + "</span>";
  }
  function eu() {
    return S.sessao && S.sessao.usuario;
  }
  function ehAdmin() {
    return !!(eu() && eu().papel === "admin");
  }

  function aviso(msg, ruim) {
    var d = document.createElement("div");
    d.className = "aviso" + (ruim ? " ruim" : "");
    d.textContent = msg;
    document.body.appendChild(d);
    setTimeout(function () {
      d.remove();
    }, 4500);
  }

  /* ---------- API ---------- */
  function api(metodo, url, corpo) {
    var opc = { method: metodo, credentials: "same-origin", headers: { "X-Projetos": "1" } };
    if (corpo !== undefined) {
      opc.headers["Content-Type"] = "application/json";
      opc.body = JSON.stringify(corpo);
    }
    return fetch(url, opc).then(function (r) {
      return r
        .json()
        .catch(function () {
          return null;
        })
        .then(function (dados) {
          if (!r.ok) {
            var msg = dados && typeof dados.detail === "string" ? dados.detail : dados && dados.detail ? "Dados inválidos. Confira os campos." : "Erro " + r.status + ".";
            var e = new Error(msg);
            e.status = r.status;
            throw e;
          }
          return dados;
        });
    });
  }
  function seSessaoCaiu(e) {
    if (e && e.status === 401 && eu()) {
      S.sessao.usuario = null;
      rotear();
      return true;
    }
    return false;
  }
  function falha(e) {
    if (seSessaoCaiu(e)) return;
    $("principal").innerHTML = '<div class="vazio"><h2>Não foi possível abrir</h2><p>' + esc(e.message || e) + "</p>" + '<a class="btn" href="#/">Voltar aos projetos</a></div>';
  }

  /* ---------- tema ---------- */
  function syncTema() {
    var escuro = document.documentElement.getAttribute("data-theme") !== "light";
    var t = document.querySelector(".tema-toggle");
    t.setAttribute("aria-checked", escuro ? "true" : "false");
    t.setAttribute("aria-label", escuro ? "Tema escuro (clique para o claro)" : "Tema claro (clique para o escuro)");
  }

  /* ---------- cabeçalho ---------- */
  function cabecalho(rota) {
    var cfg = S.sessao && S.sessao.config;
    var nome = (cfg && cfg.nome_sistema) || "Projetos";
    $("marcaNome").textContent = nome;
    document.title = nome;
    var logado = !!(eu() && !eu().trocar_senha);
    $("menu").hidden = !logado;
    $("usuarioChip").hidden = !eu();
    if (eu()) {
      $("usuarioNome").textContent = eu().nome;
      $("usuarioAv").innerHTML = "";
      $("usuarioAv").textContent = iniciais(eu().nome);
      $("usuarioAv").style.setProperty("--c", corPor(eu().id));
    }
    document.querySelector('[data-nav="usuarios"]').hidden = !ehAdmin();
    document.querySelectorAll("#menu a").forEach(function (a) {
      a.setAttribute("aria-current", a.getAttribute("data-nav") === rota ? "page" : "false");
    });
  }

  /* ---------- telas de acesso ---------- */
  function telaEntrada(titulo, texto, campos, botao, onEnviar) {
    cabecalho("");
    $("principal").innerHTML =
      '<form class="entrada" id="formEntrada" autocomplete="off"><div class="entrada-marca"><span class="marca-ponto"></span></div>' +
      "<h1>" +
      esc(titulo) +
      "</h1><p>" +
      esc(texto) +
      "</p>" +
      campos
        .map(function (c) {
          return '<label class="campo"><span>' + esc(c.rotulo) + '</span><input name="' + c.k + '" type="' + (c.tipo || "text") + '"' + (c.auto ? ' autocomplete="' + c.auto + '"' : "") + "></label>";
        })
        .join("") +
      '<div class="erro-form" id="erroEntrada"></div><button class="btn btn-prim" type="submit">' +
      esc(botao) +
      "</button></form>";
    var f = $("formEntrada");
    f.elements[0].focus();
    f.onsubmit = function (ev) {
      ev.preventDefault();
      var v = {};
      campos.forEach(function (c) {
        v[c.k] = f.elements[c.k].value;
      });
      $("erroEntrada").textContent = "";
      Promise.resolve()
        .then(function () {
          return onEnviar(v);
        })
        .catch(function (e) {
          $("erroEntrada").textContent = e.message || String(e);
        });
    };
  }
  function recarregarSessao() {
    return api("GET", "/api/projetos/sessao").then(function (s) {
      S.sessao = s;
      return rotear();
    });
  }
  function telaSetup() {
    telaEntrada(
      "Primeiro acesso",
      "Crie o administrador do sistema. Ele cadastra os demais usuários.",
      [
        { k: "nome", rotulo: "Seu nome" },
        { k: "login", rotulo: "Usuário (login)", auto: "username" },
        { k: "senha", rotulo: "Senha", tipo: "password", auto: "new-password" },
        { k: "conf", rotulo: "Repita a senha", tipo: "password", auto: "new-password" },
      ],
      "Criar administrador",
      function (v) {
        if (v.senha !== v.conf) throw new Error("As senhas não conferem.");
        return api("POST", "/api/projetos/setup", { nome: v.nome, login: v.login, senha: v.senha })
          .then(function () {
            return api("POST", "/api/projetos/login", { login: v.login, senha: v.senha });
          })
          .then(recarregarSessao);
      },
    );
  }
  function telaLogin() {
    telaEntrada(
      "Entrar",
      "Use seu usuário e senha.",
      [
        { k: "login", rotulo: "Usuário", auto: "username" },
        { k: "senha", rotulo: "Senha", tipo: "password", auto: "current-password" },
      ],
      "Entrar",
      function (v) {
        return api("POST", "/api/projetos/login", { login: v.login, senha: v.senha }).then(recarregarSessao);
      },
    );
  }
  function telaTrocaObrigatoria() {
    telaEntrada(
      "Defina sua senha",
      "Sua senha é provisória. Escolha uma nova para continuar.",
      [
        { k: "atual", rotulo: "Senha atual (provisória)", tipo: "password", auto: "current-password" },
        { k: "nova", rotulo: "Nova senha", tipo: "password", auto: "new-password" },
        { k: "conf", rotulo: "Repita a nova senha", tipo: "password", auto: "new-password" },
      ],
      "Salvar senha",
      function (v) {
        if (v.nova !== v.conf) throw new Error("As senhas não conferem.");
        return api("POST", "/api/projetos/senha", { atual: v.atual, nova: v.nova }).then(recarregarSessao);
      },
    );
  }

  /* ---------- home: lista de projetos ---------- */
  function podeCriar() {
    return ehAdmin() || !!(S.sessao.config && S.sessao.config.usuarios_criam_projetos);
  }
  function verHome() {
    return api("GET", "/api/projetos/p").then(function (d) {
      S.lista = d.projetos;
      cabecalho("home");
      var cartoes = S.lista
        .map(function (p) {
          var avs = p.membros
            .map(function (m) {
              return avatar(m.id, m.nome);
            })
            .join("");
          return (
            '<button class="cartao" data-a="abrir-proj" data-id="' +
            p.id +
            '">' +
            '<div class="cartao-topo"><span class="chip" style="--c:' +
            COR_PROJ[p.status] +
            '">' +
            esc(ST_PROJ[p.status] || "") +
            "</span><b>" +
            p.progresso +
            "%</b></div>" +
            "<h3>" +
            esc(p.nome) +
            "</h3><p>" +
            esc(p.descricao || "Sem descrição.") +
            "</p>" +
            '<div class="barra"><i style="width:' +
            p.progresso +
            '%"></i></div>' +
            '<div class="cartao-pe"><span class="avatares">' +
            avs +
            "</span><span>" +
            brCurto(p.inicio) +
            " → " +
            brCurto(p.fim) +
            "</span></div>" +
            '<div class="cartao-pe"><span>' +
            p.acoes_abertas +
            " ação(ões) em aberto</span>" +
            (p.acoes_atrasadas ? '<span class="ruim">' + p.acoes_atrasadas + " atrasada(s)</span>" : "<span>em dia</span>") +
            "</div></button>"
          );
        })
        .join("");
      var vazio = podeCriar() ? "Crie o primeiro projeto no botão acima." : "Você ainda não participa de nenhum projeto. Peça a um gestor para adicioná-lo.";
      $("principal").innerHTML =
        '<div class="home-cab"><div><h1>Projetos</h1><p>' +
        S.lista.length +
        " projeto(s)" +
        (S.lista.length ? ". Clique em um para ver o cronograma e as ações." : "") +
        "</p></div>" +
        (podeCriar() ? '<button class="btn btn-prim" data-a="novo-proj">+ Novo projeto</button>' : "") +
        "</div>" +
        (cartoes ? '<div class="cartoes">' + cartoes + "</div>" : '<div class="vazio"><h2>Nenhum projeto</h2><p>' + vazio + "</p></div>");
    });
  }

  /* ---------- projeto: cálculos ---------- */
  function progresso(det) {
    var tot = 0,
      soma = 0;
    det.etapas.forEach(function (e) {
      var d = Math.max(1, difDias(pd(e.fim), pd(e.inicio)) + 1);
      tot += d;
      soma += d * (Number(e.progresso) || 0);
    });
    return tot ? Math.round(soma / tot) : 0;
  }
  function membro(det, id) {
    return (
      det.membros.find(function (m) {
        return m.usuario_id === id;
      }) || null
    );
  }
  function atrasada(a) {
    return a.status !== "concluida" && a.prazo && pd(a.prazo) < hoje();
  }
  function tam(h) {
    h = Number(h) || 0;
    return h <= 4 ? "P" : h <= 16 ? "M" : "G";
  }
  function nivel() {
    return S.det ? S.det.nivel : "leitor";
  }
  function podeEditar() {
    return nivel() === "editor" || nivel() === "gestor";
  }
  function ehGestor() {
    return nivel() === "gestor";
  }

  function verProjeto(id) {
    return api("GET", "/api/projetos/p/" + id).then(function (d) {
      if (!S.det || S.det.projeto.id !== id) S.filtros = { resp: "", status: "", ocultar: false };
      S.det = d;
      cabecalho("home");
      desenharProjeto();
    });
  }
  function desenharProjeto() {
    var d = S.det;
    document.title = d.projeto.nome + " - " + ((S.sessao.config && S.sessao.config.nome_sistema) || "Projetos");
    $("principal").innerHTML = '<a class="btn btn-pequeno voltar" href="#/">← Todos os projetos</a>' + htmlFicha(d) + htmlGantt(d) + htmlAcoes(d);
  }
  function aplicar(det) {
    S.det = det;
    desenharProjeto();
  }

  /* ---------- projeto: ficha ---------- */
  function htmlFicha(d) {
    var p = d.projeto,
      pr = progresso(d),
      h = hoje(),
      fim = pd(p.fim),
      ini = pd(p.inicio);
    var restam = fim ? difDias(fim, h) : null;
    var prazoTxt = restam == null ? "—" : restam < 0 ? Math.abs(restam) + " d de atraso" : restam === 0 ? "termina hoje" : restam + " d restantes";
    var feitas = d.acoes.filter(function (a) {
      return a.status === "concluida";
    }).length;
    var atras = d.acoes.filter(atrasada).length;
    var horas = d.acoes
      .filter(function (a) {
        return a.status !== "concluida";
      })
      .reduce(function (s, a) {
        return s + (Number(a.esforco) || 0);
      }, 0);
    var chips = d.membros
      .map(function (m) {
        return (
          '<span class="resp-chip' +
          (ehGestor() ? "" : " fixo") +
          '"' +
          (ehGestor() ? ' data-a="edit-membro" data-id="' + m.usuario_id + '"' : "") +
          ">" +
          avatar(m.usuario_id, m.nome) +
          "<span>" +
          esc(m.nome) +
          " <small>· " +
          esc(m.funcao || PERM[m.permissao]) +
          (m.funcao ? " (" + PERM[m.permissao].toLowerCase() + ")" : "") +
          "</small></span></span>"
        );
      })
      .join("");
    return (
      '<header class="ficha"><div class="ficha-topo"><span class="chip" style="--c:' +
      COR_PROJ[p.status] +
      '">' +
      esc(ST_PROJ[p.status] || "") +
      "</span>" +
      '<span class="ficha-acoes"><span class="chip" style="--c:var(--text2)">Seu acesso: ' +
      PERM[d.nivel] +
      "</span>" +
      (ehGestor() ? ' <button class="btn btn-pequeno" data-a="edit-proj">Editar projeto</button>' : "") +
      "</span></div>" +
      "<h1>" +
      esc(p.nome) +
      "</h1>" +
      '<p class="desc">' +
      esc(p.descricao || "Sem descrição.") +
      "</p>" +
      '<div class="metricas">' +
      '<div class="metrica"><div class="rot">Progresso geral</div><div class="val">' +
      pr +
      '<small>%</small></div><div class="barra"><i style="width:' +
      pr +
      '%"></i></div></div>' +
      '<div class="metrica"><div class="rot">Cronograma</div><div class="val" style="font-size:20px">' +
      brCurto(p.inicio) +
      " → " +
      brCurto(p.fim) +
      '</div><div class="sub' +
      (restam != null && restam < 0 ? " ruim" : "") +
      '">' +
      prazoTxt +
      (ini && fim ? " · " + (difDias(fim, ini) + 1) + " d no total" : "") +
      "</div></div>" +
      '<div class="metrica"><div class="rot">Ações</div><div class="val">' +
      feitas +
      "<small> / " +
      d.acoes.length +
      '</small></div><div class="sub' +
      (atras ? " ruim" : "") +
      '">' +
      (atras ? atras + " atrasada(s)" : "nenhuma atrasada") +
      "</div></div>" +
      '<div class="metrica"><div class="rot">Esforço a fazer</div><div class="val">' +
      horas +
      '<small> h</small></div><div class="sub">soma das ações não concluídas</div></div></div>' +
      '<div class="resp-lista">' +
      chips +
      (ehGestor() ? '<button class="btn btn-pequeno" data-a="add-membro">+ Membro</button>' : "") +
      "</div></header>"
    );
  }

  /* ---------- projeto: cronograma (Gantt em CSS) ---------- */
  function htmlGantt(d) {
    var p = d.projeto,
      etapas = d.etapas;
    var datas = [pd(p.inicio), pd(p.fim)];
    etapas.forEach(function (e) {
      datas.push(pd(e.inicio), pd(e.fim));
    });
    datas = datas.filter(Boolean);
    var cab =
      '<div class="secao-cab"><h2>Cronograma geral<small>etapas e andamento</small></h2>' + (podeEditar() ? '<button class="btn btn-pequeno" data-a="add-etapa">+ Etapa</button>' : "") + "</div>";
    var min = new Date(Math.min.apply(null, datas)),
      max = new Date(Math.max.apply(null, datas));
    var ini = new Date(min.getFullYear(), min.getMonth(), 1),
      fimR = new Date(max.getFullYear(), max.getMonth() + 1, 1),
      total = fimR - ini;
    function pos(x) {
      return ((x - ini) / total) * 100;
    }
    var meses = "",
      grade = "";
    for (var m = new Date(ini); m < fimR; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) {
      var prox = new Date(m.getFullYear(), m.getMonth() + 1, 1),
        st = "left:" + pos(m) + "%;width:" + (pos(prox) - pos(m)) + "%";
      meses += '<div class="g-mes" style="' + st + '">' + MESES[m.getMonth()] + "/" + String(m.getFullYear()).slice(2) + "</div>";
      grade += '<div class="g-mes" style="' + st + '"></div>';
    }
    var h = hoje();
    var linhaHoje = h >= ini && h < fimR ? '<div class="g-hoje" style="left:' + pos(h) + '%"><span>hoje</span></div>' : "";
    function barra(e, cls, titulo) {
      var i = pd(e.inicio),
        f = addDias(pd(e.fim), 1),
        w = Math.max(pos(f) - pos(i), 0.6),
        pr = Number(e.progresso) || 0;
      return '<div class="g-barra ' + cls + '" style="left:' + pos(i) + "%;width:" + w + '%" title="' + esc(titulo) + '"><i style="width:' + pr + '%"></i><span>' + pr + "%</span></div>";
    }
    var linhas =
      '<div class="g-lin"><div class="g-rot fixo"><b>Projeto</b><small>' +
      brCurto(p.inicio) +
      " → " +
      brCurto(p.fim) +
      '</small></div><div class="g-trk">' +
      barra({ inicio: p.inicio, fim: p.fim, progresso: progresso(d) }, "proj", "Projeto") +
      "</div></div>";
    etapas.forEach(function (e) {
      var r = membro(d, e.resp_id),
        pr = Number(e.progresso) || 0;
      var cls = pr >= 100 ? "ok" : pd(e.fim) < h ? "atraso" : pd(e.inicio) > h && pr === 0 ? "futura" : "";
      linhas +=
        '<div class="g-lin"><div class="g-rot' +
        (podeEditar() ? "" : " fixo") +
        '"' +
        (podeEditar() ? ' data-a="edit-etapa" data-id="' + e.id + '"' : "") +
        "><b>" +
        esc(e.nome) +
        "</b><small>" +
        brCurto(e.inicio) +
        " → " +
        brCurto(e.fim) +
        (r ? " · " + esc(r.nome) : "") +
        '</small></div><div class="g-trk">' +
        barra(e, cls, e.nome) +
        "</div></div>";
    });
    return (
      '<section class="secao">' +
      cab +
      '<div class="g"><div class="g-int"><div class="g-cab"><div></div><div class="g-meses">' +
      meses +
      "</div></div>" +
      '<div class="g-corpo"><div class="g-grade">' +
      grade +
      linhaHoje +
      "</div>" +
      linhas +
      "</div></div></div></section>"
    );
  }

  /* ---------- projeto: plano de ações ---------- */
  function htmlAcoes(d) {
    var F = S.filtros;
    var lista = d.acoes
      .filter(function (a) {
        if (F.resp && String(a.resp_id) !== F.resp) return false;
        if (F.status && a.status !== F.status) return false;
        if (F.ocultar && a.status === "concluida") return false;
        return true;
      })
      .sort(function (x, y) {
        var fx = x.status === "concluida" ? 1 : 0,
          fy = y.status === "concluida" ? 1 : 0;
        return fx - fy || String(x.prazo).localeCompare(String(y.prazo));
      });
    var h = hoje();
    var linhas = lista
      .map(function (a) {
        var r = membro(d, a.resp_id),
          rel = "";
        if (a.status !== "concluida" && a.prazo) {
          var dd = difDias(pd(a.prazo), h);
          rel =
            dd < 0
              ? '<small class="atrasada">atrasada ' + Math.abs(dd) + " d</small>"
              : dd === 0
                ? '<small class="breve">vence hoje</small>'
                : dd <= 3
                  ? '<small class="breve">em ' + dd + " d</small>"
                  : '<small class="ok">em ' + dd + " d</small>";
        }
        return (
          '<tr class="' +
          (a.status === "concluida" ? "feita" : "") +
          '"><td><button class="st-btn" style="--c:' +
          COR_ACAO[a.status] +
          '"' +
          (podeEditar() ? ' data-a="ciclo-acao" data-id="' + a.id + '" title="' + ST_ACAO[a.status] + ' (clique para avançar)"' : ' disabled title="' + ST_ACAO[a.status] + '"') +
          ">" +
          ICO_ACAO[a.status] +
          "</button></td>" +
          '<td><div class="oque">' +
          esc(a.oque) +
          '</div></td><td class="porque">' +
          esc(a.porque) +
          "</td>" +
          '<td><span class="celula-resp">' +
          avatar(a.resp_id, r && r.nome) +
          esc(r ? r.nome : "—") +
          "</span></td>" +
          '<td class="prazo">' +
          br(a.prazo) +
          rel +
          "</td>" +
          '<td class="esforco">' +
          (Number(a.esforco) || 0) +
          ' h<span class="tam">' +
          tam(a.esforco) +
          "</span></td>" +
          '<td class="col-acoes">' +
          (podeEditar() ? '<button class="btn btn-pequeno" data-a="edit-acao" data-id="' + a.id + '">Editar</button>' : "") +
          "</td></tr>"
        );
      })
      .join("");
    var optResp =
      '<option value="">Todos os responsáveis</option>' +
      d.membros
        .map(function (m) {
          return '<option value="' + m.usuario_id + '"' + (F.resp === String(m.usuario_id) ? " selected" : "") + ">" + esc(m.nome) + "</option>";
        })
        .join("");
    var optSt =
      '<option value="">Todos os status</option>' +
      Object.keys(ST_ACAO)
        .map(function (k) {
          return '<option value="' + k + '"' + (F.status === k ? " selected" : "") + ">" + ST_ACAO[k] + "</option>";
        })
        .join("");
    return (
      '<section class="secao"><div class="secao-cab"><h2>Plano de ações<small>' +
      lista.length +
      " de " +
      d.acoes.length +
      "</small></h2>" +
      '<div class="filtros"><select data-f="resp">' +
      optResp +
      '</select><select data-f="status">' +
      optSt +
      "</select>" +
      '<label><input type="checkbox" data-f="ocultar"' +
      (F.ocultar ? " checked" : "") +
      "> Ocultar concluídas</label>" +
      (podeEditar() ? '<button class="btn btn-pequeno btn-prim" data-a="add-acao">+ Ação</button>' : "") +
      "</div></div>" +
      '<div class="tab-wrap"><table class="acoes"><thead><tr><th></th><th>O quê</th><th>Por quê</th><th>Responsável</th><th>Prazo</th><th>Esforço</th><th></th></tr></thead><tbody>' +
      (linhas || '<tr><td colspan="7" class="vazio-linha">Nenhuma ação neste filtro.</td></tr>') +
      "</tbody></table></div></section>"
    );
  }

  /* ---------- formulário em modal ---------- */
  function fecharForm() {
    $("modal").hidden = true;
  }
  function abrirForm(titulo, campos, v, onSalvar, onExcluir, textoExcluir) {
    var form = $("modalForm");
    function campoHtml(c) {
      var val = v[c.k] == null ? "" : v[c.k],
        ent;
      if (c.tipo === "textarea") ent = '<textarea name="' + c.k + '">' + esc(val) + "</textarea>";
      else if (c.tipo === "select") {
        ent =
          '<select name="' +
          c.k +
          '">' +
          c.opcoes
            .map(function (o) {
              return '<option value="' + esc(o[0]) + '"' + (String(val) === String(o[0]) ? " selected" : "") + ">" + esc(o[1]) + "</option>";
            })
            .join("") +
          "</select>";
      } else {
        ent =
          '<input name="' +
          c.k +
          '" type="' +
          (c.tipo || "text") +
          '" value="' +
          esc(val) +
          '"' +
          (c.min != null ? ' min="' + c.min + '"' : "") +
          (c.max != null ? ' max="' + c.max + '"' : "") +
          (c.auto ? ' autocomplete="' + c.auto + '"' : "") +
          ">";
      }
      return '<label class="campo"><span>' + esc(c.rotulo) + (c.req ? " *" : "") + "</span>" + ent + (c.dica ? '<em class="dica">' + esc(c.dica) + "</em>" : "") + "</label>";
    }
    var corpo = "",
      linha = [];
    campos.forEach(function (c) {
      if (c.meio) {
        linha.push(campoHtml(c));
        if (linha.length === 2) {
          corpo += '<div class="campos-linha">' + linha.join("") + "</div>";
          linha = [];
        }
      } else {
        if (linha.length) {
          corpo += '<div class="campos-linha">' + linha.join("") + "</div>";
          linha = [];
        }
        corpo += campoHtml(c);
      }
    });
    if (linha.length) corpo += '<div class="campos-linha">' + linha.join("") + "</div>";
    form.innerHTML =
      "<h3>" +
      esc(titulo) +
      "</h3>" +
      corpo +
      '<div class="erro-form" id="erroForm"></div><div class="modal-rodape">' +
      (onExcluir ? '<button type="button" class="btn btn-perigo esq" data-m="excluir">' + esc(textoExcluir || "Excluir") + "</button>" : "") +
      '<button type="button" class="btn" data-m="cancelar">Cancelar</button><button type="submit" class="btn btn-prim">Salvar</button></div>';
    $("modal").hidden = false;
    var primeiro = form.querySelector("input,textarea,select");
    if (primeiro) primeiro.focus();

    function executar(fn) {
      var btns = form.querySelectorAll("button");
      btns.forEach(function (b) {
        b.disabled = true;
      });
      $("erroForm").textContent = "";
      Promise.resolve()
        .then(fn)
        .then(fecharForm)
        .catch(function (e) {
          btns.forEach(function (b) {
            b.disabled = false;
          });
          if (seSessaoCaiu(e)) {
            fecharForm();
            return;
          }
          $("erroForm").textContent = e.message || String(e);
          if (e.status === 409 && S.det)
            api("GET", "/api/projetos/p/" + S.det.projeto.id)
              .then(aplicar)
              .catch(function () {});
        });
    }
    form.onsubmit = function (ev) {
      ev.preventDefault();
      var out = {};
      for (var i = 0; i < campos.length; i++) {
        var c = campos[i],
          val = form.elements[c.k].value.trim();
        if (c.req && !val) {
          $("erroForm").textContent = "Preencha: " + c.rotulo + ".";
          return;
        }
        if (c.como === "num") val = val === "" ? 0 : Number(val);
        else if (c.como === "idnull") val = val === "" ? null : Number(val);
        else if (c.como === "bool") val = val === "1";
        out[c.k] = val;
      }
      if (out.inicio && out.fim && out.fim < out.inicio) {
        $("erroForm").textContent = "O fim não pode ser antes do início.";
        return;
      }
      executar(function () {
        return onSalvar(out);
      });
    };
    form.onclick = function (ev) {
      var m = ev.target.getAttribute && ev.target.getAttribute("data-m");
      if (m === "cancelar") fecharForm();
      if (m === "excluir" && window.confirm("Tem certeza?")) executar(onExcluir);
    };
  }

  /* ---------- formulários: projeto, membros, etapas, ações ---------- */
  function formProjeto(novo) {
    var p = novo ? { nome: "", descricao: "", status: "planejado", inicio: iso(hoje()), fim: iso(addDias(hoje(), 30)) } : S.det.projeto;
    abrirForm(
      novo ? "Novo projeto" : "Editar projeto",
      [
        { k: "nome", rotulo: "Nome", req: true },
        { k: "descricao", rotulo: "Descrição", tipo: "textarea" },
        {
          k: "status",
          rotulo: "Status",
          tipo: "select",
          opcoes: Object.keys(ST_PROJ).map(function (k) {
            return [k, ST_PROJ[k]];
          }),
        },
        { k: "inicio", rotulo: "Início", tipo: "date", meio: true, req: true },
        { k: "fim", rotulo: "Fim previsto", tipo: "date", meio: true, req: true },
      ],
      p,
      function (o) {
        if (novo)
          return api("POST", "/api/projetos/p", o).then(function (d) {
            location.hash = "#/p/" + d.projeto.id;
          });
        o.rev = S.det.projeto.rev;
        return api("PUT", "/api/projetos/p/" + p.id, o).then(aplicar);
      },
      novo
        ? null
        : function () {
            return api("DELETE", "/api/projetos/p/" + p.id).then(function () {
              location.hash = "#/";
            });
          },
      "Excluir projeto",
    );
  }
  var OPC_PERM = Object.keys(PERM).map(function (k) {
    return [k, PERM[k]];
  });
  function formMembro(uid) {
    var d = S.det,
      pid = d.projeto.id;
    if (uid) {
      var m = membro(d, uid);
      abrirForm(
        "Membro: " + m.nome,
        [
          { k: "permissao", rotulo: "Permissão no projeto", tipo: "select", opcoes: OPC_PERM, dica: "Leitor só vê; Editor altera etapas e ações; Gestor também edita o projeto e os membros." },
          { k: "funcao", rotulo: "Função (texto livre)" },
        ],
        m,
        function (o) {
          return api("PUT", "/api/projetos/p/" + pid + "/membros/" + uid, { usuario_id: uid, permissao: o.permissao, funcao: o.funcao }).then(aplicar);
        },
        function () {
          return api("DELETE", "/api/projetos/p/" + pid + "/membros/" + uid).then(aplicar);
        },
        "Remover do projeto",
      );
      return;
    }
    api("GET", "/api/projetos/usuarios/opcoes")
      .then(function (r) {
        var ja = d.membros.map(function (x) {
          return x.usuario_id;
        });
        var livres = r.usuarios.filter(function (x) {
          return ja.indexOf(x.id) < 0;
        });
        if (!livres.length) {
          aviso("Todos os usuários ativos já estão neste projeto.");
          return;
        }
        abrirForm(
          "Adicionar membro",
          [
            {
              k: "usuario_id",
              rotulo: "Pessoa",
              tipo: "select",
              como: "idnull",
              opcoes: livres.map(function (x) {
                return [x.id, x.nome + " (" + x.login + ")"];
              }),
            },
            { k: "permissao", rotulo: "Permissão no projeto", tipo: "select", opcoes: OPC_PERM },
            { k: "funcao", rotulo: "Função (texto livre)" },
          ],
          { permissao: "editor" },
          function (o) {
            return api("POST", "/api/projetos/p/" + pid + "/membros", o).then(aplicar);
          },
        );
      })
      .catch(function (e) {
        aviso(e.message, true);
      });
  }
  function opcResp(d) {
    return [["", "— sem responsável —"]].concat(
      d.membros.map(function (m) {
        return [m.usuario_id, m.nome];
      }),
    );
  }
  function formEtapa(id) {
    var d = S.det,
      pid = d.projeto.id;
    var e = id
      ? d.etapas.find(function (x) {
          return x.id === id;
        })
      : { nome: "", inicio: d.projeto.inicio, fim: d.projeto.fim, progresso: 0, resp_id: "" };
    abrirForm(
      id ? "Editar etapa" : "Nova etapa",
      [
        { k: "nome", rotulo: "Etapa", req: true },
        { k: "inicio", rotulo: "Início", tipo: "date", meio: true, req: true },
        { k: "fim", rotulo: "Fim", tipo: "date", meio: true, req: true },
        { k: "progresso", rotulo: "Progresso (%)", tipo: "number", min: 0, max: 100, como: "num", meio: true },
        { k: "resp_id", rotulo: "Responsável", tipo: "select", opcoes: opcResp(d), como: "idnull", meio: true },
      ],
      e,
      function (o) {
        o.progresso = Math.max(0, Math.min(100, o.progresso));
        if (!id) return api("POST", "/api/projetos/p/" + pid + "/etapas", o).then(aplicar);
        o.rev = e.rev;
        return api("PUT", "/api/projetos/p/" + pid + "/etapas/" + id, o).then(aplicar);
      },
      id
        ? function () {
            return api("DELETE", "/api/projetos/p/" + pid + "/etapas/" + id).then(aplicar);
          }
        : null,
    );
  }
  function formAcao(id) {
    var d = S.det,
      pid = d.projeto.id;
    var a = id
      ? d.acoes.find(function (x) {
          return x.id === id;
        })
      : { oque: "", porque: "", resp_id: "", prazo: iso(addDias(hoje(), 7)), esforco: 4, status: "aberta" };
    abrirForm(
      id ? "Editar ação" : "Nova ação",
      [
        { k: "oque", rotulo: "O quê", req: true },
        { k: "porque", rotulo: "Por quê", tipo: "textarea" },
        { k: "resp_id", rotulo: "Responsável", tipo: "select", opcoes: opcResp(d), como: "idnull", meio: true },
        { k: "prazo", rotulo: "Prazo", tipo: "date", meio: true, req: true },
        { k: "esforco", rotulo: "Esforço (horas)", tipo: "number", min: 0, como: "num", meio: true },
        {
          k: "status",
          rotulo: "Status",
          tipo: "select",
          opcoes: Object.keys(ST_ACAO).map(function (k) {
            return [k, ST_ACAO[k]];
          }),
          meio: true,
        },
      ],
      a,
      function (o) {
        if (!id) return api("POST", "/api/projetos/p/" + pid + "/acoes", o).then(aplicar);
        o.rev = a.rev;
        return api("PUT", "/api/projetos/p/" + pid + "/acoes/" + id, o).then(aplicar);
      },
      id
        ? function () {
            return api("DELETE", "/api/projetos/p/" + pid + "/acoes/" + id).then(aplicar);
          }
        : null,
    );
  }
  function cicloAcao(id) {
    var a = S.det.acoes.find(function (x) {
      return x.id === id;
    });
    var prox = a.status === "aberta" ? "andamento" : a.status === "andamento" ? "concluida" : "aberta";
    return api("PUT", "/api/projetos/p/" + S.det.projeto.id + "/acoes/" + id, {
      oque: a.oque,
      porque: a.porque,
      resp_id: a.resp_id,
      prazo: a.prazo,
      esforco: a.esforco,
      status: prox,
      rev: a.rev,
    }).then(aplicar);
  }

  /* ---------- usuários (administrador) ---------- */
  function verUsuarios() {
    return api("GET", "/api/projetos/usuarios").then(function (d) {
      S.usuarios = d.usuarios;
      cabecalho("usuarios");
      var linhas = S.usuarios
        .map(function (u) {
          return (
            '<tr class="' +
            (u.ativo ? "" : "feita") +
            '"><td><span class="celula-resp">' +
            avatar(u.id, u.nome) +
            "<b>" +
            esc(u.nome) +
            "</b></span></td><td>" +
            esc(u.login) +
            "</td>" +
            '<td><span class="chip" style="--c:' +
            (u.papel === "admin" ? "var(--yellow)" : "var(--text2)") +
            '">' +
            (u.papel === "admin" ? "Administrador" : "Usuário") +
            "</span></td>" +
            "<td>" +
            (u.ativo ? (u.trocar_senha ? "Ativo (senha provisória)" : "Ativo") : "Inativo") +
            "</td><td>" +
            esc(brHora(u.ultimo_acesso)) +
            "</td>" +
            '<td class="col-acoes"><button class="btn btn-pequeno" data-a="edit-usuario" data-id="' +
            u.id +
            '">Editar</button></td></tr>'
          );
        })
        .join("");
      $("principal").innerHTML =
        '<div class="home-cab"><div><h1>Usuários</h1><p>Quem pode entrar no sistema. A permissão em cada projeto é definida dentro do projeto.</p></div>' +
        '<button class="btn btn-prim" data-a="novo-usuario">+ Novo usuário</button></div>' +
        '<div class="tab-wrap"><table class="acoes"><thead><tr><th>Nome</th><th>Usuário</th><th>Papel</th><th>Situação</th><th>Último acesso</th><th></th></tr></thead><tbody>' +
        linhas +
        "</tbody></table></div>";
    });
  }
  var OPC_PAPEL = [
    ["usuario", "Usuário"],
    ["admin", "Administrador"],
  ];
  function formUsuario(id) {
    var u = id
      ? S.usuarios.find(function (x) {
          return x.id === id;
        })
      : { papel: "usuario", trocar_senha: "1" };
    if (!id) {
      abrirForm(
        "Novo usuário",
        [
          { k: "nome", rotulo: "Nome", req: true },
          { k: "login", rotulo: "Usuário (login)", req: true, dica: "Minúsculas, números, ponto, hífen ou sublinhado." },
          { k: "senha", rotulo: "Senha provisória", tipo: "password", req: true, auto: "new-password" },
          { k: "papel", rotulo: "Papel", tipo: "select", opcoes: OPC_PAPEL, meio: true },
          {
            k: "trocar_senha",
            rotulo: "Exigir troca no 1º acesso",
            tipo: "select",
            opcoes: [
              ["1", "Sim"],
              ["0", "Não"],
            ],
            como: "bool",
            meio: true,
          },
        ],
        u,
        function (o) {
          return api("POST", "/api/projetos/usuarios", o).then(verUsuarios);
        },
      );
      return;
    }
    abrirForm(
      "Editar usuário",
      [
        { k: "nome", rotulo: "Nome", req: true },
        { k: "login", rotulo: "Usuário (login)", req: true },
        { k: "papel", rotulo: "Papel", tipo: "select", opcoes: OPC_PAPEL, meio: true },
        {
          k: "ativo",
          rotulo: "Situação",
          tipo: "select",
          opcoes: [
            ["1", "Ativo"],
            ["0", "Inativo"],
          ],
          como: "bool",
          meio: true,
        },
        { k: "nova_senha", rotulo: "Redefinir senha", tipo: "password", auto: "new-password", dica: "Deixe em branco para manter. Ao redefinir, a pessoa precisa trocar a senha no próximo acesso." },
      ],
      { nome: u.nome, login: u.login, papel: u.papel, ativo: u.ativo ? "1" : "0" },
      function (o) {
        if (!o.nova_senha) delete o.nova_senha;
        return api("PUT", "/api/projetos/usuarios/" + id, o).then(verUsuarios);
      },
    );
  }

  /* ---------- configurações ---------- */
  function verConfig() {
    cabecalho("config");
    var u = eu(),
      c = S.sessao.config;
    var sistema = ehAdmin()
      ? '<section class="painel"><div class="painel-cab"><h2>Sistema</h2><button class="btn btn-pequeno" data-a="edit-config">Editar</button></div><dl class="lista-def">' +
        "<dt>Nome do sistema</dt><dd>" +
        esc(c.nome_sistema) +
        "</dd><dt>Duração do login</dt><dd>" +
        c.sessao_horas +
        " hora(s)</dd>" +
        "<dt>Quem cria projetos</dt><dd>" +
        (c.usuarios_criam_projetos ? "Qualquer usuário" : "Só administradores") +
        "</dd><dt>Tamanho mínimo da senha</dt><dd>" +
        c.senha_minima +
        " caracteres</dd></dl></section>"
      : "";
    $("principal").innerHTML =
      '<div class="home-cab"><div><h1>Configurações</h1><p>Sua conta' +
      (ehAdmin() ? " e o sistema" : "") +
      ".</p></div></div>" +
      '<section class="painel"><div class="painel-cab"><h2>Minha conta</h2><button class="btn btn-pequeno" data-a="minha-senha">Trocar senha</button></div><dl class="lista-def">' +
      "<dt>Nome</dt><dd>" +
      esc(u.nome) +
      "</dd><dt>Usuário</dt><dd>" +
      esc(u.login) +
      "</dd><dt>Papel</dt><dd>" +
      (u.papel === "admin" ? "Administrador" : "Usuário") +
      "</dd></dl></section>" +
      sistema;
    return Promise.resolve();
  }
  function formConfig() {
    var c = S.sessao.config;
    abrirForm(
      "Configurações do sistema",
      [
        { k: "nome_sistema", rotulo: "Nome do sistema", req: true },
        { k: "sessao_horas", rotulo: "Duração do login (horas)", tipo: "number", min: 1, max: 720, como: "num", meio: true },
        { k: "senha_minima", rotulo: "Tamanho mínimo da senha", tipo: "number", min: 6, max: 64, como: "num", meio: true },
        {
          k: "usuarios_criam_projetos",
          rotulo: "Quem cria projetos",
          tipo: "select",
          como: "bool",
          opcoes: [
            ["1", "Qualquer usuário"],
            ["0", "Só administradores"],
          ],
        },
      ],
      { nome_sistema: c.nome_sistema, sessao_horas: c.sessao_horas, senha_minima: c.senha_minima, usuarios_criam_projetos: c.usuarios_criam_projetos ? "1" : "0" },
      function (o) {
        return api("PUT", "/api/projetos/config", o).then(function (nova) {
          S.sessao.config = nova;
          cabecalho("config");
          return verConfig();
        });
      },
    );
  }
  function formMinhaSenha() {
    abrirForm(
      "Trocar minha senha",
      [
        { k: "atual", rotulo: "Senha atual", tipo: "password", req: true, auto: "current-password" },
        { k: "nova", rotulo: "Nova senha", tipo: "password", req: true, auto: "new-password" },
        { k: "conf", rotulo: "Repita a nova senha", tipo: "password", req: true, auto: "new-password" },
      ],
      {},
      function (o) {
        if (o.nova !== o.conf) throw new Error("As senhas não conferem.");
        return api("POST", "/api/projetos/senha", { atual: o.atual, nova: o.nova }).then(function () {
          aviso("Senha alterada.");
        });
      },
    );
  }

  /* ---------- rotas e eventos ---------- */
  function rotear() {
    var s = S.sessao,
      h = location.hash,
      m,
      p;
    if (s.precisa_setup) {
      telaSetup();
      return Promise.resolve();
    }
    if (!s.usuario) {
      telaLogin();
      return Promise.resolve();
    }
    if (s.usuario.trocar_senha) {
      telaTrocaObrigatoria();
      return Promise.resolve();
    }
    if ((m = /^#\/p\/(\d+)/.exec(h))) p = verProjeto(+m[1]);
    else if (h === "#/usuarios") p = ehAdmin() ? verUsuarios() : Promise.reject(new Error("Só o administrador acessa esta página."));
    else if (h === "#/config") p = verConfig();
    else {
      S.det = null;
      p = verHome();
    }
    return p.catch(falha);
  }

  function acao(a, id) {
    if (a === "novo-proj") return formProjeto(true);
    if (a === "edit-proj") return formProjeto(false);
    if (a === "abrir-proj") {
      location.hash = "#/p/" + id;
      return;
    }
    if (a === "add-membro") return formMembro(null);
    if (a === "edit-membro") return formMembro(+id);
    if (a === "add-etapa") return formEtapa(null);
    if (a === "edit-etapa") return formEtapa(+id);
    if (a === "add-acao") return formAcao(null);
    if (a === "edit-acao") return formAcao(+id);
    if (a === "ciclo-acao") return cicloAcao(+id);
    if (a === "novo-usuario") return formUsuario(null);
    if (a === "edit-usuario") return formUsuario(+id);
    if (a === "edit-config") return formConfig();
    if (a === "minha-senha") return formMinhaSenha();
    if (a === "sair") {
      return api("POST", "/api/projetos/logout").then(function () {
        S.det = null;
        location.hash = "#/";
        return recarregarSessao();
      });
    }
    if (a === "tema") {
      var novo = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", novo);
      try {
        localStorage.setItem("mazi_tema", novo);
      } catch (e) {}
      syncTema();
    }
  }
  document.addEventListener("click", function (ev) {
    if (ev.target.id === "modal") {
      fecharForm();
      return;
    }
    var el = ev.target.closest("[data-a]");
    if (!el) return;
    Promise.resolve(acao(el.getAttribute("data-a"), el.getAttribute("data-id"))).catch(function (e) {
      if (!seSessaoCaiu(e)) aviso(e.message || String(e), true);
    });
  });
  document.addEventListener("change", function (ev) {
    var f = ev.target.getAttribute && ev.target.getAttribute("data-f");
    if (!f || !S.det) return;
    S.filtros[f] = f === "ocultar" ? ev.target.checked : ev.target.value;
    desenharProjeto();
  });
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape") fecharForm();
  });
  window.addEventListener("hashchange", function () {
    fecharForm();
    if (S.sessao) {
      rotear();
      window.scrollTo(0, 0);
    }
  });

  syncTema();
  api("GET", "/api/projetos/sessao")
    .then(function (s) {
      S.sessao = s;
      return rotear();
    })
    .catch(function (e) {
      $("principal").innerHTML = '<div class="vazio"><h2>Sem conexão com o servidor</h2><p>' + esc(e.message || e) + "</p></div>";
    });
})();

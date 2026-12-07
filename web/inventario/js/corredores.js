/* global qrcode */
(function () {
  var $ = function (id) {
    return document.getElementById(id);
  };
  function avisar(t) {
    $("aviso").textContent = t || "";
  }
  function lerLista() {
    var vistos = {},
      out = [];
    $("lista")
      .value.split(/[\n,;]+/)
      .forEach(function (x) {
        var c = x.trim().toUpperCase();
        if (c && !vistos[c]) {
          vistos[c] = 1;
          out.push(c);
        }
      });
    return out;
  }
  $("add").onclick = function () {
    var p = $("pref").value.trim().toUpperCase(),
      de = parseInt($("de").value, 10),
      ate = parseInt($("ate").value, 10),
      z = parseInt($("zeros").value, 10) || 1;
    if (isNaN(de) || isNaN(ate) || ate < de) return avisar("Intervalo inválido.");
    if (ate - de > 500) return avisar("Máximo de 500 por vez.");
    var novos = [];
    for (var n = de; n <= ate; n++) {
      var s = String(n);
      while (s.length < z) s = "0" + s;
      novos.push(p + s);
    }
    var atual = $("lista").value.trim();
    $("lista").value = (atual ? atual + "\n" : "") + novos.join("\n");
    avisar("");
  };
  function gerar() {
    var lista = lerLista(),
      saida = $("saida");
    saida.innerHTML = "";
    if (!lista.length) {
      avisar("Informe ao menos um corredor.");
      return false;
    }
    for (var i = 0; i < lista.length; i++) {
      if (lista[i].length > 20 || lista[i].indexOf("|") >= 0) {
        avisar("Corredor inválido (até 20 caracteres, sem “|”): " + lista[i]);
        return false;
      }
    }
    avisar("");
    saida.className = $("layout").value;
    var topo = $("ctx").value.trim();
    lista.forEach(function (c) {
      var qr = qrcode(0, "M");
      qr.addData("MZC|" + c);
      qr.make();
      var f = document.createElement("div");
      f.className = "folha";
      var t = document.createElement("div");
      t.className = "tit";
      t.textContent = topo || "Corredor";
      var q = document.createElement("div");
      q.className = "qr";
      q.innerHTML = qr.createSvgTag({ scalable: true, margin: 2 });
      var n = document.createElement("div");
      n.className = "nome";
      n.textContent = c;
      var k = document.createElement("div");
      k.className = "cod";
      k.textContent = "MZC|" + c;
      f.appendChild(t);
      f.appendChild(q);
      f.appendChild(n);
      f.appendChild(k);
      saida.appendChild(f);
    });
    return true;
  }
  $("gerar").onclick = gerar;
  $("layout").onchange = function () {
    if ($("saida").children.length) gerar();
  };
  $("imprimir").onclick = function () {
    if (gerar()) window.print();
  };
})();

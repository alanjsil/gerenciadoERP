// Mesmo tema do Gerenciador (localStorage "mazi_tema"); sem valor = escuro.
(function () {
  var t = null;
  try {
    t = localStorage.getItem("mazi_tema");
  } catch (e) {}
  if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
})();

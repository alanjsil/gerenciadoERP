// Aplica o tema salvo antes da primeira renderização, evitando o "flash" do tema errado.
(function () {
  try {
    var tema = localStorage.getItem("mazi_tema");
    if (tema === "light" || tema === "dark") {
      document.documentElement.setAttribute("data-theme", tema);
    }
  } catch (e) {}
})();

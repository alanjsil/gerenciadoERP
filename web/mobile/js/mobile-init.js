(function () {
  // Dentro do app Android ("MAZI Baixa"), empresa e tema vêm da tela Configurar do app (ponte window.MaziApp)
  // e a linha de título/empresa/atualizar/menu some: o app tem a própria barra.
  var tema = null;
  try {
    if (window.MaziApp) {
      document.documentElement.classList.add("em-app");
      tema = window.MaziApp.tema();
    } else {
      tema = localStorage.getItem("mazi_tema");
    }
  } catch (e) {}
  if (tema === "light" || tema === "dark") document.documentElement.setAttribute("data-theme", tema);
})();

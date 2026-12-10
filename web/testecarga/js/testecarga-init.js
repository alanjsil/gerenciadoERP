// /testecarga: sobe a cópia experimental da Carga Máquina (cargamaquina-teste.js) como página única,
// sem o shell do Gerenciador (sem menu lateral nem WindowManager).
(function () {
  var janela = window.Janelas && window.Janelas.cargamaquinaTeste;
  if (!janela) {
    console.error("cargamaquina-teste.js não carregou.");
    return;
  }
  janela.montar();
  janela.ativar();
})();

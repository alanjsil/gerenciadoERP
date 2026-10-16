// Registra o service worker (necessario para o navegador oferecer "Instalar app").
// So funciona em contexto seguro: https:// ou localhost.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", function () {
    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .catch(function () {});
  });
}

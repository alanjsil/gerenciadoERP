try {
  var elCaminho = document.getElementById("nf-caminho");
  if (elCaminho) elCaminho.textContent = window.location.pathname;
} catch (e) {}

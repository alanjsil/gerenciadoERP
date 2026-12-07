try {
  var el = document.getElementById("nf-caminho");
  if (el) el.textContent = window.location.pathname;
} catch (e) {}

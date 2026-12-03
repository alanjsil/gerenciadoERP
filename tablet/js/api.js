// Acesso a API do tablet. Sem dependencia do resto do Gerenciador.
window.TabletApi = (function () {
  async function pedir(url, opcoes) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(url, { ...opcoes, signal: ctl.signal });
      const corpo = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(corpo.detail || "Erro " + r.status);
      return corpo;
    } finally {
      clearTimeout(t);
    }
  }

  return {
    estado: () => pedir("/api/tablet/estado"),
    acao: (acao, extra) =>
      pedir("/api/tablet/acao", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acao, ...extra }),
      }),
  };
})();

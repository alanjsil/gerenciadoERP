// Indicador circular (270 graus, abertura embaixo), em SVG.
window.TabletComponentes = window.TabletComponentes || {};

window.TabletComponentes.Gauge = {
  props: { rotulo: String, valor: Number, cor: String },
  computed: {
    raio: () => 50,
    circ() {
      return 2 * Math.PI * /** @type {any} */ (this).raio;
    },
    arco() {
      return /** @type {any} */ (this).circ * 0.75;
    },
    trilha() {
      const t = /** @type {any} */ (this);
      return `${t.arco} ${t.circ}`;
    },
    preenchido() {
      const v = Math.max(0, Math.min(100, this.valor || 0));
      const t = /** @type {any} */ (this);
      return `${(t.arco * v) / 100} ${t.circ}`;
    },
  },
  template: `
    <div class="gauge" :class="'tom-' + cor">
      <span class="gauge__rotulo">{{ rotulo }}:</span>
      <svg class="gauge__svg" viewBox="0 0 120 120">
        <g transform="rotate(135 60 60)" fill="none" stroke-width="9" stroke-linecap="round">
          <circle cx="60" cy="60" :r="raio" class="gauge__trilha" :stroke-dasharray="trilha"/>
          <circle cx="60" cy="60" :r="raio" class="gauge__arco" :stroke-dasharray="preenchido"/>
        </g>
        <text x="60" y="68" text-anchor="middle" class="gauge__valor">{{ valor }}%</text>
      </svg>
    </div>`,
};

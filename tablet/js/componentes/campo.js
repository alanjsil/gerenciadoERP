// Linha "rotulo + caixa escura" (Nesting, Maquina, Operador...).
window.TabletComponentes = window.TabletComponentes || {};

window.TabletComponentes.Campo = {
  props: { rotulo: String },
  template: `
    <label class="campo">
      <span class="campo__rotulo">{{ rotulo }}</span>
      <span class="campo__valor"><slot /></span>
    </label>`,
};

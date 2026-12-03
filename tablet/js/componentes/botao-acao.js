// Botao do rodape: texto + barrinha colorida embaixo. `ativo` = estado atual (desabilitado).
window.TabletComponentes = window.TabletComponentes || {};

window.TabletComponentes.BotaoAcao = {
  props: { texto: String, cor: String, ativo: Boolean, vazio: Boolean },
  emits: ["acionar"],
  template: `
    <button type="button" class="botao" :class="{ 'botao--ativo': ativo, 'botao--vazio': vazio }"
            :disabled="ativo || vazio" :style="cor ? { '--barra': cor } : null"
            @click="$emit('acionar')">
      <span v-if="!vazio">{{ texto }}</span>
    </button>`,
};

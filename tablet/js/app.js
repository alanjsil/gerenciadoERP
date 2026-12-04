// App Vue da tela de tablet. Todo o layout e' projetado em 1920x1080 e escalado
// para caber na tela do aparelho (ver `escala`).
(function () {
  const { createApp, ref, reactive, computed, onMounted, onUnmounted } = Vue;
  const { Gauge, Campo, BotaoAcao } = window.TabletComponentes;

  const BASE_W = 1920;
  const BASE_H = 1080;
  const REFRESH_MS = 5000;

  // Botoes do rodape (3 linhas x 6). `estado` liga o botao a uma situacao da maquina;
  // `cor` e' a barrinha dos que nao sao estado.
  const BOTOES = [
    { acao: "trocar_operador", texto: "TROCAR OPERADOR" },
    { acao: "producao", texto: "PRODUÇÃO", estado: true },
    { acao: "setup", texto: "SETUP", estado: true },
    { acao: "parada", texto: "PARADA", estado: true },
    { acao: "trocar_plano", texto: "TROCAR PLANO" },
    { acao: "reportar_chapa", texto: "REPORTAR CHAPA" },
    { acao: "rejeitos", texto: "REJEITOS", cor: "laranja" },
    { acao: "manutencao", texto: "MANUTENÇÃO", cor: "azul" },
    { acao: "consulta", texto: "CONSULTA PRODUÇÕES" },
    { acao: "ajuda", texto: "SOLICITAÇÃO DE AJUDA" },
    { vazio: true },
    { vazio: true },
  ];

  const App = {
    components: { Gauge, Campo, BotaoAcao },
    setup() {
      const dados = ref(null);
      const erro = ref("");
      const aba = ref("autogestao");
      const hora = ref("");
      const escala = ref(1);
      let timer = null;
      let relogio = null;

      const botoes = computed(() =>
        BOTOES.map((b) => {
          if (b.estado && dados.value) {
            return {
              ...b,
              cor: dados.value.estados[b.acao].cor,
              ativo: dados.value.situacao === b.acao,
            };
          }
          return b;
        }),
      );

      const palco = computed(() => ({
        width: BASE_W + "px",
        height: BASE_H + "px",
        transform: `translate(-50%, -50%) scale(${escala.value})`,
      }));

      function ajustar() {
        escala.value = Math.min(window.innerWidth / BASE_W, window.innerHeight / BASE_H);
      }

      function tictac() {
        hora.value = new Date().toLocaleTimeString("pt-BR", { hour12: false });
      }

      async function carregar() {
        try {
          dados.value = await TabletApi.estado();
          erro.value = "";
        } catch (e) {
          erro.value = e.message;
        }
      }

      async function acionar(b) {
        if (!b.acao) return;
        try {
          if (b.acao === "trocar_operador") {
            const nome = window.prompt("Nome do operador:", dados.value.operador);
            if (!nome) return;
            dados.value = await TabletApi.acao(b.acao, { operador: nome });
          } else {
            dados.value = await TabletApi.acao(b.acao);
          }
          erro.value = "";
        } catch (e) {
          erro.value = e.message;
          setTimeout(() => (erro.value = ""), 4000);
        }
      }

      onMounted(() => {
        ajustar();
        tictac();
        carregar();
        window.addEventListener("resize", ajustar);
        timer = setInterval(carregar, REFRESH_MS);
        relogio = setInterval(tictac, 1000);
      });
      onUnmounted(() => {
        window.removeEventListener("resize", ajustar);
        clearInterval(timer);
        clearInterval(relogio);
      });

      return { dados, erro, aba, hora, palco, botoes, acionar, carregar };
    },
    template: `
      <div class="palco" :style="palco">
        <template v-if="dados">
          <header class="topo">
            <div class="topo__logo">MAZI <small>PRODUCTION</small></div>
            <div class="topo__ferramentas">
              <button type="button" class="ferramenta" aria-label="Ferramentas">&#128295;</button>
              <button type="button" class="ferramenta" aria-label="Atualizar" @click="carregar">&#10227;</button>
              <button type="button" class="ferramenta" aria-label="Configurações">&#9881;</button>
            </div>
          </header>

          <div class="titulo">
            <span class="titulo__maquina">{{ dados.maquina.codigo }} - {{ dados.maquina.nome }}</span>
            <span class="titulo__hora">{{ hora }}</span>
          </div>

          <div class="banner" :class="'tom-' + dados.situacaoCor">{{ dados.situacaoRotulo }}</div>

          <main class="corpo">
            <section class="indicadores">
              <gauge v-for="i in dados.indicadores" :key="i.id" :rotulo="i.rotulo" :valor="i.valor" :cor="i.cor"/>
            </section>

            <div class="linha">
              <campo rotulo="Nesting:" class="campo--largo"><b>{{ dados.nesting }}</b></campo>
              <campo rotulo="Prod./Plan.:" class="campo--largo"><b>{{ dados.produzido }} / {{ dados.planejado }}</b></campo>
            </div>
            <div class="linha">
              <campo rotulo="Inform.:" class="campo--largo">{{ dados.informacao }}</campo>
            </div>
            <div class="linha">
              <campo rotulo="Máquina:" class="campo--largo"><b>{{ dados.maquina.nome }}</b></campo>
              <campo rotulo="Últ. atua.:" class="campo--largo"><b>{{ dados.atualizadoEm }}</b></campo>
            </div>
            <div class="linha">
              <campo rotulo="Operador:" class="campo--largo"><b>{{ dados.operador }}</b></campo>
            </div>

            <nav class="abas">
              <button type="button" class="aba" :class="{ 'aba--ativa': aba === 'documentos' }" @click="aba = 'documentos'">Documentos</button>
              <button type="button" class="aba" :class="{ 'aba--ativa': aba === 'autogestao' }" @click="aba = 'autogestao'">Autogestão</button>
            </nav>
          </main>

          <section class="botoes">
            <botao-acao v-for="(b, n) in botoes" :key="n" :texto="b.texto" :cor="b.cor" :ativo="!!b.ativo"
                        :vazio="!!b.vazio" @acionar="acionar(b)"/>
          </section>

          <footer class="rodape">
            <span>{{ dados.versao_tela }}</span>
            <span class="rodape__marca">MAZI</span>
            <span>mazi.com.br</span>
          </footer>
        </template>
        <div v-else class="carregando">Carregando…</div>
        <div v-if="erro" class="aviso" role="alert">{{ erro }}</div>
      </div>`,
  };

  createApp(App).mount("#app");
})();

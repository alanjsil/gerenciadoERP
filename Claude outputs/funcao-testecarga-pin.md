# /testecarga — Carga Máquina experimental (fixar operação arrastando)

Cópia da janela Carga Máquina servida em `/testecarga`, para experimentar o **arrastar e fixar** operações no Gantt sem tocar no que funciona em produção. A janela do Gerenciador (`web/gerenciador/js/janelas/cargamaquina.js`) **não foi alterada**.

**Última revisão:** 2026-12-09

**Índice:** [O que é](#o-que-é) · [Como usar](#como-usar) · [O que a cópia não grava](#o-que-a-cópia-não-grava) · [Como funciona o pin](#como-funciona-o-pin) · [Arquivos](#arquivos) · [Estado atual e limites do pin](#estado-atual-e-limites-do-pin) · [Como retomar](#como-retomar) · [Backlog de melhorias](#backlog-de-melhorias-da-carga-máquina) · [Ordem sugerida](#ordem-sugerida)

## O que é

Página própria (`web/testecarga/`), sem menu lateral. Reusa `main-logic.js`, `carga-comum.js` e o CSS do Gerenciador. O motor, a checagem de material e o Gantt são a mesma lógica da Carga Máquina, copiada em `cargamaquina-teste.js` com os ajustes abaixo.

## Como usar

1. Abra `/testecarga` (o snapshot de produção é lido; nada é recalculado até a primeira fixação).
2. **Arraste** um bloco do Gantt para outro horário. Ele fica 📌, com contorno azul, e o plano é recalculado em volta dele.
3. **Duplo clique** → "Soltar (voltar ao automático)" desfaz uma. Menu **Gestão → Soltar todas as fixadas** desfaz todas.
4. Clicar numa operação destaca as outras da mesma ordem (amarelo) e desenha as setas; só o bloco clicado é arrastado.

## O que a cópia não grava

Nada no servidor e nada no IndexedDB do Gerenciador (`MaziMRP`). Em relação à original:

| Original | Em `/testecarga` |
| --- | --- |
| `salvarEstadoAtivo` grava snapshot (PUT) e IndexedDB | só memória da aba |
| Salvar / excluir cenário | desativados (cenários só podem ser carregados) |
| Salvar Tempo Padrão (config de produção) | aba removida |
| Calcular | funciona (precisa da senha, só lê `/api/carga-maquina/ordens`), mas o resultado fica só na aba |

As fixações ficam em `localStorage`, chave `mazi_testecarga_pins_<empresa>` (só neste navegador).

## Como funciona o pin

- Chave: `opId` (`rotId` do ERP). Valor: `{inicio, recurso}` (pista que a operação já ocupava).
- `executarPasseAgendamento` **reserva primeiro** os intervalos das operações fixadas na pista; as demais procuram vaga em volta. A operação fixada ocupa `inicio → inicio + horas` (calendário de turnos e feriados) e as seguintes da mesma ordem encadeiam depois dela.
- Ao soltar o bloco (`onMoverOperacao`): o início é levado ao próximo instante útil (e a 15 min pelo `snap`); é recusado se for **antes do início do planejamento** ou se bater com **outra operação fixada na mesma pista**. Se a operação anterior da ordem termina depois do início fixado, a fixação vale, mas o bloco ganha contorno vermelho tracejado e um aviso.
- O recálculo usa o `agendamentoAgora` do snapshot (não "agora"), para a fixação não deslocar o plano inteiro; a janela de tempo do Gantt é mantida (`recalcularMantendoJanela`).
- Só arrasta no tempo, dentro do próprio centro.
- A seleção por clique foi trocada: o original selecionava todas as operações da ordem (arrastar uma moveria todas). Na cópia seleciona só o bloco clicado e destaca a ordem por classe CSS (`destacarOrdemVisual`).

## Arquivos

- `backend/main.py`: rota `GET /testecarga` e `testecarga` em `_APPS_WEB`.
- `web/testecarga/index.html`, `js/cargamaquina-teste.js`, `js/testecarga-init.js`, `css/testecarga.css`.
- `tests/test_paginas_estaticas.py`: a página entra na lista de páginas e de apps.

## Estado atual e limites do pin

Feito e verificado no navegador (snapshot sintético, servidor de teste em porta à parte): arrastar, recálculo, recarregar mantendo a fixação, soltar todas, zero requisições de escrita.

**Não verificado:** dados reais de produção; centros com vários recursos; desempenho com milhares de operações; filtros do Gantt ligados durante o arrastar.

Limites conhecidos do pin, em ordem de importância:

1. **Só no navegador.** `localStorage` por empresa. Outro usuário ou outro PC não vê as fixações. Para valer para todos: guardar no servidor (backlog, item A).
2. **Só arrasta no tempo.** O vis-timeline não troca `subgroup` ao arrastar; a pista (`recurso`) é a que a operação já tinha ao ser fixada. Trocar de pista ou de centro exige UI própria (backlog C).
3. **Checagem de choque só vê o que está no Gantt.** `onMoverOperacao` olha os itens de `ganttItems`, que já vêm filtrados (Interno/Terceiro, datas, busca). Uma operação fixada e escondida por filtro não é checada, e o motor pode sobrepor duas fixações na mesma pista. Correção: checar contra `estado.pins` e `estado.operacoesAgendadasCompleto` em vez de `ganttItems`.
4. **Fixações órfãs.** Se a operação sai das ordens abertas (ordem encerrada), o `opId` fica em `estado.pins` para sempre. Inofensivo, mas deveria ser limpo ao carregar ou calcular (descartar pin cujo `opId` não existe em `estado.operacoes`).
5. **Fixação antes do predecessor** é permitida (só avisa, contorno vermelho). Decidir se deve bloquear ou empurrar o predecessor. Hoje o predecessor não se move para dar lugar.
6. **Recálculo com a "foto" de hoje.** A primeira fixação recalcula tudo usando o `agendamentoAgora` do snapshot, mas estoque e compras vêm do cache atual do IndexedDB (`MaziIndex`), e turnos, feriados e recursos da config atual. Se algo disso mudou desde o cálculo, o plano exibido pode diferir do snapshot salvo mesmo sem fixação.
7. **Piso do ERP (`pisoDtInicial`)**: com essa opção ligada, `centroProntoDesde` de um centro criado pela pré-reserva de uma fixação usa a `DT_INICIAL` da operação fixada, não a da primeira operação na ordem de prioridade (diferença pequena, só nesse modo).
8. **Sem resumo de impacto.** Fixar um bloco muito à frente faz a ordem passar do prazo (efeito correto), mas não há um "esta fixação causou N atrasos novos" antes de confirmar (backlog C).
9. **Blocos pequenos.** O zoom inicial do Gantt mostra o período todo e os blocos ficam com poucos pixels (comportamento já existente na original). Dar zoom antes de arrastar.
10. **Sem "desfazer"** do último arrasto (só soltar a operação ou todas).

## Como retomar

- **Subir o servidor de teste sem tocar no serviço de produção:** `SERVER_PORT=8765 python oracle_server.py` (o `.env` usa `setdefault`, então a variável de ambiente vence) e abrir `http://127.0.0.1:8765/testecarga`. Encerrar depois. Não rodar na mesma porta do serviço NSSM.
- **Dados para testar sem depender do snapshot real** (o `data/carga-maquina/` desta máquina está vazio): no Playwright, `page.route` em `/api/carga-maquina/snapshot` e `/api/carga-maquina/config` devolvendo um snapshot sintético (operações com `agInicioDate` e `agFimDate` em epoch-ms, `agRecurso`, `agHoras`, `meta.agendamentoAgora`) e `{}` de config. Foi assim que a verificação acima foi feita; o script não ficou no repositório.
- **A cópia nasceu de um script de patches** (cada troca conferida para ocorrer exatamente uma vez), mas esse script era temporário e **não está no repositório**. A fonte da verdade agora é `web/testecarga/js/cargamaquina-teste.js`, editado direto. Para ver o que difere da original, comparar com `web/gerenciador/js/janelas/cargamaquina.js` (procurar `agFixada`, `pinsFixados`, `onMoverOperacao`, `recalcularMantendoJanela`, `carregarPins` e os comentários "TESTE:").
- O JS é denso (uma função por linha, sem formatar). Ao editar, preferir trocas curtas e únicas; rodar `node --check` antes de recarregar.
- Testes: `pytest tests/test_paginas_estaticas.py -q` (a página e suas referências). Não há teste do motor.
- **Nada disto está commitado** (2026-12-09): `web/testecarga/`, a rota em `backend/main.py`, `tests/test_paginas_estaticas.py`, este doc e uma linha do `CLAUDE.md`.

## Backlog de melhorias da Carga Máquina

Origem: análise do módulo em 2026-12-09 (leitura de [função-carga-máquina.md](função-carga-máquina.md) e de `cargamaquina.js`). Cada item diz onde mexer e o risco. As limitações citadas vêm da seção 10 desse doc. Itens A a C continuam o pin; D a K são independentes.

### A. Persistir as fixações no servidor (continua o pin)
- **Por quê:** hoje só quem fixou vê. O PCP calcula e os demais consultam (modelo da Carga Máquina), então a fixação precisa viajar com o plano.
- **Como:** incluir `pins` no payload do snapshot/cenário (o servidor não interpreta o payload, então não precisa mudar o backend para guardar) **ou** rota própria `GET/PUT /api/carga-maquina/pins` em `data/carga-maquina/<empresa>/pins.json`, escrita atômica (tmp + `replace`) sob `_dados_carga_lock`, com `X-Senha-Faturamento`. Em `/testecarga`, enquanto for experimento, preferir rota separada para não misturar com o snapshot de produção.
- **Cuidado:** hoje qualquer um que salva sobrescreve o snapshot de todos (já anotado no CLAUDE.md); com pins isso fica mais sensível. Exigir senha ao salvar, como o resto.
- **Esforço:** médio.

### B. Cenários "e se" com fixações
- **Por quê:** simular uma sequência manual sem estragar o plano oficial. O ERP não guarda data por operação (`TORDENS_ROT` só tem a da ordem), então o plano ajustado só pode existir no Mazi.
- **Como:** salvar o cenário com os `pins` junto; "Comparar" dois cenários (atrasos, ocupação).
- **Esforço:** médio. Depende de A.

### C. Mover de pista ou de centro e mostrar o impacto antes de confirmar
- **Como:** botão no modal da operação "Mover para pista N"; para centro, restringir a centros que fazem a mesma operação (não há essa informação hoje, precisaria vir do cadastro). Antes de confirmar um arrasto, mostrar "N ordens passam a atrasar, M deixam de atrasar".
- **Esforço:** médio a alto.

### D. Saldo real por operação (maior ganho de precisão)
- **Hoje:** `construirOperacoesDeOrdens` usa `QTDE_PENDENTE` da ordem para **todas** as operações (limitação da seção 10), então operação já apontada continua ocupando máquina na carga.
- **Como:** usar o saldo da operação como o Apontamento de Ordens já calcula (`QTDE` da operação, menos refugo das operações anteriores, menos boas+refugo já apontadas na própria; ver [funcao-apontamento-ordens.md](funcao-apontamento-ordens.md)). Exige trazer o apontado por operação em `/api/carga-maquina/ordens` (`TORDENS_MOVTO`), ou uma consulta nova no mesmo padrão.
- **Risco:** mexe na rota de produção e na forma do payload; validar contra o Apontamento. Fazer primeiro na cópia (rota de teste lendo o mesmo SQL).
- **Esforço:** médio.

### E. Testes do motor
- **Hoje:** nenhum (seção 10). Agendamento, material e Gantt só se validam no navegador.
- **Como:** as primitivas de `carga-comum.js` são puras e testáveis em Node (`node:test`, sem build). O `executarPasseAgendamento` hoje depende do `estado` do módulo; extrair para `CargaComum` recebendo o estado por parâmetro (como o resto) para testá-lo, inclusive o pin. Casos: dois recursos, feriado no meio, fixação que colide, predecessor depois do pin.
- **Esforço:** médio. Recomendado **antes** de crescer o motor (A, C, D, F).

### F. Sequenciamento além do prazo (EDD)
- **Hoje:** prioridade entre ordens só por `DT_FINAL` (sem prazo vai para o fim).
- **Como:** prioridade manual por ordem (campo "urgente" ou peso) e/ou regra alternativa selecionável (FIFO por `DT_INICIAL`, folga mínima/critical ratio). Em `executarPasseAgendamento` é só o `sort` de `ordensPriorizadas`.
- **Esforço:** baixo a médio. Combina bem com o pin (o pin é a prioridade extrema).

### G. Terceiro com prazo próprio
- **Hoje:** operação Terceiro consome capacidade do centro e calendário como Interno.
- **Como:** para `origem==="Terceiro"`, duração = lead time fixo (campo por operação ou centro, em dias corridos), sem ocupar pista nem respeitar turno. Config nova (`temposTerceiro`) no mesmo padrão de `temposPadrao`.
- **Esforço:** médio. Mexe em config compartilhada (senha).

### H. Calendário por centro e config por empresa
- **Hoje:** um calendário global (2 turnos + feriados) e a config é igual para as empresas 1, 3 e 5.
- **Como:** `turnos`/`feriados` opcionais por centro em `recursosCentros[cod]`; `obterTurnosConfig` e `primeiroSlotLivre` passam a receber o centro. Config por empresa muda a chave/arquivo de `data/carga-maquina/config.json`.
- **Esforço:** médio a alto; fazer só quando as empresas divergirem de fato.

### I. Manutenção do código
- `cargamaquina.js` tem ~72 KB em linhas muito longas. Antes de crescer: dividir em motor (`executarPasse...`, material), Gantt (`renderTimeline`, setas) e modais/config, mantendo o padrão de janela `window.Janelas.<nome>`. As setas de precedência são um SVG por cima do Gantt (calculado por `getBoundingClientRect`); funciona, mas é frágil a mudanças de layout.
- **Esforço:** médio. Melhor depois de E (testes).

### J. Desempenho (a medir antes de mexer)
- Suspeitas, nenhuma medida: muitos itens no vis-timeline; os itens de fundo (turno/feriado) são até 400 dias de blocos; o recálculo completo a cada arrasto (até 6 passes de material). Se houver lentidão: medir com `performance.now()` em `calcularAgendamento` e em `renderTimeline`, depois agrupar fundos (um item por dia em vez de vários) ou recalcular só o que mudou.

### K. Pequenos acertos já vistos
- Feriados padrão acabam em dez/2027 (cadastrar depois disso).
- Lixeira de cenários sem interface (restaurar à mão de `cenarios/_excluidos/`).
- A checagem de material casa compras só por código, sem máscara, e depende do cache de outras janelas no IndexedDB (se o usuário nunca abriu Estoque ou Pedidos de Compra, o saldo vem vazio). Em `/testecarga` isso pesa mais, porque a página não carrega essas janelas: o saldo só existe se o Gerenciador já preencheu o cache neste navegador.
- Não existe versão para celular da Carga Máquina.

## Ordem sugerida

1. **E** testes do motor (rede de segurança).
2. **A** pins no servidor, com senha.
3. **D** saldo real por operação.
4. **C** mover de pista e impacto da fixação.
5. **F** prioridade manual; depois **B** cenários com fixações.
6. **G** e **H** só se o negócio pedir; **I** e **J** quando o tamanho ou a lentidão incomodar.

**Decisões que dependem de você (levantar amanhã):**
- A fixação deve **bloquear** o arrasto antes do predecessor ou só avisar?
- Os pins devem ser **por cenário** ou **globais** por empresa?
- Vale mover **Terceiro** com lead time próprio?
- Quem pode salvar o plano? Hoje, qualquer um.

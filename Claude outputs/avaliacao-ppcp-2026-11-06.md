# Avaliação do Gerenciador MAZI pelo olhar de um PPCP novo

> Feita em 2026-11-06 e **revalidada no mesmo dia contra a base de produção**. Os números são uma foto daquele dia e o
> ERP muda sempre: meça de novo antes de usar em reunião.
>
> **Histórico:** a primeira versão foi medida numa base de testes parada em 26/10 (sem dado quente). Esta versão
> refaz as medições na produção, com dados de hoje, e corrige o que mudou. Onde o número antigo ajuda a comparar, ele
> aparece entre parênteses como "antes".
>
> **Já feito no mesmo dia:** aviso "Dados do ERP até", % de operações sem tempo na Carga e compra vencida fora do
> saldo projetado. O texto abaixo descreve o sistema **antes** dessas mudanças, salvo indicação contrária. O cálculo
> da Carga foi refeito hoje (12:32), já com essas mudanças e com tempos padrão aplicados.

## Contexto

Pedido: no papel de PPCP no primeiro dia, dizer o que é bom, o que é ruim e o que precisa melhorar.</br>
Base: documentação, código e consultas somente leitura no Oracle de produção (empresa 1; empresas 3 e 5 na seção final). Nada foi alterado.

**Veredito:** é uma ótima ferramenta para **enxergar** o ERP, bem melhor do que abrir tela por tela. Mas ainda
não dá para **planejar** com ela: hoje mostra o que existe, e não me diz o que fazer primeiro. As recomendações
(necessidade, carga, material) dependem de dados e fórmulas que eu ainda não assinaria. Parte disso é
software; a maior parte é cadastro e disciplina de processo, que nenhuma tela resolve sozinha.

A revalidação na produção **confirmou o veredito**: os números mudaram pouco e a leitura é a mesma.

## Sobre a base: não está parada

A primeira versão desconfiou de uma base parada desde 26/10. Na **produção isso não é verdade**: ordens, pedidos e
notas têm movimento de hoje (06/11). A base de **homologação** é que está defasada (último pedido de venda em 19/10).
Por isso os atrasos agora usam a **data de hoje**, e não 26/10.

O ponto sobre o sistema continuava válido: ele não dizia até quando os dados iam. O `/api/health` só testa se o
banco responde. O aviso "Dados do ERP até" (`/api/erp/ultimo-dado`) já resolve isso na versão desktop.

**Como medir atraso de OF:** nas OFs abertas (OFA/OFM), `TORDENS.DT_ENTREGA` **não é o prazo**: é a data da última
entrega parcial (vazia em 366 das 465 abertas). O prazo prometido é `DT_FINAL`. Medir por `DT_ENTREGA` dá só 99
vencidas e esconde o problema; o número certo é o de `DT_FINAL`.

## O que os dados mostram (empresa 1, produção, 06/11/2026)

| Indicador                                           | Resultado hoje                                                   | Antes (base de teste)         | Como eu leio                                 |
| --------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------- | -------------------------------------------- |
| Ordens de fabricação abertas e vencidas (`DT_FINAL`) | **395 de 465 (85%)**; 209 com mais de 30 dias, 93 com mais de 90 | 347 de 418 (83%); 212; 92     | Data de OF não serve hoje para priorizar     |
| OFs vencidas sem nenhum apontamento                 | **304 de 395 (77%)**                                             | cerca de 7 em 10              | Não começaram, ou a fábrica não aponta       |
| Linhas de pedido de venda vencidas (só TIPO PDV)    | 59 de 68; **nenhuma** com mais de 30 dias (54 de 1 a 7 dias)     | 47 de 88; só 1                | Venda real está pouco atrasada               |
| Linhas de pedido de compra vencidas                 | **301 de 522 (58%)**; 75 com mais de 30 dias, 13 com mais de 90  | 144 de 353 (41%); 68          | Falta rotina de cobrança/reprogramação       |
| Linhas de roteiro das OFs abertas sem tempo         | **453 de 627 (72%)**                                             | 422 de 569 (74%)              | A carga máquina sai muito abaixo da real     |
| Tempo padrão no último cálculo salvo (refeito hoje) | **453 operações** (antes: 0), 4.008 h em 626 operações           | 0 operações; 589 h em 569     | O paliativo agora está em uso, mas é estimado |
| Operações com material em falta no último cálculo   | 182 de 626 (29%), já sem tratar compra vencida como recebida     | 179 de 569                    | Checagem de material continua sinalizando    |
| Previsão x faturado, jul–set (itens com previsão)   | 2.461 x 1.809 por mês                                            | 2.461 x 1.784                 | 36% acima (antes 38%)                        |
| Previsão x faturado, ago–out (itens com previsão)   | 2.291 x 1.398 por mês                                            | não medido                    | 64% acima, e a diferença cresce              |
| Itens com previsão e sem nenhuma venda no trimestre | **199 de 419 (47%)**                                             | 213 de 428                    | Previsão gerando necessidade sem cliente     |
| Itens com previsão acima do dobro do faturado       | 324 de 419 (125 se só contar quem teve venda)                    | 333 de 428                    | Mesma causa                                  |
| Itens com OF aberta e consumo médio zerado          | 72 de 352 (20%)                                                  | 53 de 319                     | Cobertura sai vazia nesses itens             |
| Itens com OF aberta sem nenhuma segurança           | 326 de 352 (93%)                                                 | 303 de 319                    | Só é problema se não for fabricar sob pedido |
| Itens com OF aberta e TR zerado                     | **0 de 352**                                                     | 0 de 319                      | Ponto positivo                               |

Notas de definição:

- Pedido de venda é só `TIPO='PDV'`. Orçamentos (ORC) e simulações (SIM) somam mais de 5.000 linhas em aberto, com cauda
  de 1.800 acima de 30 dias: é lixo de simulação, não demanda firme. Quem somar tudo vai ver um atraso falso.
- Faturado: itens de NF de saída não cancelada. O 1.809 por mês só bate com o do documento quando restrito aos itens
  que têm previsão; somando todos os itens o faturado é **7.898 por mês**. Ou seja, a previsão cobre só uma parte do que
  se vende, e a comparação é entre quantidades em unidades diferentes.
- A previsão quase não muda de mês a mês (2.094 em out, nov e jan, para 260 itens; dez 1.965). O faturado também pode
  estar limitado por falta de produto, então a diferença não é só erro de previsão.
- Previsão: 419 itens contados por código (antes 428). Itens com OF aberta: 352 contados por código de item.

**A "contradição" da primeira versão se explica.** Eu estranhava 83% das OFs vencidas e quase nenhum pedido de venda muito
atrasado. Nenhuma OF aberta (OFA ou OFM) tem pedido de venda ligado em `TORDENS.ITPDV_ID`: as 395 vencidas são ordens
de **reposição de estoque ou para previsão**, e o atraso delas não se mede contra pedido de cliente. A hipótese de que a
fábrica produz mais para previsão do que para pedido se confirma. O que continua preocupando é que a data de OF não é
reprogramada (209 com mais de 30 dias) e que 77% das vencidas não têm nenhum apontamento: ou não começaram, ou o chão de
fábrica não está apontando. É a primeira coisa que eu iria checar na fábrica.

## O que é bom

- **Visão única do ERP:** estoque, ordens, estrutura, compras, vendas e fiscal no mesmo lugar, com dado ao vivo.
- **Estrutura confiável:** as regras de máscara bateram com a função do ERP em todas as máscaras ativas (394
  inclusões e 276 exclusões idênticas). Fantasma e vínculo vencido também são tratados.
- **Posição por Estrutura:** responde à pergunta do dia a dia, "quero fazer X, o que falta?".
- **Análise de Estoque:** parado, excesso e compra evitável viram conversa de dinheiro com Compras.
- **Origem das Demandas do MRP:** explica por que uma compra existe, e separa o que não conseguiu identificar.
- **Celular:** OF, faltas, estoque e compras no chão de fábrica.
- **Risco baixo para o ERP:** quase só leitura, com poucas gravações conhecidas e documentadas.
- **Honestidade da documentação:** as fórmulas adaptadas e as pendências estão escritas. Isso me poupa semanas.
- **Estabilidade:** serviço com reinício automático, testes, tela rápida e mesma regra de faturamento nos relatórios.

## O que é ruim

**Pode me levar a uma decisão errada**

1. **O "MPS" não é um plano no tempo.** Soma tudo em um número só: demanda de qualquer data, previsão apenas do
   mês corrente e compra vencida como se fosse entrada. A data sugerida é só hoje + TR, sem calendário.
   (Conferido no código: `main.py` linhas 693-766, 413, 359-369 e 706.)
2. **As fórmulas de necessidade nunca foram validadas pelo PCP** (pendência 5.1, "uma reunião", ainda aberta). Essa
   reunião agora é minha. Enquanto não acontecer, não uso a Nec. Prod. Política para mandar produzir.
3. **Previsão sem venda vira necessidade**, porque a demanda usa o maior entre previsão e pedido liberado: 199 dos
   419 itens com previsão não venderam nada no trimestre. O consumo médio é digitado à mão; a média real de 3 meses
   aparece na tela, mas não entra em nenhuma conta.
4. **A carga máquina parecia folgada sem estar.** Operação sem tempo ocupa só cerca de 5 minutos: o cálculo anterior
   deu 589 h para 569 operações. Com tempo padrão aplicado hoje, o mesmo universo passou para **4.008 h em 626
   operações**, ou seja, a carga real é cerca de 7 vezes maior do que a que o sistema mostrava. Mas essas 453
   operações usam tempo **estimado**, não medido. Terceiro também ocupa capacidade como se fosse interno: 123 das
   627 operações são de terceiro (Serviço Externo e Pintura Externa) e todas estão sem tempo.
5. **A checagem de material era otimista.** Compra vencida contava como se já tivesse chegado (corrigido hoje em
   [carga-comum.js:219-249](../public/js/carga-comum.js#L219)), e a compra de uma variante cobre a falta de outra.
   Ainda assim, 182 de 626 operações (29%) saem com material em falta, e 110 foram empurradas por material.
6. **Há mais de uma resposta para "quanto falta?".** MPS, Posição por Estrutura, checagem da Carga e Perfil do
   MRP calculam de formas diferentes, e a tela não explica por que divergem.

**Falta para o trabalho do dia a dia**

7. **Não existe uma fila de ação.** Tenho muitos relatórios, mas nenhum diz "estas 20 ordens seguram pedido de
   cliente, e estas compras seguram essas ordens".
8. **Não achei indicador de desempenho:** entrega no prazo, aderência ao plano, lead time real, acurácia da previsão.
9. **O plano não volta para o ERP nem tem ajuste fino.** O Gantt não aceita mover ordem, o turno é único para
   todos os centros e o resultado fica fora do ERP. Na prática, é simulação.
10. **A ligação OF → pedido é parcialmente inferida.** Em ordens firmes (OFA), só 38–65% encontram o pai. E o campo
    direto `TORDENS.ITPDV_ID` está vazio em todas as OFs abertas (OFA e OFM), então a ligação direta com o pedido de
    venda que a pendência 10.2 imagina **não está disponível hoje**. As OFs abertas têm outro vínculo (`ITPF_ID`, em 99% das
    OFA e 96% das OFM; ainda não validei o que ele referencia).
11. **A Lista de Faltas é um portal à parte**, com empresa fixa no servidor (`maquinas`): trocar de empresa no
    sistema não troca a lista, e só o cruzamento com as ordens muda. Um "chegou" marcado errado só se desfaz no app
    original da Lista de Faltas.

**Controle**

12. **Não há login nem rastro de quem fez o quê.** Existem senhas compartilhadas por papel (faturamento/Carga/Calendário e
    Controle de Ordens), mas nenhuma identifica pessoa, e o log registra só IP, rota e status. Os relatórios, a Origem do
    MRP e os endpoints de faltas são abertos; qualquer pessoa pode sobrescrever o cálculo salvo ou atualizar a Lista de
    Faltas, que grava em sistema externo sem senha.
13. **Senhas fixas no código versionado:** as do Controle de Ordens estão em [main.py:3915](../main.py#L3915) e a do
    faturamento em [main.py:1994](../main.py#L1994).

## O que eu faria, em ordem

**Sem programar (primeiros 30 dias)**

1. ~~Confirmar com a TI se a produção também está parada.~~ Resolvido: a produção está viva. Pedir só para a TI deixar a
   homologação atualizada, se ela for usada para testes.
2. Validar as fórmulas do MPS com quem decide (pendência 5.1).
3. Limpar as OFs: para cada vencida, reprogramar, encerrar ou cancelar (395 vencidas, 209 com mais de 30 dias). Sem
   isso, nenhuma prioridade funciona.
4. Revisar a previsão com o Comercial, começando pelos 199 itens sem venda.
5. Cadastrar tempos reais dos centros gargalo, em vez de depender do tempo padrão estimado. Os centros que mais pesam
   são Serviço Externo (112 operações sem tempo), Montagem (84), Torno Convencional (49), Torno CNC (46), Soldagem
   (37), Pintar Interno (36) e Embalagem (35); esses 7 somam 399 das 453.
6. Criar a rotina semanal de cobrança das 301 linhas de compra vencidas (75 com mais de 30 dias).
7. Acompanhar o apontamento na fábrica por uma semana, começando pelas 304 vencidas sem apontamento.

**No sistema: correções pequenas (já feitas hoje, itens 1 a 3)**

1. Mostrar "Dados do ERP até dd/mm" na tela, com alerta se estiver parado. **Feito.**
2. Na Carga, mostrar a % de operações sem tempo. **Feito, mas o aviso só conta quem não tem nem tempo nem padrão**; como
   hoje o padrão cobre todas, o aviso fica oculto. Falta um indicador da % que usou tempo padrão (estimado).
3. Na checagem de material, não tratar compra vencida como recebida. **Feito.**
4. Mover as senhas fixas para o `.env` e trocá-las, já que estão no histórico do git. **Pendente.**

**No sistema: médio prazo**

5. Criar a **Fila do Dia**, com OFs e compras que seguram pedido real. **Atenção:** a ideia de usar `TORDENS.ITPDV_ID`
   não serve, porque o campo está vazio nas OFs abertas. Antes é preciso entender o `ITPF_ID` ou usar a explosão da
   demanda (pendência 10.2 precisa ser reescrita).
6. Criar os indicadores de entrega no prazo, aderência e previsão x real.
7. Abrir o MPS por período, semana ou mês (`TPREV_VENDAS` já tem os meses seguintes e colunas por semana).
8. Criar login simples por usuário e registrar quem alterou o quê.

**Deixaria para depois:** arrastar ordens no Gantt, outros métodos de sequenciamento e reescrever o Perfil do
Item. Fazem pouco sentido enquanto 72% dos tempos estiverem vazios (ou estimados) e as datas não forem confiáveis.

## Empresas 3 e 5 (medido em produção, 06/11)

| Métrica                                       | Empresa 1       | Empresa 3       | Empresa 5      |
| --------------------------------------------- | --------------- | --------------- | -------------- |
| OFs abertas (sem OFE)                         | 465             | 176             | 34             |
| OFs vencidas (`DT_FINAL`)                     | 395 (85%)       | 159 (90%)       | 26 (76%)       |
| OFs vencidas há mais de 30 dias               | 209             | 138             | 9              |
| Linhas de roteiro sem tempo                   | 453 de 627 (72%) | 60 de 261 (23%) | 34 de 34 (100%) |
| Linhas de pedido de compra pendentes          | 522             | 201             | 401            |
| Compras vencidas                              | 301 (58%)       | 118 (59%)       | 298 (74%)      |
| Linhas de pedido de venda em aberto (PDV)     | 68              | 226             | 83             |
| Pedidos de venda vencidos                     | 59              | 90              | 6              |

Leitura: o problema de OF vencida é igual ou pior nas empresas 3 e 5. Na empresa 5, **nenhuma** linha de roteiro tem
tempo, então Carga Máquina e MPS não calculam nada confiável para ela. A empresa 5 tem mais linhas de compra pendentes
(401) do que OFs abertas (34), e 74% delas estão vencidas. A empresa 3 tem mais pedidos de venda em aberto (226) do que
a empresa 1.

## OFE: o que é de fato

Eu duvidava do volume de OFE. A investigação em produção explica:

- **OFE é ordem de apontamento retroativo**, emitida já encerrada (`SITUACAO='L'`, `FINAL=1`). Não é ordem planejada
  nem de terceiro. O código a chama de "externa/terceirizada", e isso não bate com o uso: só 12% das OFE dos últimos 90
  dias têm operação de terceiro.
- Volume: 5.891 emitidas nos últimos 365 dias e 1.911 encerradas nos últimos 90 (797 itens distintos). São criadas por
  gente do setor (expedição, PCP), e não por rotina automática. Todas têm roteiro e nenhuma tem pedido de venda.
- **Não serve para medir pontualidade.** A data de fim (`DT_FIM_ORD`) é nula em 100% delas; usando `DT_ENTREGA` contra
  `DT_FINAL`, dá 50,4% no prazo e mediana de 0 dia. Mas 54% nascem com `DT_FINAL` igual à emissão. Tirando essas, sobram 880
  OFE, só 18% no prazo e mediana de 37 dias de atraso. Tratar OFE como "entrada avulsa/retroativa", não como indicador
  da fábrica.
- Nos últimos 90 dias só existem encerradas do tipo OFE: não há OFA nem OFM encerrada, então não dá para medir prazo
  de fabricação com esse corte.

## O que não consegui avaliar

- **Uso real:** os logs desta máquina só têm acesso local (um IP, 190 requisições, de 04 a 06/11, por causa da rotação
  de 1.000 linhas), então não dá para saber quais telas o pessoal usa. Isso não prova que ninguém mais usa o sistema.
- **Unidades da previsão x faturado:** a previsão cobre só uma parte do que se fatura (7.898 por mês contra 1.809 dos
  itens com previsão). Falta alinhar unidade e escopo com o Comercial.
- **O que o `ITPF_ID` referencia nas OFs:** preciso confirmar se é o vínculo com o plano/previsão.
- **Fábrica:** tudo aqui vem de tela, código e banco. Ainda falta ver o chão de fábrica e ouvir quem usa o sistema.

# Tablet do operador (rota `/tablet`)

Tela fixa no chão de fábrica para o operador se identificar, iniciar a produção de uma ordem com contagem de tempo, registrar
setup, paradas e refugo. Este documento é um **rascunho de escopo**: reúne o que foi decidido, o que já existe e o que falta definir.

**Última revisão:** 2026-12-11 — três rodadas de respostas do Alan; paradas não descontam no ERP, apontamento com quantidade 0 e postos da montagem.

## Índice

- [1. Situação atual do código](#1-situação-atual-do-código)
- [2. Escopo por botão](#2-escopo-por-botão)
- [3. O que o banco mostra](#3-o-que-o-banco-mostra)
- [4. Decisões](#4-decisões)
- [5. Fluxo proposto](#5-fluxo-proposto)
- [6. Rede](#6-rede)
- [7. Perguntas em aberto](#7-perguntas-em-aberto)
- [8. Próximos testes no banco de teste](#8-próximos-testes-no-banco-de-teste)

## 1. Situação atual do código

- [tablet_rotas.py](../backend/tablet_rotas.py) e [web/tablet/](../web/tablet/) (Vue 3 local, layout 1920x1080 escalado).
- Dados de demonstração em memória; **não lê nem grava no ERP**.
- O estado é **um só para o servidor inteiro**: dois tablets veriam a mesma máquina, operador e situação.
- Rotas: `GET /api/tablet/estado` e `POST /api/tablet/acao`. Só funcionam Produção, Setup, Parada (trocam o rótulo) e Trocar
  operador (digita um nome, sem senha). O resto responde 501.

## 2. Escopo por botão

| Botão | Decisão | O que deve fazer | Base existente |
| --- | --- | --- | --- |
| Trocar operador | Fazer | Login com usuário e senha do ERP | [login_focco.py](../backend/login_focco.py) |
| Produção | Fazer | Informar a OF, carregar as opções relevantes e começar a contar o tempo | [Apontamento de Ordens](funcao-apontamento-ordens.md) |
| Setup | Fazer, investigar gravação | Registrar o tempo de setup (talvez em tabela própria) | seção 3 |
| Parada | Fazer, investigar gravação | Registrar paradas (talvez em tabela própria) | seção 3 |
| Rejeitos | Fazer | Registrar refugo com motivo e causa | [Apontamento de Ordens](funcao-apontamento-ordens.md) |
| Trocar plano | Talvez vire **Trocar produção** | Alternar entre os dois postos que dividem o tablet (montagem) | — |
| Reportar chapa | **Remover** | — | — |
| Manutenção | A definir | | |
| Consulta produções | A definir | | |
| Solicitação de ajuda | A definir | | |

Também **a definir** (não citados): indicadores Disp./Qualid./Efic./OEE, campos Nesting e Inform., abas Documentos e
Autogestão, ícones do topo (ferramentas, atualizar, configurações).

## 3. O que o banco mostra

Consulta somente leitura no banco de teste em 2026-12-11.

**Paradas.** O ERP tem tabelas próprias, todas **vazias**:

| Tabela | Guarda | Restrição |
| --- | --- | --- |
| `TPARADAS_ORD_ROT` | início, fim, motivo, funcionário e usuário | exige `ORDEM_MOVT_ID` (apontamento já gravado) |
| `TORDENS_MOVTO_PAR` | início e fim | exige `ORDEM_MOVT_ID` |
| `TPARADAS_MAQUINAS` | máquina, centro, dia, turno e tempo total | exige máquina; não tem início/fim |

Consequência: uma parada em andamento, antes de existir o apontamento, ou sem ordem, não cabe nas duas primeiras. Caminho
provável: tabela própria para o tempo real e, se valer a pena, cópia para o ERP ao apontar (**não testado**).

**Setup.** Nas tabelas procuradas não apareceu registro de setup realizado em uso (`TSETUPS_MAQ_ITEM` vazia). Existe o tempo
padrão `TORDENS_ROT.TEMPO_PREPAR`, preenchido em 3.028 de 303.361 operações (cerca de 1%).

**Operador.** O apontamento precisa de `FUNC_ID`. Na empresa 1, só **27 de 78** funcionários ativos têm `USU_ID` preenchido
(`TFUNCIONARIOS`). O login do ERP sozinho não identifica o funcionário dos demais.

**Motivos de parada.** O cadastro é `TMOTIVOS_PAR_MAQ` (`CODIGO`, `DESCRICAO`, `EMPR_ID`), hoje vazio.

**Campos de tempo.** `TORDENS_MOVTO` tem `HORA_INICIO`, `HORA_FIM`, `INTERVALO`, `TEMPO` e `TEMPO_PARADA_MAQ`. Não há nela um
campo de setup realizado. `TORD_MOV_FAB_MAQ` (apontamento x máquina) tem `TEMPO_PREPAR`, mas nenhuma das 109 linhas o preenche;
**não testado** se serve para o setup.

**Máquina.** `TMAQUINAS` tem 8 registros; `TCENTROS_TRAB` tem cerca de 84 (estatística da tabela), 13 deles com OF aberta na
empresa 1.

**Tempo.** A tela de apontamento atual grava `TIPO_APONT='TP'` (tempo padrão). Gravar o tempo contado é o tipo `IH`, ainda
com pontos a confirmar (intervalo, mais de um homem, virada do dia): seção 6 do
[Apontamento de Ordens](funcao-apontamento-ordens.md).

## 4. Decisões

Respostas do Alan em 2026-12-11.

| Tema | Decisão |
| --- | --- |
| Tablet | Nas máquinas, um por máquina. Na montagem, um tablet no meio usado pelos dois postos vizinhos, alternando |
| Operador x ordem | O tempo é medido por operação. Um operador em mais de uma é raro e não é prioridade |
| Várias OFs na máquina | Raro; fora da primeira versão |
| Aparelho | Tablet em modo quiosque; modelo ainda não escolhido |
| Rede | **Sem modo offline** (muitos riscos); a rede precisa ser garantida. Substitui a resposta anterior |
| Operadores | Serão criados os usuários no ERP |
| Sessão | Vale até trocar de operador (hoje o token vence em 2 h) |
| Escolha da operação | Ideal automática; para validar, o operador escolhe |
| Encerramento | Botão Finalizar: boas, refugo e se é final |
| Tempo | Vai para o ERP, nos campos existentes; se faltar campo, criamos |
| Intervalos | O operador sinaliza parada e informa o motivo |
| Troca de turno | Quem sai encerra a produção dele (apontamento parcial); quem entra abre outra na mesma operação |
| Apontamento recusado | O PPCP resolve |
| Setup | Por enquanto, toda troca de ordem exige setup. Começa ao informar a OF; o botão Produção o encerra |
| Paradas | Pode haver parada sem ordem; motivos e tabelas a criar/investigar |
| Refugo | Por ora, informado no Finalizar |
| Paradas x tempo no ERP | Por enquanto **não descontar**. As paradas ficam registradas para o OEE (uso ainda em aberto) |
| Fim de turno sem peça pronta | Grava apontamento com quantidade 0, para não perder o tempo |
| Esqueceram de encerrar | Provavelmente um watchdog; regra **a definir** |
| Postos da montagem | Os dois são do mesmo centro de trabalho |
| OEE e indicadores | Fora desta fase |

## 5. Fluxo proposto

1. Operador faz login.
2. Informa a OF e escolhe a operação: o **Setup** começa a contar.
3. **Produção** encerra o setup e começa a contar.
4. **Parada** (com motivo) interrompe; **Produção** retoma.
5. **Finalizar** pede boas, refugo (motivo e causa) e se é final, e grava no ERP.

Parada sem ordem é permitida a qualquer momento.

**Troca de turno:** quem sai usa Finalizar sem marcar final; quem entra informa a mesma OF e operação.

**Dois postos no mesmo tablet:** cada posto tem seu operador, ordem, situação e tempos; o tablet mostra um por vez e
**Trocar produção** alterna. O outro continua contando.

**Horas no ERP (não testado):** `HORA_INICIO` = início da produção (setup fica fora) e `HORA_FIM` = Finalizar, sem descontar
as paradas.

**Identificação do posto:** como os dois postos da montagem têm o mesmo centro de trabalho, o centro não basta: o tablet
precisa de um cadastro próprio de postos.

**Quantidade 0:** a tela de apontamento atual exige boas + refugo maior que zero; o tablet precisa dessa exceção, sem marcar
final. O ERP aceitou quantidade 0 nos experimentos, mas o caso completo (baixa automática e tempo `IH`) não foi testado.

## 6. Rede

- Sem modo offline. A tela pode ser web, servida pelo próprio Gerenciador, aberta em modo quiosque (o quiosque do
  `apk-baixa` serve de base).
- Os tempos e a situação de cada posto ficam **gravados no servidor**, em tabela. Assim, queda de rede, reinício do tablet ou
  do servidor não perdem a contagem. Hoje o estado fica em memória.
- Sem rede, a tela avisa e bloqueia os botões.

## 7. Perguntas em aberto

1. Watchdog de produção esquecida aberta: quando age (fim do turno, tempo máximo), o que grava e quem é avisado?
2. Manutenção, Consulta produções e Solicitação de ajuda: seguem a definir.

## 8. Próximos testes no banco de teste

1. Apontamento com hora de início e fim (`IH`).
2. Apontamento com quantidade 0, `IH` e sem final, incluindo o estorno.
3. Parada ligada a um apontamento (`TPARADAS_ORD_ROT`) e cadastro de motivos (`TMOTIVOS_PAR_MAQ`).
4. Tempo de setup em `TORD_MOV_FAB_MAQ.TEMPO_PREPAR`.

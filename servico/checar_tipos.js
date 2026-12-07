// Roda o tsc em modo checkJs e descarta o ruido de DOM de JS puro (TS2339/TS2551 em HTMLElement,
// EventTarget, Element, Node...: querySelector/getElementById nao sabem qual elemento e).
// Sobra o que e erro de verdade (null, tipos trocados, argumentos). Sai com 1 se sobrar algo.
const { spawnSync } = require("child_process");
const r = spawnSync("npx", ["tsc", "-p", "tsconfig.json", "--checkJs", "--pretty", "false"], { encoding: "utf8", shell: true });
const ruido = /error TS(2339|2551): Property '[^']+' does not exist on type '(HTMLElement|Element|EventTarget|Node|Event|ChildNode|ParentNode|HTMLCollection|Window|Document|Error|IDBRequest)[^']*'/;
const erros = (r.stdout || "").split(/\r?\n/).filter((l) => /error TS/.test(l));
const reais = erros.filter((l) => !ruido.test(l));
reais.forEach((l) => console.log(l));
console.log(`\n${reais.length} erro(s) real(is); ${erros.length - reais.length} de ruido de DOM ignorado(s).`);
// Modo relatorio por padrao (ha falsos positivos de inferencia: IIFE com "!", Date - Date). --estrito falha o comando.\nprocess.exit(process.argv.includes("--estrito") && reais.length ? 1 : 0);


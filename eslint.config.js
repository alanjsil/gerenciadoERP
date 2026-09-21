// Lint leve pro frontend estatico (ver CLAUDE.md: sem bundler, sem build
// step, cada arquivo e' um <script> solto carregado direto por index.html).
// sourceType "script" porque nao sao modulos ES - top-level var/function de
// um arquivo NAO vaza pra outro (cada janela e' uma IIFE atribuida a
// window.Janelas.<nome>), entao no-undef fica limpo sem precisar listar
// globals cruzados manualmente.
const globals = require("globals");
const js = require("@eslint/js");

module.exports = [
  js.configs.recommended,
  {
    files: ["public/js/**/*.js"],
    languageOptions: {
      ecmaVersion: 2021,
      sourceType: "script",
      globals: {
        ...globals.browser,
        // CDN carregado via <script> em index.html - ver
        // https://cdnjs.cloudflare.com/.../Chart.js e
        // https://cdn.jsdelivr.net/npm/vis-timeline
        Chart: "readonly",
        vis: "readonly",
      },
    },
    rules: {
      "no-unused-vars": ["warn", { args: "none", caughtErrors: "none" }],
      // catch (e) {} vazio e' padrao deliberado neste projeto (ver
      // CLAUDE.md/_close_db: engolir erro de cleanup de proposito) -
      // desliga a regra generica em vez de gerar ruido em todo arquivo.
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
];

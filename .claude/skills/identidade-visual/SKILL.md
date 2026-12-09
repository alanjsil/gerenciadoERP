---
name: identidade-visual
description: Padrão de cores/tema do Gerenciador MAZI para QUALQUER tela nova ou alterada (página em web/, app Android apk-baixa/apk-contagem, relatório, modal, impressão). Use sempre que o pedido for criar ou mexer em uma tela, HTML, CSS ou layout Kotlin, mesmo que o usuário não fale de cor ou tema.
---

# Identidade visual MAZI

Fonte única das cores: `web/shared/css/mazi-tokens.css` (escuro padrão; claro com `<html data-theme="light">`).
Tema do usuário: `localStorage["mazi_tema"]` (`dark`/`light`), aplicado por `web/shared/js/mazi-tema.js`.

## Página web nova (checklist)
1. No `<head>`, **antes** do CSS da página: `<script src="/js/mazi-tema.js"></script>` e `<link rel="stylesheet" href="/css/mazi-tokens.css" />`.
2. No CSS da página use **só** `var(--bg|--card|--border|--text|--text2|--heading|--surface-1|--overlay|--accent|--green|--red|--yellow|--red-soft-text|--yellow-soft-text|--blue-soft-text|--on-accent)`.
   Fundos suaves: `color-mix(in srgb, var(--green) 14%, transparent)`. Nada de hex, `rgb()`, `#fff`/`#000` nem `prefers-color-scheme`.
3. SVG/gráficos: `fill`/`stroke` com `var(--x)` via `style` (não como atributo). Chart.js: leia os tokens com `getComputedStyle`.
4. Exceção: o que vai para o papel (etiquetas, folhas de QR) fica branco com texto escuro, dentro de `@media print` ou numa classe própria.
5. Nome de `.css`/`.js` deve ser único entre os apps (ver CLAUDE.md).
6. Referência de tela pronta: `web/ordens/` (simples) e `Inventario/paginas/` (completa).

## App Android (Kotlin, telas em código)
- Cores vêm de um objeto de paleta com os mesmos hex dos tokens (`Paleta` em `apk-baixa/.../Ui.kt`, `Cor` em `apk-contagem/.../Ui.kt`). Mudou lá, mude aqui e em `mazi-tokens.css`.
- Escuro por padrão; tema guardado no app; `setTheme(Theme_Material_NoActionBar | Theme_Material_Light_NoActionBar)` **antes** do `super.onCreate`, para diálogos e spinners seguirem.
- Nunca `Color.parseColor("#...")` solto em tela: sempre da paleta.

## Antes de terminar
Rode `python scripts/checar_cores.py` (acusa hex/cor fixa em `web/` fora dos arquivos de tokens e das exceções de impressão) e abra a tela nos dois temas.

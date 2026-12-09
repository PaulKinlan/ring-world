---
id: ui-script-decoder
title: "Procedural SVG builders'-script glyph renderer & vocabulary decoder panel (#1297)"
milestone: M4
wave: 18
package: packages/ui
owns:
  - packages/ui/src/panels/script-decoder/**
  - packages/ui/src/index.ts                     # additive alphabetical re-exports only
depends_on:
  - core-contracts
  - worldgen-lore
critical_path: false
size: M
design:
  - 05-architecture.md
  - 20-core-loop.md
  - 28-lore-and-discovery.md
  - 30-accessibility.md
---

## Goal

Build the dormant Wave M4-D **Builders' Script Decoder** HUD panel (`packages/ui/src/panels/script-decoder/**`) behind `?flags=lore-decoder` (`OFF` by default, zero default-page DOM or frame cost) that renders `worldgen-lore`'s deterministic 24-concept calligraphic vector glyphs (`GlyphStroke` lines, arcs, dots) as safe SVG DOM primitives (zero `innerHTML`), visualizes decoded vs. undiscovered ring concepts, projects site inscriptions (`[?]` masked when unknown, revealed when decoded), and presents the ring's historical timeline (`HistoryEvent`) cleanly within WCAG 2.2 AA (`>= 4.5:1`), `0.75–2.0×` UI scaling, `forced-colors: active`, and `.aw-clean` rules.

## Consumes

- Plain-data event contracts matching `docs/tasks/worldgen-lore.md` (`#1266` / `PR #1282`) passed across `SCRIPT_DECODER_EVENT` (zero direct `@arcward/worldgen` or `@arcward/sim` imports inside `@arcward/ui` Layer 6).
- `@arcward/ui` (`Panel`, `PanelInstance`, `h`, `setAttr`, `setText`, adaptive `--aw-bg` / `--aw-bg-alpha`, `.aw-ui button.aw-decoder-*` specificity-safe selectors).
- `@arcward/perfkit` (`measureBudget` in Chromium tests).

## Produces

- `packages/ui/src/panels/script-decoder/types.ts`: closed 24-concept label map, event constants (`SCRIPT_DECODER_EVENT`, `SCRIPT_DECODER_READY_EVENT`, `SCRIPT_DECODER_ACTION_EVENT`), and strict untrusted payload sanitization (`normalizeScriptDecoderDetail`).
- `packages/ui/src/panels/script-decoder/svg.ts`: deterministic zero-`innerHTML` procedural `<svg>` vector renderer converting `[0, 1]^2` `line`, `arc`, and `dot` primitives into finite clamped SVG elements.
- `packages/ui/src/panels/script-decoder/panel.ts`: dormant `<dialog>` + HUD launcher (`id: 'script-decoder'`, `area: 'bottom-left'`, `order: 70`), filter tabs (`All` / `Decoded` / `Locked`), keyboard navigation & Escape focus restore, polite `aria-live` announcements on decode state changes, and `< 0.01 ms` dormant / `< 0.15 ms` active `measureBudget`.
- Additive alphabetical exports in `packages/ui/src/index.ts`.

## Steps

1. Write Node & Chromium tests (`script-decoder.test.ts`, `script-decoder.browser.test.ts`) checking sanitization, procedural SVG primitive fidelity across `line`/`arc`/`dot` + degenerate/non-finite stroke rejection, dormancy, `SCRIPT_DECODER_READY_EVENT`, WCAG AA `>= 4.5:1` contrast, zero free-text inputs, `forced-colors` / `prefers-reduced-motion`, and `measureBudget` (`< 0.15 ms` active update).
2. Implement `types.ts`, `svg.ts`, `panel.ts`, and additive `packages/ui/src/index.ts` exports with zero edits to `style.ts` or `mount.browser.test.ts` (auto-discovered via `#1117`).

## Definition of done

- `pnpm exec biome check`, `@arcward/ui typecheck`, Node + Chromium tests, `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web build` all pass.
- Zero `packages/core`, `pnpm-lock.yaml`, `style.ts`, or `mount.browser.test.ts` edits; zero `innerHTML`; zero raw `performance.now()` in `*.test.ts`.

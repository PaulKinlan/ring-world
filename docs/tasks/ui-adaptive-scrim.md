---
id: ui-adaptive-scrim
title: "Adaptive luminance HUD scrim with WCAG 2.2 AA contrast floor (#166)"
milestone: M1.5
wave: 12
package: packages/ui
owns:
  - packages/ui/src/scrim.ts
  - packages/ui/src/scrim.test.ts
  - packages/ui/src/style.ts
  - packages/ui/src/style.test.ts
  - packages/ui/src/types.ts
  - packages/ui/src/mount.ts
  - packages/ui/src/mount.browser.test.ts
  - packages/ui/src/a11y.browser.test.ts
  - apps/web/src/flags/ui-adaptive-scrim.ts
  - apps/web/src/flags/ui-adaptive-scrim.browser.test.ts
depends_on: [app-shell, light, ui-onboarding-and-privacy, m1-integration]
critical_path: false
size: S
design: [00-vision.md, 02-star-and-day-night.md, 05-architecture.md, 08-performance-and-observability.md, 30-accessibility.md]
---

## Goal

Split out the remaining adaptive-scrim work (#166) from `ui-theodolite-and-controls` after #211 shipped in `PR #603` and #179 split cleanly into `instant-class-switch`. Dynamically adjust `@arcward/ui` panel scrim opacity across ring lighting regimes—lighter in orbital night, firmer against bright noon shadow-square/glare backdrops—while enforcing a contrast-derived minimum alpha (`0.74`–`0.88`) so all HUD text and status badges hold WCAG 2.2 AA (`>= 4.5:1`) over both `#ffffff` and `#000000`.

## Consumes

- `UI_CSS` tokens in `packages/ui/src/style.ts` (`--aw-bg: rgb(10 13 20 / 0.78)`, `--aw-bg-strong: rgb(10 13 20 / 0.94)`, `--aw-text: #f3f6fb`, `--aw-dim: #c3ccdc`, `--aw-accent: #ffc872`, `.aw-badge[data-status="ok"|"warn"|"over"]`, `@media (prefers-reduced-transparency: reduce)`, `@media (prefers-contrast: more)`, `@media (forced-colors: active)`). Note: `packages/ui/src/mobile-layout.ts` already consumes `var(--aw-bg)` and `@media (prefers-reduced-transparency: reduce)` (`var(--aw-bg-strong)`), so it inherits adaptive `--aw-bg-alpha` with zero edits.
- `mountUi` / `flush()` (`<= 4 Hz` update cadence, `UI_UPDATE_MS = 250`) in `packages/ui/src/mount.ts` and `UiState` in `packages/ui/src/types.ts` — zero `packages/core` contract changes required.
- `createLightSample()` and `lightAtInto(spec, absS, u, timeS, out, repairedMask?)` from `@arcward/light` (`packages/light/src/light.ts`), `absS` from `@arcward/core`, `App` (`app.spec`, `app.sim`) from `apps/web/src/app.ts`, and `LightSample` (`sunVisible`, `skyLight`) handling `squares`, `orbital`, and `artificial` schemes uniformly.

## Produces

- **Scrim luminance mapping (`packages/ui/src/scrim.ts`):**
  - `SCRIM_ALPHA_MIN = 0.74`, `SCRIM_ALPHA_DEFAULT = 0.78`, `SCRIM_ALPHA_MAX = 0.88` (verified over pure `#ffffff` backdrop: `0.74` yields `--aw-text` `7.95:1`, `--aw-dim` `5.33:1`, `--aw-accent` `5.64:1`, `.aw-badge[data-status="ok"]` `9.61:1`, `warn` `4.99:1`, `over` `4.98:1`; contrast drops below `4.5:1` on `warn` badges at `0.70`, hence the `0.74` floor).
  - Pure helper `scrimAlphaForLuminance(sceneLuminance?: number): number` returning `SCRIM_ALPHA_DEFAULT` when `sceneLuminance` is `undefined` or non-finite, otherwise clamping `sceneLuminance` to `[0, 1]` and linearly interpolating `SCRIM_ALPHA_MIN..SCRIM_ALPHA_MAX` rounded to `0.01` steps so minor lighting drift does not churn inline styles.
- **UI contract & styling (`packages/ui/src/{types,style,mount}.ts`):**
  - Optional `sceneLuminance?: number` on `UiState` (`packages/ui/src/types.ts`).
  - `--aw-bg: rgb(10 13 20 / var(--aw-bg-alpha, 0.78));` in `packages/ui/src/style.ts`.
  - In `mountUi`'s `flush()` (`packages/ui/src/mount.ts`), update `host.style.setProperty('--aw-bg-alpha', ...)` only when the resolved alpha string changes (zero per-frame style churn, zero allocations, and existing `@media (prefers-reduced-transparency: reduce)`, `@media (prefers-contrast: more)`, and `@media (forced-colors: active)` CSS rules override `--aw-bg` cleanly).
- **Web feature flag (`apps/web/src/flags/ui-adaptive-scrim.ts`, `?flags=ui-adaptive-scrim`):**
  - Subscribes to `app.sim` `'view'` (and `'artificialRepairs'` for scheme-C rings) inside `apps/web/src/flags/ui-adaptive-scrim.ts`, evaluates `lightAtInto(spec, absS(m.pos), m.pos.u, m.timeS, scratchLight, repairedMask)` with a single pre-allocated `LightSample`, maps `(0.65 * sunVisible + 0.35 * skyLight)` clamped to `[0, 1]` into `ui` updates when `app.hub` or UI accepts `UiState` updates (or bridges through `apps/web/src/flags/ui-onboarding-and-privacy.ts` cleanly — prefer an explicit `onState` / window hook or lightweight `CustomEvent` / shared `@arcward/ui` handle on `#arcward-ui` so `ui-onboarding-and-privacy.ts` stays untouched).
  - *Implementation note:* expose `--aw-scrim-luminance` or a small decoupled host event (`arcward:ui-scene-luminance` on `root` / `mountUi` listening when active, or keep wiring additive inside `apps/web/src/flags/ui-adaptive-scrim.ts` dispatching `sceneLuminance` cleanly once UI mounts) so this task owns zero edits to `ui-onboarding-and-privacy.ts`.

## Steps

1. Write unit tests first in `packages/ui/src/scrim.test.ts` (clamping `NaN`/`Infinity`/`< 0`/`> 1`, default `0.78`, quantized `0.01` steps across `[0.74, 0.88]`) and extend `packages/ui/src/style.test.ts` (`parseColor` resolving `var(--aw-bg-alpha, 0.78)`) to assert WCAG 2.2 AA (`>= 4.5:1`) for `--aw-text`, `--aw-dim`, `--aw-accent`, and `.aw-badge[data-status="ok"|"warn"|"over"]` over both `[255, 255, 255]` and `[0, 0, 0]` at `0.74`, `0.78`, and `0.88`.
2. Add `UiState.sceneLuminance?: number` (`types.ts`), `--aw-bg-alpha` fallback token (`style.ts`), and throttled `host.style.setProperty('--aw-bg-alpha', ...)` inside `mountUi` `flush()` (`mount.ts`).
3. Add browser tests in `packages/ui/src/mount.browser.test.ts` (verifying `--aw-bg-alpha` updates inside `flush()` and does not exceed `UI_UPDATE_MS` cadence or UI budgets) and `packages/ui/src/a11y.browser.test.ts` (axe / contrast checks at `sceneLuminance: 0`, `sceneLuminance: 1`, and `--aw-scale` `0.75` / `2.0`).
4. Add `apps/web/src/flags/ui-adaptive-scrim.ts` (`?flags=ui-adaptive-scrim`) + `apps/web/src/flags/ui-adaptive-scrim.browser.test.ts` computing `sceneLuminance` from `lightAtInto(...)` across `squares`, `orbital`, and `artificial` presets (`0` heap allocations in `'view'` handler, clean teardown), verify live Cloudflare Preview behind `?flags=ui-onboarding-and-privacy,ui-adaptive-scrim` across day (`t=0.5`) and night (`t=0.0`), and log results in `docs/log/YYYY-MM-DD-ui-adaptive-scrim.md`.

## Definition of done

- `node tools/check/src/cli.ts`, `pnpm exec biome check .`, `@arcward/ui` typecheck/Node/`chromium-isolated` tests (`style.test.ts`, `scrim.test.ts`, `mount.browser.test.ts`, `a11y.browser.test.ts`), and `@arcward/web` build/tests pass.
- WCAG 2.2 AA contrast (`>= 4.5:1`) verified programmatically for all panel text and badges over `#ffffff` and `#000000` at both `sceneLuminance: 0` (`0.74`) and `sceneLuminance: 1` (`0.88`), and `prefers-reduced-transparency: reduce`, `prefers-contrast: more`, and `forced-colors: active` override cleanly.
- UI overlay update cost remains well under `< 1 ms` per update pass and `< 0.2 ms/frame` per panel (`mount.browser.test.ts` budget check).
- Verified on the Cloudflare Preview URL behind `?flags=ui-onboarding-and-privacy,ui-adaptive-scrim` at noon and night (`0` console/page/GPU errors).

## Out of scope

- GPU auto-exposure luminance readback from `render-post` (#155) — can plug directly into `sceneLuminance` later as a renderer telemetry refinement.
- Diegetic HTML-in-canvas projected world-space survey callouts (`?flags=html-in-canvas`, separate M1.5/M2 task; second half of #166).
- `1`–`9` hot-swap (`#179`, split into `docs/tasks/instant-class-switch.md`) and Pocket Theodolite (`#211`, shipped in `PR #603`).
- Editing `docs/tasks/ui-theodolite-and-controls.md` directly (`AGENTS.md` forbids changing an existing task spec after work has started).

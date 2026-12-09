# 2026-12-09 — Ringworld Outpost Radio & Transponder Receiver (`?flags=outpost-radio`, `Alt+Shift+O`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/feat-ring-outpost-radio`
- **Issue refs:** `Refs #736, #1844`

## What Was Built

Added a strictly isolated, lazy-loaded Ringworld Outpost Radio & Transponder Receiver behind `?flags=outpost-radio` (OFF on bare `/`, zero edits to existing files):

1. [`apps/web/src/outpost-radio/scanner.ts`](../../apps/web/src/outpost-radio/scanner.ts)
   - Deterministic `scanOutpostRadio` using `absS`/`wrapAbsS`/`fromAbsS`/`normalisePos`/`deltaS` from `@arcward/core` (zero raw `Math.random`/`Date`/`**`), seam-safe `deltaPosS`, `-0 -> +0`, and `NaN`/out-of-range circumference fallback guards.
   - Generates world-anchored **Builder Relays**, **Rimwall Weather Buoys**, **Canyon Trail Beacons**, and **Arch Survey Transponders** within reception sectors around the player, computes free-space + band-pass tuned signal strength (`dBm`, `0..5` bars), azimuth bearing, distance, ETA, and decoded telemetry packet, plus guarded `localStorage` signal logging (accessing `globalThis.localStorage` strictly inside `try/catch`).
2. [`apps/web/src/outpost-radio/ui.ts`](../../apps/web/src/outpost-radio/ui.ts)
   - `#5106`-clean receiver drawer with `createElementNS` SVG signal-spectrum bar meter (zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`).
   - Supports `html.aw-clean` + `body:has(.aw-ui.aw-clean)` HUD suppression, `.aw-ui.aw-clean` clean-mode check, modal suppression (`dialog[open]`, `[aria-modal="true"]:not([hidden])` with `querySelector` fall-through), Shadow DOM `composedPath()[0]` + `isComposing`/`keyCode === 229` editable target checks, drawer `keydown` `stopPropagation()` (passing `Escape` and `Alt+Shift+O`), discrete `role="status"` `aria-live="polite"`, `:focus-visible`, `forced-colors` `Highlight` outline, `prefers-reduced-motion`, and clean `<style>`/`DOM` teardown in `destroy()`.
3. [`apps/web/src/outpost-radio/boot.ts`](../../apps/web/src/outpost-radio/boot.ts) & [`apps/web/src/flags/outpost-radio.ts`](../../apps/web/src/flags/outpost-radio.ts)
   - Auto-discovered `outpost-radio` flag (`OFF` on bare `/`, lazy-loaded via `import('../outpost-radio/boot.js').then(...).catch(...)` reporting to `obs.error`, `0` bytes loaded when disabled).
   - Collision-free `Alt+Shift+O` (`e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyO'`) hotkey, live player pose updates, frequency tuning & beacon logging, and `if (stopped)` unmount cleanup.
4. [`apps/web/src/outpost-radio/outpost-radio.test.ts`](../../apps/web/src/outpost-radio/outpost-radio.test.ts)
   - Unit & integration tests covering deterministic wrap-seam scanning, NaN/`-0`/throwing `localStorage` getter resilience, CPU budget (`measureBudget`), UI `#5106`/SVG/`stop()` cleanup, and flag lazy-loading/hotkey guards.

## Verification

- `npx biome check --write apps/web/src/outpost-radio apps/web/src/flags/outpost-radio.ts` -> passed (`Checked 5 files in 10ms. No fixes applied.`).
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`) -> passed (`exit 0`).
- `pnpm --filter @arcward/web exec vitest run --project node src/outpost-radio/outpost-radio.test.ts` -> passed (`1 passed (1)`, `4 passed (4)`, `scanOutpostRadio: 4.89 us/call (runner factor 1.00)`).
- `pnpm --filter @arcward/web exec vitest run --project node` -> passed (`Test Files 129 passed (129)`, `Tests 652 passed (652)`, `scanOutpostRadio: 4.82 us/call (runner factor 1.00)` inside full run).
- `node tools/check/src/cli.ts` -> passed (`repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- `pnpm --filter @arcward/web run build` -> passed (`built in 669ms`).

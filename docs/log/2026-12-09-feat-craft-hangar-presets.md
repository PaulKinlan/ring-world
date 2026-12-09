# 2026-12-09 — Ringworld Craft Hangar & Loadout Configurator (`?flags=craft-hangar`, `Alt+Shift+G`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/feat-craft-hangar-presets`
- **Issue refs:** `Refs #331, #736, #1844`

## What Was Built

Added a strictly isolated, lazy-loaded Craft Hangar & Loadout Configurator behind `?flags=craft-hangar` (OFF on bare `/`, zero edits to existing files; auto-discovered cleanly in Flag Hub via `#2325`):

1. [`apps/web/src/craft-hangar/catalog.ts`](../../apps/web/src/craft-hangar/catalog.ts)
   - Curated Ringworld craft loadouts (*Kzinti Scout Flycycle*, *Thermal Soarer Mk-II*, *Spill-Mountain Interceptor*, *Sub-Orbital Chord Clipper*, *Builder Survey Skiff*) with deterministic `@arcward/detmath` (`clamp`, `dlog`, `dsqrt`) flight-envelope calculation across live, Great, Small, and Bishop ring presets (`H = 8500 / g` ceiling, Mach, spinward/anti-spinward `v^2/R` `Δg`, Coriolis acceleration `2*omega*v`, zero banned `Math.*`/`Date`/`**`, `NaN`/`-0` safe).
   - `localStorage` persistence (`arcward.craft-hangar.v1`) accessing `globalThis.localStorage` strictly inside `try/catch` with `Object.hasOwn` + whitelist validation.
2. [`apps/web/src/craft-hangar/ui.ts`](../../apps/web/src/craft-hangar/ui.ts)
   - `#5106`-clean drawer with `createElementNS` SVG performance envelope bars (`0` `innerHTML`, `0` `.aw-ui[hidden]`, `0` `!important`).
   - Supports `html.aw-clean` + `body:has(.aw-ui.aw-clean)`, discrete `role="status"` `aria-live="polite"`, `:focus-visible`, `forced-colors` `Highlight` outline, `prefers-reduced-motion`, `root` `keydown` `stopPropagation()` passing `Escape` / `Alt+Shift+G` / plain `H`, and full `<style>` + DOM cleanup in `destroy()`.
3. [`apps/web/src/craft-hangar/boot.ts`](../../apps/web/src/craft-hangar/boot.ts) & [`apps/web/src/flags/craft-hangar.ts`](../../apps/web/src/flags/craft-hangar.ts)
   - Lazy dynamic `import` (`0` bytes on bare `/`, `.then(...).catch(...)` + `obs.error`, `0` `configure()`).
   - Collision-free `Alt+Shift+G` (`isComposing`/`keyCode === 229`, Shadow DOM `composedPath()[0]`, `doc.activeElement`, `html.aw-clean`, `.aw-ui.aw-clean`, `dialog[open]`, `[aria-modal="true"]:not([hidden])` with `try/catch` fall-through), optional `craftUiApi(app).setCraftTier?.(...)` bridge, and `if (stopped)` teardown safety.
4. [`apps/web/src/craft-hangar/hangar.test.ts`](../../apps/web/src/craft-hangar/hangar.test.ts)
   - Unit & integration tests (`0` raw `performance.now()`) covering catalog physics, `localStorage` SecurityError getter, `measureBudget`, `#5106` UI/SVG/cleanup, and lazy flag lifecycle.

## Verification

- `npx biome check --write apps/web/src/craft-hangar apps/web/src/flags/craft-hangar.ts` -> passed (`Checked 5 files in 36ms. No fixes applied.`).
- `pnpm --filter @arcward/web typecheck` -> passed (`exit 0`).
- `pnpm --filter @arcward/web exec vitest run --project node` -> passed (`Test Files 137 passed (137)`, `Tests 683 passed (683)`, `evaluateCraftEnvelope=0.00016 ms/call (budget 0.050 ms, factor=1.59)`, including `flag-hub/catalog.test.ts` auto-discovering `craft-hangar`).
- `node tools/check/src/cli.ts` -> passed (`repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`).
- `pnpm --filter @arcward/web run build` -> passed (`built in 918ms`).

# 2026-12-09 — Ring-Address Geological, Climate & Hydrology Field Visor (`?flags=biome-scanner`)

Agent: Antigravity (`render-taa`, `hydrogen-l-tf-high`)
Branch: `antigravity/feat-ring-biome-field-scanner` (from `origin/main@3906eb02`, Refs `#736`)

## Scope & Implementation

Implemented `?flags=biome-scanner` strictly inside new `apps/web/src/biome-scanner/*` and `apps/web/src/flags/biome-scanner.ts` (`import.meta.glob` auto-discovered; OFF on bare `/`; zero edits to `flags/registry.ts`, `flags/flag-hub.ts`, `workers/render.ts`, `packages/core`, `pnpm-lock.yaml`, or workflows):

- `apps/web/src/biome-scanner/scanner.ts`:
  - Deterministic geological/climate/hydrology/arch-band survey (`scanBiomeField`) combining `@arcward/worldgen` (`ringContext` cached in a `WeakMap`, `heightAt`, `materialAt`, `climateAt`) and `@arcward/light` (`lightAtInto`, `dayFractionAt`) with `@arcward/detmath` (`dhypot`) and `@arcward/core` (`absS`, `floorMod`, `normalisePos`; `0` banned `Math.*`/`**`/`Date`).
  - Classifies terrain zones (`Coastal`, `Basin`, `Upland`, `Rimwall Margin`, `Arch-Shadow Band`), 1 m central-difference slope steepness (`Level`..`Cliff`), moisture regime (`Arid`..`Rainforest`), and solar exposure (`Sunlit`, `Penumbra`, `Arch Eclipse`, `Night`).
  - Deduplicates unique scanned sectors (`recordScannedSector`, `MAX_SCANNED_SECTORS = 64`), persists cleanly inside `try/catch` private `localStorage`, formats copyable Ring-Address field notes (`0` HTML), and guards `Shift+J` (`#5106`: `isComposing`, Shadow DOM `composedPath()[0]`, `<dialog open>`, `[aria-modal="true"]:not([hidden])`, `.aw-ui.aw-clean` / `.aw-clean`).
- `apps/web/src/biome-scanner/ui.ts`:
  - Safe-DOM Field Analysis Visor chip & collapsible drawer (`role="region"`, ARIA labels, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, `.aw-clean .aw-scanner-root, body:has(.aw-ui.aw-clean) .aw-scanner-root` clean hiding, `aria-live="polite"` status, `0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`).
- `apps/web/src/biome-scanner/boot.ts` & `apps/web/src/flags/biome-scanner.ts`:
  - Lazy-loaded `?flags=biome-scanner` flag (`0` `configure()` overhead), `Scan Here` & `Copy Field Note` handlers, `onRingChange` log reload, `obs.event` error isolation, and clean idempotent `stop()`.
- `apps/web/src/biome-scanner/scanner.test.ts`:
  - Node unit tests (`0` raw `performance.now()`) verifying deterministic zone/slope/climate/solar classification, non-finite input guards, 64-sector deduplication & corrupt storage isolation, `#5106` hotkey guards, controller lifecycle, and flag registration.

## Verification

- `pnpm exec biome check` (`5` files): passed (`0` fixes/errors).
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`): passed.
- `pnpm --filter @arcward/web exec vitest run src/biome-scanner --project node`: `1/1` file (`4/4` tests) passed.
- `pnpm --filter @arcward/web exec vitest run --project node`: `129/129` files (`642/642` tests) passed.
- `pnpm --filter @arcward/web build`: built cleanly in `689ms`.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`.

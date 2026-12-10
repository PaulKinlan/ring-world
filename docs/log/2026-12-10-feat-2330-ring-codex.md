# Session Log — `?flags=ring-codex` Offline Ring Field Guide (`#2330`)

- **Tool / Model:** Antigravity (`worldgen-terrain`)
- **Date:** 2026-12-10
- **Task:** `Refs #2330`
- **Branch:** `antigravity/feat-2330-ring-codex`

## What Was Done

Implemented the opt-in `?flags=ring-codex` offline encyclopedic field guide indexing ring classes, physical scales, and discovered landmarks (`Alt+Shift+[`):

1. **Lazy Flag Entry (`apps/web/src/flags/ring-codex.ts`):**
   - Registers `RING_CODEX_FLAG = 'ring-codex'` (off by default) and dynamically imports `../ring-codex/boot.ts` only when enabled (`0` bytes on bare `/`, mid-load cancellation safe, `obs.error` fallback).
2. **Offline Physics & Landmarks Model (`apps/web/src/ring-codex/model.ts`):**
   - Implements `computeRingPhysicsProfile` directly from `docs/design/01-physics-and-scale.md` via `@arcward/detmath` (`clamp`, `datan2`, `dexp`, `dhypot`, `dlog`, `dsqrt`, `floorMod`): spin velocity `sqrt(g * r)`, rotation period, surface area, Earth-area ratio, atmospheric scale height `8.5 / g`, minimum rim wall height `12 * H`, 100 km horizon rise `d^2 / (2r)`, apparent overhead arch width, and `(g / g0)^(-1/3)` tree height scale (`0` banned `Math.*` / `Date` / `**`).
   - Builds `buildCodexCatalog()` indexing all 5 open ring classes (`great`, `orbital`, `tuned`, `small`, `bishop` from `@arcward/ringspec` `presets`) and 2 closed O'Neill cylinder habitats (`oneill-continuous`, `oneill-banded` from `cylinderPresets`), with clean `#8544`-free physical descriptions.
   - Evaluates 6 seam-safe curated landmarks (`CURATED_CODEX_LANDMARKS`) via `deltaPosS`/`fromAbsS`/`normalisePos` (safe at `ts0 = 1e308`, `-0 -> +0`, `NaN` guards) and persists per-ring discoveries (`arcward.ring-codex.discoveries.v1`) in `localStorage` with `Object.hasOwn` prototype-pollution filtering and `try/catch` resilience.
3. **Accessible `#5106` Codex UI & Runtime (`apps/web/src/ring-codex/{ui.ts,boot.ts}`):**
   - Renders `aside.aw-ring-codex` with `Classes` / `Physics` / `Landmarks` tabs, `createElementNS` SVG ring-scale & arch-width diagram (`role="img"`), `"Log Nearest Sighting"` trigger, discrete `role="status"` `aria-live="polite"`, all 5 Clean View selectors, `@media (prefers-reduced-motion: reduce)`, matching-specificity `@media (forced-colors: active)`, and refcounted `<style id="aw-ring-codex-style">` (`0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`).
   - Uses collision-free `Alt+Shift+[` (`BracketLeft`, avoiding `Alt+Shift+K` `contextual-hud` and `Shift+K` `fauna-guide`) plus scoped `Escape` with IME `229`, editable target, modal, and Clean View guards, `visibilitychange` rAF pause/resume, `onRingChange`, auto-discovery within `2,500 m`, and idempotent `stop()`.
4. **Tests & Docs (`apps/web/src/ring-codex/ring-codex.test.ts`, `README.md`):**
   - Verified `01-physics` numerical accuracy, `ts0 = 1e308` / `-0` / `NaN` safety, `__proto__` storage protection, Rule-9 `10x` CPU budget (`< 0.50 ms`), `#5106` hotkey/SVG/teardown behavior, and regenerated `README.md` (`flags:doc`).

## Off-GPU Verification

- `pnpm exec biome check --write apps/web/src/flags/ring-codex.ts apps/web/src/ring-codex/*.ts`: **PASS (`5` files, `0` warnings/errors)**
- `pnpm --filter @arcward/web typecheck`: **PASS**
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 10 src/ring-codex/ring-codex.test.ts`: **PASS (`1/1` file, `4/4` tests x10 in `1.14 s`)**
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/bundle-diet.test.ts src/skeleton/flags-doc.test.ts`: **PASS (`2/2` files, `7/7` tests in `3.47 s`)**
- `node --experimental-strip-types tools/check/src/cli.ts`: **17/17 repo checks PASS**
- `pnpm --filter @arcward/web build`: **PASS (`1.43 s`, `2246` modules)**
- Queued in `[gpu-lock QUEUE]` to merge latest `origin/main` (refreshing `flags:doc`) and run `pnpm install --frozen-lockfile --prefer-offline && pnpm check`.

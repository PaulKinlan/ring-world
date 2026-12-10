# Session Log — `?flags=biome-scanner` Live Field Instrument (`#2330`)

- **Tool / Model:** Antigravity (`worldgen-terrain`)
- **Date:** 2026-12-10
- **Task:** `Refs #2330`
- **Branch:** `antigravity/feat-2330-biome-scanner`

## What Was Done

Implemented the opt-in `?flags=biome-scanner` live terrain, climate, biome, and local native species field instrument (`Shift+J`):

1. **Lazy Flag Entry (`apps/web/src/flags/biome-scanner.ts`):**
   - Registers `BIOME_SCANNER_FLAG = 'biome-scanner'` (`defaultEnabled` omitted / off by default) and dynamically imports `../biome-scanner/boot.ts` only when enabled (`0` bytes on bare `/`, mid-load cancellation safe, `obs.error` fallback).
2. **Deterministic Worldgen Sampler (`apps/web/src/biome-scanner/model.ts`):**
   - Builds a reusable `BiomeScannerSession` caching `ringContext(spec)`, `generateTreeOfLife(spec)`, `generateFaunaCatalog(spec)`, and bounded `provinceAssemblage` lookups (`max 64` entries).
   - Evaluates live elevation (`heightAt`), 1 m central-difference slope (`dhypot` from `@arcward/detmath`), surface material (`materialAt`), province blend (`provinceBlendAt`), and annual climate (`climateInto`: temperature `°C`, moisture `%`, rainfall `mm/yr`), classifying terrain class, biome name, barren conditions (vacuum atmosphere or engineered foundation bay), and top 3 local native flora & climate-matched fauna species.
   - Wraps extreme `ts0 = 1e308`, normalizes `-0 -> +0`, handles `NaN`/`Infinity`, and degrades safely when `spec` is missing or degenerate.
3. **Accessible `#5106` UI & Runtime Controller (`apps/web/src/biome-scanner/{ui.ts,boot.ts}`):**
   - Renders `aside.aw-biome-scanner` with `createElementNS` SVG temperature/moisture/slope bar gauge (`role="img"`), structured readouts, native flora/fauna lists, discrete `role="status"` `aria-live="polite"` status line, Clean View hiding (`body:has(.aw-ui.aw-clean)` + 4 sibling selectors), `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, and refcounted `<style id="aw-biome-scanner-style">` (`0` `innerHTML`, `0` `.aw-ui[hidden]`, `0` `!important`).
   - Enforces `#5106` keyboard guards on `Shift+J` (`shiftKey && !altKey && !ctrlKey && !metaKey && code === 'KeyJ'`, collision-free with `KeyJ` `field-journal` and `Alt+Shift+J` `boost-router`), plus `Escape` close, `isComposing`/`keyCode === 229`, modal/Clean-View/editable-target checks, `visibilitychange` rAF throttling, coordinate deduplication, and full `stop()`/`destroy()` cleanup.
4. **Tests & Docs (`apps/web/src/biome-scanner/biome-scanner.test.ts`, `README.md`):**
   - Verified deterministic worldgen sampling, `ts0 = 1e308`/`-0`/`NaN`/vacuum/null edge cases, Rule-9 `10x` CPU budget via `measureBudget` (`< 1.50 ms` normalized), hotkey isolation, SVG DOM creation, and idempotent `stop()`.
   - Regenerated `README.md` (`239 flags, 26 on by default`) via `pnpm --filter @arcward/web flags:doc`.

## Off-GPU Verification

- `pnpm exec biome check --write apps/web/src/flags/biome-scanner.ts apps/web/src/biome-scanner/*.ts`: **PASS (`5` files, `0` warnings/errors)**
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`): **PASS**
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 10 src/biome-scanner/biome-scanner.test.ts`: **PASS (`1/1` file, `3/3` tests x10 in `3.97 s`)**
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/flags-doc.test.ts`: **PASS (`1/1` file, `4/4` tests in `2.67 s`)**
- `node --experimental-strip-types tools/check/src/cli.ts`: **17/17 repo checks PASS**
- `pnpm --filter @arcward/web build`: **PASS (`1.46 s`, `2240` modules)**
- Queued in `[gpu-lock QUEUE]` to merge latest `origin/main` (re-running `flags:doc` if `README.md` moved) and run `pnpm install --frozen-lockfile --prefer-offline && pnpm check`.

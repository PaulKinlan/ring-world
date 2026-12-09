# Log: Ringworld Field Codex (`?flags=ring-codex`, `Alt+Shift+K`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, worker `render-taa`)
- **Date:** 2026-12-09
- **Refs:** `#736, #1844`
- **Branch:** `antigravity/feat-ring-field-codex`

## What Was Built

Added lazy-loaded `?flags=ring-codex` strictly inside new isolated files (`apps/web/src/ring-codex/*` and `apps/web/src/flags/ring-codex.ts`, zero edits to existing files, `flags/registry.ts`, `flags/flag-hub.ts`, `workers/render.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`):

1. **`apps/web/src/ring-codex/codex.ts`**
   - Live-indexed 4-tab Ringworld Field Codex (`buildRingCodex`) covering **Engineering & Scale** (`docs/design/01-physics-and-scale.md` live `RingSpec` values: radius, circumference, width, habitable Earth-areas, gravity, rim speed, rotation, `100 km` curvature rise, scale height `H`), **Craft & Flight** (Walk / Suit, Flycycle, Personal Ring Skiff, Harmonic Chord Drive), **Sky & Ecology** (live `@arcward/worldgen` `generateFaunaCatalog(spec)` clades & Greenhill scaling), and **Lore & Landmarks** (Builders' containment covenant + curated `/r/amber-reach`, `/r/kulnon-berosrus`, `/r/dawn-channel` quick-links).
   - Zero banned `Math.*`/`Date`/`**`, `-0` normalized (`cleanZero`).
   - Case-insensitive search (`searchCodexEntries`), bookmark persistence (`loadCodexBookmarks` / `saveCodexBookmarks` with `globalThis.localStorage` accessed strictly inside `try/catch`), and `#5106` `Alt+Shift+K` hotkey guard (`shouldIgnoreCodexHotkey`: `isComposing`/`keyCode === 229`, Shadow DOM `composedPath()[0]`, `html.aw-clean`, `.aw-ui.aw-clean`, `dialog[open]`, `[aria-modal="true"]:not([hidden])`, and `querySelector` throw fall-through).
   - Verified `KeyK` collision-free status: `packages/ui/src/mount.ts` (`KeyK` Share) requires `!e.altKey && !e.shiftKey`, and `apps/web/src/fauna/guide.ts` (`Shift+K` Fauna Guide) requires `!e.altKey`; `Alt+Shift+K` has `0` collisions.
2. **`apps/web/src/ring-codex/ui.ts`**
   - Safe-DOM drawer & launcher chip (`createElement`/`textContent`/`replaceChildren` only; `0` `innerHTML`, `0` `.aw-ui[hidden]`, `0` `!important`).
   - `html.aw-clean` / `body:has(.aw-ui.aw-clean)` CSS hiding, discrete `role="status"` `aria-live="polite"` result count span, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)` (`Highlight` focus outline), and `root` `keydown` `stopPropagation()` (passing `Escape` & `Alt+Shift+K` through while blocking `Space`/Enter/WASD bubbling to game controls).
3. **`apps/web/src/ring-codex/boot.ts` & `apps/web/src/flags/ring-codex.ts`**
   - Lazy `import('../ring-codex/boot.ts')`, `0` `configure()` startup overhead, OFF on bare `/`, `?benchShot=1` bypass, `Escape` closing when open, `onRingChange` live re-indexing, `obs.event` & `obs.error` isolation, post-`stop()` guards, and complete DOM/`<style>`/listener teardown.
4. **`apps/web/src/ring-codex/codex.test.ts`**
   - 5 tests (`0` raw `performance.now()`) covering all 4 tabs, `generateFaunaCatalog`, search, throwing `localStorage` getter catching, `#5106` Clean View/modal/`querySelector`-throw/IME/Shadow DOM/`Space` isolation, post-`stop()` safety, `?benchShot=1`, and flag auto-discovery.

## Verification

- `pnpm exec biome check --write apps/web/src/ring-codex/ apps/web/src/flags/ring-codex.ts`: PASS (`Checked 5 files`, `0` warnings).
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`).
- `pnpm --filter @arcward/web exec vitest run src/ring-codex --project node`: PASS (`1/1` file, `5/5` tests, `943ms`).
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`129/129` files, `653/653` tests, `8.00s`).
- `pnpm --filter @arcward/web build`: PASS (`vite build`, `671ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).

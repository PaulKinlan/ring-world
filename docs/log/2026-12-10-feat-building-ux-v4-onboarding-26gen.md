# 2026-12-10 — M5 Building Tool UX & Onboarding Polish v4 (`apps/web/src/building/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-building-ux-v4-onboarding-26gen`
- **Scope (`6` files):** `apps/web/src/building/{biome-hints.ts,boot.ts,types.ts,enclosure.test.ts,building-v3.browser.test.ts}` + this log. Strictly disjoint from `packages/core`, `packages/ui/`, `packages/sim/src/craft/`, `apps/web/src/craft/`, `apps/web/src/digging/`, `apps/web/src/world-markings/`, `apps/web/src/flags/`, `apps/web/src/skeleton/`, and `pnpm-lock.yaml`.

## What Changed

1. **Inline 1-line "How to build" onboarding & tactile open-panel keyboard controls (`boot.ts`):**
   - Rendered `BUILDING_HOWTO_HINT` (`Click Place or press B to place · R rotate · [ / ] pieces · Ctrl+Z undo · Esc exit`) directly inside `.aw-panel.aw-p-building` (`.aw-bld-v4-howto`, zero extra floating HUD pills).
   - Added strictly guarded `resolveBuildingPanelKeyAction(e, doc)` active ONLY while `panelOpen === true`: `B` places selected part (matching bare-`/` launcher copy; unshifted `B` stays untouched for cairns/share when closed), `R` rotates `+90°`, `[` / `]` cycles shelter parts, and `Ctrl/Cmd+Z` or `Backspace` triggers LIFO `undoLastPart()`.
   - Added inline 1-click Biome Preset (`Use <Part>`) and `Undo (N)` buttons inside `.aw-bld-v3-hint` with full teardown in `removeHintStrip()` / `stop()`, and synced the onboarding strip inside `onReady` for late-mounted panels.
   - Unified `composedPath()[0] ?? target` shadow-DOM editable guards across `Shift+B`, capture-phase `Escape`, and open-panel hotkeys (`NO_ACTIVE_DOC`, IME `229`, foreign dialogs/`[aria-modal="true"]:not([hidden])`, and 4-selector Clean View).
   - Validated both raw and snapped candidate coordinates in `buildHudDetail` so HUD placement validity is 100% consistent with `placePartAt` near O'Neill Option B glass-bay seams.
2. **Full `26/26` live architectural biome palettes, prototype safety & omitted-generator O'Neill inference (`biome-hints.ts`, `types.ts`):**
   - Enriched all `26/26` live `@arcward/worldgen` generator entries (including `bioluminescent-fjords-v1` & `redwood-calderas-v1`) with curated `paletteName`, 3-part `starterKit`, and `recommendedYawDeg`.
   - Made lookup prototype-safe via `Object.hasOwn` (`hasCuratedBuildingBiomeHint`), inferred `'oneill-banded-v1'` / `'oneill-habitat-v1'` when `generator` is omitted on closed `ends: 'caps'` cylinders, and preserved deterministic `27+` fallback.
3. **Mobile `390×844` on-screen clamp & full CSS hygiene (`boot.ts`):**
   - Added `@media (max-width: 640px)` width clamp + wrapping badge rules, `@media (prefers-reduced-motion: reduce)`, matching-specificity `@media (forced-colors: active)` button/hover/pressed/disabled/focus states, 4-selector Clean View, and zero `!important`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/building/`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/building/` + `src/skeleton/bundle-diet.test.ts`): **4/4 files, 22/22 PASS (`1.00 s`)**
  - `evaluateBuildingEnclosure(32)`: `0.0016 ms/call` (`factor = 1.00`, real budget `< 0.05 ms`)
  - `packNow(512)`: `0.0212 ms/call` (`factor = 1.00`, real budget `< 0.25 ms`)
  - `computeBuildingAcoustics(512)`: `0.0032 ms/call` (`factor = 1.00`)
  - `send(64 parts)`: `0.0078 ms` (`factor = 1.00`)
- `@arcward/web` real Chromium (`--project chromium-isolated src/building/building-v3.browser.test.ts src/building/render-bridge.browser.test.ts`): **2/2 files, 3/3 PASS (`3.08 s`, `90 ms` + `29 ms`)** — verified `1440×900` (`0 px` overlap, preset/undo/keyboard, Option B glass guard, Clean View, Escape) and `390×844` mobile on-screen clamp.
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,126` modules, `1.19 s`)**

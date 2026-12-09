# 2026-12-09 — `sim-ring-thermals` PR 2/2: Dormant Lift-Variometer HUD & `?flags=ring-thermals` Web Wiring (`Refs #173`)

**Tool / model:** Antigravity (`gemini-4-neon`, swarm builder `bank-lip`)  
**Spec:** [docs/tasks/sim-ring-thermals.md](../tasks/sim-ring-thermals.md) (PR 2/2, following merged PR 1/2 `#1027`)  
**Issue:** `Refs #173` (keeps `#173` open for remaining ringworld travel catalog items per spec line 211)

## What changed

1. **Dormant lift-variometer HUD pill (`packages/ui/src/panels/thermals/**`, additive exports in `packages/ui/src/index.ts`, additive `'thermals'` discovery check in `packages/ui/src/mount.browser.test.ts`):**
   - Auto-discovered panel (`id: 'thermals'`, `area: 'bottom-left'`, `order: 25`) that stays completely dormant (`el.hidden = true`, `0` child DOM nodes, `0` style injection, `0.0001 ms/frame`) until activated by `RING_THERMALS_EVENT`.
   - Dispatches `RING_THERMALS_READY_EVENT` on mount so `apps/web/src/thermals/boot.ts` replays the active snapshot even when `mountUi` resolves asynchronously (`#959`).
   - Bipolar variometer bar (`role="meter"`, `±16 m/s` full scale) + tabular signed numeric readout with directional arrow glyphs (`+8.0 m/s ↑`, `-2.4 m/s ↓`, `0.0 m/s ·`), source badge (`Terminator Dawn`, `Terminator Dusk`, `Spire Uplift`, `Rim Cascade`, `Waterfall Mist`, `Calm Air`), aloft sub-line (`Gliding · 18 m/s · 0.99 g`), and source-transition-only `aria-live="polite"` announcements.
   - Uses adaptive scrim tokens (`scrim.ts`) passing WCAG 2.2 AA (`>= 4.5:1`) against worst-case bright sunlit sky, hides cleanly under `html.aw-clean` / `.aw-ui.aw-clean`, honors `prefers-reduced-motion: reduce` and `forced-colors: active`, and imports zero `@arcward/sim`/`@arcward/light`/`@arcward/worldgen` modules inside `packages/ui`.
2. **Main-thread deterministic variometer sampler & lazy flag (`apps/web/src/thermals/boot.ts`, `apps/web/src/flags/ring-thermals.ts` + Node & Chromium tests):**
   - `apps/web/src/flags/ring-thermals.ts`: lazy `import('../thermals/boot.ts')` behind `?flags=ring-thermals` with mid-load `stopped` guard (`0` bundle bytes and `0 ms` CPU on default pages).
   - `apps/web/src/thermals/boot.ts`: evaluates `evaluateThermalField` from `@arcward/sim` at `10 Hz` (`100 ms`) using `app.spec`, `app.readLiveView()`, and `app.readCurrentView?.()`, caching `@arcward/worldgen`'s `ringContext(spec)` + `collectThermalColumns(...)` per ring (refreshing on horizontal travel `> 250 m` or `app.onRingChange`), deriving climb rate `dh/dt` and horizontal airspeed cleanly from consecutive poses (zero `@arcward/core` changes), emitting low-frequency lifecycle telemetry only (`thermals.source.enter`, `thermals.hud.toggle`; zero coordinates), and wiring collision-free **`KeyL`** HUD visibility toggle guarded against `dialog[open]`, editable controls, modifier/repeat keys, and `.aw-clean`.

## Measurements & Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/ui` `typecheck` & `lint` (`113` files, `0` issues): PASS
- `@arcward/ui` Node tests (`src/panels/thermals/thermals.test.ts`): **1/1 file, 4/4 tests PASS**
- `@arcward/ui` Chromium tests (`src/panels/thermals/thermals.browser.test.ts`, `src/mount.browser.test.ts`): **2/2 files, 25/25 tests PASS**
  - Variometer 10 Hz update cost (`measureBudget` from `@arcward/perfkit`, `#1039`): **`0.0029 ms/update` raw / `0.0029 ms/update` norm** (runner `1.00x`, budget `< 0.15 ms`, **51× under budget**)
  - Dormant `thermals` panel cost in `mount.browser.test.ts`: **`0.0001 ms/frame`**
- `@arcward/web` `typecheck` (browser + node), `lint` (`202` files, `0` issues), `vite build` (`465 ms`): PASS
- `@arcward/web` Node tests (`src/thermals/boot.test.ts`, `src/flags/ring-thermals.test.ts`): **2/2 files, 4/4 tests PASS**
- `@arcward/web` Chromium E2E test (`src/flags/ring-thermals.browser.test.ts`): **1/1 file, 1/1 test PASS**
- **Live Chrome Apple Metal 3 smoke test (`1280×720`):**
  - Default `/r/kulnon-berosrus`: `.aw-p-thermals` `hidden: true`, `children: 0`, `0` errors
  - `/r/kulnon-berosrus?flags=ring-thermals`: pill activates (`hidden: false`, `0.0 m/s · Calm Air`), `KeyL` toggles `hidden: true -> false`, `0` errors
  - `/r/kulnon-berosrus?flags=craft,ring-thermals`: pill activates cleanly alongside craft HUD (`hidden: false`), `0` errors

## Follow-ups

- Volumetric visual thermal wisps / glider wing mesh (`packages/render`), variometer audio tone (`packages/audio`), and remaining `#173` ringworld travel modes remain separate out-of-scope follow-ups as noted in `docs/tasks/sim-ring-thermals.md`.

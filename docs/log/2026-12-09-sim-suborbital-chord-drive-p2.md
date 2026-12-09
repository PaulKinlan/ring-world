# 2026-12-09 — `sim-suborbital-chord-drive` PR 2/2 (`apps/web/src/chord-drive/**`, `apps/web/src/flags/chord-drive*`)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Task:** `docs/tasks/sim-suborbital-chord-drive.md` PR 2/2 (`Refs #331`, Milestone M2, behind `?flags=chord-drive`)
- **Branch:** `antigravity/feat-331-chord-drive-web`

## What changed

- Added lazy web flag and Tier 4 Sub-Orbital Pulse / Chord Drive controller strictly behind `?flags=chord-drive`:
  - `apps/web/src/flags/chord-drive.ts`: Exports `CHORD_DRIVE_FLAG = 'chord-drive'` and dynamically imports `../chord-drive/boot.ts` only when enabled, cancelling cleanly if `stop()` runs mid-load.
  - `apps/web/src/chord-drive/boot.ts`:
    - Subscribes to `subscribeCraftTelemetry` (requiring Personal Ship tier in walk mode behind `?flags=craft`, or active flight/fly mode) and live camera poses.
    - Resolves targets from center-screen aim ray (`pointerRayDir` + `intersectArchCylinder` + coarse ground elevation / rim clamping via `RIM_MARGIN_M`, with regional forward-heading fallback in open sky) via `resolveChordAimTarget`.
    - Projects the 32-sample `ChordHopPlan` into normalized `[0, 1] x [0, 1]` SVG arc coordinates (`buildChordPreviewPoints`).
    - Manages capture-phase `KeyG` (set/clear chord target when above `craftAirThicknessM` without breaking below-slab `KeyG` craft tier cycling) and `KeyH` (engage armed chord / abort active pulse climb without hijacking `.aw-clean` Clean View outside chord flight), guarding against `defaultPrevented`, modifiers, repeats, editable targets, `<dialog open>`, and `.aw-clean`.
    - Drives fixed-dt (`1/60 s`) `stepChordDrive` simulation during `pulse-climb` -> `ballistic-coast` -> `reentry-flare`, keeping sim (`teleport`) and render FX (`setCraftState`) smoothly synchronized, and restoring manual `ship` hover control cleanly on `handoff` (`>= 150 m` AGL) or mid-flight `abort`.
    - Replays latest HUD snapshot on `CHORD_DRIVE_READY_EVENT` and responds to UI `CHORD_DRIVE_ACTION_EVENT` (`target`, `engage`, `abort`), importing event contracts directly from `@arcward/ui` (now landed via `#1223`, alongside `@arcward/sim` chord exports from `#1230`).
    - Resets armed state and aborts active flight cleanly on `app.onRingChange`, `stop()`, or flag teardown.
  - Tests:
    - `apps/web/src/flags/chord-drive.test.ts` (Node unit tests: flag registry metadata, undefined `app.spec` dormancy, mid-load `stop()` teardown).
    - `apps/web/src/chord-drive/chord-drive.test.ts` (Node unit tests: arch/rim aim resolution, 32-pt arc projection, full climb->coast->flare->handoff landing accuracy `< 50 m` at `>= 150 m` AGL, ring hot-swap reset, and `@arcward/perfkit` `measureBudget`).
    - `apps/web/src/flags/chord-drive.browser.test.ts` (Chromium headless tests in both `chromium-isolated` and non-isolated copy modes: `KeyG`/`KeyH` precedence, DOM/dialog/clean-view guards, `READY` replay, `ACTION` events, and end-to-end `@arcward/ui` `mountChordArcPanel` integration from dormant pill through SVG preview + 120 km anti-spinward `0.00 g · Weightless` chord coast + abort teardown).

## Measurements & Checks

- `sampleNow` (`@arcward/perfkit` `measureBudget`, 400 iters/round): **`0.00055 ms/call`** normalised (`raw = 0.00055 ms`, `factor = 1.00`, real budget `< 0.05 ms`).
- `@arcward/web` full Node suite (`--project node`): **`67/67` files (`324/324` tests) PASS**.
- `@arcward/web` Chromium `src/flags/chord-drive.browser.test.ts`: **`2/2` PASS** in `chromium-isolated` (`1.75 s`) and **`2/2` PASS** in `vitest.copy.config.ts --project chromium` (`1.21 s`).
- `pnpm exec biome check` (`5` files + `@arcward/web:lint` `242` files): `0` errors, `0` warnings.
- `pnpm turbo run typecheck lint --affected` (`2/2`), `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web build` (`521` modules, `473 ms`): PASS.

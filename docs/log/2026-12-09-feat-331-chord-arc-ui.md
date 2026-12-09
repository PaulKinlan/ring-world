# 2026-12-09: Dormant Sub-Orbital Chord Drive HUD Panel (`packages/ui/src/panels/chord-arc`, Refs #331)

- **Tool / Model:** Antigravity (`gemini-4-neon-xhigh`)
- **Task:** `docs/tasks/sim-suborbital-chord-drive.md` (Wave 16, `Refs #331`, UI slice strictly behind `?flags=chord-drive`, OFF by default)
- **Branch:** `antigravity/feat-331-chord-arc-ui`

## What changed

1. **Event contract & pure formatters (`packages/ui/src/panels/chord-arc/types.ts`):**
   - Strictly zero `@arcward/sim`, `@arcward/light`, or `@arcward/worldgen` imports (Layer 5 `@arcward/ui` boundary).
   - Exports `CHORD_DRIVE_EVENT = 'arcward:chord-drive'`, `CHORD_DRIVE_READY_EVENT = 'arcward:chord-drive-ready'`, `CHORD_DRIVE_ACTION_EVENT = 'arcward:chord-drive-action'`, `ChordDriveHudDetail`, `ChordDrivePhase`, `ChordArcPreviewPoint`, `normalizeChordDriveDetail` (sanitizes untrusted event payloads, clamps non-finite values, caps preview points at 32, rejects unsafe sector strings), `isWeightlessChord` (`<= 0.05 g`), `formatChordDistance`, `formatChordAltitude`, `formatChordEta`, `formatChordBearing`, `formatChordReadinessLine`, and `buildChordArcSvgPath`.
2. **Dormant HUD panel (`packages/ui/src/panels/chord-arc/panel.ts` + additive alphabetical exports in `packages/ui/src/index.ts`):**
   - Exports both `mountChordArcPanel(host)` and default-exported `Panel` (`id: 'chord-arc'`, `area: 'bottom-right'`, `order: 6`).
   - Strictly dormant on mount (`hidden = true`, `0` child DOM nodes, `0` `<style>` injection, `0` per-frame `render()` work) until activated via `CHORD_DRIVE_EVENT`; dispatches `CHORD_DRIVE_READY_EVENT` synchronously on mount for late-mount replay.
   - Displays launch readiness (`Climb above air slab: XX.X km`), miniature inline SVG chord-arc preview, target bearing/distance, apex altitude, ETA, `0.00 g · Weightless` chord indicator, flight progress bar, and keyboard/pointer action button (`Lock Target (G)` / `Engage Pulse (H)` / `Abort Chord (H)`).
   - Full WCAG 2.2 AA (`>= 4.5:1` contrast), `prefers-reduced-motion: reduce`, `forced-colors: active`, polite `aria-live` transition-only announcements, and `.aw-clean` auto-hide.
   - Zero edits to `packages/ui/src/mount.browser.test.ts`, `packages/core`, or `pnpm-lock.yaml` (relying on `#1143` v3 dynamic `discoverPanels()` discovery).

## Measurements & Verification

- **`@arcward/perfkit` `measureBudget` (Chromium headless, `0` raw `performance.now()`):**
  - Dormant `render()`: **`0.00002 ms`** (real budget `< 0.010 ms` — `500×` headroom).
  - Active snapshot update (`32`-pt SVG path + metrics + progress): **`0.00492 ms`** (`runnerFactor = 1.00`, real budget `< 0.150 ms` — `30×` headroom).
- **Test suites:**
  - `pnpm exec biome check`: `5/5` files, `0` errors, `0` warnings.
  - `pnpm --filter @arcward/ui typecheck`: PASS.
  - `@arcward/ui` Node `chord-arc.test.ts`: `2/2` PASS (`71 ms`).
  - `@arcward/ui` Chromium `chord-arc.browser.test.ts` + `layout-overlap.browser.test.ts`: `2/2` files (`5/5` tests) PASS (WCAG AA `>= 4.5:1` contrast, dormancy, READY handshake, `.aw-clean` auto-hide, action dispatch, `measureBudget`).
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).

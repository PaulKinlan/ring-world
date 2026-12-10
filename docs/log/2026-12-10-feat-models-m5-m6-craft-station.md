# 2026-12-10 — M5 `survival-workbench` & M6 `orbital-jump-ship` Procedural 3D Generators

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/feat-models-m5-m6-craft-station`
- **Scope:** Strictly `tools/models/generate/{survival-workbench,orbital-jump-ship,m5-m6-craft-station.test}.ts` + this log file (zero edits to `assets/models/**`, existing generators/tests, `packages/core`, or `pnpm-lock.yaml`).

## What was built

1. **`tools/models/generate/survival-workbench.ts` (`ModelKind = 'prop'`):**
   - M5 shelter crafting & salvage repair workstation (`~2.6 × 2.4 × 1.6 m`, grounded `min.y === 0`, `x = 0` symmetric, `+z` operator bench-vise & dual drawers).
   - 4 grounded stone anti-vibration footing blocks under braced timber-and-alloy legs, lower salvage shelf with twin spare cylinders, recessed tool drawers, composite tabletop with projecting `+z` bronze bench vise, twin stone hearth tiles with induction-coiled bronze crucibles, central double-horn bronze anvil, translucent `glass` flora/salvage analyzer bell-dome with internal emitter core & 4 radially offset calibration ribs, and an arched overhead tool rack with hanging tools, translucent work-lamp globe & warm lamp finial reaching exact `y = 2.40 m`.
   - **Metrics:** `7,836` verts, `lodTris = [2612, 1000, 250]` (`<= 3,000`), `212,632 B` compiled GLB (`<= 1 MiB`), `sha256 = 4adb07366df3…`, `0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

2. **`tools/models/generate/orbital-jump-ship.ts` (`ModelKind = 'craft'`):**
   - M6 Inter-Ring Player Jump Ship pairing with `builders-jump-gate` and `system-space` (`~8.4 × 3.2 × 9.6 m`, grounded `min.y === 0`, `x = 0` symmetric, `+z` faceted sensor nose).
   - Three grounded ceramic-composite landing skids (forward nose skid + twin aft skids) with hydraulic struts, sleek 18-sided faceted delta-hull explorer fuselage with ventral heat-shield keel plate & nose sensor lens, panoramic translucent `glass` cockpit canopy with dual external bow frames, twin swept delta main wings with upturned wingtip stabilizers, twin cantilevered ring-resonance warp nacelles (`x = ±3.45 m`) each encircled by 3 concentric bronze phase-coil tori & accent intake rings, twin recessed double-walled stern ion-bell thrusters with glowing inner core rings, and a dorsal inter-ring navigation sensor mast reaching exact `y = 3.20 m`.
   - **Metrics:** `16,680` verts, `lodTris = [5560, 4000, 800]` (`<= 6,500`), `463,880 B` compiled GLB (`<= 1 MiB`), `sha256 = e3772bd075f4…`, `0` open/non-manifold/degenerate edges, positive signed volume, all 7 `MODEL_BASE_MATERIALS`.

3. **`tools/models/generate/m5-m6-craft-station.test.ts`:**
   - Verifies 2-manifold closed CCW outward geometry (`0` open/non-manifold/degenerate edges), `min.y === 0`, exact height, `x = 0` symmetry, `+z` alignment, all 7 `MODEL_BASE_MATERIALS`, `loadGeneratorMesh -> buildLods -> GLB` round-trip within `MODEL_LIMITS` (`<= 3,000` for `survival-workbench`, `<= 6,500` for `orbital-jump-ship`), strictly decreasing 3-tier LODs, and byte-exact SHA-256 determinism.

## Verification

- `./node_modules/.bin/biome check tools/models/generate/{survival-workbench,orbital-jump-ship,m5-m6-craft-station.test}.ts`: PASS (`0` issues)
- `pnpm --filter @arcward/tool-models typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/tool-models test`: PASS (`32/32` files, `215/215` tests)
- `node tools/check/src/cli.ts`: PASS (`17/17`, incl. `pr-quality-guards`)

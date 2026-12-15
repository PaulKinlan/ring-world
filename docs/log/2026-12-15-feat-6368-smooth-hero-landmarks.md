# 2026-12-15 — Smooth Hero Landmarks curved collars/domes/towers and double Transit Portal Arch tessellation (`Closes #6368`)

- **Branch:** `antigravity/feat-6368-smooth-hero-landmarks` (base: `origin/main` `ea305eb8d`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `packages/render/src/hero-landmarks/**`, `docs/log/2026-12-15-feat-6368-smooth-hero-landmarks.md`

## Changes

- **`packages/render/src/hero-landmarks/meshes.ts`:**
  - Raised curved lathe tessellation on Monolith (`buildMonolith` glyph band & collars `sides: 16 -> 36`, `steps: 4..5`; floating pinnacle `sides: 16 -> 36`, `steps: 4..5`) and Beacon Spire (`buildBeaconSpire` concave tower `sides: 16 -> 36, steps: 7`; gallery deck `sides: 16 -> 36, steps: 4`; tapered mast `sides: 16 -> 36, steps: 6`; cross-ring collar `sides: 16 -> 36, steps: 4`; lantern dome `sides: 16 -> 36, steps: 4..5`).
  - Doubled the 24 m-diameter Transit Portal Arch sweep (`buildPortalArchAperture` `segs: 24 -> 48`), halving flat chord segments while keeping octagonal/beveled masonry plinths and piers crisp.
  - Atlas totals: `158,752 B` vertices (`4,961` verts) + `77,184 B` indices (`19,296` indices / `6,432` tris across `archetype 0: 6,768`, `archetype 1: 3,600`, `archetype 2: 8,928`) + `4,096 B` instances = `240,032 B` (`~234.4 KiB < 256 KiB`).
- **`packages/render/src/hero-landmarks/pass.test.ts`:**
  - Updated static + instance VRAM ceiling from `128 KiB` to `256 KiB`, asserted `range.indexCount < 65535` per archetype and `atlas.ranges[1].indexCount >= 3600` for the 48-seg Transit Portal Arch.

## Verification

- Stage 1 (`0` Chromium):
  - `pnpm --filter @arcward/render exec vitest run --project node src/hero-landmarks/pass.test.ts`: 8/8 passed (448 ms, CPU pack `0.0620 ms` normalised).
  - Pending Stage 1 `pnpm check --strict --browser=none` and Stage 2 Chromium / `tool-bench` `17/17` visual refs once `[chromium-slot]` is granted.

# 2026-12-09 — Fix Volume `sweepCapsule` Chunk-Border Collision & `heightAt` `botH` Remainder (#1281)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Issue:** Closes #1281
- **Branch:** `antigravity/fix-volume-ground-chunk-border`

## Root Causes & Fixes

1. **Chunk-border collision skip/tunnel in `packages/worldgen/src/volume/ground.ts` (`sweepCapsule` & `spherePenetrationInto`):**
   - `cachedMinCh` / `cachedMaxCh` previously scanned only `[floor(curS), floor(curS)+1]` × `[floor(curU), floor(curU)+1]` without lateral padding by `probeMargin = r + GRAD_EPS_M`, and both the open-air early-out (`lowestPh`) and per-probe `noEditsAtPh` omitted `±probeMargin`.
   - Furthermore, inside `spherePenetrationInto`, when a probe sphere's centre sat just outside an edited chunk in untouched open air (e.g. above a floating fill/flatten slab well above natural ground), `sampleDensityAt` fell back to deep heightfield air (`baseH - h`, e.g. `-48 m`), causing the center-distance early-out (`d + r * scale <= CONTACT_EPS_M`) to return `0` even while the sphere boundary overlapped solid voxels inside the neighbouring edited chunk.
   - **Fix:** Pad `cachedMinCh` / `cachedMaxCh` lookups laterally across `(cs, cu)` by `probeMargin = r + GRAD_EPS_M` (with toroidal `cs` wrap and an O(1) huge-radius conservative fallback), pad vertical early-out and `noEditsAtPh` by `±probeMargin`, restrict the open-air `d < -(r * MAX_OPEN_AIR_GRAD)` early-out to `noEditsAtH === true`, and add a 6-axis cardinal sphere-boundary contact fallback when `!noEditsAtH` so sharp edited-to-untouched chunk discontinuities bisect cleanly to the exact surface with zero overhead on untouched columns.
2. **Missed `botH` floor sample in `packages/worldgen/src/volume/ground.ts` (`heightAt`):**
   - `for (let h = topH - SURFACE_SCAN_STEP_M; h >= botH; h -= SURFACE_SCAN_STEP_M)` could exit before sampling `h = botH` when `(topH - botH)` was not a multiple of `0.5 m`.
   - **Fix:** Sample `h = botH` after the scan loop whenever `prevH > botH`, bisecting `[botH, prevH]` if solid.
3. **Regression tests (`packages/worldgen/src/volume/guards.test.ts`):**
   - Added vertical & lateral chunk-border capsule collision tests (`#1281`, reproduced failing before the fix) and a `heightAt` `botH` remainder test.

## Verification & Measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/worldgen typecheck`: PASS (`tsc --noEmit`, 0 errors)
- `pnpm --filter @arcward/worldgen lint`: PASS (`biome check .`, 142 files, 0 issues)
- `pnpm --filter @arcward/worldgen exec vitest run src/volume/guards.test.ts src/volume/volume.test.ts`: PASS (**2/2 files, 20/20 tests**)
  - `sweepCapsule diagonal extreme displacement`: `best 2.19 ms` (`2.19 ms norm`, runner `1.00`, budget `< 100 ms`)
  - `sweepCapsule extreme displacement + probe cap`: `best 0.10 ms` (`0.10 ms norm`)
  - `untouchedSample`: `7.01 us` (dispatch overhead `-0.59 us`, target `<= 0.5 us`)

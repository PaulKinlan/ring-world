# 2026-12-15 — Smooth Procedural Geometry Round 5: `sky-riders/mesh.ts` (#6667)

- Issue: #6667 (`Refs #5374, #5375`)
- Branch: `antigravity/feat-smooth-sky-riders`

## Summary

- Replaced the flat-faceted `pushTri` / `pushDoubleSidedQuad` / `pushPyramid` geometry in `packages/render/src/sky-riders/mesh.ts` (`1,038 -> 504` LOC, `-534` LOC, graduated from `tools/check/src/ratchets/god-files-allowlist.json`) with sculpted, crease-welded `SmoothMeshBuilder` + `addLatheSurface` + `sampleBezierProfile` (`../artifacts/lathe.ts`) geometry:
  - Streamlined 7-station, 10-sided sculpted flycycle chassis (`+0.57..-0.39` m, `matBand = 0.04`), ventral intake keel + flared 10-sided exhaust nozzle collar (`matBand = 0.20`), and 8-sided ovoid plasma thruster core (`partMask = 0.90`, `matBand = 0.96`).
  - Gull-cambered 3-station swept structural wings (`matBand = 0.08`), upturned luminous energy wingtip blades (`partMask = 0.88..0.95`, `matBand = 0.92`), and lower forward-swept canards (`matBand = 0.20`), flushing upper/lower skins separately so opposite faces never weld across thin edges.
  - Sculpted 8-sided crouched rider torso, rounded feline helm cranium + muzzle (`partMask = 0.22`, `matBand = 0.40`), and twin 6-sided Bezier-lathed pointed helm fins reaching `z = 0.448 > 0.43`.
  - Smooth 5-station billowing cloak streamers (`partMask = 0.40..0.75`, `matBand = 0.58`) and 3 nested arched plasma slipstream chevrons (`partMask = 0.86..0.98`, `matBand = 0.96`, trailing to `x < -1.0`).
- Updated `packages/render/src/sky-riders/pass.test.ts` to assert determinism, `300 <= triCount <= 900`, `v/t < 1.15`, corner-wise outward CW winding (`dot > 0.5` across all 3 corners), finite attributes, and `< 48 KiB` VRAM footprint.

## Checks

- `pnpm --filter @arcward/render exec vitest run --project node src/sky-riders/pass.test.ts`: passed (`5/5` tests; `verts=621, tris=666, v/t=0.932, meshBytes=27864, totalVram=44248 (43.21 KiB), minDot=0.8187, minArea=6.977e-5`, `CPU pack: ms=0.0342`).
- Pending Stage-1 off-GPU `pnpm check --strict --browser=none` and Stage-2 Chromium `[chromium-slot]` verification.

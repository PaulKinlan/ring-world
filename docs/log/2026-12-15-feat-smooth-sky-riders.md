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
- Stage-1 off-GPU (`1d0761a15`): `pnpm check passed on 1d0761a15 in 44 s` (`repo checks` `24/24` in `4.4 s`, `10/10` workspace tasks including `@arcward/tool-check`, `@arcward/render`, `@arcward/web:test:node` `474/474` / `2895/2895`, `bundle-budget: passed`).
- Stage-2 Chromium (`f0ffba3d5`, merged `origin/main@029b9ec20`):
  - `pnpm check passed on f0ffba3d5 in 11 s` (targeted `@arcward/render` browser `2/2` files / `12/12` tests in `866ms` — `src/sky-riders/pass.browser.test.ts` `3/3` in `45ms`, `gpu.sky-riders 1080p high (f16=true, sw=false, drawn=8, patrols=2, calls=1): p50=0.0318 ms p95=0.0342 ms (n=16)`).
  - `pnpm --filter @arcward/tool-bench test:browser` (`apple · metal-3`): `17/17` passed in `20.90 s` (`ref-first-light`: `0.02%`, `ref-from-the-ridge`: `1.24%`, `ref-high-day`: `0.47%`, `ref-into-the-ground`: `0.03%`, `ref-into-the-star`: `0.17%`, `ref-long-dusk`: `0.04%`, `ref-under-the-plate`: `0.29%`).
  - Full `pnpm --filter @arcward/render test:browser`: `187 passed | 1 skipped (188)` / `578 passed | 1 skipped (579)` in `16.66 s` (`0` failures, `0` reruns; `src/models/material/screenshots.browser.test.ts` skipped unless screenshots flag set).

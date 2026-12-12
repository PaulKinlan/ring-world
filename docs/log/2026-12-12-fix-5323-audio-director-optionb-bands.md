# 2026-12-12 — Fix `resolveTraversalSurfaceForPose` on defaulted Option B `oneill-banded-v1` (#5323)

- **Agent:** Antigravity (`hydrogen-l-tf-high`, `render-post`)
- **Issue:** #5323
- **Branch:** `antigravity/fix-5323-audio-director-optionb-bands`

## Cause

`packages/ringspec/src/generate.ts:499` omits `spec.bands` whenever `bands === DEFAULT_RING_BANDS`. Every Option B helper in `worldgen` (`resolveCylinderBandPairs`), `web`, and `audio-director` (`isPoseInOptionBSkylightWindow`) treats `ends === 'caps' && bands === undefined && generator === 'oneill-banded-v1'` as a default 6-strip (3 land + 3 window) cylinder, except `resolveTraversalSurfaceForPose` in `apps/web/src/audio-director/types.ts`, which required `typeof spec.bands === 'number'` and therefore classified defaulted Option B glass window strips as `'grass'` instead of `'metal'`. It also lacked odd-band (`bands: 3` -> `6` strips) normalization matching `isWorldSInOptionBWindow`.

## Fix

- Added shared helper `resolveOptionBStripCount(spec)` in `apps/web/src/audio-director/types.ts` (reused by both `isPoseInOptionBSkylightWindow` and `resolveTraversalSurfaceForPose`), normalizing `spec.ends === 'caps' && spec.bands === undefined && spec.generator === 'oneill-banded-v1'` to `6` strips and odd `bands >= 2` to `n * 2` strips.
- Widened `resolveTraversalSurfaceForPose`'s `spec` parameter `Pick` to include `'generator'` (both callers in `apps/web/src/audio-director/boot.ts` already pass `app.spec`).
- Added regression tests in `apps/web/src/audio-director/audio-director.test.ts` covering omitted-`bands` `oneill-banded-v1` (window strip `metal`, land interior `grass`, mullion border `metal`), odd `bands: 3`, and omitted-`bands` continuous Option A `oneill-habitat-v1` (`grass`).

## Checks

- Pending targeted `@arcward/web` `audio-director.test.ts` and full uncached `TURBO_FORCE=true pnpm check --strict`.

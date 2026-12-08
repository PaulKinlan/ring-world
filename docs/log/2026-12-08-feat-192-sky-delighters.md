# 2026-12-08 — Night-sky & eclipse spectacles pass behind `?flags=sky-delighters` (#192, PR 1)

- **Tool / Model:** `[antigravity auto]`
- **Branch:** `antigravity/feat-192-sky-delighters`
- **Issue:** `Refs #192` (PR 1 — additive sky-delighters WebGPU pass behind `?flags=sky-delighters`, strictly zero edits to existing files)

## What changed

Implemented an additive WebGPU render pass (`SkyDelightersPass`, order `265`, running immediately after `SkyPass = 260` and before `scene-copy = 270` / `atmosphere = 300`) strictly gated behind `?flags=sky-delighters` (`0` edits to `packages/render/src/sky/` or any existing file):

1. `packages/render/src/sky-delighters/schedule.ts` — Pure deterministic CPU scheduler (`0` per-frame heap allocations, seeded from `RingSpec.seed` via `seedToU32`):
   - `computeNightGain(skyLight)`: smooth `[0, 1]` night fade (`1` below `0.06`, `0` above `0.42`).
   - `computeSisterRings(seed)`: 1–2 hairline inertial sister rings with tilted ring axes, crescent phase illumination, and soft color tinting (`0`–`2` per seed, deterministic).
   - `evaluateMeteorsInto(seed, timeS, nightGain, pool)`: sparse deterministic oblique grazing shooting stars (`<= 4` active slots, smooth `sin²` WCAG `<= 3 Hz` fade, tapered trail + incandescent head).
   - `evaluateCoronaInto(ring, lightSample, out)`: shadow-plate diamond-ring solar corona strictly for `ring.light.kind === 'squares'` during partial shadow-plate occultation (`0 < sunVisible < 1`), smooth envelope peaking near `sunVisible ~ 0.18` with asymmetric diamond-ring limb jewel.
   - `evaluateArchStormsInto(ring, ts0, s, timeS, nightGain, pool)`: slow (`<= 0.4 Hz`) distant dark-arch thunderstorm pinpricks strictly on atmospheric rings (`atmosphere.density > 0.05`) at night.
2. `packages/render/src/sky-delighters/delighters.wgsl` — Full-screen additive fragment pass (`one` / `one`, reversed-Z early-Z `depthCompare: 'equal'`, `depthWriteEnabled: false`, `depthReadOnly: true` against cleared `0.0`):
   - Deep-space sister rings rotate with the exact inertial starfield angle from `writeSkyCameraUniforms` and mask cleanly behind the local overhead arch (`openSky = 1 - archCoverage`).
   - Local upper-atmosphere shooting stars and ring-center (`distance = R`) shadow-plate diamond-ring corona render in front of the far arch (`2R`) while respecting hardware early-Z occlusion against foreground terrain/trees/rim walls.
   - Distant dark-arch thunderstorm glows are strictly masked inside `archCoverage`.
3. `packages/render/src/sky-delighters/pass.ts` — Auto-discovered `RenderPass` (`export const flag = 'sky-delighters'`, `SKY_DELIGHTERS_PASS_ORDER = 265`). Bright daylight fast-path skips uniform upload and emits `0` draw calls when `nightGain <= 0.001 && coronaStrength <= 0.001`.
4. `apps/web/src/flags/sky-delighters.ts` — Auto-discovered `FeatureFlag` descriptor documenting `?flags=sky-delighters` in the web app.
5. `packages/render/src/sky-delighters/schedule.test.ts` & `packages/render/src/sky-delighters/pass.browser.test.ts` — Deterministic Node unit tests (5 tests) and WebGPU browser tests (2 tests covering flag gating, bright-daylight 0-draw fast-path, night shooting stars + sister rings, partial-eclipse shadow-plate diamond-ring corona, warm CPU encode budget, and reversed-Z early-Z terrain occlusion).

## Measurements & Verification

- `pnpm exec biome check packages/render/src/sky-delighters/ apps/web/src/flags/sky-delighters.ts`: **5 files, 0 errors, 0 warnings**
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/web typecheck`: **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-delighters/schedule.test.ts`: **1/1 file, 5/5 tests PASS (`19 ms` / `166 ms` total)**
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web build`: **PASS (`340 ms`)**
- `pnpm --filter @arcward/render exec vitest run src/sky-delighters/pass.browser.test.ts` (Apple Metal 3, headless Chromium): **1/1 file, 2/2 tests PASS (`111 ms` / `1.43 s` total)**
  - `[sky-delighters] warm frame CPU median 0.060 ms` (budget `< 0.5 ms`)
  - Bright daylight fast-path: `lastDrawCalls === 0`, `sumRgb === 0`
  - Early-Z occlusion (`depth = 0.5`): `sumRgb === 0`

## Follow-up / Left for PR 2

- `#192` PR 2 can layer terrain-level atmospheric delighters (e.g. subtle dusk bioluminescence / distant horizon fireflies) or promote `?flags=sky-delighters` once previewed on live Cloudflare URLs across `great`, `orbital`, and `small` rings.

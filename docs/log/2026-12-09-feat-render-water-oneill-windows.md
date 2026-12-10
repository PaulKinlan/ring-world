# 2026-12-09 — O'Neill Option B Window-Strip Transparency in WaterPass

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-water-oneill-windows`
- **Scope (`7` files strictly inside `packages/render/src/water/**` + log; zero edits to `packages/core`, `terrain/`, `sky/`, `waterfalls/`, or `pnpm-lock.yaml`):**
  - `packages/render/src/water/water.wgsl` — Extended `WaterParams` (`112 B -> 128 B`, 8× `vec4<f32>`) with `oneillWindow = (bandPairs, bandPairs / C, camBandPhase, 0)` and `@location(5) oneillBandPhase: f32` interpolated continuously across triangles (`water.oneillWindow.z + ds * water.oneillWindow.y`). In both `fsPrepass` and `fs`, fragments with `water.oneillWindow.x > 0.5 && fract(in.oneillBandPhase) >= 0.5` discard cleanly so O'Neill Option B transparent window strips (recessed at `-8 m < 0 m` sea level in `oneill-banded-v1`) never flood with opaque water and let `HifiSkyPass`'s 45° external solar mirrors & deep-space stars shine straight through. Strictly uniform scalar zero-branch (`water.oneillWindow.x == 0.0`) on all open rings & Option A cylinders (zero extra pipeline permutations, bit-exact open-ring output).
  - `packages/render/src/water/math.ts` — Exported pure wrap-safe `isWaterSpanStrictlyInOneillWindow(camAbsS, camDs0, camDs1, circumferenceM, bandPairs)` with a `2 m` Gerstner horizontal pad so tiles lying strictly inside a single window strip skip GPU draw calls entirely while boundary-straddling tiles pass to GPU pixel-exact discard.
  - `packages/render/src/water/pass.ts` — Wired `windowBandPairCount` / `isOneillWindowStrip` (`../sky/oneill.ts`) and `ringFraction` (`../frame/view.ts`) for CPU pure-window tile culling, float64-derived `oneillWindow` uniform packing, and suppressing automatic underwater Beer-Lambert fog when the camera sits over a transparent Option B window strip.
  - `packages/render/src/water/{math.test.ts,pass.test.ts,pass.browser.test.ts}` — Pinned Node unit tests and a real Apple Metal 3 Chromium WebGPU boundary test verifying `landLit > 200` and `windowLit === 0` on `Island Three (Banded)` (`ends: 'caps', bands: 6, C = 20,480 m`) vs both sides lit on Option A (`bands: 1`).

## Verification

- `pnpm exec biome check packages/render/src/water/`: **PASS (`14` files, `0` issues)**
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: **PASS (`0` errors)**
- `node tools/check/src/cli.ts`: **PASS (`15/15` checks)**
- `pnpm --filter @arcward/render exec vitest run --project node src/water/`: **5/5 files, 38/38 tests PASS (`1.71 s`)**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts` (real Apple Metal 3 hardware GPU): **1/1 file, 5/5 tests PASS (`1.73 s`, warm frame CPU `0.035 ms`, `0` GPU validation errors)**

# 2026-12-09 — Fix #1745: Eliminate WGSL `smoothstep(low >= high)`, `shift >= 32`, negative `u32`, and `normalize(0)` UB in `@arcward/light` (+ TS mirrors)

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** `#1745`
- **Branch:** `antigravity/fix-1745-light-wgsl-guards`
- **Owned files:**
  - `packages/light/src/shader/light-wgsl.ts`
  - `packages/light/src/shader/light-mirror.ts`
  - `packages/light/src/artificial/artificial-wgsl.ts`
  - `packages/light/src/artificial/artificial-mirror.ts`
  - `packages/light/src/light.test.ts`

## Changes
1. **WGSL `smoothstep(low >= high)` guards (`packages/light/src/shader/{light-wgsl,light-mirror}.ts`):**
   - Clamped `alpha = max(header.y, 1e-6)`, `twilightHalf = max(p2.z, 1e-6)`, and `twilightHi = max(p2.y, twilightLo + 1e-6)` in `lightSampleAtVec4x4` and `sampleLightMirror` (plus explicit `span <= 0` guard in `smoothstep32`), preventing WGSL UB / mirror `NaN` when `FrameUniforms.light` is zeroed or degenerate.
2. **WGSL `shift >= 32`, negative `u32`, and `normalize(0)` guards (`packages/light/src/artificial/{artificial-wgsl,artificial-mirror}.ts`):**
   - Gated `deadMask >> idx` and `dimMask >> idx` on `idx < 32u` (`idx >= 0 && idx < 32` in the TS mirror) so `segCount > 32` never hits WGSL shift-width UB or wraps modulo 32 onto lower segment bits.
   - Clamped `let segCount = max(u32(max(round(segCountF), 1.0)), 1u);` ahead of `u32(...)`.
   - Replaced unguarded track-sun `normalize(vec3<f32>(vx, vy, vz))` with `v * inverseSqrt(max(vLen2, 1e-12))` + `select(..., vLen2 > 1e-12)` (and matching mirror guard) so `q = 1, delta = 0, uNorm = 0` falls back cleanly to `(0, 0, 1)`.
3. **Unit tests (`packages/light/src/light.test.ts`):**
   - Added WGSL guard assertions and mirror tests covering zeroed `FrameUniforms.light` across all 3 schemes, track-sun `q = 1` singularity, and `segCount = 40` segment 32 non-wrapping.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/light typecheck`: **PASS**
- `pnpm --filter @arcward/light lint`: **PASS** (`23` files, `0` issues)
- `pnpm --filter @arcward/light test`: **PASS** (`5/5` files, `36/36` tests; `lightAtInto+lightUniforms: 0.622 us/call`, `artificial: 0.904 us/call`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky/pass.browser.test.ts`: **PASS** (`1/1` file, `10/10` tests, `1.095 s`, `0` WebGPU validation errors)

# 2026-12-10 — Refs #736: Shadow Passes (`contact.wgsl` & `heightfield-march.wgsl`) Apple Metal 3 `shader-f16` & VGPR Optimization

- **Tool / Model:** `[antigravity gemini-4-neon-high]` (`render-sky`)
- **Branch:** `antigravity/perf-736-shadows-metal3-f16`
- **Issue:** `Refs #736`

## Summary of Changes

1. **Contact shadows (`packages/render/src/shadows/contact.wgsl`, `packages/render/src/shadows/contact.ts`):**
   - Added `alias hvec2 = vec2<f32>;` -> `alias hvec2 = vec2<f16>;` in `buildContactShaderWgsl(useShaderF16)` alongside `alias hf = f16;` (with existing `f32` pipeline fallback when `shader-f16` is absent).
   - Added an early `if (candidate <= occ) { return occ; }` bailout in `contactResolveHit` and `contactStepCandidate` **before** computing `1.0 / clipW`, UV reconstruction, screen-edge smoothstep, and the `normalRoughnessTex` foliage flag load (since `edgeFade <= 1.0` can only reduce `candidate`).
   - Moved screen-edge distance (`hvec2(abs(suv - 0.5))`) and `rgba8unorm` `.a * 255.0` foliage flag unpacking (`u32(round(hf(...) * hf(255.0)))`, bit-exact for all `0..255` in IEEE binary16) onto `hvec2`/`hf`, while keeping `unprojectReversedZ`, reversed-Z depth comparisons, clip coordinates, and `distFade` `smoothstep` strictly in `f32` (`< 1/255` combined parity vs `f32`).
   - Reused `invOutDims` via `select(1.0 / fDims, invOutDims, CS_SAME_DIMS)` in `traceContactShadow` (deferring the division past sky/backface early-outs in `csContact`), eliminating a redundant `vec2<f32>` division per active pixel on the hero full-res path.

2. **Heightfield shadow march (`packages/render/src/shadows/heightfield-march.wgsl`, `packages/render/src/shadows/heightfield.ts`):**
   - Refactored `applyOccludedStep` to use the exact algebraic identity `baseH = ground - (rayH - h)` (`== ground - t * tanE - penBias`), dropping `t`, `tanE`, and `penBias` from the live register set in the hot `staysInNew` loops, and skipping `0.5 / w` division on deep-umbra steps (`diff <= -w`) and once visibility is already saturated (`*full == 0` and `!isFar || *far == 0`).
   - Extracted `marchPairNew` and split each `k += 4` fast-loop iteration into two back-to-back 2-step sub-batches (8 live `textureLoad`s per sub-batch instead of 16) while stepping `rayH` and `wLin` incrementally (`+ stepRayH`, `+ stepW`), cutting peak live VGPRs in the 96-step march while preserving 8-way texture latency hiding and keeping all heights, bilinear weights, ray elevations, and umbra/penumbra height ceilings strictly in `f32`.
   - Upgraded `@compute @workgroup_size(8, 8)` -> `@compute @workgroup_size(16, 8)` (128 threads = 4 Apple Metal 3 SIMD32 groups per workgroup, row-coalesced X height loads) and updated `HeightfieldPart.#stepJob` dispatch to `(HF_TEXELS / 16, HF_ROWS_PER_FRAME / 8)` (`16 x 4`, exact divisors of `256` and `32`).

3. **Unit & contract tests (`packages/render/src/shadows/producers.test.ts`):**
   - Added contract & numerical parity tests covering `hvec2` alias substitution, `contactResolveHit` pre-`1/clipW` early-out ordering, exhaustive `0..255` IEEE binary16 flag-unpack bit-exactness, 2,000-sample `hvec2` edge/distance fade parity (`< 1/255`), `@workgroup_size(16, 8)` dispatch contract (`[16, 4]`), and 2,000-sample `baseH` algebraic parity (`< 1e-2` m, `< 1e-6` relative) + deep-umbra zero-division parity (`< 1e-6`).

## Verification

### Off-GPU checks (passed)
- `pnpm exec biome check --write --vcs-enabled=false packages/render/src/shadows/` — clean
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json` — clean
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 10 src/shadows/producers.test.ts src/shadows/lifecycle.test.ts src/shadows/contact-math.test.ts` — passed
- `pnpm --filter @arcward/render test:node` — passed
- `node tools/check/src/cli.ts` — `17/17` passed

### Pending `[gpu-lock]` checks (Apple Metal 3)
- WebGPU Chromium shadow test suite (`contact.browser.test.ts`, `heightfield.browser.test.ts`, `cascade-part.browser.test.ts`, `pass.browser.test.ts`, `lit-wiring.browser.test.ts`)
- Paired Apple Metal 3 `pnpm bench` comparison (`origin/main` vs branch: `gpu.contact-shadows`, `gpu.shadows`, `gpu.frame`)
- Full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on final commit merged with `origin/main`

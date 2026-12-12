# Lossless Retina Metal 3 `shadowAt` / `ShadowResources` Diet (`Refs #4722`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`@render-taa`, `[antigravity gemini-4-neon-high]`)
- **Branch:** `antigravity/perf-4722-shadows-retina-diet` (from `origin/main` `f855c4bf7`)
- **Issue:** Refs `#4722` (Retina `2429x1518` / `1440p` Metal 3 GPU frame `< 6.0 ms` campaign)

---

## 1. Motivation

`packages/render/src/atmosphere/` is superseded on default `high` Retina scenes by `atmosphere-hifi` (`atmo-hifi`, whose coalesced Early-Z `apply.wgsl` is `~0.027 ms`), and `gpu.contact-shadows` is `~0.031 ms` at half-res. By contrast, `packages/render/src/shadows/shadow-sample.wgsl` (`shadowAt` / `shadowAtFar`) executes on every lit Retina pixel (`2429x1518` = `3.69M` pixels/frame) inside `gpu.terrain` (`1.61–3.16 ms`, `50.5%` of the frame on `macbook-into-the-ground-high`), `gpu.trees`, `gpu.groundcover`, `gpu.fauna`, and lit props.

Inspecting `shadow-sample.wgsl` post-`#5051` exposed 4–6 redundant SFU transcendentals/divisions, extra 4x4 matrix rows, and an unconditional full-screen cloud-shadow fetch executing on every lit fragment:

1. **Per-pixel cascade `inverseSqrt` + 4x4 multiply (`shadowCascadeOne`, `shadowCascadeOneFast`):** Every pixel within `1200 m` (and 2x in cascade blend zones) recomputed `dot(r0, r0)` + `inverseSqrt(...)` + `2.0 * shadowU.cascadeInfo.z * ... * 0.65` and a full 4x4 multiply on an orthographic matrix whose row 3 is constant `(0, 0, 0, 1)`.
2. **Unconditional `sqrt(dist2)` on 100% of in-range cascade pixels (`shadowCascadesAt`, `shadowCascadesFarAt`):** Computed `sqrt(dist2)` before picking cascade `i`, even though `~92%+` of pixels neither enter a `10%` cascade blend zone nor fade on the last cascade (`v >= 1.0` or inside `fadeStart`).
3. **Unconditional `shadowCloudAt` mat4 multiply + texture fetch (`shadowCloudAt`, `ShadowResources`):** Executed `(frame.cloudShadow * vec4(worldPos, 1.0)).xy` and `textureSampleLevel(shadowCloud, ...)` on all `3.69M` Retina pixels even when `ShadowResources` had no cloud shadow attached (`1x1` white stand-in), and computed unused `.zw` rows when active.
4. **Per-pixel heightfield & curvature divisions (`shadowRingPos`, `shadowHfSampleLevel`, `shadowHeightfieldAt`):**
   - `shadowRingPos`'s small-angle fast path (`|u| < 0.01`) ran a second f32 division `(worldPos.x * u) / (2.0 + u2 * (0.5 - u2 * 0.125))` where the exact expansion `0.5 - 0.125 * u^2` has max remainder `6.25e-10` (`< 0.02` f32 ULP).
   - `shadowHfSampleLevel` unconditionally computed `(ringPosZ - s.g) / max(s.b - s.g, 0.05)` + cubic smoothstep even when `s.r >= 1.0` (sunlit), `ringPosZ <= s.g` (ground-shadowed), or `ringPosZ >= s.g + span` (above penumbra).
   - `shadowHeightfieldAt` used vector divisions `(xy - lv.xy) / lv.z` instead of a single scalar reciprocal `(1.0 / lv.z)`.
5. **Unused `clip.z` and double divide in `shadowContactAt`:** Computed full `frame.viewProj * vec4(worldPos, 1.0)` (including unused `clip.z`) and `clip.xy / clip.w` before checking `cw <= 1e-5`.

---

## 2. Changes (Strictly inside `packages/render/src/shadows/**`)

1. **`packages/render/src/shadows/layout.ts` & `shadow-sample.wgsl`:**
   - Added `cascadeBias: vec4<f32>` (`0.65 * texelM` per cascade, metres) at offset `72` in `ShadowUniforms` (raising `SHADOW_UNIFORM_FLOATS` `112 -> 116` / `448 -> 464` bytes, 16-byte aligned; keeping all cascade fields contiguous before `hfLevel`).
   - Repurposed the documented unused `contactInfo.w` lane (`1` = cloud shadow detached / `1x1` white stand-in; `0` = attached or zero-initialized standalone test fallback).
2. **`packages/render/src/shadows/cascades.ts` & `wasm/runtime.ts`:**
   - Exported `CASCADE_NORMAL_BIAS_TEXELS = 0.65` and wrote `cascadeBias[i] = texel * 0.65` (zeroed when `count === 0` or `i >= count`) identically in both `computeCascadesTs` and `tryComputeCascadesWasm` (reading `rt.f64[OFF_FRAME_TEXEL_F64 + i]` directly with zero Wasm binary changes and `0`-ULP WASM/TS parity).
3. **`packages/render/src/shadows/resources.ts`:**
   - Initialized `contactInfo.w = 1` in `ShadowResources` constructor (detached stand-in).
   - Updated `setCloudShadow(view)` to toggle `contactInfo.w` (`0` when attached, `1` when detached) and flush immediately on state transitions so standalone callers (e.g. `CloudsPass` without `ShadowsPass` or `lit-wiring.browser.test.ts`) stay synchronized with zero steady-state uploads.
   - Preserved `contactInfo.w` in `setContactShadow(...)`.
4. **`packages/render/src/shadows/shadow-sample.wgsl`:**
   - Replaced per-pixel `inverseSqrt` + 4x4 multiply in `shadowCascadeOne` / `shadowCascadeOneFast` with `shadowU.cascadeBias[c]` and 3x4 affine projection.
   - Deferred `sqrt(dist2)` in `shadowCascadesAt` / `shadowCascadesFarAt` using squared-distance cascade selection and fast exits for `v >= 1.0`, `fadeSpan <= 1e-4`, and `dist2 <= fadeStart * fadeStart`.
   - Added `contactInfo.w > 0.5` zero-fetch early-out and 8-FMA 2-row affine projection in `shadowCloudAt`.
   - Replaced `shadowRingPos` second division with `0.5 - u2 * 0.125`, added exact `s.r >= 1.0` / `ringPosZ <= s.g` / `ringPosZ >= s.g + span` early exits in `shadowHfSampleLevel`, and switched `shadowHeightfieldAt` to scalar reciprocals `(1.0 / lv.z)`.
   - Switched `shadowContactAt` to compute `cw` first (skipping `cxy` when `cw <= 1e-5`), drop unused `clip.z`, and use a single reciprocal `(vec2(0.5, -0.5) / cw)`.
5. **Tests (`packages/render/src/shadows/lifecycle.test.ts`, `cascades.test.ts`):**
   - Verified `cascadeBias` exact values across laptop/hero tiers, zeroing on `count === 0`, and `0`-ULP WASM/TS parity (`wasm.test.ts`).
   - Verified `ShadowResources` `contactInfo.w` lifecycle, `setContactShadow` preservation, and upload deduplication.
   - Verified `0`-ULP / `< 1e-7` f32 parity for `shadowRingPos` polynomial and `< 1e-12` parity across `10,000` randomized cases (including `s.b - s.g < 0.05`) for `shadowHfSampleLevel` fast paths, plus structural WGSL guards.

---

## 3. Verification

### Off-GPU (`--browser=none`, Draft PR stage)
- `pnpm exec biome check` on all 6 edited TS files: **PASS (`0` warnings/errors)**.
- `pnpm --filter @arcward/render exec vitest run --project node src/shadows/`: **`9/9` files, `98/98` tests PASS** in `4.20 s` (including `wasm.test.ts` `0`-ULP WASM/TS parity, `contact-math.test.ts` `ShadowUniforms` layout match, `cascades.test.ts` `cascadeBias` checks, and `lifecycle.test.ts` `contactInfo.w` + polynomial/early-exit parity + WGSL guards).
- `pnpm --filter @arcward/render run typecheck`: **PASS**.
- Uncached `TURBO_FORCE=true pnpm check --strict --browser=none`: **PASS in `33 s`** (`0 cached, 7 total`: `19/19` repo checks incl. `wgsl` in `3.5 s`, `@arcward/render` lint/tsc/Node `321/321` `2331/2331`, `@arcward/web` lint/tsc/build/Node `360/360` `2195/2195`).

### Real Apple Metal 3 GPU Verification (`[chromium-slot]`, `needs-gpu-check`)
- Pending `[chromium-slot]` turn:
  - Targeted Metal 3 browser tests: `src/shadows/{pass,cascade-part,heightfield,contact,lit-wiring}.browser.test.ts` + `src/terrain/pass.browser.test.ts` (verify `terrain golden: 0 of 9216 pixels differ`) + `src/world-markings/pass.browser.test.ts`.
  - Interleaved `ABBA` Retina `2429x1518` Metal 3 GPU timings (`macbook-into-the-ground-high`, `macbook-coastal-high`, `macbook-great-bare-high`).
  - Uncached full `TURBO_FORCE=true pnpm check --strict`.

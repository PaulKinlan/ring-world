# 2026-12-10 — M3 Meadow Fireflies & Sunlit Butterflies Polish (`?flags=meadow-fireflies`)

**Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `@waterfalls`)  
**Branch:** `antigravity/feat-render-meadow-fireflies-polish`  
**Scope:** Strictly `packages/render/src/meadow-fireflies/**` plus this session log.

## Summary of Changes

1. **Defaulted O'Neill Option B (`3L+3W`) Normalization & Multi-Tile Window Exclusion (`placement.ts`):**
   - Added `MEADOW_FIREFLIES_HDR_CAP = 2.4` and `meadowFirefliesOneillBandPairCount(ring)` using shared `windowBandPairCount(ring)` so O'Neill Option B rings with even `bands` (`6`), odd `bands` (`3`), or omitted/non-finite `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` consistently normalize to `3` land+window band pairs (while Option A `bands: 1` and open rings normalize to `0`).
   - Added multi-tile `isMeadowPosInOneillWindow(ring, pos)` resolving `absS(pos)` across `ts0 * TILE_BASE_M + s`, wired into `isMeadowInOneillWindow` and the per-cell cache key inside `packMeadowFirefliesInto` so switching Option A -> defaulted Option B invalidates cached cells immediately.
2. **Hue-Preserving HDR Fireflies/Butterflies Clamping & Safe `f16` Packing (`meadow-fireflies.wgsl`):**
   - Added `const MF_HDR_CAP: f32 = 2.4;` and `fn mfClampHdr(rgb: vec3<f32>) -> mfvec3` (pre-clamping inputs to `[0, 64]` before `mff16` conversion and scaling down hue-preservingly whenever `max(r, g, b) > MF_HDR_CAP`).
   - Clamped vertex `out.traits` (`kind`, `hueSeed`, `envVal`, `vis`) before `mff16` casts, routed `sunTint` and all 3 fragment exits (twilight firefly, daytime butterfly, sunlit pollen) through `mfClampHdr`, and preserved zero `discard;` (Early-Z safe), zero `pow()`, zero derivatives, and strictly ordered numeric `smoothstep(lo < hi)`.
3. **Options, `shader-f16` Lifecycle & Parity (`pass.ts`):**
   - Exported `MEADOW_FIREFLIES_HDR_CAP`, `MEADOW_FIREFLIES_PASS_ORDER`, `MEADOW_FIREFLIES_SHADER_F16_WGSL`, `deviceHasShaderF16`, `MeadowFirefliesPassOptions` (`enabled?`, `reducedMotion?`, `heightSampler?`), and typed named + default `createMeadowFirefliesPass(opts?)` (`RenderPassFactory`-checked).
   - Added `enabled`, `reducedMotion`, `usingF16` getters and `lastUsedF16` telemetry property (committed after both `#destroyed || token !== #initToken` async init guards and reset cleanly on `destroy()` and at the top of `encode()`).
   - Resolved `const ring = ctx?.ring ?? this.#ring` in `encode()` and preserved nested `try/finally` standalone view cleanup.
4. **Unit & Real-GPU Browser Coverage (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added Node tests pinning comment-stripped WGSL invariants on both `f32` and `shader-f16` shaders (HDR cap, `mfClampHdr`, zero `pow`/`discard`/derivatives/`meta:`, ordered numeric `smoothstep`), defaulted Option B `3L+3W` normalization, multi-tile `isMeadowPosInOneillWindow`, cache invalidation on Option A -> Option B switch, options/f16 getters, `destroy()` reset, and standalone `rp.end()` throw cleanup.
   - Updated `pass.browser.test.ts` to use shared `isSoftwareWebGpuAdapter(adapter)`, verify `usingF16` / `lastUsedF16` + `destroy()` reset, and test defaulted Option B (`ends: 'caps'`, `bands: undefined`, `generator: 'oneill-banded-v1'`) `0`-draw / `0`-px glass window skip on real WebGPU.

## Verification & Measurements

- **Biome check (`packages/render/src/meadow-fireflies/`):** `0` errors (`4` files checked).
- **TypeScript (`tsc -p packages/render/tsconfig.json --noEmit`):** `0` errors.
- **Repo invariants (`node tools/check/src/cli.ts`):** all checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- **Node unit tests (`vitest run --project node src/meadow-fireflies/pass.test.ts`):** `7/7 PASS`.
  - CPU warm pack (`measureBudget`): `0.0052 ms` (`normalised=0.0052 ms`, real budget `< 0.25 ms`, CI 10x cap `2.5 ms`).
- **Real Apple Metal 3 WebGPU (`vitest run --project chromium-isolated src/meadow-fireflies/pass.browser.test.ts`):** `3/3 PASS`, `0` WebGPU validation errors, `f32` & `shader-f16` compile clean.
  - `gpu.meadow-fireflies` `1080p high` (`f16=true, sw=false, drawn=81, calls=1, n=16`): **`p50 = 0.1014 ms`**, **`p95 = 0.1031 ms`** (hardware cap `0.5 ms`, SwiftShader cap `25 ms`).

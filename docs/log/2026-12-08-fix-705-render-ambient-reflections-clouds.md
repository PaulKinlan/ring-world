# 2026-12-08 — Fix #705: Harden `render/ambient`, `render/reflections`, and `render/clouds`

**Tool / model:** `[antigravity gemini-4-neon]` (`@water-border` swarm worker)
**Issue:** #705
**Branch:** `antigravity/fix-705-render-ambient-reflections-clouds`

## What I did

Audited and hardened the newly-merged M1.5 render passes (`packages/render/src/{ambient,reflections,clouds}/**`):

1. **`packages/render/src/ambient/` (`pass.ts`, `resources.ts`, `gtao.ts`, `horizon.ts`):**
   - Added `#initGen` cancellation guard in `AmbientPass.init()`/`destroy()` so destroying or re-initializing mid-`init()` never leaks `uniformBuffer` or resurrects pipelines on a destroyed pass.
   - Freed half-res GTAO targets (`#destroyTargets()`, `#invalidateBindGroups()`) on downgrade to `laptop` tier so VRAM drops to 0.
   - Sanitized non-finite viewport dimensions, camera angles/FOV, `GtaoConfig` fields, `AmbientResources.setPacked(view, NaN)` strength, `ambientSampleWgsl(group)`, `HorizonOcclusionBaker` (`#destroyed` + finite dimensions/options), and CPU GTAO/horizon helpers.
2. **`packages/render/src/reflections/` (`pass.ts`, `probe.ts`, `ssr.ts`):**
   - Cleaned up `ReflectionProbe` and `SsrEngine` GPU textures/buffers on partial `init()` / constructor failure, and reset stale pass fields in `ReflectionsPass.destroy()`.
   - Added `opts.probeSampler` (`refs[7]`) to `SsrEngine.prepare()` bind-group cache key (`binding 10`) so sampler changes rebuild the bind group cleanly.
   - Added `#destroyed` post-destroy guards to `ReflectionProbe` and `SsrEngine`.
   - Fixed `probeLightChanged` to detect `NaN` rather than silently returning `false`, bounded `computeHiZMips` `maxMips` (preventing infinite loop on `Infinity`), and sanitized non-finite inputs across `buildProbeUniformData`, `SsrEngine.prepare()`, and CPU probe/SSR helpers.
3. **`packages/render/src/clouds/` (`pass.ts`, `noise.ts`, `shadowmap.ts`, `model.ts`):**
   - Fixed `CloudsPass.init()` to call `this.destroy()` first (eliminating full GPU resource + shared 3D volume refcount leak on re-init) and added `#initGen` cancellation guard so async pipeline creation allocates zero buffers/textures if destroyed mid-`init()`, with full try/catch rollback on partial creation.
   - Freed quarter-res march/history textures (`#destroyTargets()`) when clouds become inactive (`enabled = false`, vacuum ring, `coverage = 0`).
   - Added `#destroyed` guard and non-finite sanitization to `CloudNoise.updateWeather()` (stopping infinite every-frame weather re-bakes on `NaN`), sanitized `CloudNoise`/`CloudShadowMap` constructor options & uniforms, and guarded `clouds/model.ts` (`clamp01`, `smoothstep`, `cloudDensity`, `marchOpticalDepth`, `shadowOpticalDepth`, `cloudShadowMatrix`, `cloudShadowAtWgsl`).

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `./node_modules/.bin/biome check packages/render/src/ambient packages/render/src/reflections packages/render/src/clouds`: PASS (0 errors).
- `./node_modules/.bin/tsc --noEmit -p packages/render/tsconfig.json`: PASS.
- `pnpm --filter @arcward/render exec vitest run --project node src/ambient src/reflections src/clouds`: 7/7 files, 48/48 tests PASS.
- Browser WebGPU suites (`ambient/pass.browser.test.ts`, `reflections/pass.browser.test.ts`, `clouds/pass.browser.test.ts`): run in Chromium (results recorded below / in PR body).

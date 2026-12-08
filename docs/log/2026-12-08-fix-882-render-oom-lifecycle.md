# 2026-12-08 — Fix #882: GPU OOM cleanup & allocate-before-destroy across `trees`, `groundcover`, `clouds`, and `reflections`

- **Tool / Model:** Antigravity (Gemini 4 Neon) (`@bank-lip`)
- **Issue:** Closes #882 (found during systematic GPU OOM / lifecycle audit of `packages/render/src/{trees,groundcover,clouds,post,reflections,resolve,prepass}/**`)
- **Branch:** `antigravity/fix-882-render-oom-lifecycle`

## Root Causes & Fixes (0 WGSL / visual changes)

1. **`TreePass.init()` & `#createPackedPoolBuffer()` (`packages/render/src/trees/pass.ts`):**
   - Wrapped `init()` in token-guarded `try / catch` (`if (gen === this.#initGen) this.destroy(); throw err;`) so OOM throws or async pipeline rejections clean up `#speciesPaletteBuffer`, `#meshes`, `#impostors`, `#packedPoolBuffer`, all 9 compute/uniform buffers, and `ShadowResources` / `AmbientResources` refcounts.
   - Switched `#createPackedPoolBuffer()` to allocate the replacement buffer before destroying the previous one.
2. **`GroundCoverPass.init()` (`packages/render/src/groundcover/pass.ts`):**
   - Wrapped `init()` in token-guarded `try / catch` (`if (gen === this.#initGen) this.#destroyGpuResources(); throw err;`) so OOM throws or async pipeline rejections release all 5 GPU buffers and `ShadowResources` / `AmbientResources` refcounts.
3. **`CloudsPass.#ensureTargets()` (`packages/render/src/clouds/pass.ts`):**
   - Switched `#ensureTargets()` to allocate all 6 textures (`rawColor`, `rawDepth`, `histColor[0..1]`, `histDepth[0..1]`) and both tile storage buffers (`tileFlagsBuf`, `tileCoordsBuf`) into locals inside `try / catch` before calling `#destroyTargets()` and committing state — eliminating partial resize leaks and preserving valid targets on resize OOM.
4. **`ReflectionProbe` & `SsrEngine` (`packages/render/src/reflections/{probe.ts,ssr.ts}`):**
   - Wrapped `ReflectionProbe` constructor and all 7 pre-pipeline resource allocations in `SsrEngine` constructor in `try / catch` cleanup.
   - Switched `SsrEngine.#ensureTargets()` to allocate all replacement Hi-Z, raw, history, and wet-opaque targets into locals inside `try / catch` before calling `#releaseTargets(true)` and committing state.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `@arcward/render`: `typecheck` PASS, `lint` PASS
- Node tests (`trees/lifecycle.test.ts`, `reflections/pass.test.ts`, plus `trees/`, `groundcover/`, `clouds/`, `reflections/` Node suites): PASS
- Chromium WebGPU browser tests (`trees/pass.browser.test.ts`, `groundcover/pass.browser.test.ts`, `clouds/pass.browser.test.ts`, `reflections/pass.browser.test.ts`): PASS

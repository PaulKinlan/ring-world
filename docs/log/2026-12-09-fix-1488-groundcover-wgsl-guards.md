# Log: fix(#1488) — GroundCoverPass solar-opposition normalize NaN guards, internalSize fallback, yaw guard & beginRenderPass view cleanup

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`contracts`)
- **Issue:** `Closes #1488`
- **Branch:** `antigravity/fix-1488-groundcover-wgsl-guards`

## What I did

1. **Guarded zero-length & solar-opposition `normalize()` calls (`packages/render/src/groundcover/{groundcover.wgsl,rock.wgsl}`):**
   - Guarded `V` (`vLen2 > 1e-8`), `N` (`nLen2 > 1e-8`, flipped `fLen2 > 1e-8`), `L` (`sunLen2 > 1e-8`), and `L + V` (`hvLen2 > 1e-8`) before normalizing in `groundcover.wgsl:fs` and `rock.wgsl:fsRock` / `rockFacetNormal`, preventing `NaN` specular pixels from poisoning HDR bloom/TAA at solar opposition.
2. **Added `frame.viewport.zw` fallback for `ambientAt` `screenUv` (`packages/render/src/groundcover/{pass.ts,rock.wgsl}`):**
   - Replaced unconditional `in.pos.xy * frame.internalSize.zw` with `select(frame.viewport.zw, frame.internalSize.zw, frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5)` in both `GC_LIT_HOOKED` and `rock.wgsl`.
3. **Tightened standalone pass & view guards (`packages/render/src/groundcover/pass.ts`):**
   - Moved `#color.view`, `#depth.view`, `#depthReadOnly.view` assignment and `ctx.encoder.beginRenderPass(desc)` inside `try` with `rpass?.end()` in `finally` so a throwing `beginRenderPass` never retains stale texture views.
   - Guarded `ctx.view.yaw` with `Number.isFinite` in `#dispatchScatter` so non-finite `yaw` cannot poison `camFwd`.
4. **Extended unit tests (`packages/render/src/groundcover/pass.test.ts`):**
   - Verified non-finite `yaw` produces finite `camFwd` uniforms, `beginRenderPass` throws clear attachment views in `finally`, and both shaders carry the NaN and `internalSize` guards.

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render lint` (`biome check .`): **PASS** (`428` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/groundcover/`: **4/4 files, 21/21 tests PASS** (`296 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/groundcover/pass.browser.test.ts`: **1/1 file, 8/8 tests PASS** (`1.04 s`, `rockCount=751`, `0` WebGPU validation errors)

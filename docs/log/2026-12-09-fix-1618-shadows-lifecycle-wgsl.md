# 2026-12-09 — Fix `#1618` (`render/shadows`: async `init()` fencing, partial-`targets` contact sizing, WGSL guards)

- **Agent:** `antigravity gemini-4-neon` (`@waterfalls`)
- **Issue:** `#1618`
- **Branch:** `antigravity/fix-1618-shadows-lifecycle-wgsl`

## Changes
- `packages/render/src/shadows/pass.ts`: Added `#initToken` and `#destroyed` fencing in `ShadowsPass.init()` and `destroy()` so cancelling or overlapping `init()` during `await p.init(...)` tears down initialized parts when destroyed, releases the retained `ShadowResources` refcount cleanly, and never revives a destroyed pass or clobbers a newer `init()` session.
- `packages/render/src/shadows/contact-pass.ts`: Validated `Number.isFinite(targets.internalWidth/Height) && >= 1` before calling `contact.encode(...)`, falling back to `ctx.width`/`ctx.height` when a partial `targets` object is passed.
- `packages/render/src/shadows/shadow-sample.wgsl`: Guarded `shadowRingPos` against `atan2(0, 0)` UB and `tan(±π/2)` overflow, clamped `shadowU.hfInfo.y` (`max(1.0, ...)`), `hfInfo.x` (`<= 8`), `cascadeInfo.x` (`<= 4`), and `lv.z` (`> 1e-3`), guarded `smoothstep(end - max(fadeSpan, 1e-4), end, dist)` against `cascadeInfo.w <= 0` UB and `(end - blendFrom)` div-by-zero, and rejected `fadeEnd <= 0.0` in `shadowContactAt`.
- `packages/render/src/shadows/contact.wgsl`: Replaced unguarded `normalize(v)` in `octDecodeContact` with `inverseSqrt(max(len2, 1e-8))` + `select`, and added `depthDims.x <= 0 || depthDims.y <= 0` guards in `csContact` and `traceContactShadow`.
- `packages/render/src/shadows/heightfield-march.wgsl`: Guarded `level` (`0 <= level < MAX_LEVELS`) and `count` (`<= MAX_LEVELS`), clamped `texelM` (`max(..., 1e-4)`), and clamped penumbra width `w = max(t * soft + minSoft, 1e-5)`.
- `packages/render/src/shadows/lifecycle.test.ts`: Added unit tests covering `ShadowsPass.init()` cancellation on `destroy()` and overlapping `init()`, partial-`targets` fallback in `ContactShadowsRenderPass.encode()`, and all WGSL guards.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `packages/render` `tsc --noEmit` & `biome check .`: PASS (`434` files, `0` issues)
- Node tests (`src/shadows/`): **7/7 files, 67/67 tests PASS** (`3.28 s`)
- Chromium WebGPU tests (`src/shadows/{contact,pass,heightfield,cascade-part}.browser.test.ts`): **4/4 files, 18/18 tests PASS** (`3.04 s`, Apple Metal 3, `248/248` heightfield shadow texels match mirror, `0` WebGPU validation errors)

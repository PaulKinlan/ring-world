# 2026-12-08 — Perf & Hardening (`Refs #736`): zero-allocation `ColorPassCoalescer` and O(1) `HifiTargets.ensure()`, plus `view.ts` extreme interpolation/origin guards

**Tool / model:** `[antigravity gemini-4-neon]`
**Issue:** `Refs #736`
**Branch:** `antigravity/perf-736-frame-plumbing`

## Context

Per `#778`, profiled `render.frame` CPU phases on Apple Metal 3 (`ref-high-day` / `ref-first-light`: `render.read 0.03/0.05 ms`, `render.uniforms 0.03/0.06 ms`, `render.submit 0.03/0.05 ms`, `render.encode 0.40–0.43 / 2.39–2.49 ms`) and audited `packages/render/src/frame/{coalesce.ts,hifi-targets.ts,uniforms.ts,view.ts}` for per-frame JS/GC overhead and edge-case defects (100% disjoint from `renderer.ts` / `hifi-hooks.ts`).

## Changes

1. **`packages/render/src/frame/coalesce.ts` (`ColorPassCoalescer`):**
   - Replaced the `new Proxy(...)` + `Map` + `(...args)` + `Reflect.get` + `.apply` + `.bind` encoder wrapper with a direct monomorphic `GPUCommandEncoder` wrapper object (typed forwarding methods for all `GPUCommandEncoder` commands including both 2/3-arg and 4/5-arg `copyBufferToBuffer` overloads, `clearBuffer`, `resolveQuerySet`, debug markers, and `label` getter/setter).
   - Eliminates ~20–25 Proxy traps, rest-argument array allocations, and `Reflect.get`/`apply` calls per 12-flag hifi frame.
2. **`packages/render/src/frame/hifi-targets.ts` (`HifiTargets`):**
   - Pre-computed and stored `label` / `label0` / `label1` and `usage` per slot in the constructor, eliminating the 6+ per-frame `` `hifi.${name}` `` template string allocations in `ensure()`.
   - Added an O(1) steady-state fast path keyed by `(device, quality, iw, ih, ow, oh, depthCopy)` (invalidated on `destroy()` and before allocations so OOM never leaves stale cache state), while explicitly restoring `views.motion` to preserve `Renderer.frame()`'s standalone `?flags=taa` contract.
   - Sanitized `iw`/`ih`/`ow`/`oh` (`>= 1`, finite floor) *before* computing `renderTargetExtent` in the loop so non-finite or sub-1 dimensions always resolve cleanly to `1x1`.
3. **`packages/render/src/frame/view.ts` (`interpolateView`, `updateOrigin`):**
   - Replaced `prevU + (curU - prevU) * a` with endpoint-exact `a === 0 ? prevU : a === 1 ? curU : prevU * (1 - a) + curU * a` (and same for `h`), preventing `(cur - prev) * 0 = Infinity * 0 = NaN` on opposing `±1e308` finite extremes.
   - Changed `updateOrigin`'s rebase condition to `!(Math.abs(ds) <= REBASE_M) || ...` so a previously corrupted non-finite `origin` recovers by rebasing cleanly onto a finite camera instead of writing `NaN` into `toCamera`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS (`337` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/`: PASS (`8/8` files, `43/43` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/renderer.browser.test.ts src/frame/hifi.browser.test.ts`: PASS (`2/2` files, `13/13` WebGPU tests in `2.39s`)

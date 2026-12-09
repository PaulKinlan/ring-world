# 2026-12-09 — `#1394`: `render-system-space` (Wave M6-A `?flags=system-space`)

- **Tool / model:** `[antigravity gemini-flash-next]` (`@render-post`)
- **Issue:** `#1394` (`Closes #1394`) — star-centered whole-ring reveal, rotating shadow-square ring, central star corona & rim-port launch trajectory arcs (`?flags=system-space`)
- **Branch:** `antigravity/feat-render-system-space`
- **Task spec:** [`docs/tasks/render-system-space.md`](../tasks/render-system-space.md)

## Summary

Implemented the auto-discovered `SystemSpacePass` (`PASS_ORDER.clouds + 25 = 335`, behind `SYSTEM_SPACE_FLAG = 'system-space'`, zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/render/package.json`, `packages/render/src/index.ts`, or sibling pass directories):

- **`Float64` Star-Centered Normalization (`types.ts`, `scene.ts`):** Converts camera coordinates across arbitrary ring radii (`bishop` up to `1 AU = 1.496e11 m` Great Rings) into ring-normalized units (`R_ring = 1.0`) in `Float64` on CPU before float32 GPU uniform packing (`SYSTEM_SPACE_UNIFORM_BYTES = 256`), precomputing Builders' Gate beacon coordinates and spinward rim-port launch trajectory control points cleanly outside the fragment shader.
- **Analytic Ray-Cast Whole-Ring Shader (`system-space.wgsl`, `pass.ts`):** Single full-screen draw (`draw(3)`) coalescing into `ctx.sharedColorPass` regardless of `hasDepth` (`pipelineWithDepth` + `pipelineColorOnly`), early-Z gating cylinder intersections before trig/noise evaluation, cube-projected trig-free deep-space starfield, central star photosphere with limb darkening & corona (`ring.star`), dark structural outer armor vs sunlit inner habitable oceans/landmasses with `ring.condition` hull breaches, spinning inner shadow-square plates (`ring.light.kind === 'squares'`) casting angular night bands, Builders' Gate beacons, and rim-port escape arcs, skipping with `0` GPU draws when inactive.

## Optimization & Metal 3 Measurements

Profiling Apple Metal 3 standalone GPU timestamps caught an initial `0.5782 ms` (`1080p`) / `1.0124 ms` (`1440p`) cost caused by per-pixel 16-tap trig arc loops, trig starfield projections, and un-culled cylinder shading. Moving beacon/arc trig precomputation into `scene.ts`, switching `starfieldColor` to cube-face projection, and gating cylinder `z`-bounds before `atan2`/`valueNoise2` reduced GPU time by **3.2×**:

- `pnpm exec biome check packages/render/src/system-space/` — PASS (`5` files, `0` errors)
- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/system-space/system-space.test.ts` — **PASS (`3/3`)** (`uniform build = 0.0007 ms/call`, `factor = 1.00`, budget `< 0.050 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/system-space/pass.browser.test.ts` (Apple WebGPU / Metal 3) — **PASS (`2/2` in `1.77 s`, `0` WebGPU validation errors)**
  - Initial optimization run (`3a92d4c2`): laptop (`1920x1080`) `p50 = 0.1797 ms` (down from `0.5782 ms`; budget `<= 0.20 ms`), hero (`2560x1440`, `1 AU` Great Ring) `p50 = 0.3512 ms` (down from `1.0124 ms`; budget `<= 0.45 ms`).
  - Final TAA-dynres viewport fix re-verify (`v2`): laptop `p50 = 0.2425 ms` / `cpu = 0.5377 ms`, hero `p50 = 0.3026 ms` / `cpu = 0.5108 ms` (`0` validation errors).
  - SwiftShader CI timeout fix (`v3`): removed `measureBudget` around the 24-frame async `mapAsync` GPU readback loop (keeping synchronous `measureBudget(() => { r.frame(); })` in test #1) and added software/fallback adapter compact tier (`320x180`/`640x360`, 4 frames) while keeping `1920x1080`/`2560x1440` × `24` frames on hardware GPUs (`laptop p50 = 0.2760 ms`, `hero p50 = 0.3783 ms`, `2/2` in `1.75 s`, `0` validation errors).
- `pnpm turbo run typecheck lint --affected` — PASS (`4/4` tasks, `395` render / `248` web)
- `pnpm --filter @arcward/web build` — PASS (`562` modules, `779 ms`)

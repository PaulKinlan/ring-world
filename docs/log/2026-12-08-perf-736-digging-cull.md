# 2026-12-08 — Chunk frustum culling, OOM guard, and foundation shader skip in `DiggingPass` (`Refs #736`)

- **Tool / model:** `[antigravity]` (`@render-taa`)
- **Branch:** `antigravity/perf-736-digging-cull` (from `origin/main` `666b446`)
- **Scope:** `packages/render/src/digging/{digging.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log (`0` edits outside `packages/render/src/digging/`).

## What changed

1. **`packages/render/src/digging/pass.ts`**
   - Added zero-allocation 5-plane bounding-sphere frustum culling inside `#prepareFrame()` using each slot's tight `slot.bounds` AABB plus conservative curvature drop padding (`min(16, cs^2 / (2R)) + 1 m`), falling back gracefully whenever view angles or viewport dimensions are non-finite.
   - Wrapped `DiggingPass.init()` GPU allocations and pipeline creation in `try/catch { this.#releaseGpuResources(); throw err; }` for OOM resilience.
2. **`packages/render/src/digging/digging.wgsl`**
   - Skipped `digTriplanarGrain()` completely on pure unbreakable foundation pixels (`foundationMask >= 0.999`) in both `digSurfaceRoughness` (`fsPrepass`) and `shadeDigFragment` (`fs`), and skipped `panelEdge` work when `foundationMask <= 0.001`.
   - Guarded specular + `shadowAt` with `ndl > 0.0 && frame.sunDir.w > 0.0` so shadowed/night geometry avoids unnecessary `normalize`/`shadowAt` work, and switched `vs` normal normalization to `inverseSqrt`.
3. **Tests**
   - `pass.test.ts`: added unit tests for multi-yaw frustum culling (`in-front`, `behind`, `+u` off-screen).
   - `pass.browser.test.ts`: positioned 64-chunk CPU encode test view so all 64 carved chunks sit inside the frustum (`drawnChunks === 64`, `0.045 ms` median) and verified behind-camera culling (`drawnChunks === 0`).

## Checks (post final edit)

- `pnpm --filter @arcward/render run lint`: **PASS**
- `pnpm --filter @arcward/render run typecheck`: **PASS**
- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node`: **PASS** (`81/81 files`, `493/493 tests` in `2.64 s`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/digging/pass.browser.test.ts` (`apple · metal-3`): **PASS** (`1/1 file`, `4/4 tests` in `1.87 s`; `64-chunk warm CPU median 0.045 ms`, `max 0.070 ms`; `uploadSliceMs: 0` disables wall-clock deferral in unit/browser tests on slow CI)

## Apple Metal 3 Results (`node tools/bench/gpu-checks/m2-digging-mesh.ts --headless --no-shots --seconds=1.5`)

| Tier | Resolution | Chunks Drawn | Before (`origin/main@a0e9ac4`) | After (`antigravity/perf-736-digging-cull`) | Budget p95 | Errors |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `laptop` (`low`) | `1920x1080` | `61 / 64` | `0.665 / 0.694 ms` | **`0.668 / 0.694 ms`** | `0.80 ms` | `0` |
| `hero` (`high`) | `2560x1440` | `61 / 64` | `1.047 / 1.188 ms` | **`0.937 / 1.109 ms`** (`-10.5%` p50 / `-6.6%` p95) | `1.20 ms` | `0` |

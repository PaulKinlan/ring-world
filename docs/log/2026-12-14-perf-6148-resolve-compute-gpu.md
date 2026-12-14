# Session Log — 2026-12-14: Optimize `resolve-compute.wgsl` (`#6148`)

- **Issue:** `#6148` (`perf(render/resolve): optimize resolve-compute.wgsl #2 GPU pass (0.93 ms High / 0.73-1.38 ms Low)`)
- **Branch:** `antigravity/perf-6148-resolve-compute-gpu`
- **Owned scope:** `packages/render/src/resolve/**` + `docs/log/2026-12-14-perf-6148-resolve-compute-gpu.md`

## Baseline (`origin/main@d7e8adff8`, Apple Metal 3)

From `pnpm --filter @arcward/tool-bench bench -- great-noon-walk macbook-coastal-high macbook-coastal-low --headless --duration 4`:
- `macbook-coastal-high` (`1440x900@2x`, internal `2160x1350 -> 2429x1518`, out `2880x1800`):
  - `gpu.resolve`: p50 `0.93 ms` / p95 `1.18 ms` (#2 GPU pass)
  - `gpu.frame`: p50 `6.52 ms` / p95 `8.52 ms` (`gpu.* sum`: `8.47 / 10.91 ms`)
- `macbook-coastal-low` (`1440x900@2x`, internal `2880x1800 -> 1367x854`, out `2160x1350`):
  - `gpu.resolve`: p50 `0.73 ms` / p95 `1.38 ms` (#2 GPU pass)
  - `gpu.frame`: p50 `5.64 ms` / p95 `7.58 ms` (`gpu.* sum`: `5.87 / 9.63 ms`)
- `great-noon-walk` (`high`, `1280x720`):
  - `gpu.resolve`: p50 `0.29 ms` / p95 `0.51 ms`
  - `gpu.frame`: p50 `5.31 ms` / p95 `6.63 ms`

## In Progress

- Inspecting `packages/render/src/resolve/{resolve.wgsl,resolve-compute.wgsl,pass.ts}` for ALU/register/texture-tap and Metal 3 compute optimizations while preserving TAA anti-ghosting and visual parity.

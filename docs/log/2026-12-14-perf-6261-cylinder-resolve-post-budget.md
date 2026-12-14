# Session Log — 2026-12-14: Optimize `gpu.resolve` + `gpu.post` on closed O'Neill cylinders (`#6261`)

- **Issue:** `#6261` (`perf(render): resolve+post nearly doubles on closed cylinders vs open ring, missing 0.70/0.60 ms budget (#5945)`)
- **Branch:** `antigravity/perf-6261-cylinder-resolve-post-budget`
- **Owned scope:** `packages/render/src/resolve/**`, `packages/render/src/post/**`, and `docs/log/2026-12-14-perf-6261-cylinder-resolve-post-budget.md`

## Baseline (`origin/main@4e2498e65`, Apple Metal 3 from `#5945`)

From headless Apple Metal 3 unquantized timestamp telemetry (`resolveAndPost` budget: `0.70 ms` laptop / `0.60 ms` hero):
- **Laptop (`1920x1080` output, `1440x810` settled, `q=low`):**
  - `open-laptop`: `gpu.resolve = 0.490 ms`, `gpu.post = 0.226 ms` (combined `0.716 ms`, `gpu.tonemap = 0.176 ms`)
  - `banded-laptop-axis / farland / endcap / effects`: `gpu.resolve = 0.900–0.914 ms`, `gpu.post = 0.409–0.421 ms` (combined `1.316–1.330 ms`, `gpu.tonemap = 0.178–0.184 ms`)
  - `deep-laptop-axis / farland / endcap / effects`: `gpu.resolve = 0.880–0.909 ms`, `gpu.post = 0.414–0.431 ms` (combined `1.311–1.327 ms`, `gpu.tonemap = 0.178–0.181 ms`)
- **Hero (`2560x1440`, `q=high`):**
  - `open-hero`: `gpu.resolve = 0.639 ms`, `gpu.post = 0.228 ms` (combined `0.867 ms`, `gpu.tonemap = 0.310 ms`)
  - `banded-hero-*`: `gpu.resolve = 0.850–1.256 ms`, `gpu.post = 0.351–0.647 ms` (combined `1.201–1.903 ms`, `gpu.tonemap = 0.300–0.305 ms`)
  - `deep-hero-*`: `gpu.resolve = 0.836–1.240 ms`, `gpu.post = 0.284–0.644 ms` (combined `1.120–1.884 ms`, `gpu.tonemap = 0.300–0.306 ms`)

## Diagnosis in progress

- Inspecting `ResolvePass` (`resolve.wgsl`, `resolve-compute.wgsl`, `resolve-seed.wgsl`, `pass.ts`) and `PostPass` (`bloom.ts`, `bloom.wgsl`, `exposure.ts`, `exposure.wgsl`, `tonemap.ts`, `tonemap.wgsl`, `pass.ts`) for sky-vs-terrain divergence (`nearDepth > 0.0`, unwritten `motionTex` fallback to `reprojectFromMatrices`, hero 5-tap `sampleHistory` + `needSoft` rate), `csResolveSeed` register pressure / bandwidth, `exposure.wgsl` star-cone checks under artificial cylinder lighting, and `tonemap.wgsl` / `bloom.wgsl` throughput.

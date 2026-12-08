# Real-GPU check — `m2-digging-mesh` (2026-12-08)

Measured with `node tools/bench/gpu-checks/m2-digging-mesh.ts` in headless Chromium WebGPU on `64` resident carved chunks (`8 × 8` grid spanning `128 × 128 m`, craters + shafts exposing the foundation datum).

| Tier | Quality | Chunks | `gpu.digging` p50 (ms) | `gpu.digging` p95 (ms) | Budget p95 (ms) | `render.encode` p50 (ms) | Samples | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| laptop (1920x1080) | `low` | 64 | 0.713 | 1.534 | 0.80 | 0.068 | 30 | OVER |
| hero (2560x1440) | `high` | 64 | 1.070 | 1.340 | 1.20 | 0.064 | 30 | OVER |

Pool usage (64 chunks): vertex 692.6 KiB, index 777.0 KiB; remesh p50 0.130 ms (n=141).
WebGPU uncaptured errors: 0. Console errors: 0. Page errors: 0.

## Screenshots

- `01-crater-rim-foundation.png` — 2x2 stepped quarry crater spanning chunk seam down to dark smooth foundation
- `02-overhang-tunnel.png` — Looking inside arched horizontal overhang tunnel with triplanar walls and foundation floor
- `03-seam-grid-great-ring.png` — Great ring (9.6e11 m) across the s = 0 wrap seam with 1 m voxel / 16 m chunk-seam grid overlay
- `04-stress64-lod1.png` — 64 carved edited chunks at half-resolution far LOD (subsample = 2)

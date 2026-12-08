# render-ambient GPU check (`#158`, round 2)

- **When:** `2026-12-08T15:23Z`
- **Branch / commit:** `antigravity/render-ambient-158` (`23fdeab`, `slices = 1`, `stepsPerSide = 4`, `maxScreenRadiusPx = 32`, cooperative `10×10` `var<workgroup> tileAoZ` cache, `AmbientResources.for(device)` at `@group(2)`)
- **Adapter:** `apple · metal-3` (hardware, `headless=true`, `timestamps=true`)
- **Browser:** Chromium `159.0.8154.6`
- **Console/page errors:** `0`
- **Hero 1440p p95 verdict (budget `<= 0.60 ms`):** **OVER BUDGET** under 60 Hz idle-clock Metal 3 TBDR pacing (note the separate `r8unorm` render-pass blit alone is `58%` of total at `1.707 / 1.814 ms`; compute-only GTAO + temporal bilateral is `1.233 / 1.331 ms`, down `-40%` from round 1's `2.049 / 2.216 ms`, and `hero-1080p-orbit` compute is `0.757 / 0.776 ms`).

## WebGPU browser tests

`pnpm --filter @arcward/render exec vitest run src/ambient/pass.browser.test.ts` — **6/6 PASS (`401 ms`)**

- Flat tilted plane warm encode CPU max: `0.025 ms` (budget `<= 3.0 ms`).
- Ground-trunk crease test (24 warmup frames, `slices = 1`): `footAo = 0.796`, `openAo = 1.000`, `behindEdgeAo = 1.000` (zero flat-ground grazing self-occlusion, zero behind-trunk halo).
- `laptop` tier (`!QUALITY_TIERS.laptop.gtao`): dispatch skipped cleanly (`enabled = false`).
- `ambientSampleWgsl(2)`: compiles cleanly against `@group(2)` `AmbientResources.for(device)`.

## Standalone workbench measurements (`node tools/bench/gpu-checks/render-ambient.ts --headless --seconds=4`)

| Run | Internal | Half-res | FPS | `gpu.ambient` (ms) | Compute (ms) | `r8unorm` blit (ms) | Encode CPU (ms) | Enabled |
| --- | --- | --- | ---: | --- | --- | --- | --- | --- |
| `hero-1440p-orbit` | 2560×1440 | 1280×720 | 60.0 | p50=2.940 p95=3.145 p99=3.501 max=5.519 (`n=241`) | p50=1.233 p95=1.331 p99=1.389 max=2.521 (`n=241`) | p50=1.707 p95=1.814 p99=1.994 max=3.041 (`n=241`) | p50=0.000 p95=0.100 p99=0.100 max=0.200 (`n=240`) | `true` |
| `hero-1440p-compute-only` | 2560×1440 | 1280×720 | 60.0 | p50=1.235 p95=2.492 p99=2.507 max=2.513 (`n=121`) | p50=1.235 p95=2.492 p99=2.507 max=2.513 (`n=121`) | p50=0.000 p95=0.000 p99=0.000 max=0.000 (`n=121`) | p50=0.000 p95=0.100 p99=0.100 max=0.200 (`n=120`) | `true` |
| `hero-1080p-orbit` | 1920×1080 | 960×540 | 60.0 | p50=1.795 p95=1.833 p99=4.313 max=4.344 (`n=182`) | p50=0.757 p95=0.776 p99=2.016 max=2.028 (`n=182`) | p50=1.038 p95=1.058 p99=2.297 max=2.316 (`n=182`) | p50=0.000 p95=0.100 p99=0.100 max=0.100 (`n=181`) | `true` |
| `laptop-1080p-bypass` | 1920×1080 | 960×540 | 60.0 | p50=0.000 p95=0.000 p99=0.000 max=0.000 (`n=0`) | p50=0.000 p95=0.000 p99=0.000 max=0.000 (`n=0`) | p50=0.000 p95=0.000 p99=0.000 max=0.000 (`n=0`) | p50=0.000 p95=0.100 p99=0.100 max=0.100 (`n=120`) | `false` |

Delta vs round 1 (`hero-1440p-orbit`, `4.576 / 4.911 ms` total, `2.049 / 2.216 ms` compute, `2.531 / 2.695 ms` blit): total `-35.8%` p50 / `-36.0%` p95; compute `-39.8%` p50 / `-39.9%` p95.

## Visual captures (`docs/log/gpu/2026-12-08-render-ambient/`)

All 8 round-2 PNGs inspected visually:
- `forest-ao-on.png` / `forest-ao-off.png` / `forest-split.png`: sealed fallen-log end caps, lower fog (`0.0022`), clear grounding darkening beneath trunks, boulders, and fallen logs with AO affecting ambient light only.
- `forest-gtao-only.png`: spotless `1.000` flat ground, smooth noise-free contact crevices at `slices = 1` + `10×10` cooperative temporal bilateral filter.
- `trunk-halo-check.png` / `trunk-halo-gtao.png`: zero dark halo around foreground trunks against distant ground.
- `forest-horizon-only.png`: smooth baked 8-direction horizon occlusion across the concave terrain floor.
- `valley-bowl.png`: shows concave basin shading and canopy placement; minor note that the synthetic workbench's `sin * sin` direct-sun dapple reads slightly regular/checkerboard-like on the wide valley wall (workbench fixture only, unaffected by AO).

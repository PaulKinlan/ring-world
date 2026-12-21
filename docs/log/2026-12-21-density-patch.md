# Density patch comparison (#7378)

Fleet implementer. Compare the existing Surface Nets extractor against opaque oriented Gaussian footprints on the same edited rock. Workbench only; retain the production mesh. No physical adapter exposed here.

## Reproduce

Run `pnpm wb render`, then open `/wb/render/density-patch/index.html?flags=density-patch&tier=laptop` on the printed localhost origin. Use `tier=hero` for 2560 × 1440 instead of 1920 × 1080 per representation; omit tier for 800 × 450. These are backing sizes, not the CSS-scaled previews. This is a dev workbench, not a route in the shipped game (the Worker preview returned 404). No flag or explicit `no-density-patch` means mesh only. WebGPU allocation/validation failure during splat setup tears down the device and restarts mesh-only; missing WebGPU gets an unmeasured Canvas painter’s mesh preview without depth/shadow diagnostics.

Physical run: current desktop Chrome on AC, hardware acceleration on, no software switches. Verify `chrome://gpu` and the printed adapter, record card/driver/OS/browser and limits. In a fresh foreground tab for each tier, press Benchmark and save the JSON. The first draw is separate (cold field build, not page load); 20 warm-up and 300 measured pairs pan through near, grazing and far (2 m subsampling), alternating order by 20-frame block. Thirty synchronous rebuilds toggle the tunnel at ten-frame intervals, including the LOD switch. CPU submit includes upload and encoding; frame is CPU start to queue fence, not vsync. A double rAF after the fence and query readback bounds a paint opportunity, not actual scanout. GPU timestamps span shadow, prepass and equal-depth colour; null means unsupported. These serialized runs measure isolated latency, not pipelined throughput. Recheck motion, boundaries and depth against density on hardware before considering adoption.

Software reproduction: headless Chrome with `--enable-unsafe-webgpu --enable-unsafe-swiftshader --use-angle=swiftshader --enable-features=Vulkan --use-vulkan=swiftshader`, otherwise the same URLs. This is original code, not a mote port; neither paired atomics nor tier-1 texture formats are required.

## What is held constant

Local synthetic field v1, orbital preset at s=u=0, day fraction 0.34. Both paths sample the same metre-spaced 32³ positive-solid ridge, two-sample apron, rib at u=25, and radius 3.6 m through-cut along s. Mesh uses `meshDensityChunk` + packed indexed vertices. Splats independently average the same sign-crossing edge roots and use the negative trilinear gradient. Projecting a tangent square gives ray-plane depth directly; discard below the two-sigma Gaussian contour for all three passes. No alpha sort or hole repair. Both use `@arcward/light`, sky scatter, the same rock material, 512² projected shadow depth and reversed `depth32float`. The diagnostic views show remapped depth (pink misses) and binary receiver visibility. This isolates a patch, not production streaming, interactions with adjacent tiles or the full HDR frame.

## Paired captures

[Near tunnel](../../evidence/gh-7378/near-patch7378.webp) · [Grazing mouth](../../evidence/gh-7378/grazing-patch7378.webp) · [Far ridge](../../evidence/gh-7378/far-patch7378.webp)

Each sheet shows the intact ridge on the left and the cut on the right. Read down for colour, depth and shadow; within each pair Surface Nets is left, discs right. Captured at 800 × 450 per canvas. The operator authorized these three WebPs under `evidence/gh-7378/` for #7396 only after both upload routes failed (#7398). The full check including render Chromium passed on 7f8ff8988 in 871 s before adding the evidence; the final check is recorded on the PR.

## Results — reject adoption

Chrome 159.0.8154.58 / Linux, Google SwiftShader fallback. `timestamp-query`, `subgroups`, `float32-filterable` present, `atomic-vec2u-min-max` and `texture-formats-tier1` absent. Max buffer 1,073,741,824 B, texture 8192, 16 vertex attributes, stride 2048. Playwright, one browser, fresh document per tier. All times ms, nearest-rank p50/p95 except single first build. This is a CPU software adapter, not evidence of card performance.

| Tier / path | First build | Rebuild | CPU submit | Frame to fence | Edit to fence | Edit to paint opportunity |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Laptop mesh | 2.875 | 0.860/1.360 | 0.150/0.245 | 36.230/84.865 | 35.685/88.440 | 73.790/113.395 |
| Laptop discs | 3.600 | 0.980/4.025 | 0.140/0.220 | 316.400/404.340 | 316.460/435.310 | 339.380/473.140 |
| Hero mesh | 3.155 | 0.935/1.800 | 0.155/0.215 | 84.760/101.030 | 75.265/104.695 | 97.950/166.615 |
| Hero discs | 4.420 | 1.010/2.225 | 0.150/0.220 | 437.375/532.525 | 440.400/511.430 | 468.430/546.375 |

| Tier / path | GPU shadow | GPU prepass | GPU colour | GPU patch frame | GPU allocated B |
| --- | ---: | ---: | ---: | ---: | ---: |
| Laptop mesh | 1.184/2.063 | 3.458/45.617 | 22.981/70.076 | 29.310/77.764 | 17,817,776 |
| Laptop discs | 46.249/86.456 | 41.554/87.260 | 194.053/270.309 | 306.826/397.969 | 17,735,856 |
| Hero mesh | 1.162/2.215 | 5.272/46.364 | 42.365/82.400 | 75.672/91.555 | 30,720,176 |
| Hero discs | 41.021/82.833 | 68.053/91.765 | 300.126/382.404 | 421.274/509.500 | 30,638,256 |

Peak explicit GPU resources per path count one canvas image, depth, shadow, fixed geometry capacities, uniforms and timestamp buffers (both panes resident: 35,553,632 / 61,358,432 B). Peak rebuild typed-array backing stores, including density/material, mesh scratch and packed upload or splat capacity: 419,588 / 1,095,768 B mesh/discs. Separately, the mesh WASM layout in `digging/wasm/runtime.ts` requires 29 × 64 KiB pages (1,900,544 B) for this fine grid if active (256 B base + padded input + 33³ × 45 B including index capacity, rounded up). Not total process/VRAM peaks: driver staging, query internals, canvas buffering, JS heap, GC and compilation are unobserved. No claim of memory parity.

No 20% edit win. P95 frame time regressed. Even the patch alone exceeds the **combined** terrain 1.8/2.2 ms and whole GPU 8/12 ms limits here. Charge it alongside remaining terrain in a future hardware run, never as a separate allowance. Physical GPU gate open. Both paths open the tunnel, but disc edges scallop the mouth, shadows fragment, the grazing rim breaks up and the coarse view erases the one-cell rib (even mesh skips u=25). Do not infer half-cell depth agreement, seamless neighbour joins or motion stability. Keep mesh.

Four Node tests cover opt-in, topology fixture, crossing parity at both LODs and quantiles. Chromium readback test passes without optional features: the centre depth recedes after cutting and returns after undo. First shader run found a reserved WGSL name; renamed and reran. The initial full check caught a collision with the fixed 42-page gallery and production flag inventory. Moved the standalone harness and local option parsing together under `workbench/density-patch/` rather than adding a game flag or changing shared registries. See PR #7396 for the exact-head `pnpm check` receipt.

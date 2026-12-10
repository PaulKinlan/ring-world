# Session Log — Software WebGPU Adapter Guards for `frame/{worker,hifi}.browser.test.ts` (`#2047`)

- **Tool / Model:** Antigravity (`worldgen-terrain`)
- **Date:** 2026-12-10
- **Task:** `Closes #2047`
- **Branch:** `antigravity/perf-2047-frame-browser-test-software-guards`

## What Was Done

Wired `#1496` `isSoftwareWebGpuAdapter` and `tierForAdapter` (`packages/render/src/testing/software-adapter.ts`) into the final two unguarded files from `#2047`:

1. **`packages/render/src/frame/worker.browser.test.ts`:**
   - Queries `navigator.gpu?.requestAdapter()` and resolves `tierForAdapter(adapter, { software: { width: 96, height: 54 }, hardware: { laptop: { width: 160, height: 90 } } })`.
   - Keeps hardware Silicon (`Apple Metal 3`) at full `160x90`, while shrinking software rasterizer (`SwiftShader`/`llvmpipe`/`WARP`) resize dimensions to `96x54` (`2.8x` fewer rasterized pixels) with 100% of worker lifecycle, WebGPU capability, frame, and histogram assertions preserved.
2. **`packages/render/src/frame/hifi.browser.test.ts`:**
   - Replaced per-test `hasWebGpu()` probes with cached `getWebGpuAdapter()` plus `isSoftwareWebGpuAdapter` / `tierForAdapter`:
     - Prepass + `waterSurface` + resolve hand-over test: `100x80` on hardware (`resolve:70x56` -> `60x48`), `50x40` on software (`resolve:35x28` -> `30x24`, `4x` fewer rasterized pixels), keeping green-output and `motion` `(2, 2)` readback assertions unchanged.
     - M1 vs HiFi pixel-identical terrain capture test: `128x72` on hardware (`minNonBlack = 1000`), `96x54` on software (`minNonBlack` area-scaled via `(1000 * width * height) / (128 * 72) = 563`), passing `{ width, height }` into `preloadVisibleTiles`, `Renderer`, and diff diagnostics while keeping `dropouts === 0`, `differOver2 === 0`, and `differ <= 4` identical.
     - `artDials` forwarding test: `64x36` on hardware, `32x18` on software, preserving all four frame-by-frame reference and uniform assertions.

## Off-GPU Verification

- `pnpm exec biome check --write packages/render/src/frame/{worker,hifi}.browser.test.ts`: **PASS (`2` files, `0` fixes applied)**
- `pnpm --filter @arcward/render typecheck` (`tsc --noEmit -p tsconfig.json`): **PASS**
- `node --experimental-strip-types tools/check/src/cli.ts`: **17/17 repo checks PASS**
- Queued in `[gpu-lock QUEUE]` to merge latest `origin/main` and run `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (including `@arcward/render:test:browser` on both edited suites).

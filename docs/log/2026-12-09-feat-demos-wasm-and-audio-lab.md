# Log: Zero-Import WAT/WASM & Procedural Audio Lab (`demos/wasm-and-audio-lab`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, worker `render-taa`)
- **Date:** 2026-12-09
- **Refs:** `#736, #1844`
- **Branch:** `antigravity/feat-demos-wasm-and-audio-lab`

## What Was Built

Created standalone interactive demo under `demos/wasm-and-audio-lab/` (`README.md`, `index.html`, `main.ts`, `lab.test.ts`) with zero edits to workspace runtime code, `package.json`, lockfiles, or workflows:

1. **Zero-Import WAT/WASM Byte-Budget Chart (`WASM_KERNEL_INVENTORY`, `renderBudgetChartSvg`)**
   - Catalogues all `70` committed `.wasm` microkernels on `origin/main` (`196,438 B` total across `audio` [12], `detmath` [4], `light` [1], `noise` [2], `render` [14], `sim` [9], `worldgen` [28]) and plots filterable SVG bars against the `4,096 B` synchronous WebAssembly compilation ceiling.
2. **Live WASM vs TS Benchmark Runner (`runWasmBenchmarks`)**
   - Executes real workspace kernels `@arcward/detmath` (`dsinBatch(4096)` vs scalar `dsin`), `@arcward/noise` (`fbm2Tile(65×65, 8 oct)` vs scalar `fbm2`), and `@arcward/sim` (`batchOffsetsAndChordsWasm(1024)` vs TS reference) and reports parity error and speedup ratios.
3. **Opt-In Procedural WebAudio Preview Deck (`createAudioPreviewController`)**
   - 6 click-to-play WebAudio presets (*Rim Wind*, *Arch Chimes*, *Echo-Stones*, *Terminator Rain*, *Chord Drive*, *Soaring Gliders*) with Mute/Stop controls, discrete `role="status"` `aria-live="polite"` captions, `#5106` `:focus-visible` / `prefers-reduced-motion` / `forced-colors` (`0` `innerHTML`, `0` `!important`), and `pagehide` / `pageshow` bfcache voice & listener cleanup.

## Verification

- `node --test demos/wasm-and-audio-lab/lab.test.ts`: PASS (`4/4` tests, `142.0ms`, `0` raw `performance.now()`).
- `pnpm exec tsc --noEmit --target es2022 --module nodenext --moduleResolution nodenext --allowImportingTsExtensions --strict --skipLibCheck --types node demos/wasm-and-audio-lab/main.ts demos/wasm-and-audio-lab/lab.test.ts`: PASS (`0` errors).
- `pnpm exec biome check .`: PASS (`2,450` files, `0` warnings/errors).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- `pnpm --filter @arcward/web build`: PASS (`767ms`).

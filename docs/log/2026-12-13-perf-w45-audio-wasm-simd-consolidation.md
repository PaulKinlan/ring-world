# Log: Wave 45-B `@arcward/audio` WASM Fixed-Width `v128` SIMD Consolidation (#5877)

- **Owner:** `[antigravity gemini-4-hydrogen]`
- **Branch:** `antigravity/perf-5877-audio-wasm-simd-consolidation`
- **Issue:** `#5877`

## What changed

1. **Consolidated 25 duplicated per-voice scalar WAT/WASM kernels onto 3 shared bounded Fixed-Width `v128` SIMD (`f32x4`) runtimes in `packages/audio/src/dsp-wasm/`:**
   - `dsp-wasm/modal-simd` (`modal-simd-kernel.wasm`, `2,648 B`, `1/1` page): `stings`, `beacon-chimes`, `aurora-choir`, `builders-gate`, `music`, `chimes`.
   - `dsp-wasm/noise-svf-simd` (`noise-svf-simd-kernel.wasm`, `2,769 B`, `1/1` page): `ambience`, `soaring-wind`, `hydro-skimmer`, `water-acoustics`, `cylinder-resonance`, `habitat-acoustics`, `coral-lagoon`, `desert-canyon`, `alpine-glacier`, `biome-ambience`, `obsidian-steppe`, `redwood-canopy`, `salar-saltflats`, `cave-drip`, `tidal-estuary`, `maglev-transit`, `shelter-hearth`, `volcanic-geothermal`.
   - `dsp-wasm/fdn-simd` (`fdn-simd-kernel.wasm`, `1,688 B`, `1/1` page): `soundscape` (4-ch Hadamard FDN mode 0) and `habitat-acoustics` (mode 1 tail).
   - Deleted the superseded legacy `.wat`, `.wasm`, `bytes.ts`, and `build.ts` files for those consolidated voices.

2. **Upgraded all 13 remaining standalone audio WAT/WASM kernels to Fixed-Width `v128` SIMD (`--disable-relaxed-simd`):**
   - `building` (`2,002 B`), `survival` (`2,552 B`), `footsteps` (`2,035 B`), `traversal-audio` (`2,339 B`), `craft` (`3,394 B`), `transit` (`3,702 B`), `storm-audio` (`3,079 B`), `weather` (`3,305 B`), `echo-stones` (`3,120 B`), `excavation-bed` (`3,709 B`), `fauna` (`3,290 B`), `system-space` (`3,266 B`), and `unified-worklet` (`4,094 B`).
   - All `13` standalone `build.ts` scripts now delegate to `dsp-wasm/wat-build.ts` (`runWatBuild` + `wat2wasm` absent-safe `--check`).

3. **Shared runtime/worklet boilerplate deduplication & dead-code cleanup:**
   - Removed duplicate `B64_LUT` decoders in `building/wasm/index.ts`, `survival/wasm/index.ts`, `fauna/wasm/index.ts`, `excavation-bed/wasm/index.ts`, `weather/wasm/runtime.ts`, `system-space/wasm/index.ts`, and `biome-voices.bench.ts` by delegating to `decodeWasmBase64` (`dsp-wasm/runtime.ts`).
   - Refactored 19 AudioWorklet entrypoints (`*/worklet.ts`) onto shared `registerStereoEngineWorklet` (`dsp-wasm/worklet-host.ts`) while keeping self-contained `worklet.ts` entrypoints (`worklets=34` in `apps/web` dist).
   - Un-exported internal-only constants in `dsp-wasm/` so `repo checks` (`dead-code`) reports `0` errors.
   - Updated `packages/audio/src/wasm-artifacts.test.ts` (asserting `100%` Fixed-Width `v128` SIMD `0xfd`, `0` imports, `<= 4,096 B`, bounded memories across `>= 16` kernels) and `packages/audio/src/biome-voices.bench.ts` (`38` voices -> `16` unique checked-in `.wasm` files).

## Measurements

- **Checked-in `.wasm` footprint (`packages/audio/src/**/*.wasm`):**
  - Count: **`38 -> 16` files** (`-57.9%`)
  - Size: **`46,992 B` raw, `25,222 B` gzip-9** (down from `56,020 B` gzip-9, **`-54.98%`**; target `>= 40%`)
  - Linear memory pages: **`39 -> 17` initial pages (`1.06 MiB`)** (`-56.4%`; target `<= 20`, stretch `<= 17`), `0` unbounded memories
  - SIMD coverage: **`16 / 16` (`100%`)** Fixed-Width `v128` SIMD, `0` Relaxed SIMD opcodes
- **`apps/web` AudioWorklet dist (`apps/web/dev/worklet-dist.test.ts`):**
  - `34` self-contained `.js` worklet assets: `710,475 B` raw, **`296,143 B` (`289.2 KiB`) gzip-9** (`<= 385 kB`), `build=3037ms`
- **Audio DSP benchmark sweep (`vitest bench --run --project "node (bench)" src/biome-voices.bench.ts src/dsp-core.bench.ts`, `57/57` passed in `12.59 s`):**
  - 38-voice 128-frame @ 48 kHz sum: Pure TS **`2,357.4 us`** (`88.4%` of `2,666.67 us` quantum) vs WASM SIMD **`267.2 us`** (`10.0%` of quantum, **`8.82x` aggregate speedup**), `0.80 ms` total cold decode+compile+instantiate, `WAT_KEEP=37, JS_WINS_REVERT=1` (`soundscape/reverb` pure TS `4.04 us < 20 us` vs WASM `2.49 us`), `unbounded=0`, `eagerDecode=0`.

## Checks

- `pnpm --filter @arcward/audio exec vitest run --project node src/wasm-artifacts.test.ts`: `19/19` passed.
- `pnpm --filter @arcward/audio exec vitest bench --run --project "node (bench)" src/biome-voices.bench.ts src/dsp-core.bench.ts`: `57/57` passed (`12.59 s`).
- `pnpm --filter @arcward/web exec vitest run --project node dev/worklet-dist.test.ts`: `1/1` passed (`worklets=34`).
- `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`: recorded on PR comment for current commit.

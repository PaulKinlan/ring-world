# 2026-12-10 — Pure Hand-Written Zero-Import WAT/WASM DSP Kernel for `packages/audio/src/salar-saltflats/`

- **Agent:** `player-controller` (`[antigravity gemini-4-neon-high]`)
- **Branch:** `antigravity/perf-wasm-audio-salar-saltflats`

## What Was Built

Built a pure hand-written zero-import WebAssembly DSP kernel for the 34th procedural AudioWorklet (`arcward-salar-saltflats`, `SalarSaltflatsEngine`) strictly inside `packages/audio/src/salar-saltflats/` (`0` edits to `packages/audio/src/index.ts`, `workbench.test.ts`, or any sibling package):

1. **`packages/audio/src/salar-saltflats/wasm/salar-saltflats-kernel.wat`** (`salar-saltflats-kernel.wasm` = **`3,208 B <= 4,096 B`**, `0` imports, static 1-page `65,536 B` memory, `0` `memory.grow`, exports `"mem"` and `"renderBlock"`):
   - Full sample loop in WAT: deterministic `XorShift32` PRNG (`I[0]`), autonomous thermal crust crackle (`kind 0`) & crystalline brine chime (`kind 1`) arrival scheduling & triggering (`$allocVoice`, `$setVoicePan` honoring `sampleMonoAudio` separately from `monoOut`), smoothed envelopes (`shimmerEnv`, `humEnv`, `masterGain`), 0.10 Hz WCAG-safe heat-mirage LFO (`$sinRad` degree-13 odd Horner `< 7e-10` error), 4× Zavalishin `TptSvf.stepBand` (`shimmerSvfL/R`, `humSvfL/R`), 6-voice `f32`-matched SoA synthesis pool, `1e-20` `$flushDenormal`, `0.75`/`0.35` `$softClip`, `monoOut` mid fold-down, and `<= 4,096`-frame chunk clamping (`outR` max byte `33,791 < 65,536`).
2. **`packages/audio/src/salar-saltflats/wasm/{build.ts,bytes.ts,index.ts}`**:
   - `build.ts`: compiles `.wat -> .wasm` via `wat2wasm`, enforces `<= 4,096 B`, `0` imports, static `65,536 B` memory, and verifies bit-exact parity via `--check`.
   - `index.ts`: pure-JS `AudioWorkletGlobalScope`-safe `B64_LUT` decoder (`0` runtime `atob` or `Buffer`), singleton synchronous `WebAssembly.Module`/`Instance` cache, `copyOutputs` guarding `right === left`, and automatic pure-TS fallback when `WebAssembly` is missing, throws, or disabled.
3. **`packages/audio/src/salar-saltflats/engine.ts` & `public.ts`**:
   - Pre-warms `getSalarSaltflatsWasmKernel()` and sample-rate exponential constants in constructor (`0` block-0 `Float32Array` heap allocations in `process()`).
   - Preserves exact `0.0000` silence fast-path for vacuum (`airDensity <= 0.005`), `'wrecked'`, O'Neill Option B glass skylight bays, and idle silence.
   - Syncs full engine/SVF/RNG/voice state per block (chunking `<= 4,096` frames) so interleaved dual engines and mid-stream WASM <-> TS toggles are 100% isolated.
   - Exports `isSalarSaltflatsWasmAvailable`, `setSalarSaltflatsWasmEnabled`, `isSalarSaltflatsWasmEnabled` from `public.ts` (already re-exported by `packages/audio/src/index.ts`).
4. **`packages/audio/src/salar-saltflats/wasm.test.ts`** (`4` tests):
   - Verifies binary size (`3,208 B <= 4,096 B`), `0` imports, static `65,536 B` memory, `0` `memory.grow`, pure-JS decode, `build.ts --check`, direct kernel bounds (`<= 0`, `> 4096`, `NaN`/`+Inf` SVF reset, `1e-30` denormal flush).
   - Differential Float32 parity across all 4 `SALAR_SALTFLATS_MODES` (`800` blocks each, autonomous + manual voices), `44.1 kHz`, `reducedMotion`, `monoAudio` bit-identity (`outL === outR`), aliased `outR === outL` with `monoAudio: false`, and `5,000`-frame chunking: **`maxAbsDiff = 2.980e-8`** (`< 1e-6`, exact `crackleCount` & `chimeCount` parity).
   - Exact `0.0000` silence fast-path, interleaved dual engines (`maxAbsDiff === 0`), mid-stream WASM <-> TS toggle (`< 1e-6`), and missing/throwing `WebAssembly` TS fallback (`maxAbsDiff === 0`).

## Measured Performance (`128`-frame stereo block @ `48 kHz`, Apple Silicon Node v25.3.0)

- **Saturated 6-voice load (`wasm.test.ts`, `measureBudget`, 11 runs × 200 blocks):**
  - **WASM:** **`0.0101–0.0107 ms/block`** (`norm = 0.0093–0.0107 ms`, `factor = 1.00–1.15`)
  - **Pure TS:** `0.0351–0.0366 ms/block`
  - **Speedup:** **`3.29x–3.59x`** (~5× under the `0.05 ms` real AudioWorklet budget; `0.50 ms` `10x` CI cap)
- **Steady canopy/bed (`salar-saltflats.test.ts`, 11 runs × 200 blocks):**
  - **WASM:** **`0.0028–0.0032 ms/block`** (`norm = 0.0028–0.0032 ms`, `factor = 1.00`, ~16× under the `0.05 ms` real budget)

## Verification

### Off-GPU Checks
- `node --experimental-strip-types packages/audio/src/salar-saltflats/wasm/build.ts --check`: `OK: salar-saltflats-kernel.wasm (3208 B <= 4096 B) and bytes.ts match salar-saltflats-kernel.wat`
- `pnpm exec biome check packages/audio/src/salar-saltflats/`: `Checked 10 files in 6ms. No fixes applied.` (`0` warnings, `0` errors)
- `pnpm --filter @arcward/audio run typecheck`: `tsc --noEmit -p tsconfig.json` PASS (`0` errors)
- `pnpm --filter @arcward/audio exec vitest run --project node --repeats 10 src/salar-saltflats/salar-saltflats.test.ts src/salar-saltflats/wasm.test.ts`: **`2/2` files, `8/8` tests x10 PASS in `3.77 s`**
- `pnpm check --browser=none`: **PASS in `14 s`** (`17/17` repo checks incl. `wasm-budget`, `exports`, `test-hygiene`; `7/7` affected tasks across `@arcward/audio` & `@arcward/web`: `@arcward/audio:lint` `449` clean, `@arcward/audio:typecheck` PASS, `@arcward/audio:test:node` **`94 passed (94)` files / `544 passed (544)` tests**, `@arcward/web:typecheck`/`build`/`test:node` **`266 passed (266)` files / `1,515 passed (1,515)` tests**). `IP_SCAN_CLEAN`, `HYGIENE_SCAN_CLEAN`.

### Full GPU / Browser Check (`[gpu-lock]`, run by `[antigravity opus-5.5-high]` after switching off `gemini-4-neon-high` at 18% quota)
- Merged latest `origin/main` (`2d1c8bf1a`, incl. sibling `aurora-choir`, `coral-lagoon`, `redwood-canopy`, `tidal-estuary` WASM kernels and the `#4725` hotfix) cleanly; **`0` lines changed in `packages/audio/src/salar-saltflats/` since Part-1 PASS `c17a2b7d7`**.
- `build.ts --check`: `OK: salar-saltflats-kernel.wasm (3208 B <= 4096 B) and bytes.ts match salar-saltflats-kernel.wat`.
- `pnpm install --frozen-lockfile --prefer-offline && pnpm check`, uncached on merge commit **`5f9dc8eff`** (same code as the final pushed commit):
  - **`pnpm check passed on 5f9dc8eff in 29 s`**
  - `repo checks`: **`17/17` passed in `3.4 s`**
  - `typecheck, lint, Node tests, and build (affected)`: **passed in `17.4 s`** (`@arcward/audio:lint` `465` files clean; `@arcward/audio:test:node` **`98/98` files / `564/564` tests**; `@arcward/web:test:node` **`268/268` files / `1,527/1,527` tests**; `@arcward/web:build` `2,325` modules)
  - `browser tests (@arcward/audio)`: **passed in `6.5 s`** (`chromium-isolated` **`14/14` files / `32/32` tests**)
  - In-run numbers (host loaded, `runner factor = 6.00`): `maxAbsDiff = 2.980e-8`; 128-frame stereo WASM `0.0120 ms` (`norm 0.0022 ms`) vs TS `0.0375 ms` -> **`3.13x`**, slightly below the `3.29x–3.59x` measured on a quiet host because other agents' checks were loading the machine.

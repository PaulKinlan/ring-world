# Zero-Import WAT/WASM & Procedural Audio Lab

**The question:** Do all 70 Arcward WAT/WASM kernels strictly fit within the synchronous `<= 4,096 B` zero-import module budget, preserve bit/float parity against TypeScript fallbacks, and sustain real-world speedups alongside zero-asset WebAudio synthesis?

## How to run it

- **Interactive browser lab (via Vite from repo root):**
  ```sh
  pnpm exec vite demos/wasm-and-audio-lab
  ```
- **Automated unit & parity suite (`node --test`):**
  ```sh
  node --test demos/wasm-and-audio-lab/lab.test.ts
  ```

## What we measured & learned

- **Complete `<= 4,096 B` kernel coverage (`70 / 70` modules):**
  - `audio`: 12 kernels (`1,277 B .. 3,469 B`)
  - `detmath`: 4 kernels (`1,564 B .. 3,300 B`)
  - `light`: 1 kernel (`4,052 B`)
  - `noise`: 2 kernels (`1,986 B .. 3,451 B`)
  - `render`: 14 kernels (`979 B .. 4,087 B`)
  - `sim`: 9 kernels (`1,186 B .. 4,068 B`)
  - `worldgen`: 28 kernels (`685 B .. 4,091 B`)
  - Total committed WASM footprint: `196,438 B` (`100%` within the synchronous `4,096 B` cap).
- **Live Node `v25.3.0` WASM vs TS benchmark baselines (re-run live in the browser UI):**
  - `@arcward/detmath` `dsinBatch(4096)` vs scalar `dsin`: `0.0280 ms` vs `0.0398 ms` (`1.42x`, max diff `0.0e+0`)
  - `@arcward/noise` `fbm2Tile(65×65, 8 oct)` vs scalar `fbm2`: `0.1538 ms` vs `0.2878 ms` (`1.87x`, max diff `0.0e+0`)
  - `@arcward/sim` `presence batchOffsetsAndChordsWasm(1024)` vs TS: `0.0070 ms` vs `0.0212 ms` (`3.03x`, max diff `5.6e-9 m` at `2R = 10,000 km`, `< 1 ULP` relative)
- **Procedural Audio Preview Deck:** 6 opt-in WebAudio presets (*Rim Wind*, *Arch Chimes*, *Echo-Stones*, *Terminator Rain*, *Chord Drive*, *Soaring Gliders*) synthesize live harmonic beds only after explicit user interaction, expose Mute/Stop + `aria-live="polite"` captions, and tear down cleanly on `pagehide` / `pageshow` bfcache transitions.

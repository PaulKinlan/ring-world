# 2026-12-15 — Soften sharp ridge cusps and summit fine-octave spikes on `terrainVersion=2` (`#6382`)

- **Tool:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/feat-6382-terrain-v2-ridge-smooth`
- **Issue:** `Closes #6382`

## Progress

- Claimed `#6382`, opened draft PR, updating `v2.ts`, `tile-base-v2-ts.ts`, `wasm/terrain-v2-kernel.wat` (`<= 4,096 B`), and `v2.test.ts` with `0-ULP` TS/WASM parity.

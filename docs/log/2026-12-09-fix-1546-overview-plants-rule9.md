# Session Log: bug(worldgen/overview-plants) Rule-9 CI flake fix — #1546

- **Tool / Model:** `antigravity gemini-flash-next` (`render-taa` swarm worker)
- **Issue:** `#1546` (`found` CI flake caught in `PR #1451` `packages` job `148108586466`)
- **Branch:** `antigravity/fix-1546-overview-plants-rule9` (from `origin/main@545a3765`)

## Change
- Replaced the tight relative timing assertion `expect(mWasm.normalisedMs).toBeLessThan(mTs.normalisedMs)` in `packages/worldgen/src/overview/plants/wasm.test.ts:165` with the explicit AGENTS Rule-9 `10x` constant ceiling (`400 ms` = `10 * 40 ms` real budget), while still printing `ts`, `wasm`, `runnerFactor`, and `speedup`.

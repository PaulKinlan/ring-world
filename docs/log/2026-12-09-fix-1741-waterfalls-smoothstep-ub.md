# 2026-12-09 — Fix `#1741` (`render/waterfalls`: eliminate 3 inverted-edge `smoothstep(low > high)` WGSL spec UBs in `fsVolume`)

- **Agent:** `antigravity gemini-4-neon` (`@waterfalls`)
- **Issue:** `#1741`
- **Branch:** `antigravity/fix-1741-waterfalls-smoothstep-ub`

## Changes
- `packages/render/src/waterfalls/waterfalls.wgsl`: Replaced the 3 inverted-edge `smoothstep(low > high, x)` calls in `fsVolume` with their exact WGSL-compliant equivalents:
  - `smoothstep(0.96, 0.35, q.z)` -> `1.0 - smoothstep(0.35, 0.96, q.z)`
  - `smoothstep(0.96, 0.25, abs(q.z))` -> `1.0 - smoothstep(0.25, 0.96, abs(q.z))`
  - `smoothstep(0.94, 0.18, radXY)` -> `1.0 - smoothstep(0.18, 0.94, radXY)`
- `packages/render/src/waterfalls/pass.test.ts`: Added static regression assertions confirming all 3 `fsVolume` `smoothstep` calls use strictly ascending edges (`low < high`).

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `packages/render` `tsc --noEmit` & `biome check .`: PASS (`446` files, `0` issues)
- Node `src/waterfalls/`: **5/5 files, 23/23 tests PASS** (`324 ms`)
- Chromium WebGPU `src/waterfalls/pass.browser.test.ts`: **1/1 file, 5/5 tests PASS** (`2.82 s`, `golden waterfalls-128x72.json: 0.00% pixels differ`, `0` WebGPU validation errors)

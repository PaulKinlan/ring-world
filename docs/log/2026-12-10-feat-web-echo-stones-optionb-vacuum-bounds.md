# 2026-12-10 — Web Echo-Stones Option B, Vacuum Silence & Boundary Hardening (`apps/web/src/echo-stones/**`)

- **Author:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Branch:** `antigravity/feat-web-echo-stones-optionb-vacuum-bounds`
- **Scope (`7` files):** `apps/web/src/echo-stones/{boot.ts,store.ts,render-bridge.ts,boot.test.ts,store.test.ts,render-bridge.test.ts}` + this session log. Zero edits to `packages/core`, `packages/sim/`, `packages/ui/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## What Changed

1. **O'Neill Option B `3L+3W` Glass-Bay Exclusion & Overflow-Safe Wrap (`apps/web/src/echo-stones/boot.ts`):**
   - Exported `WEB_ECHO_STONE_OPTION_B_SEAM_MARGIN = 0.04`, `resolveWebEchoStoneOptionBPairs(spec)` (resolving even `bands: 6`, odd `bands: 3`, and omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `'oneill-banded-v1'` to `3` pairs, while returning `0` on explicit Option A `bands < 2` and non-capped `'rim'` rings), overflow-safe `wrapWebEchoStoneAbsS(pos, circumferenceM)` for extreme `ts0`, and `isWebEchoStonePosOnOptionBWindow(spec, pos, margin)`.
   - Rejected `'place'` actions when standing on an Option B glass window strip with a clear error status (`"Cannot place an Echo-Stone on an O'Neill glass window strip."`), filtered any legacy glass-bay stones out of published nearby markers/spatial hum, and blocked manual `playStone()` and `maybeAutoPlayNearby()` on glass-bay stones.
2. **Airless Vacuum & Wrecked Hulk Acoustic Silence (`apps/web/src/echo-stones/boot.ts`):**
   - Exported `WEB_ECHO_STONE_VACUUM_DENSITY_THRESHOLD = 0.005` and `isEchoStoneRingSilent(spec)` (true when `condition === 'wrecked'` or finite `atmosphere.density <= 0.005`).
   - Suppressed `playStone()`, `maybeAutoPlayNearby()`, caption cues, and spatial proximity hum (`active: false, airDensity: 0`) on airless vacuum and wrecked rings, stopping any stale playback cleanly.
3. **Clean View Hotkey Parity & Action / Storage / MessagePort Boundary Hardening (`boot.ts`, `store.ts`, `render-bridge.ts`):**
   - Added `doc?.body?.classList?.contains('aw-clean')` to `shouldIgnoreEchoStoneHotkey`.
   - Hardened `onAction` (`ECHO_STONES_ACTION_EVENT`) with `!Array.isArray(detail)` and `Object.hasOwn` guards across `type`/`id`/`timbre`/`cadence`/`policy`, plus `Number.isFinite(tick)` protection around `lastPlaceTick`.
   - Exported `MAX_ECHO_STONE_SNAPSHOT_BYTES = 65_536` in `store.ts` with pre-`JSON.parse` UTF-8 byte-length enforcement (reporting `{ reason: 'invalid-snapshot' }`) and `!Array.isArray(raw) && Object.hasOwn(raw, 'snapshot')` own-property IDB wrapper unwrapping.
   - Hardened `sanitizeRingPos` and `isEchoStonesPortMessage` in `render-bridge.ts` against array and prototype-inherited payloads using `Object.hasOwn`.

## Verification

- `./node_modules/.bin/biome check apps/web/src/echo-stones`: `7 files, 0 issues`
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0 errors`
- `node tools/check/src/cli.ts`: `17/17 PASS`
- `./node_modules/.bin/vitest run --root apps/web --project node src/echo-stones/boot.test.ts src/echo-stones/store.test.ts src/echo-stones/render-bridge.test.ts src/skeleton/bundle-diet.test.ts`: `4/4 files, 22/22 PASS` (`viewTick` Rule-9 budget: `0.0273 ms` norm vs `< 0.25 ms` budget)
- `./node_modules/.bin/vite build apps/web`: `PASS` (`2,167` modules)

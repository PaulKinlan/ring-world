# 2026-12-10 — Core `@arcward/web` Live-Presence, Sky-Arch Presence & Explorer Avatars Hardening

- **Tool / model:** `[antigravity gemini-4-neon]` (`contracts` worker)
- **Branch:** `antigravity/feat-web-presence-avatars-hardening`
- **Scope (`100%` disjoint):** `apps/web/src/avatars/**`, `apps/web/src/presence/**`, `apps/web/src/live-presence/**`

## What changed

1. **`apps/web/src/avatars/{interpolator,render-bridge,boot}.ts`:**
   - Fixed real `maxTracks: NaN` unbounded map bug in `WebAvatarInterpolator` constructor (`Math.floor(NaN)` -> `NaN`, bypassing `this.#tracks.size >= this.#maxTracks`) and added `safeOpts`/`ring`/`item`/`pos` non-array + `Object.hasOwn` guards.
   - Exported overflow-safe `safeDeltaAvatarS(from, to, circumferenceM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`) and normalized `-0 -> 0` across interpolated poses & bridge sanitization.
   - Fixed real `tickMs: NaN` busy-loop & 32-bit `setInterval` cap in `attachExplorerAvatars` (clamped finite `[30, 3_600_000]`), added `visibilitychange` hidden-tab timer skip, upgraded `shouldIgnoreExplorerAvatarsKeyEvent` to walk full `composedPath()` + check IME `keyCode === 229`, Clean View (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, `.aw-clean`), and `[aria-modal="true"]:not([hidden])`, and isolated hooks/teardown.
   - Added `Object.hasOwn` + `!Array.isArray` checks on plain `onPortMessage` & `scope` payload objects (zero `Object.hasOwn` on `MessageEvent` WebIDL wrappers) and isolated `baseHooks`/`obs.error`/`createExplorerAvatarsSender`.

2. **`apps/web/src/presence/{store,boot}.ts`:**
   - Added `!Array.isArray(opts)` + `Object.hasOwn` option parsing and non-string `storage.getItem` guard in `createPresencePrefStore`.
   - Guarded `safeOpts` (zero raw `opts.` leaks), array/nullish `spec`/`pos` in `resolvePresenceOptionBBandPairs` and `snapPresenceJumpToLandStrip`, upgraded `shouldIgnorePresenceHotkey` to walk the full `composedPath()` and check `.aw-clean`, and isolated `prefStore.{load,save}`, `formatAddress`, `e.preventDefault?.()`, and listener registration.

3. **`apps/web/src/live-presence/{health,activity,coexplore,wire,client,boot}.ts`:**
   - **`health.ts`:** Guarded `!Array.isArray` + `Object.hasOwn` on `input` & `linkQuality` and validated `q.state` to known `LinkHealthState` literals.
   - **`activity.ts`:** Switched all 7 passive activity parsers to `Object.hasOwn` (`own()`), expanded `cleanLabelText` control stripping to C0/DEL/C1 (`\u0000-\u001f\u007f-\u009f`) with surrogate-pair-safe truncation, and clamped negative dig salvage yields to `>= 0`.
   - **`coexplore.ts`:** Fixed real `pos.ts0: NaN` -> `"Land Strip NaN/3"` bug in `classifyPresenceOneillStrip`, tightened `sanitizeOrigin` via `new URL(...)`, expanded `isSafeRelativeWorldUrl` & `hash` control rejection to C0/DEL/C1, added overflow-safe `safeCoExplorerDeltaS` and `!Array.isArray` guards across URL builders & `formatCoExplorerRoster`.
   - **`wire.ts`:** Added overflow-safe modular wrapping in `ringPosToRegionLocal` (finite at `ts0 = 1e305`, `s = 1e308`), restricted `normalizeWsOrigin` to `http:`/`https:`/`ws:`/`wss:` (blocking `javascript:`/`data:` injection), and guarded `encodePosePacket`, `posePacketToRingPos`, and `openManagedSocket`.
   - **`client.ts`:** Added `safeOpts` guard (zero raw `opts.` leaks), clamped reconnect backoff `setTimeout` delays to `[0, 3_600_000]`, guarded array `pos`/`sample`, and handled non-finite `deltaPosS` overflow in `detectMovement`.
   - **`boot.ts`:** Added progressive `100dvw`/`100dvh` clamps in `LIVE_PRESENCE_CSS`, upgraded `shouldToggleLivePresencePill` to walk full `composedPath()` + check `.aw-clean` & `[aria-modal="true"]:not([hidden])`, isolated `readAppSample` (`readLiveView` fallback to `readCurrentView`), fixed unhandled promise rejections in `onCopyInviteClick`/`onCopyCliJoinClick`, paused background `setInterval` ticks when `doc.visibilityState === 'hidden'`, and isolated all hooks & `stop()` teardown.

## Verification

- `./node_modules/.bin/biome check apps/web/src/avatars/ apps/web/src/presence/ apps/web/src/live-presence/`: PASS (0 issues)
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/avatars/ src/presence/ src/live-presence/ src/skeleton/bundle-diet.test.ts`: PASS
- `./node_modules/.bin/vite build apps/web`: PASS

# Presence Sky-Arch Beacons Option B Land-Strip Snap, `/w/` Jump & Storage Hardening

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-web-presence-optionb-hardening`
- **Scope:** `apps/web/src/presence/{boot.ts,boot.test.ts,store.ts,store.test.ts}`

## Summary

Hardened the client-side `?flags=sky-arch-beacons` presence coordinator and preference store (`apps/web/src/presence/**`):

1. **Canonical Option B `3L+3W` Land-Strip Jump Safety (`boot.ts`):**
   - Exported `resolvePresenceOptionBBandPairs(spec)` handling explicit even (`6`), odd (`3`), and defaulted/non-finite `bands` on `ends === 'caps'` + case/trim-insensitive `oneill-banded-v1` (`-> 3` pairs) while keeping explicit Option A (`bands < 2`) and open rings at `0`.
   - Exported `snapPresenceJumpToLandStrip(spec, pos)` so Explore-mode jump targets over O'Neill Option B structural glass Window Strips (`stripIdx % 2 === 1`) snap onto the adjacent solid Land Strip center (`stripIdx - 1`) and recompute the formatted sector to match.
2. **`/w/` Shared-World Jump Preservation, Bounds & Prototype Safety (`boot.ts`):**
   - Preserved the `/w/` prefix on formatted jump paths when active on a `/w/` shared world (`opts.pathname` or `location.pathname`).
   - Added `isBoundedJumpPos` (`Object.hasOwn`, signed int32 `ts0`, `|s| <= 1e6`, `|u| <= 1e10`, `|h| <= 1e7`) and `Object.hasOwn` action-detail field reads on `SKY_ARCH_BEACONS_ACTION_EVENT`.
   - Added `doc?.body?.classList?.contains('aw-clean')` to `shouldIgnorePresenceHotkey` and wrapped `obs.count`/`obs.event` calls in `safeObsCount`/`safeObsEvent`.
3. **Preference Store Payload Cap & Prototype Safety (`store.ts`):**
   - Added `MAX_PREFS_BYTES = 4_096` guard before `JSON.parse(raw)` and `Object.hasOwn` lookups across `load()` and `save()`.
4. **Tests (`boot.test.ts`, `store.test.ts`):**
   - Added targeted regression tests covering Option B `3L+3W` pair resolution, glass-bay jump snapping, `/w/` path preservation, `body.aw-clean` hotkey suppression, out-of-bounds/inherited jump payloads, and oversized/inherited preference payloads.

## Verification

- `pnpm exec biome check apps/web/src/presence/`: PASS (0 issues)
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/web` Node Vitest (`src/presence/ src/skeleton/bundle-diet.test.ts`): PASS
- `./node_modules/.bin/vite build apps/web`: PASS

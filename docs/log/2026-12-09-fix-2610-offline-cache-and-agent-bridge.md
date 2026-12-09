# Log — 2026-12-09 — Fix #2610 offline-cache Escape hygiene & RegionShardDO hibernation / bounds

- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-terrain`)
- **Branch:** `antigravity/fix-2610-offline-cache-and-agent-bridge`
- **Closes:** `#2610`

## Root Causes Fixed

1. **`apps/web/src/offline-cache/boot.ts`** (from `#2554`):
   - `onEscapeCapture` previously intercepted `Escape` with only `ke.code !== 'Escape' || ke.defaultPrevented`, allowing `Escape` to be hijacked/stopped from open modals, IME composition (`isComposing` / `keyCode === 229`), auto-repeat (`repeat`), editable targets (`<input>` / `<select>` / `<textarea>` / `contentEditable` via `target`, `composedPath()`, and `doc.activeElement`), and Clean View (`html.aw-clean` / `.aw-ui.aw-clean`).
   - `hasOpenModalDialog(doc)` previously required `[role="dialog"]` alongside `[aria-modal="true"]:not([hidden])`, missing bare `[aria-modal="true"]:not([hidden])` modal dialogs.
   - `isEditableEventTarget(ev, doc)` did not check `doc.activeElement` (which affects both `shouldIgnoreOfflineCacheHotkey` and `onEscapeCapture`).
   - Extracted `focusElementOutsideCleanView` so closing the drawer never focuses a hidden pill button while Clean View is active.
   - Added regression tests in `apps/web/src/offline-cache/offline-cache.test.ts`.

2. **`apps/collector/src/presence-do/agent-bridge.ts` & `region-shard-do.ts`** (from `#2557`):
   - `validateHeadlessAgentPoseInput` previously passed unbounded `pos.ts0`, `pos.s`, `pos.u`, and `circumferenceM` into `ringPosToShardRegion`, allowing out-of-range int32 `rs`/`ru` or `Infinity`/`NaN` `sRegionM`/`uRegionM` to throw uncaught `RangeError` (`500`) inside `encodePosePacket` during `RegionShardDO.pushAgentPose`. Added strict signed int32 (`[-0x80000000, 0x7fffffff]`) and finite float32 (`<= 3.4e38`) bounds checks on inputs and resolved shard region coordinates, plus a defensive `try/catch` around `encodePosePacket` returning HTTP `400` (`invalid_input`) cleanly without corrupting shard state.
   - `RegionShardDO.#virtualAgents` and `#nextEntityId` previously lived only in memory, causing Durable Object hibernation/eviction to lose active virtual agents, reset `10 Hz` rate-limit and velocity-clamp history, collide newly allocated `entityId`s with surviving virtual agents, and leak ghost avatars when `alarm()`, `/internal/agent-leave`, or `/status` ran on a rehydrated instance.
   - Added `state.storage` persistence (`presence:virtualAgents:v1`) with ordered hydration (`#ensureHydrated` via `blockConcurrencyWhile` when available + awaited in `fetch()` / `alarm()`), serialized async persistence queue (`#persistChain`), validated deserialization, and expiry alarm management (`setAlarm` / `deleteAlarm`).
   - Added regression tests in `apps/collector/src/presence-do/agent-bridge.test.ts` covering out-of-range int32/f32/circumference inputs (`400`, zero `500`s) and full DO hibernation rehydration across eviction (`GET /status`, `10 Hz` rate-limit, `entityId` uniqueness, `/internal/agent-leave`, and `alarm()` 15 s TTL `peer_left` cleanup).

## Verification

- `pnpm exec biome check apps/web/src/offline-cache/ apps/collector/src/presence-do/ docs/log/2026-12-09-fix-2610-offline-cache-and-agent-bridge.md`
- `pnpm --filter @arcward/web exec tsc --noEmit`
- `pnpm --filter @arcward/collector exec tsc --noEmit`
- `pnpm --filter @arcward/web exec vitest run --project node src/offline-cache/` (`1` file, `10` tests passed)
- `pnpm --filter @arcward/collector exec vitest run src/presence-do/` (`2` files, `14` tests passed)
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`

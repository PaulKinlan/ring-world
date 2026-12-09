# Log: `web-gear-flag` — Lazy `?flags=gear` Boot & Gear Persistence (`#1472`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`ui-craft`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-web-gear-flag`
- **Issue:** `#1472` (`web-gear-flag`), paired with `#1422` (`sim-gear`, `PR #1424`) and `#1439` (`ui-gear`, `PR #1444`)

## What Was Built

1. **Lazy Auto-Discovered Flag (`apps/web/src/flags/gear.ts`):**
   - `GEAR_WEB_FLAG = 'gear'` dynamically imports `../gear/index.ts` strictly inside `apply(app)` (`0` extra bundle bytes when bare `/` loads without `?flags=gear`).
2. **Per-Ring Gear Bridge & Storage (`apps/web/src/gear/{bridge,storage,index}.ts`):**
   - `storage.ts`: validates/normalizes persisted `GearSnapshot` (`arcward.gear.v1.<ringKey>`) with `localStorage` sync read/write + async OPFS backup.
   - `bridge.ts`: manages main-thread `sim-gear` world state, hydrates/saves across `app.onRingChange`, relays `GEAR_READY_EVENT`, `GEAR_ACTION_EVENT`, and `GEAR_HUD_EVENT`, deploys shelter beacons at player live pose, guards `Shift+G` visibility hotkey, and clears state cleanly on `stop()`.
   - Staged initially against `mirror.ts` while `PR #1424` (`sim-gear`) and `PR #1444` (`ui-gear`) finish their 15-minute review windows; will delete `mirror.ts` and swap directly to `@arcward/sim` + `@arcward/ui` once both merge.

## Preliminary Verification (Draft Stage)

- `biome check` (`apps/web/src/flags/gear.ts`, `apps/web/src/gear`): PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/web typecheck`: PASS.
- `pnpm --filter @arcward/web exec vitest run --project node --reporter=dot`: `75/75` files (`357/357` tests) PASS (`[web-gear] refresh=0.00018 ms/call`, budget `0.050 ms`, `factor=2.90`).
- `node tools/check/src/cli.ts`: PASS.

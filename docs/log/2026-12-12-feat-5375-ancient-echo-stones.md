# 2026-12-12 — Track A Wave 31: Deterministic Ancient Builders' Echo-Stones (`web-seed-ancient-echo-stones`)

**Task:** `docs/tasks/web-seed-ancient-echo-stones.md` (`Refs #5375, Refs #4853`)  
**Branch:** `antigravity/feat-5375-ancient-echo-stones`  
**Scope:**
- `apps/web/src/echo-stones/ring-guards.ts`
- `apps/web/src/echo-stones/ancient-seed.ts`
- `apps/web/src/echo-stones/ancient-seed.test.ts`
- `apps/web/src/echo-stones/boot.ts`
- `apps/web/src/echo-stones/boot.test.ts`
- `apps/web/src/echo-stones/render-bridge.test.ts`
- `docs/log/2026-12-12-feat-5375-ancient-echo-stones.md`

## Problem

Fresh rings had zero Echo-Stones on arrival even with `echo-stones` enabled by default (`WORLD_OBJECTS_DEFAULT_FLAGS`), leaving both the 3D WebGPU monolith pass and Tier 1 acoustic captions empty until the player walked far or placed stones themselves.

## Changes

- **`apps/web/src/echo-stones/ring-guards.ts`**:
  - Extracted `resolveWebEchoStoneOptionBPairs`, `wrapWebEchoStoneAbsS`, `isWebEchoStonePosOnOptionBWindow`, and `isEchoStoneRingSilent` (re-exported unchanged from `boot.ts`) so both `boot.ts` and `ancient-seed.ts` enforce identical Option B skylight exclusion (including omitted `bands` on `oneill-banded-v1`) and airless/wrecked ring silence without circular imports.
- **`apps/web/src/echo-stones/ancient-seed.ts`**:
  - Implemented `seedAncientEchoStones(ctx, pos, maxCount = 4)` returning 2–4 deterministic read-only Builder monoliths (`author: 'ancient:builders'`, weathered negative `createdSimS`, valid Tier 1 `CairnPhrase` from `CAIRN_*`, valid `ECHO_TIMBRES`/`ECHO_CADENCES`).
  - Anchors monoliths beside nearby `modelSitesFor` (`MODEL_SITE_TILE_LEVEL`) settlement sites (`station` / `ruin` / `prop`) and falls back to deterministic world-fixed dry monolith clearings verified via `createWater(ctx)` and `heightAt(ctx, ...)` (`<= 25°` slope, dry clearance `> waterLevelM + 0.25 m`, strictly excluding O'Neill Option B glass strips).
  - Returns `[]` on airless vacuum (`density <= 0.005`) or `'wrecked'` rings, wraps `s = 0 / circumferenceM` seams safely, and uses zero remote network calls.
- **`apps/web/src/echo-stones/boot.ts`**:
  - Integrated sector-cached (`(ringKey, ts, tu)` at `MODEL_SITE_TILE_LEVEL`) ancient Echo-Stone seeding into `queryVisibleNearby` and `resolveVisibleStone` while keeping `countTotalVisible` limited to user/shared stones (preserving the full `24`-stone user cap and `totalCount === 0` on fresh arrival), excluding ancient stones from `store.save` and `POST` remote writes, keeping press-to-play default (`'manual'`), supporting `muteAuthor('ancient:builders')` / local `reportStone`, and hiding cleanly on silent rings.
- **Tests (`ancient-seed.test.ts`, `boot.test.ts`, `render-bridge.test.ts`)**:
  - Added tests covering deterministic seeding, `modelSitesFor` settlement anchoring, Option B exclusion (`bands: 6`, `bands: 3`, omitted `bands`), airless/wrecked silence, seam wrapping, Rule-9 budgets, `/r/` zero-fetch guarantee, press-to-play preservation, sector crossing updates, `24`-stone user cap preservation, `muteAuthor('ancient:builders')`, and `EchoStonesRenderRelay` -> `EchoStonesPass` port transmission.

## Verification

- `vitest run --project node src/echo-stones/ src/skeleton/bundle-diet.test.ts` + off-GPU strict check (`TURBO_FORCE=true pnpm check --strict --browser=none`) + full uncached `TURBO_FORCE=true pnpm check --strict` (recorded on PR).

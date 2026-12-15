# 2026-12-15 — Arrival Landmark Framing & 2.0 km Model Horizon (`#6438`, Refs `#5375`)

- **Scope:** `apps/web/src/integration/{arrival-sightline.ts,start-view.test.ts}`, `apps/web/src/models/{packer.ts,tile-cache.ts,packer.test.ts}`, and this log (`0` edits outside `apps/web/src/{integration,models}`).
- **Base commit:** `bdeb94507` (`origin/main`).

## What was broken (`origin/main@bdeb94507`)

1. **Bare `/` (`amber-hollow` `small`) & rugged arrival sightlines:**
   - `findArrivalSightlineSteps` (`apps/web/src/integration/arrival-sightline.ts`) checked `isSightlineClear` only up to ground height (`targetH + env.eyeM`), capped targets at `6` and uncarved candidates at `3` (`candidates.length >= 3`), scanned only `10` viewer angles over `4` radii out to `6,000 m`, and rejected any sightline whose `4,000 m` horizon scan exceeded `2 deg` (`env.openRad`) even when looking gently uphill at a ridge monument or when coastal hills stood behind it.
   - Across `20` rings (`amber-hollow` `small`, `amber-hollow?class=tuned`, `probe-ring-0..17`), only `14/20` (`70%`) arrived aligned within `150–600 m` of a Hero Landmark/ModelSite, and bare `amber-hollow` (`presets.small`) landed `3,199 m` from its nearest Hero Landmark despite `8` monuments sitting within `3.2–5.8 km`.
2. **Short `1.2 km` model draw horizon & tight tile cache LRU:**
   - `MODELS_DRAW_DISTANCE_M` (`1,200 m`) and `MODELS_FADE_START_M` (`950 m`) culled real committed `.glb` ruins/stations past `1.2 km`, while `ModelSiteTileCache` defaulted `maxTiles` to `128` (too small for a `2.0 km` sweep at `256 m` level-2 tiles, which covers `17 x 17 = 289` tiles).

## Changes

- **`apps/web/src/integration/arrival-sightline.ts`:**
  - Added monument/structure crown height lift in `isSightlineClear` (`ARRIVAL_HERO_CROWN_LIFT_M = 12`, `ARRIVAL_MODEL_CROWN_LIFT_M = 6`).
  - Exported `ARRIVAL_RIDGE_OPEN_RAD = 8 * DEG` (`~8 deg`) as a scored fallback (`ridgePenalty = 2.0 + horizon * 2.0` when `horizon > env.openRad`) so flat/coastal horizons (`<= 2 deg`) still always win first, while ridge-backed monuments are framed cleanly instead of dropped.
  - Expanded candidate scanning (`MAX_ARRIVAL_TARGETS = 12`, `MAX_ARRIVAL_PROBE_CANDIDATES = 16`, `MAX_ARRIVAL_STRICT_CANDIDATES = 6`, `MAX_PER_TARGET_PROBE_CANDIDATES = 4`, `MAX_ARRIVAL_SIGHTLINE_VERIFY = 12`), added `16` viewer angles across `[260, 380, 180, 480, 560] m`, and widened fallback target gathering (`heroLandmarksNear` up to `12,000 m`, `collectModelTargets` up to `±8` tiles) when closer scans yield `< 2..4` targets.
- **`apps/web/src/models/packer.ts` & `apps/web/src/models/tile-cache.ts`:**
  - Raised `MODELS_DRAW_DISTANCE_M` (`1,200 m -> 2,000 m`), `MODELS_FADE_START_M` (`950 m -> 1,650 m`), and `DEFAULT_MAX_TILES` (`128 -> 320`, covering all `17 x 17 = 289` `256 m` level-2 tiles around a `2.0 km` radius without LRU thrashing).

## Measurements (`bdeb94507`, off-GPU Node / Vite SSR)

| Metric | Before (`bdeb94507`) | After |
| --- | --- | --- |
| `20`-ring `openStartForRing` aligned `<= 600 m` | `14 / 20` (`70%`) | **`20 / 20` (`100%`)** |
| `20`-ring arrival `HL <= 700 m` | `15 / 20` (`75%`) | **`20 / 20` (`100%`)** |
| `bare /` (`amber-hollow`, `presets.small`) `HL_min` | `3,199 m` | **`260 m`** |
| `20`-ring arrival `ModelSites <= 2,000 m` (`1,200 m` before) | `3 / 20` (`15%`) | **`7 / 20` (`35%`)** |
| `7` `ref-*` baseline FOVs `ModelSites <= 2,400 m` | `0 / 7` (`fov=0`) | **`0 / 7` (`fov=0`, unchanged)** |
| `openStart(great, { ctx })` carved `heightAt` calls | `261` (`< 300`) | **`261` (`< 300`)** |

## Checks

- `pnpm exec biome check --write` on touched files: passed.
- `pnpm --filter @arcward/web exec vitest run src/integration/start-view.test.ts src/models/packer.test.ts src/models/boot.test.ts src/models/render-bridge.test.ts src/models/site-worker.test.ts`: `5/5` files (`52/52` tests) passed.
- Pending below: strict Stage-1 check (`pnpm check --strict --browser=none`) on current head.

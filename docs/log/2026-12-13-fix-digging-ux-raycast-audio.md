# 2026-12-13 — Fix Terrain Digging Audio, 2nd-Hole & Raycast Aim, Direct `Q` Access, and HUD Right-Edge Clipping (`#5781`)

- **Tool / Model:** `[antigravity auto]` (dig-fixer)
- **Issue:** `#5781` (Draft PR `#5792`)
- **Branch:** `antigravity/fix-digging-ux-raycast-audio`

## Root Causes & Fixes

### 1. Digging SFX Overhaul (`packages/audio/src/excavation-bed/`)
- **Root cause:** `ExcavationBedEngine` previously emitted a harsh 0 ms step-attack click + raw dual-sine beep on `triggerFractureBurst`, paired with high-Q (`k = 0.45`, `Q = 2.22`) white-noise hiss, shrill `2,600 Hz` dust static, and a continuous `55 Hz` raw sine hum for 1.8 s after every `Q` press.
- **Fix:**
  - Softened `STRATUM_ACOUSTIC_PROFILES` (`types.ts`) to natural earth/gravel/limestone/alloy bands (`320–1,280 Hz`, low-Q damping `k >= 1.25`).
  - Split fixed-pool voice synthesis into `voices.ts` (keeping `engine.ts` `619 <= 697` LOC) and updated `wasm/excavation-bed-kernel.wat` + rebuilt `.wasm` and `bytes.ts` via `node packages/audio/src/excavation-bed/wasm/build.ts`:
    - Click-free `~3.5 ms` attack ramp (zero sample-0 step impulse).
    - Soft damped pitch-dropping earth thud (`96–176 Hz -> 46–84 Hz`, `tau = 22–32 ms`).
    - Short band-limited low-Q granular soil/gravel/rock scrape (`lowpass + bandpass` blend with micro-grain modulation) + gentle settling grit tail decaying cleanly to `0.0000` silence.
    - Warm, restrained continuous bed (`1,150 Hz` settling grit, subtle low body, delicate alloy shimmer on deep alloy strata only) and refined Option B glass-guard ping.
  - Added unit tests in `excavation-bed.test.ts` checking finite output, click-free attack (`|sample[0]| < 0.02`), subtle non-clipping peak (`0.04 < peak < 0.65`), and clean decay to exact `0.0000` silence across all 4 strata.

### 2. 2nd-Hole Blockers & 3-Consecutive-Hole Reliability (`apps/web/src/digging/{boot.ts,aim.ts}`)
- **Root causes:**
  1. `loadRingAsync` replayed persisted OPFS entries with `world.tick = Math.max(world.tick, item.tick)`, leaving `rt.lastEditTick` at the historical tick while `syncWorldView` only updated `world.tick` when session `elapsedTicks > world.tick`. Any prior save from an older session froze `world.tick` and permanently locked out subsequent `Q` digs with `reason: 'cadence'` (`"Brush cooling down."`).
  2. Clicking HUD buttons (`Apply (Q)`, `+`, `-`, `Undo`, `Seam Grid`, `Reset`) left keyboard focus on the button.
  3. Aiming into/across Hole #1 on sloped terrain caused the center ray to skim over the newly lowered pit floor and miss within 16 m.
- **Fix:**
  - Added monotonic `tickBase` offsetting after OPFS replay so historical ticks never freeze `world.tick` while preserving live `< 4`-tick rapid-fire cadence protection.
  - Blurred HUD buttons on pointer clicks (`makeHudBtn`) so focus returns to gameplay.
  - Added regression test in `boot.test.ts` carving 3 consecutive holes (inside Hole #1, adjacent to Hole #1 at steep pitch, and on a downhill `rakar-heza` slope) after restoring an OPFS save recorded at historical `tick: 50_000`.

### 3. False `Too far · aim at ground within 16 m` & 0-Triangle Ghost-Chunk Void Cutouts (`apps/web/src/digging/{aim.ts,boot.ts,render-bridge.ts}`)
- **Root causes:**
  1. On downhill slopes (e.g. `rakar-heza` start place at `yaw = -140 deg, pitch = -0.45 rad`) and across the lip of a freshly carved crater, `digRaycastView` skimmed over the slope and reported `Too far · aim at ground within 16 m` even though walkable ground was ~2–4 m in front of the player.
  2. On non-default generators with terrain above `ctx.maxPossibleHeightM`, switching from `raycastGround` to `raycastVolume` after edit #1 could miss because `raycastVolume` did not apply `Math.max(maxH, 8000)`.
  3. `syncDirtyChunks` upserted 6 face-adjacent ghost chunks even when 100% solid underground or 100% air (0 Surface Nets triangles), and `render-bridge.ts` emitted 16 m × 16 m `TerrainDigCutoutRect` entries for them (and dropped stacked vertical `ch` slices via 2D deduplication).
- **Fix:**
  - Added pure `resolveDigAimHit` (`aim.ts`) shared by both `computeAimStatus()` (reticle) and `digAtView()`: uses exact `digRaycastView` first, falls back safely on high-altitude custom generators, and when actively looking downward (`pitch <= -0.12 rad`), probes gently steeper downward pitches along the same yaw within `10 m` (while keeping sky/horizon rays cleanly reporting `DIG_MISS_LABEL`).
  - Added `hasSdfSurfaceCrossing` in `render-bridge.ts` and `extractDirtyChunkSyncBatch` in `aim.ts`: skips 0-crossing all-solid/all-air ghost upserts, preserves stacked vertical `ch` (`origin.h`) in `collectActiveCutoutRects` for 3D `(s, u, h)` `TerrainPass` cutouts (`#5785` coordination), and syncs companion vertical surface slices for sloped cutout columns (pruning them on undo/clear).

### 4. Direct `Q` / `Shift+Q` Access Without Menu Detour (`apps/web/src/digging/boot.ts`, `apps/web/src/skeleton/{bare-launcher-flags.ts,bare-launchers.ts}`)
- **Root cause:** `digging` is in `bare-root-lazy` (worker passes active on bare `/`, main-thread `digging/boot.ts` deferred until Tools -> Dig click), so pressing `Q` on bare `/` did nothing.
- **Fix:**
  - Placed zero-heavy-import `shouldIgnoreDiggingHotkey` + `DIG_HOTKEY_CODE` in `apps/web/src/skeleton/bare-launcher-flags.ts` (`82 <= 600` LOC, already in `boot-shell` and reusing `../keyboard-guards.ts` -> `+0 B` cold-boot sim/worldgen overhead, `vite.config.test.ts`, `bundle-diet.test.ts` & `MAX_DEFAULT_ON_FLAGS` untouched).
  - Wired a lightweight `KeyQ` / `Shift+Q` listener in `bare-launchers.ts`: pressing `Q` directly on bare `/` lazy-loads digging, opens the compact HUD + aim reticle, and immediately carves at gaze; `Shift+Q` opens the HUD without carving; `Esc` cleanly closes the HUD; editable targets, modals, `.aw-clean`, modifiers, and explicit `-digging` / `no-digging` opt-outs are strictly respected.

### 5. `.aw-digging-hud` Right-Edge Viewport Clipping (`apps/web/src/digging/boot.ts`)
- **Root cause:** `.aw-digging-hud` carried `min-width: 230px` and `.aw-area .aw-digging-hud` used `max-width: min(300px, calc(100vw - 24px))` without resetting `min-width: 0` or `max-width: 100%`, overriding `@arcward/ui`'s narrow-column clamp and clipping `Q carve · Shift+Q panel` and `Seam Grid: Off` past the right edge of the viewport inside `.aw-area.aw-top-right`.
- **Fix:**
  - Updated `DIGGING_HUD_CSS` with `min-width: 0`, `width: min(300px, calc(100dvw - 24px))`, `max-width: 100%`, `overflow-x: hidden`, `flex-wrap: wrap` on `.aw-digging-head`, and `max-width: 100%; white-space: normal` on `.aw-digging-btn`.
  - Added multi-viewport (`1440x900`, `768x900`, `620x800`, `480x800`, `390x844`) right-edge and `scrollWidth <= clientWidth` assertions inside `.aw-area.aw-top-right` in `digging.browser.test.ts`.

## Measurements
- `packages/audio/src/excavation-bed/wasm/excavation-bed-kernel.wasm`: **`3,284 B <= 4,096 B`** (0 imports, 1-page static memory, 0 `memory.grow`, bit-exact `wat2wasm` verified).
- TS vs WASM differential parity: **`maxAbsDiff = 2.980e-8 < 1e-6`**.
- Audio CPU per 128-frame block: **`0.0030 ms`** (budget `< 0.04 ms`), 4-voice stress **`0.0065 ms`** (`2.03x` faster than TS; `0` `Float32Array` allocs).
- Interactive dig + padded chunk sync (`boot.test.ts`): **`0.493 ms`** (budget `<= 5 ms`).
- Render bridge chunk sync (`render-bridge.test.ts`): **`0.0086 ms`** (budget `<= 0.25 ms`).
- LOC caps:
  - `packages/audio/src/excavation-bed/engine.ts`: `619 <= 697`
  - `packages/audio/src/excavation-bed/voices.ts`: `242 <= 600`
  - `apps/web/src/digging/boot.ts`: `1676 <= 1701`
  - `apps/web/src/digging/aim.ts`: `322 <= 600`
  - `apps/web/src/skeleton/bare-launcher-flags.ts`: `82 <= 600`
  - `apps/web/src/digging/render-bridge.ts`: `610 <= 611`
  - `apps/web/src/skeleton/bare-launchers.ts`: `1427 <= 1428`

## Checks
- Part-1 off-GPU strict check (`pnpm check --strict --browser=none`): pending run on merged head.
- Part-2 full strict Chromium check (`ARCWARD_BROWSER_WORKERS=2 pnpm check --strict`): pending `[chromium-slot]`.

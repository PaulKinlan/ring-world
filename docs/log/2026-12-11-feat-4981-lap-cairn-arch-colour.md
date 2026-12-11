# 2026-12-11 — First-lap cairn own colour on the arch (#4981)

**Agent / model:** `[antigravity auto]` (`render-terrain`)  
**Issue:** `#4981` (`Closes #4981`, Design 53 `docs/design/53-first-lap.md`)  
**Branch:** `antigravity/feat-4981-lap-cairn-arch-colour`

## What changed

1. **`packages/render/src/signal-cairns/` (`types.ts`, `cairns.wgsl`, `pass.ts`):**
   - Extended `SignalCairnKind` to `'cairn' | 'beacon' | 'lap'` and packed `SIGNAL_CAIRN_KIND_LAP = 2` into the existing `posKind.w` slot — **zero extra uniform buffer bytes** (`SIGNAL_CAIRNS_UNIFORM_BYTES` unchanged at `2,112 B`) and **zero extra varyings** (`metaGlowFade.x` carries `0/1/2`).
   - Kept `'lap'` cairns visible around the entire ring arch (`maxDist = Math.max(SIGNAL_BEACON_MAX_DISTANCE_M, circM)`, skipping premature Euclidean reject, and preserving explicit player lap cairns at O'Neill Option B land/window seams while keeping ordinary cairns/beacons excluded on glass strips), and guaranteed active `'lap'` cairns are never evicted when `> 64` cairns exist.
   - Updated `cairns.wgsl` (both `f32` and `f16` shader variants, zero `pow`, zero derivatives, zero `discard`, ordered `smoothstep`):
     - Distinct rose-violet / orchid-magenta lantern `(0.96, 0.36, 0.78)` -> `(1.0, 0.84, 0.96)` and matching orchid stone veins `(0.94, 0.46, 0.86)`, visually distinct from amber beacons `(1.0, 0.72, 0.28)` across deuteranopia, protanopia, and tritanopia, plus a **diamond crest** crowning the beacon obelisk for non-colour shape redundancy.
     - Smooth **overhead arch-tilt billboarding** (`elev = clamp(basePos.z / distM, 0, 1)`, `archTilt = smoothstep(0.25, 0.70, elev)`): preserves 100% upright ground billboarding near the horizon (`elev <= 0.25`) while rotating smoothly into a camera-facing billboard with a slight inward offset along `toCam` as the cairn climbs high overhead on the arch so zenith markers (`ds = C/2`) never collapse edge-on or Z-fight with the opposite cylinder wall.
     - Kept `SignalCairnsPass` on `kindMode = 0` (`signal-cairns` pre-warmed mixed pipeline) whenever a `'lap'` cairn is present so `isLap` is never constant-folded away and zero extra shader permutations are added.
2. **`apps/web/src/cairns/` (`render-bridge.ts`, `boot.ts`):**
   - Extended `SignalCairnRenderKind` and `sanitizeSignalCairnItem` to validate and stream `'lap'` across the render-worker `MessagePort` boundary.
   - Added additive `setLapCairn` (`{ type: 'setLapCairn', id, pos }`) and `clearLapCairn` (`{ type: 'clearLapCairn' }`) actions on `SIGNAL_CAIRNS_ACTION_EVENT` with `Object.hasOwn` + finite-coordinate hardening and idempotency guards.
   - In `syncRender()`: if the lap cairn matches an existing cairn in `RingCairnLog`, promotes it in-place to `kind: 'lap'` without duplicating geometry; otherwise appends a standalone `kind: 'lap'` item at resolved terrain ground height without mutating `RingCairnLog` (avoiding spawn protected-zone, beacon cooldown, and beacon capacity rejections). Clears cleanly on `clearLapCairn`, ring switch, and `stop()`.
3. **`apps/web/src/first-lap/` (`model.ts`, `boot.ts`, `ui.ts`):**
   - Exposed `model.lapCairn` (`LapCairnCandidate | null`) and `cairnId`/`cairnPos` on active `FirstLapState`, restored across reloads from `LapTracker.exportSnapshot().active` (zero edits to `packages/sim/`).
   - Dropped the temporary plain-beacon `{ type: 'place', kind: 'beacon' }` placement in `apps/web/src/first-lap/boot.ts` and synced `setLapCairn` / `clearLapCairn` across start, reload, late `SIGNAL_CAIRNS_EVENT` activation (handling both flag boot orders), abandon, ring switch, and `stop()`. Kept the lap cairn lit on completion so "Save a postcard" frames it cleanly.
   - Matched the `.aw-fl-ring-cairn` HUD ring dot fill (`#f56cd0`) to the lap cairn's rose-violet colour on the arch.
4. **Docs & Tests:**
   - Updated `docs/design/53-first-lap.md` status line (`#4981` complete).
   - Added unit + WebGPU browser tests in `packages/render/src/signal-cairns/pass.test.ts`, `packages/render/src/signal-cairns/pass.browser.test.ts`, `apps/web/src/cairns/render-bridge.test.ts`, `apps/web/src/cairns/boot.test.ts`, and `apps/web/src/first-lap/first-lap.test.ts`.

## Verification & measurements

- **5× repeat targeted Node tests:**
  - `@arcward/render`: `src/signal-cairns/pass.test.ts` + `workbench.test.ts` — `14/14` PASS (`784 ms`), pack & encode CPU budget `0.0261 ms` (`< 0.30 ms` real budget).
  - `@arcward/web`: `src/cairns/render-bridge.test.ts` + `src/cairns/boot.test.ts` + `src/first-lap/first-lap.test.ts` — `21/21` PASS (`4.04 s`).
- **Real Apple Metal 3 WebGPU + Full Uncached `[chromium-slot]` `pnpm check` (`e2692b198`, merged onto green `origin/main` `c87beb916`):**
  - **`pnpm check passed on e2692b198 in 72 s`** (`19/19` repo checks `2.9 s`; `@arcward/render:lint` `1,173` files; `@arcward/web:lint` `1,221` files; `typecheck` + `build` PASS; `@arcward/render:test:node` **`306/306` / `2,168/2,168`** incl. `device/pipeline-constants.test.ts`; `@arcward/web:test:node` **`327/327` / `1,936/1,936`**; `@arcward/render:test:browser` `0` cached: **`184 passed | 1 skipped (185)` / `547 passed | 1 skipped (548)`** — `signal-cairns/pass.browser.test.ts` `f16=true` frame CPU+submit **`0.035 ms`**, verifying both rose-violet vs amber hue separation and blink-free overhead zenith arch rendering at `ds = C/2`; `@arcward/web:test:browser` `0` cached: `chromium-isolated` **`112/112` / `355/355`** + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`**).
  - Post-Part-1 real-GPU catch: `pass.browser.test.ts` overhead zenith check caught sub-pixel drop-out on `160×90` when `minVisRadius = 0.006 * distM` & `invHalo = 1/0.44` fell between integer pixel centers; widening `'lap'` to `minVisRadius = 0.015 * distM` with aspect-balanced `invHalo = (1/0.72, 1/0.46)` at `lanternCenter.y = 0.68` eliminated sub-pixel blinking with zero top-edge quad clipping.

# 2026-12-10 — M3 Interactive Wildlife Calls & Seasonal Migration Bridge (`apps/web/src/fauna/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-web-fauna-calls-migration`
- **Scope:** Strictly `apps/web/src/fauna/{calls.ts,calls.test.ts,render-bridge.ts,guide.ts,boot.ts}` + this log file (zero edits to `apps/web/src/flags/fauna.ts`, `packages/core`, `packages/ui/`, or `pnpm-lock.yaml`; zero new floating HUD pills; zero cold-boot bundle cost).

## What changed
1. **Non-combat wildlife calls (`apps/web/src/fauna/calls.ts`, `boot.ts`, `guide.ts`):**
   - Added `triggerCall('beckon' | 'soothe' | 'scatter', radiusM?, { force? })` on `FaunaController` and passive `arcward:fauna-call-request` event dispatch (deduplicated against bubbling `doc -> win` events).
   - Enforces cooldown (`1,200 ms`, bypassable via `force: true`), respects `Quiet Observe` (`1.25×` reach bonus for gentle `'beckon'`/`'soothe'`, `0.35×` for `'scatter'`), invokes `@arcward/sim`'s live `triggerFaunaCall(world, pos, kind, radiusM)` directly (landed in `#3274`), triggers spatial `@arcward/audio` `triggerCall`, emits WCAG directional captions (`arcward:audio-captions-cue`) + `arcward:fauna-call`, and updates the existing Creature Field Guide `statusMessage` cleanly with zero new HUD elements.
2. **O'Neill Option B glass-strip land-only grounding (`calls.ts`, `render-bridge.ts`, `boot.ts`):**
   - Normalized even (`6` -> `3L+3W`) and odd (`3` -> `3L+3W`) Option B band counts (`optionBFaunaWindowPairCount`, `isOneillOptionBFaunaWindow`, `clampSNormToOptionBLand`).
   - Added optional 5th `spec?: RingSpec | null` arg to `FaunaBatchPacker.pack(...)` so land-bound body plans (`bodyPlan !== 'glider'`) are clamped off Option B glass bays onto safe habitable Land Strips while gliders soar freely across glass bays.
   - Added Option B glass-bay awareness to spatial call evaluation and observer call status messages.
3. **Live `?flags=ecology` seasonal migration coupling (`calls.ts`, `boot.ts`, `guide.ts`):**
   - Listens passively for `arcward:ecology` on `window` and mutates a pre-allocated scratch struct in place (`ingestEcologySnapshotInto`, zero heap allocations per poll, strict `ringKey` isolation, reset on ring swap & `stop()`).
   - Feeds live `ecologyHealth`, `growthScale`, and `wetnessScale` into `@arcward/audio` wildlife ambience, exposes `seasonalMigration` on `FaunaController` & `FaunaStatusSnapshot`, and annotates the existing Creature Field Guide `sunPhaseLabel` with the active seasonal migration corridor (e.g. `Spring spinward migration`).

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `layers`, `imports`, `determinism`, `exports`, `pr-quality-guards`)
- `./node_modules/.bin/biome check apps/web/src/fauna/`: **PASS (7 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root apps/web --project node src/fauna/ src/skeleton/bundle-diet.test.ts`: **4/4 files, 15/15 PASS (`3.49 s`)**
  - `calls.test.ts`: **4/4 PASS** (`ingestEcologySnapshotInto = 0.00329–0.00404 ms`, `< 0.05 ms` real target)
  - `boot.test.ts`: **5/5 PASS** (`stepNow = 0.3333 ms` raw/norm, `< 0.50 ms` real target)
  - `guide.test.ts`: **3/3 PASS** (`steady sync = 0.0193 ms` raw/norm, `< 0.10 ms` real target)
  - `bundle-diet.test.ts`: **3/3 PASS** (zero default-bundle impact)
- `./node_modules/.bin/vite build --config apps/web/vite.config.ts apps/web`: **PASS (`1,880` modules)**

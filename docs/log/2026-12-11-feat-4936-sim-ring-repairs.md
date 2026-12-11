# 2026-12-11 — `sim-ring-repairs` (#4936)

- **Tool / Model:** Antigravity (`worldgen-terrain`)
- **Task:** `docs/tasks/sim-ring-repairs.md` (`Closes #4936`, design `docs/design/55-repairs-you-can-see-from-anywhere.md` — idea G5, *Repairs you can see from anywhere*, flag `?flags=ring-repairs`)
- **Branch:** `antigravity/feat-4936-sim-ring-repairs` (merged `origin/main` `35174bd37`, consuming `@arcward/core` `RingFault`/`RepairSet` `#4933`, `@arcward/worldgen` `ringFaults` `#4934`, and `@arcward/light` fault-aware evaluator `#4935`)
- **Scope:** `packages/sim/src/ring-repairs/**` + generated barrel `packages/sim/src/index.ts` + this log. Pure single-player repair state, work sequence, local save persistence, deterministic replay, and live `RepairSet` emission; zero shared-server code (`#4937`).

## What changed

1. **`packages/sim/src/ring-repairs/types.ts`:**
   - Constants `RING_REPAIR_SNAPSHOT_VERSION = 1`, `DEFAULT_REPAIR_SITE_RADIUS_M = 24`, `DEFAULT_REPAIR_VERTICAL_TOLERANCE_M = 8`, `DEFAULT_REPAIR_SEQUENCES` (`light-segment`, `shadow-plate`, `transit-line`).
   - Types `FaultWorkTuning`, `ResolvedFaultTuning`, `FaultRepairState`, `RepairWorkOutcome`, `RepairWorkOptions`, `RepairEvent` (`repairProgress` / `repairComplete`), `RingRepairSnapshot`, `RepairOp`, `RepairReplayResult`.
2. **`packages/sim/src/ring-repairs/steps.ts`:**
   - `resolveFaultTuning(fault, override?)`: scale-driven default effort curves (`solo`: 4 work / 4 s; `party`: 8 work / 6 s; `community`: 12 work / 8 s), tunable per fault (`workPerStep`, `stepDurationS`, `siteRadiusM`, `sequence`).
   - `checkSiteProximity(playerPos, sitePos, circumferenceM, siteRadiusM)`: wrap-safe cylindrical distance check via `deltaPosS` + vertical tolerance.
3. **`packages/sim/src/ring-repairs/log.ts` (+ `index.ts`, `public.ts`, regenerated `packages/sim/src/index.ts`):**
   - `RingRepairLog`, `createRingRepairLog`, `repairWork`, `repairState`, `parseRepairSnapshot`, `replayRepairOps`, `sampleLightWithRepairs`, and `World`-scoped `getRingRepairLog` / `resetRingRepairLog` (via `WeakMap<World, ...>` so `World` itself stays untouched).
   - `repairWork(faultId, amount)` accumulates work clamped to `workNeeded`, refuses forged/unknown ids, non-positive amounts, and already-completed faults (RP1 permanence), updates the compact `RepairSet`, emits `obs.event('ring.repair.completed', ...)`, and fires `repairComplete` strictly once per fault.
   - `performWorkStep(faultId, playerPos, nowS)` enforces site proximity (`too-far`), real ring-time effort cadence (`cooldown`), and ordered multi-step engineering sequences.
   - `exportSnapshot()` / `importSnapshot()` / `parseRepairSnapshot()` provide closed-key JSON local save persistence per `ringKey` without re-firing `repairComplete` on reload.
4. **`packages/sim/src/ring-repairs/ring-repairs.test.ts` (written first, 6 tests):**
   - Work accumulation + local save persistence + unknown/forged fault refusal + cross-ring snapshot rejection.
   - `repairComplete` fires strictly once, updates `RepairSet` permanently, and stays idempotent across save/restore.
   - Real-effort sequenced site actions (proximity enforcement, cooldown enforcement, custom per-fault tuning).
   - Deterministic replay (`replayRepairOps`) producing bit-identical snapshots, outcomes, completions, and `RepairSet`.
   - Headless sim run completing a dead light-segment repair and observing sampled lighting change.
   - Headless sim run completing a stalled shadow-plate repair (`#4935` + `#4936`) and observing `compiledLightFaults` cache invalidation + normal day/night restoration.

## Headless sim light-change verification

Ring: `amber-hollow` (`presets.small`, `light: 'artificial'`, `condition: 'failing'`), dead segment `ls-0` (`segmentIndex: 0`), sampled directly underneath at `absS = 655,360 m`, `u = 0`, local noon `timeS = 28,602.26 s`:

- **Before repair (`repairedMask = 0x0`, `RepairSet` empty):**
  - `sunVisible = 0.063607`, `skyLight = 0.082335`
- **Site work sequence (`performWorkStep` at `fault.site.pos`, `workPerStep = 4`, `stepDurationS = 4 s`):**
  - `t = 100 s`: `isolate-bus` (`4/16`, `completed = false`)
  - `t = 104 s`: `replace-emitter` (`8/16`, `completed = false`)
  - `t = 108 s`: `rebalance-rail` (`12/16`, `completed = false`)
  - `t = 112 s`: `restore-power` (`16/16`, `completed = true`, `repairComplete` fired once, `repairedMask = 0x1`)
- **After repair (`RepairSet = { 'ls-0' }`):**
  - `sunVisible = 0.795087` (`+12.5×`), `skyLight = 0.799185` (`+9.7×`)

### Stalled shadow-plate repair (`#4935` + `#4936` wired end-to-end)

Wired `RingRepairLog.compiledLightFaults(spec)` (version-cached `compileRingFaults`, zero per-frame allocations, automatically invalidated on `repairComplete` / `importSnapshot`) and `sampleLightWithRepairs` directly onto `@arcward/light`'s `lightAtWithFaultsInto`.

Ring: `amber-hollow` (`presets.great`, `light: 'squares'`, `condition: 'failing'`), stalled shadow-plate `sp-1` (`plateState: 'permanent-day'`), sampled at band center `absS = 45,217,992,467 m`, `u = 0`, local midnight `timeS = 324,700.19 s`:

- **Before repair (`RepairSet` empty):** `sunVisible = 1.0`, `skyLight = 1.0` (stuck in permanent daylight at midnight).
- **After 4-step site sequence (`performWorkStep` -> `repairComplete`, `RepairSet = { 'sp-1' }`):** `sunVisible = 0.0`, `skyLight = 0.02` (normal night sky floor restored).

## Checks & measurements

- `@arcward/sim` `lint` (`411` files): `0` errors, `0` warnings.
- `@arcward/sim` `typecheck`: PASS.
- `src/ring-repairs/ring-repairs.test.ts`: `6/6` tests PASS (`1.52 s` test time).
- Off-GPU `pnpm check --browser=none` and final Chromium `pnpm check` (`@arcward/sim:test:browser`) recorded on the latest commit before merge.

# 2026-12-11 — `contract-ring-faults` (#4933)

- **Tool / Model:** Antigravity (`worldgen-terrain`)
- **Task:** `docs/tasks/contract-ring-faults.md` (`Closes #4933`, design `docs/design/55-repairs-you-can-see-from-anywhere.md` — idea G5, *Repairs you can see from anywhere*)
- **Branch:** `antigravity/contract-4933-ring-faults` (off `origin/main` `05cfa965c`)
- **Scope:** Strictly additive Layer-0 `@arcward/core` contract PR (`contract` label); unblocks `worldgen-ring-faults` (#4934), `light-ring-repairs` (#4935), `sim-ring-repairs` (#4936), `collector-ring-repairs` (#4937), and `web-ring-repairs` (#4938). Zero runtime behaviour changes; zero breaking changes.

## What changed

1. **`packages/core/src/ring-faults.ts` (new):**
   - `RingFaultId` (`string`, URL-safe `1..64` chars matching `/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/`)
   - `RingFaultKind` (`'light-segment' | 'shadow-plate' | 'transit-line'`), `RING_FAULT_KINDS`, `RING_FAULT_KIND_IDS`
   - `RingFaultPlateState` (`'permanent-day' | 'permanent-night'`), `RING_FAULT_PLATE_STATES`
   - `RingFaultSpan` (`{ startNorm, lengthNorm, segmentIndex?, plateIndex?, plateState? }`)
   - `RingFaultAccess` (`'foundation' | 'rim' | 'cave' | 'transit' | 'surface'`), `RING_FAULT_ACCESS_KINDS`, `RingFaultSite` (`{ pos: RingPos, access, radiusM? }`)
   - `RingFault` (`{ id, kind, span, workNeeded, site }`)
   - `RepairSet` (`ReadonlySet<RingFaultId>`) and `EMPTY_REPAIR_SET` sentinel
   - Pure validation guards and deterministic compact set helpers (`isRingFaultId`, `isRingFaultKind`, `isRingFaultSpan`, `isRingFaultSite`, `isRingFault`, `isRepairSet`, `createRepairSet`, `parseRepairSet`, `repairSetToArray`, `isRepairSetEmpty`, `isFaultRepaired`, `repairSetEquals`) where absent (`undefined`) and empty `RepairSet` are treated identically.
2. **`packages/core/src/light.ts` (strictly additive):**
   - Preserved `LightSample` unchanged.
   - Added `LightFaultOptions` (`{ faults?: readonly RingFault[]; repairs?: RepairSet }`), `LightEvalInput` (`{ spec, absS, u, timeS, faults?, repairs? }`), and `LightUniformsInput` (`{ spec, timeS, faults?, repairs? }`).
3. **`packages/core/src/index.ts`:**
   - Added `export * from './ring-faults.ts';` so downstream packages import only from `@arcward/core` (per `packages/core/AGENTS.md`).
4. **`packages/core/src/ring-faults.test.ts` (written first):**
   - 9 tests covering unchanged `LightSample` compatibility, optional `repairs?: RepairSet` on `LightEvalInput`/`LightUniformsInput`/`LightFaultOptions`, absent == empty `RepairSet` equivalence, `structuredClone` and JSON array round-tripping, and strict guard validation across all three fault kinds.

## Checks & measurements

- `@arcward/core` lint (`biome check .`): `48` files, 0 errors/warnings.
- `@arcward/core` typecheck (`tsc --noEmit`): PASS.
- `@arcward/core` unit tests (`vitest run`): `18/18` files, `138/138` tests PASS (`623 ms`).
- Full-workspace `pnpm check --browser=none` (`19/19` repo checks in `4.9 s` + `56/56` Turbo tasks across every affected workspace package: `@arcward/core` `18/18`, `@arcward/light` `9/9`, `@arcward/worldgen` `141 passed | 1 skipped (142)`, `@arcward/sim` `94 passed | 1 skipped (95)`, `@arcward/render` `310/310`, `@arcward/collector` `44/44` + dry-run build, `@arcward/web` `330/330`): PASS in `142 s`.
- Note: `packages/core` has no `test:browser` script, so default `pnpm check` (`--browser=changed`) executes `0` browser suites while verifying full-workspace `typecheck`, `lint`, `build`, and `test:node` across all 28 packages.

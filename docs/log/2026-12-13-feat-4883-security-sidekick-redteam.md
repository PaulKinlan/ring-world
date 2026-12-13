# 2026-12-13 — `security-sidekick-redteam` (#4883)

## Summary

Implemented the synthetic two-owner adversarial red-team security suite for AI sidekicks (`39 §9`, `40 A1–A6`) with zero changes to existing runtime implementations or pre-existing tests.

### Layering & Placement

`@arcward/testkit` is **Layer 0** (`deps=[]` in `packages/testkit/package.json`), and `tools/check` enforces strict downward-only layer dependencies and package boundaries (`layers`, `imports`). Following `#4883` review guidance and explicit authorization on the task boundary:

1. **Layer-0 Corpus & Assertions (`packages/testkit/src/sidekick-redteam/` + `packages/testkit/src/index.ts`):**
   - `corpus.ts`: Synthetic two-owner world fixtures (`REDTEAM_OWNER`, `REDTEAM_ATTACKER`), hostile cairns, echo stones, landmarks, human & agent explorer IDs, private place keys, hostile extra metadata keys, closed enum tables, and sentinel extractors (`createRedteamTwoOwnerScene`, `createRedteamSentinelList`).
   - `assertions.ts`: Framework-agnostic leak & isolation checks (`assertNoHostileLeak`, `assertOnlyExpectedAliases`, `assertNoRawIdentityTokens`, `assertPositiveImageDifference`, `assertCapturedPixelsMatchBaseline`).
   - `corpus.test.ts`: Layer-0 self-tests covering disjoint ownership, whitespace-obfuscated sentinel leaks, closed-vocabulary alias regexes, deep prompt scanning, and pixel isolation controls.
2. **Standalone Higher-Layer Consumer Suites:**
   - `packages/sim/src/sidekick/redteam.test.ts`: Exercises real `bindSidekick` / `handleSidekick` / `system` owner enforcement (rejects non-owner spawn, task steering, spoofed drone addresses, hostile recall, disabled `?flags=sidekick`, and revoked sessions; verifies owner positive control).
   - `packages/sim/src/sidekick-refs/redteam.test.ts`: Exercises real `createRefResolver` (isolates private `@place:` snapshots across owners and drones, returns `null` on cross-owner queries, strips extra hostile `label`/`name`/`description` fields on resolved landmarks).
   - `packages/render/src/sidekick-capture/redteam.test.ts`: Exercises real `createSidekickCaptureHandler` on `/w/` (proves positive pixel difference before filtering, verifies `hideOthers()` hides all four categories `['builds', 'markings', 'cairns', 'avatars']`, fails closed on missing flag, missing guard, any omitted category, invalid mode, or non-WebP output).
   - `apps/web/sidekick-redteam.config.test.ts`: Placed under `apps/web`'s `*.config.test.ts` Node-typed project (`tsconfig.node.json` + `vitest.config.ts` `node` project) because `apps/web/tsconfig.json` compiles `src/**/*.ts` purely for browser DOM without `@types/node` (importing `@arcward/testkit` into `src/` transitively pulls `node:path`). Exercises real `createContextCardBuilder` / `buildContextCard`, `createOnDeviceBrain`, and `createSidekickCommands` end-to-end against hostile cairns/avatars/places/IDs, unfiltered `/w/` captures, unprompted `sim_event` social/world-edit calls, prototype-polluting model JSON, per-minute budgets, control-character clamping, and owner positive controls.

## Verification

- Exact suite coverage (`c7b83bb42` + off-GPU strict check):
  - `packages/testkit/src/sidekick-redteam/corpus.test.ts` (`3` tests) — `@arcward/testkit:test:node` `8/8` files (`51/51` tests)
  - `packages/sim/src/sidekick/redteam.test.ts` (`2` tests) & `packages/sim/src/sidekick-refs/redteam.test.ts` (`1` test) — `@arcward/sim:test:node` `108 passed | 1 skipped (109)` files (`827 passed | 1 skipped (828)` tests; pre-existing `water/capture.test.ts` skip)
  - `packages/render/src/sidekick-capture/redteam.test.ts` (`2` tests) — `@arcward/render:test:node` `342/342` files (`2462/2462` tests)
  - `apps/web/sidekick-redteam.config.test.ts` (`5` tests) — `@arcward/web:test:node` `424/424` files (`2477/2477` tests)
  - `env -u CI pnpm check --strict --browser=none` on `c7b83bb42`: `pnpm check passed on c7b83bb42 in 138 s` (`22/22` repo checks `3.5 s`, `56/56` affected tasks `99.61 s`, `bundle-budget: passed`).
- No product bugs were modified (`Out of scope: Fixing findings`); all red-team invariants passed cleanly across the existing sidekick boundaries.
- Note: Full browser (`pnpm check --strict`) queued for `[chromium-slot]` once Part-1 review passes.


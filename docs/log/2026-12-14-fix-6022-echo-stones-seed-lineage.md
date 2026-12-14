# 2026-12-14 — Fix: ancient echo stones seed from the generator lineage (#6022)

**Owner:** `[antigravity opus-5.5-high]`
**Issue:** #6022 (follow-up to #5923 / `PR #6021`) · decision `2026-12-13-launch-keeps-todays-worlds`

## Scope

- `apps/web/src/echo-stones/ancient-seed.ts` and its test.
- One additive re-export in `packages/worldgen/src/context/public.ts` (`worldgenSeedSalt`, `worldgenRootSeed`), so apps use the same lineage rule worldgen does instead of copying it.
- This log.

## Problem

`seedAncientEchoStones` hashed `(spec.seed, spec.gen)`, so switching `GEN_VERSION` from `1-dev` to `1` at launch would have moved and rewritten the ancient echo stones even though `PR #6021` keeps every worldgen world identical.

## Change

The seeder hashes `(spec.seed, worldgenSeedSalt(spec.gen))`. For `1-dev` the salt is `1-dev`, so today's stones are unchanged; `1` maps to the same salt; a future `2` / `2-dev` gets new stones.

## The collector jump gate needs no change

#6022 also listed `apps/collector/src/mcp/v9-orbital-shared-transit.ts:382` (`hashSeedString(spec.seed, targetRingKey ?? ringKey)`). On inspection that input is not a canonical `gen:seed:hash` ring key:

- `ringKey` and `targetRingKey` there are ring slugs, validated to contain no `:`.
- `spec.seed` comes from the ring's name.

So the gate bearing never depended on the generator label. Its web twin, `apps/web/src/webmcp/orbital-transit-caves.ts:161`, is passed `address.ring` (a slug) and is the same. Recorded on the issue as a correction to my original report.

## Tests

- `ancient-seed.test.ts`: on `amber-reach`, `gen: '1'` places exactly the stones `gen: '1-dev'` places (positions, timbre, cadence, phrase, ids, sequence numbers), and `gen: '2'` places different ones.
- Mutation check: with the old `hashSeedString(seed, spec.gen)` line restored, the new test fails.

## Verification

- `pnpm check --strict --browser=none`: recorded on the pull request.

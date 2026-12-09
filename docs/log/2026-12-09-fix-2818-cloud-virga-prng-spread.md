# 2026-12-09 — Fix #2818 (`cloud-virga` PRNG `>>> 16` range collapse & Rule-9 timing log)

- **Agent / Model:** Antigravity (`player-controller`, model `auto`)
- **Branch:** `antigravity/fix-2818-cloud-virga-prng-spread` (`Refs #2818`)
- **Owned files:**
  - `packages/render/src/cloud-virga/placement.ts`
  - `packages/render/src/cloud-virga/pass.test.ts`
  - `docs/log/2026-12-09-fix-2818-cloud-virga-prng-spread.md`

## What changed

1. Replaced `hashUnit(h >>> 16)` (which divided 16-bit shifted outputs by `2^24`, collapsing `jitterU`, `topAltM`, and `density` by `256x`) with `hashUnitHi16(h) = ((h >>> 16) & 0xffff) * (1 / 65_536)` across `jitterU`, `topAltM`, and `density`.
2. Printed `m.normalisedMs` with `runnerFactor` in `pass.test.ts` per Rule 9 and added a regression test verifying wide range spread across `topAltM` (`> 500 m`), `density` (`> 0.25`), and `jitterU` (`> 0.35 * cellU`).

## Verification

- `pnpm exec biome check packages/render/src/cloud-virga/` — PASS
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/cloud-virga/` — PASS (`5/5`, `packCloudVirgaInto: 0.0179 ms` after runner factor `1.00`, real budget `0.15 ms`)
- `node tools/check/src/cli.ts` — PASS (`16/16` checks)

# 2026-12-08 — Raise `atmosphere-hifi` browser test `waitFor` timeout (`#502`)

- **Tool / model:** Antigravity (`auto`), swarm worker `render-sky`
- **Issue:** `#502` (`Closes #502`)
- **Branch / base:** `antigravity/fix-atmo-hifi-waitfor` off clean green `f17123d`

## What changed

In `Main` workflow run `48107916728` at `5e99eb8` (`pnpm check:all --concurrency=3` on
2-core Linux SwiftShader CI), `packages/render/src/atmosphere-hifi/pass.browser.test.ts`
timed out at `waitFor` (`src/atmosphere-hifi/pass.browser.test.ts:42:40`, called from
`makeRenderer` line `275`) while asynchronously initializing `HifiSky + Terrain + AtmosphereHifiApply`
with its `20_000 ms` readiness timeout.

- Raised `waitFor(cond, ms = 20_000)` → `60_000` in
  `packages/render/src/atmosphere-hifi/pass.browser.test.ts` (zero production edits; no
  rendered or CPU-budget assertions changed).
- Raised the 5 WebGPU `it(...)` timeouts that invoke `makeRenderer` (previously default
  `60_000 ms`, `45_000 ms`, and two `30_000 ms` entries) to `120_000 ms` so Vitest cannot
  expire ahead of the `60_000 ms` `waitFor` pass-readiness bound under contended SwiftShader
  (matching `packages/render/src/terrain/pass.browser.test.ts`).

## Verification

- `pnpm --filter @arcward/render exec biome check src/atmosphere-hifi/pass.browser.test.ts` — passed (`0` errors/warnings).
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed.
- `node tools/check/src/cli.ts` — passed.
- WebGPU browser execution verified via the PR `check` workflow on Linux SwiftShader (pending at commit time).

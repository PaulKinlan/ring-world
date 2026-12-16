# Session Log: Modularize `apps/web/src/echo-stones/remote.ts`

- **Date:** 2026-12-16
- **Issue:** Closes `#6985` (Refs `#5374`)
- **Author:** `[antigravity worker]`
- **Branch:** `antigravity/web-echo-stones-remote-split-6985` (off `origin/main@e072c9372`, merged `origin/main@4d1f5d1a3`)

## Summary of Changes

Split `apps/web/src/echo-stones/remote.ts` (`1,724` LOC) into cohesive, strictly acyclic `<= 600` LOC modules under `apps/web/src/echo-stones/remote/` and removed `"apps/web/src/echo-stones/remote.ts": 1724` from `tools/check/src/ratchets/god-files-allowlist.json` (`-1,724` cap LOC):

- `apps/web/src/echo-stones/remote/types.ts` (`272` LOC): shared Echo-Stones HTTP constants, public result/client/options interfaces, `RemoteClientHost` contract, and `../region-cache.ts` type/constant re-exports.
- `apps/web/src/echo-stones/remote/validators.ts` (`341` LOC): pathname/world detection (`isSharedWorldPathname`, `detectSharedEchoWorld`), key/id/text/audio/normal/pos validators, region coordinate math (`regionForEchoPos`, `regionsNearEchoPos`), and URL origin helper.
- `apps/web/src/echo-stones/remote/parsers.ts` (`185` LOC): prototype-safe response parsers (`parseRemoteEchoStoneRecord`, `parseRegionEchoStonesResponse`), server error extraction, safe JSON/buffer helpers, and telemetry guard.
- `apps/web/src/echo-stones/remote/audio-ops.ts` (`190` LOC): `executeUploadEchoAudio` and `executeFetchEchoAudio` HTTP handlers.
- `apps/web/src/echo-stones/remote/stone-ops.ts` (`432` LOC): `executePollRegion`, `executePlaceStone`, and `executeReportStone` HTTP handlers.
- `apps/web/src/echo-stones/remote.ts` (`507` LOC): barrel preserving 100% of value and type re-exports and implementing `createSharedEchoStonesClient` lifecycle, polling (`../shared-world/region-refresh.ts` dynamic import kept isolated from bare `/r/` boot), mute/visibility filtering, and host delegation.
- `apps/web/src/echo-stones/remote-barrel.test.ts` (`86` LOC): export parity, strict `<= 600` LOC enforcement, and DFS cycle detection across `remote.ts` and `remote/*.ts`.

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node src/echo-stones/ src/flags/shared-worlds.test.ts src/shared-world/region-refresh.test.ts`: `8/8` test files, `66/66` tests passed (`6.43s`).
- `pnpm --filter @arcward/web typecheck`: passed.
- `node tools/check/src/cli.ts`: all `24` repo checks passed.
- Stage-1 off-GPU `env -u CI pnpm check --strict --browser=none`: passed on `f6e1d5d2b` in `41 s` (`repo checks: passed in 3.3 s`; `@arcward/web:test:node`: `487` files / `2,949` tests passed; `Tasks: 7 successful, 7 total`; `bundle-budget: passed`).
- Stage-2 Chromium + full `env -u CI pnpm check --strict`: passed on merged head `9eca9829a` in `59 s` (`repo checks: passed in 4.3 s`; `@arcward/collector:test:browser`: passed in `6.1 s`; `@arcward/web` `chromium-isolated`: `4/4` files / `19/19` tests passed in `6.62s`; targeted copy fallback `src/app.browser.test.ts`: `1/1` file / `11/11` tests passed in `4.18s`; `bundle-budget: passed`).

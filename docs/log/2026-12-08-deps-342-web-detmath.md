# Refs #342: Add `@arcward/detmath` workspace dependency to `@arcward/web`

- **Date:** 2026-12-08
- **Tool / model:** Antigravity (`auto`)
- **Issue:** #342 (prep `dependencies` PR)
- **Branch:** `antigravity/deps-342-web-detmath`
- **Contracts changed:** None. No external packages added or updated.

## Changes
- `apps/web/package.json` & `pnpm-lock.yaml`: declared the internal workspace link `"@arcward/detmath": "workspace:*"` on `@arcward/web` (layer 7 -> lower layer) so the upcoming `#342` part-2 feature PR (after PR #408 merges) can call `getDetmathWasmModules()` / `seedDetmathWasmModules()` directly across worker startup without pulling `@arcward/worldgen` into the boot path.

## Verification
- `pnpm install --frozen-lockfile --offline` passed (`Lockfile is up to date, resolution step is skipped`), adding strictly the 3-line `apps/web` importer entry in `pnpm-lock.yaml` (no external/platform-optional entries modified; avoided plain `pnpm install --offline` on macOS which pruned `@cloudflare/workerd-linux-64@1.20261113.1`).
- `node tools/check/src/cli.ts`: PASS.

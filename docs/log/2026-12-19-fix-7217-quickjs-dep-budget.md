# Fix #7217: Narrow QuickJS dependency-budget exception for apps/web

- Date: 2026-12-19
- Actor: `[antigravity]`
- Issue: `#7217` (unblocks `#7211` / `#7193` and `#7196`)

## What changed
- Added `APPROVED_MEMBER_DEPS` in `tools/check/src/ratchets/dependency-budget.ts` allowing only exact `0.32.0` pins for `@jitl/quickjs-wasmfile-release-sync` and `quickjs-emscripten-core` in `apps/web/package.json` `dependencies`.
- Added unit tests in `tools/check/src/ratchets/dependency-budget.test.ts` verifying acceptance of those two exact `0.32.0` pins in `apps/web/package.json` `dependencies` and rejection of version ranges/drifts, other packages, other dependency sections, root manifests, and other workspace members.
- Recorded Paul's ratification (2026-12-19) in `docs/decisions/2026-12-19-quickjs-wasm-dep-exception.md`.

## Checks
- Ran `CI=true pnpm check` in `/tmp/arcward-wt-decisions-ratchets` against latest `origin/main`.

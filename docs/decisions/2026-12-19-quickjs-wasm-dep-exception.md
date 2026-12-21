# Narrow QuickJS WebAssembly dependency-budget exception for apps/web

- Status: accepted
- Date: 2026-12-19
- Decided by: Paul (2026-12-19)

## Context
Design 77 §6 (`docs/design/77-sidekick-building.md`) and task `dependency-quickjs-wasm`
(`#7193`, PR `#7211`) require running model-generated layout scripts inside a dedicated worker
under our CSP (`script-src 'self' 'wasm-unsafe-eval'`), which forbids host JS `eval`.
`tools/check/src/ratchets/dependency-budget.ts` previously rejected every non-workspace
dependency outside root `devDependencies`, blocking `#7211` and `#7196` (reported in `#7217`).

## Decision
Approve a narrow, exact-pinned `0.32.0` dependency-budget exception in `apps/web/package.json`
(`dependencies` only) for:
- `@jitl/quickjs-wasmfile-release-sync`: `0.32.0`
- `quickjs-emscripten-core`: `0.32.0`

Both packages are lazy-loaded only inside the dedicated layout-sandbox worker behind
`?flags=sidekick-build` (requiring `?flags=sidekick`), so bare `/` and default boot pay zero
bytes.

## Consequences
- `tools/check/src/ratchets/dependency-budget.ts` allows only those two exact `0.32.0` pins
  in `apps/web/package.json` `dependencies`. Any version bump, range specifier, other package,
  other manifest section, or other workspace member continues to fail the ratchet.
- Unblocks `#7211` (`#7193`) and downstream `#7196` (`web-layout-sandbox`).
- Any future version upgrade or change to this exception requires an explicit dependency
  review PR updating both this record and `dependency-budget.ts`.

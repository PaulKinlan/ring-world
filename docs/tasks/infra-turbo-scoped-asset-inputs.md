---
id: infra-turbo-scoped-asset-inputs
title: "Scope assets/surfaces and assets/models out of root turbo.json globalDependencies"
milestone: M4
wave: 33
package: tools/check
owns:
  - turbo.json
  - apps/web/turbo.json
  - packages/render/turbo.json
depends_on: []
critical_path: false
size: S
design: [05-architecture.md, 08-performance-and-observability.md, 09-parallel-development.md]
---

## Goal

Stop binary texture and 3D model edits from invalidating the Turbo cache across all 28 workspace packages (umbrella `#5419`, Wave A). Move `assets/surfaces/**` and `assets/models/**` out of root `turbo.json` `globalDependencies` into strictly the package-level `turbo.json` task inputs of `@arcward/web` (`apps/web/turbo.json`) and `@arcward/render` (`packages/render/turbo.json`), in its own isolated root-config PR (`dependencies` label per `AGENTS.md` Rule 5).

## Consumes

- `turbo.json` (root `globalDependencies`, `tasks.test`, `tasks.test:node`, `tasks.test:browser`, `tasks.build`)
- `apps/web/turbo.json` (`extends: ["//"]` and `tasks.test*` / `tasks.build` `inputs`)
- `packages/render/package.json` (existing scripts: `typecheck`, `lint`, `test`, `test:node`, `test:browser`, `build`)
- `tools/models/turbo.json` and `tools/surfaces/turbo.json` (verify whether they already declare `$TURBO_ROOT$/assets/...` inputs)

## Produces

- `turbo.json`:
  - `globalDependencies` no longer lists `"assets/surfaces/**"` or `"assets/models/**"` (removed or emptied if no other global asset globs remain)
- `apps/web/turbo.json`:
  - `tasks.test.inputs`, `tasks.test:node.inputs`, `tasks.test:browser.inputs`, and `tasks.build.inputs` explicitly include `"$TURBO_ROOT$/assets/surfaces/**"` and `"$TURBO_ROOT$/assets/models/**"`
- `packages/render/turbo.json` (new package Turbo config extending `"//"`):
  - `tasks.test.inputs`, `tasks.test:node.inputs`, and `tasks.test:browser.inputs` explicitly include `"$TURBO_ROOT$/assets/surfaces/**"` and `"$TURBO_ROOT$/assets/models/**"` alongside default package inputs (`"$TURBO_DEFAULT$"` or explicit root-matching globs)

## Steps

1. Audit `tools/models/turbo.json`, `tools/surfaces/turbo.json`, `tools/bench/turbo.json`, and `apps/collector/turbo.json` (read-only) to confirm no other package silently relies on root `globalDependencies` for `assets/surfaces/**` or `assets/models/**` (if any other package does, file a `found` issue rather than expanding `owns`).
2. Remove `"assets/surfaces/**"` and `"assets/models/**"` from `globalDependencies` in root `turbo.json`.
3. Add `"$TURBO_ROOT$/assets/surfaces/**"` and `"$TURBO_ROOT$/assets/models/**"` to `test`, `test:node`, `test:browser`, and `build` `inputs` in `apps/web/turbo.json`.
4. Create `packages/render/turbo.json` with `"$schema": "https://turborepo.com/schema.json"`, `"extends": ["//"]`, and `test`, `test:node`, `test:browser` inputs preserving root task globs plus `"$TURBO_ROOT$/assets/surfaces/**"` and `"$TURBO_ROOT$/assets/models/**"`.
5. Validate with `pnpm exec turbo run test:node --dry=json` before and after touching a dummy/simulated input check (or inspecting `globalCacheInputs` and per-package `inputs` in `--dry=json`):
   - Confirm `packages/core`, `packages/worldgen`, `packages/sim`, `packages/audio`, `apps/collector`, etc. do NOT include `assets/surfaces/**` or `assets/models/**` in their task hashes.
   - Confirm `@arcward/web` (`build`, `test*`) and `@arcward/render` (`test*`) DO include `assets/surfaces/**` and `assets/models/**` in their task hashes.
6. Run `pnpm check --strict` (note: editing root `turbo.json` triggers a full workspace check via `ROOT_INPUTS`, which validates the entire DAG end-to-end). Label PR with `dependencies` per `AGENTS.md` Rule 5.

## Definition of done

- Root `turbo.json` `globalDependencies` no longer contains `assets/surfaces/**` or `assets/models/**`.
- `apps/web/turbo.json` and `packages/render/turbo.json` both declare `$TURBO_ROOT$/assets/surfaces/**` and `$TURBO_ROOT$/assets/models/**` on their test/build inputs.
- `pnpm exec turbo run build test:node --dry=json` verifies zero invalidation of non-render/non-web packages when assets change, while `@arcward/web` and `@arcward/render` hashes still track asset changes.
- `pnpm check --strict` passes cleanly; dry-run hash verification recorded in `docs/log/YYYY-MM-DD-infra-turbo-scoped-asset-inputs.md`.

## Out of scope

- Modifying `ROOT_INPUT_PREFIXES` in `tools/check/src/run-check.ts` (`infra-check-affected-tests-and-cache`).
- Updating `docs/ops/cloudflare.md` (`infra-hosting-static-headers`).
- Offloading assets to R2 (`infra-r2-media-and-sourcemaps-offload`).

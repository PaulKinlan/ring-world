# 2026-12-14 — `chore(deps)`: Remove unused `@cloudflare/workers-types` devDependency (`#6283`)

- **Branch:** `antigravity/deps-6283-remove-workers-types`
- **Issue:** `#6283` (`Closes #6283`)
- **Author:** `[antigravity wave40-builder]`

## What Was Done

1. Confirmed `@cloudflare/workers-types` had zero remaining runtime or tsconfig consumers after `apps/collector` moved to `apps/collector/src/cloudflare-bindings.d.ts`, with the sole reference remaining in `packages/ringspec/src/workerd.test.ts:130`.
2. Removed `"@cloudflare/workers-types": "5.20261118.1"` from root `package.json` (`11 -> 10` root third-party `devDependencies`).
3. Regenerated `pnpm-lock.yaml` cleanly via `node tools/check/src/gvs-install.ts --isolated --no-frozen-lockfile --lockfile-only --offline`, dropping `@cloudflare/workers-types@5.20261118.1` and updating `wrangler@4.164.0(@types/node@22.20.5)` while retaining all Linux CI optional binaries (`@cloudflare/workerd-linux-*`, etc.).
4. Updated `packages/ringspec/src/workerd.test.ts` to verify `@arcward/ringspec` compatibility under `"customConditions": ["workerd"]` using `types: ['node', '@webgpu/types']` (matching `apps/collector`'s workerd setup without `@cloudflare/workers-types`).

## Verification

- `node tools/check/src/cli.ts --skip-bundle-budget`: all 24 repo checks (including `lockfile` and `no-model-names`) passed.
- `packages/ringspec/src/workerd.test.ts`: verified real `workerd` execution parity and `"customConditions": ["workerd"]` `tsc --noEmit` without `@cloudflare/workers-types`.
- Full Stage 1 / Stage 2 `pnpm check --strict` scheduled after `[chromium-slot]` clears `#6261`.

# 2026-12-13 — Fix `#5773`: include `breadcrumbs` & `resource-errors` in `MAIN_BOOT_SHELL_RE`

## Summary

Updated `MAIN_BOOT_SHELL_RE` in `apps/web/vite.config.ts` so `packages/obs/src/breadcrumbs.ts` (`#5508`) and `packages/obs/src/resource-errors.ts` (`#5506`) bundle cleanly into the consolidated `boot-shell` chunk instead of emitting separate `<link rel="modulepreload">` fragments that exceed `apps/web/dev/worklet-dist.test.ts`'s `<= 10` preload budget.

## Changes

- **`apps/web/vite.config.ts`**: Added `breadcrumbs` and `resource-errors` to the `obs/src/` alternation inside `MAIN_BOOT_SHELL_RE` (leaving `gpu.ts`, `worker-hooks.ts`, and `unclean-exit/*` excluded).
- **`apps/web/vite.config.test.ts`**: Added unit assertions confirming `packages/obs/src/breadcrumbs.ts` and `packages/obs/src/resource-errors.ts` match `boot-shell` while `packages/obs/src/gpu.ts` stays excluded.

## Verification

- `env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` recorded on the PR.

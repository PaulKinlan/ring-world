# 2026-12-13 — Fix #5724: Cross-Worktree GVS Install Reader-Writer Guard

## Issue

- Closes `#5724` (`[found] pnpm enableGlobalVirtualStore concurrent install mutates shared links directory mid-import (ERR_MODULE_NOT_FOUND)`).

## Root Cause

`pnpm-workspace.yaml` enables `enableGlobalVirtualStore: true` (`docs/design/73-lean-zero-dep-build-and-worktree-architecture.md`) so local worktrees share one host-wide virtual store (`<storeDir>/links`) rather than duplicating native binaries per checkout.

Inspecting `pnpm@10.28.0`:
- When `CI` is unset and `enableGlobalVirtualStore: true`, `pnpm` sets `virtualStoreDir = path.join(storeDir, "links")` and re-links directories in-place without cross-process locking. Running `pnpm install` in one worktree while another worktree imports ESM modules under Vitest/Node/Vite can trigger transient `ERR_MODULE_NOT_FOUND` failures (e.g. `rolldown/dist/shared/binding-*.mjs`).
- Passing `--config.enable-global-virtual-store=false` overrides `pnpm-workspace.yaml` directly (`pnpm --config.enable-global-virtual-store=false config get enable-global-virtual-store` -> `false`), isolating the install to `<checkout>/node_modules/.pnpm` so `<storeDir>/links` is never mutated.

## Changes

1. **`tools/check/src/gvs-install.ts`** (`<= 600` LOC, zero third-party deps):
   - `withGvsStoreAccess('read' | 'write', options, run)`: cross-worktree reader-writer gate backed by atomic `O_CREAT | O_EXCL` lockfiles (`./check-slots.ts` in `ARCWARD_CHECK_SLOT_DIR`), with dead-PID and stale-lease reclamation, shared deadline across gate + reader draining, nested reader re-entrancy (`ARCWARD_GVS_READER_HELD=1`), and `ARCWARD_GVS_LOCK=0|off|false|none` opt-out.
   - `resolveInstallIsolation` & `buildSafeInstallPlan`: automatically selects `isolated` mode (`--config.enable-global-virtual-store=false`, zero wait) when `--isolated`, `CI=true`, `ARCWARD_INSTALL_ISOLATED=1`, or `cwd` resolves inside `os.tmpdir()` (e.g. `/tmp/verify-*`), and selects `shared` mode (exclusive `gvs-install-gate` draining active `gvs-reader-*` locks) for persistent worktrees. Always spawns `pnpm` with `shell: false` and rejects control characters in argv.
   - `runSafePnpmInstall` & CLI (`node tools/check/src/gvs-install.ts`): forwards signals cleanly (`SIGINT`/`SIGTERM`), logs clear wait status with `--isolated` hint, and supports `--dry-run`.
2. **`tools/check/src/run-check.ts`**:
   - Wraps Phase 2 (`withRenderSlot` + Phase 2a Node/build + Phase 2b browser tests) in `withGvsStoreAccess('read', ...)` and propagates `ARCWARD_GVS_READER_HELD=1` into child processes, protecting every `pnpm check` against concurrent shared GVS installs while keeping parallel checks completely non-blocking against each other.
3. **`tools/check/src/gvs-install.test.ts`**:
   - Unit + end-to-end child-process tests verifying concurrent readers, reader draining before exclusive writes, reader blocking during active writes, dead-PID & expired-lease reclamation, nested reader re-entrancy, isolation resolution (`CI`, `os.tmpdir()`, flags), argv validation, and live process serialization vs immediate isolated execution.
4. **Docs:** Added `docs/ops/worktree-install.md` and updated `tools/check/AGENTS.md`.

## Verification

- Targeted tests (`@arcward/tool-check`): `gvs-install.test.ts` (`6/6`), `render-slot.test.ts` (`2/2`), `run-check.test.ts` (`15/15`) — `23/23` passed in `1.37 s`.
- Repo static checks (`node tools/check/src/cli.ts --skip-bundle-budget`): `22/22` passed (including `layers`, `imports`, `dead-code`, `max-loc`, `pr-quality-guards`).
- Off-GPU strict check (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): recorded on PR comment.

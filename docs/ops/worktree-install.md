# Multi-Worktree `pnpm install` & Global Virtual Store (GVS) Safety

`pnpm-workspace.yaml` sets `enableGlobalVirtualStore: true` (`docs/design/73-lean-zero-dep-build-and-worktree-architecture.md`) so parallel git worktrees share one host-wide virtual store (`<pnpm-store>/v10/links`) instead of duplicating native binaries (`workerd`, `esbuild`, `sharp`, `@biomejs/biome`) per checkout.

## Why concurrent installs can break running tests (#5724)

When `enableGlobalVirtualStore` is active (`CI` unset), `pnpm@10.28.0` sets `virtualStoreDir` to `<storeDir>/links` and re-links package directories in place without cross-process locking. If Worktree B runs plain `pnpm install` while Worktree A is running Vitest/Node/Vite against the same shared `links/` tree, Worktree A can hit a transient `ERR_MODULE_NOT_FOUND` (for example inside `rolldown/dist/shared/`) mid-import.

## Safe install wrapper (`tools/check/src/gvs-install.ts`)

Plain `pnpm install --frozen-lockfile` (including fleet and worktree bootstrap) now takes the same writer gate automatically (#5893). The root `.pnpmfile.cjs` checks pnpm's effective GVS setting and waits in `preResolution`, before linking. The lease lasts until pnpm exits. This does not require `node_modules` or lifecycle scripts. Keep the hook enabled; older checkouts without it must still use the wrapper. All checkouts sharing the store need the same lock directory.

Use the wrapper for explicit isolation, custom wait limits or older checkouts:

```bash
# Persistent worktree (keeps shared GVS disk savings; waits for active `pnpm check` runs to finish)
node tools/check/src/gvs-install.ts --offline --frozen-lockfile

# Ephemeral checkout (e.g. /tmp/verify-*) or immediate non-blocking install while checks run elsewhere
node tools/check/src/gvs-install.ts --isolated --offline --frozen-lockfile

# Updating pnpm-lock.yaml in a dependency PR without waiting on other worktrees
node tools/check/src/gvs-install.ts --isolated --no-frozen-lockfile

# Running an arbitrary standalone package/Vitest command under the shared GVS reader lock (#6206)
node tools/check/src/gvs-install.ts --read -- pnpm --filter @arcward/web exec vitest run src/shared-edits/player-tools.browser.test.ts
```

### How coordination works

1. **Readers (`pnpm check`, `pnpm test*`, `pnpm build`, Vitest browser runs, and `--read`):**
   - `tools/check/src/run-check.ts`, `tools/check/src/dag/runner.ts` (`pnpm test`, `pnpm test:node`, `pnpm test:browser`, `pnpm build`, `pnpm golden:update`), and `node tools/check/src/gvs-install.ts --read -- <cmd...>` register a private `gvs-reader-<token>-0.lock` marker under `gvs-install-gate` inside `ARCWARD_CHECK_SLOT_DIR` and pass `ARCWARD_GVS_READER_HELD=1` to child processes.
   - Workspace package scripts use `node ../../tools/check/src/run-vitest.ts` in place of `vitest` (#7158, #7163). This holds a reader from before Vitest starts until it exits, reusing an inherited reader under the DAG. Filters work as usual: `pnpm --filter @arcward/ui test:node src/panels/perf-hud`. For `exec vitest` or the remaining core scripts (#7171), use the `--read` example above to guard startup too.
   - Direct Vitest browser runs (`pnpm --filter @arcward/web exec vitest run ...`) also automatically acquire the same `gvs-reader-<token>-0.lock` inside `@arcward/testkit`'s `resilientPlaywright` provider before importing `playwright` (retrying transient mid-relink misses if needed) and release it when the browser provider closes (#6206).
   - Multiple worktrees running checks or tests continue running concurrently with zero reader-vs-reader contention.
2. **Shared GVS writers (direct installs or `--shared` / wrapper default in persistent worktrees):** The wrapper sets `ARCWARD_GVS_WRITER_HELD=1` for its child so the hook does not wait on its parent. In either path `tools/check/src/gvs-install.ts` acquires `gvs-install-gate` exclusively, drains all active `gvs-reader-*` markers (automatically reclaiming dead PIDs or expired leases), and runs `pnpm install` without racing any active check or concurrent install.
3. **Isolated writers (`--isolated`, `CI=true`, `ARCWARD_INSTALL_ISOLATED=1`, or any checkout under `os.tmpdir()`):** Passes `--config.enable-global-virtual-store=false` (and `CI=true` unless `--no-frozen-lockfile` / `--frozen-lockfile=false` is requested) so `pnpm` writes only to that checkout's local `node_modules/.pnpm` and never mutates the host `<storeDir>/links` directory — zero cross-worktree wait required.

### Direct `pnpm` equivalent (when invoking `pnpm` outside the wrapper)

For disposable verification directories (`/tmp/verify-*`) or installs while another worktree is running checks:

```bash
CI=true pnpm --config.enable-global-virtual-store=false install --offline --frozen-lockfile
```

### Environment overrides

| Variable | Effect |
| --- | --- |
| `ARCWARD_GVS_LOCK=0` (`off`/`false`/`none`) | Disables cross-worktree GVS locking in both `run-check.ts` and `gvs-install.ts`. |
| `ARCWARD_INSTALL_ISOLATED=1` | Defaults `gvs-install.ts` to `--isolated` mode (local `node_modules/.pnpm`). |
| `ARCWARD_CHECK_SLOT_DIR` | Shared lock directory used by check slots, render slots, and the GVS install gate. |

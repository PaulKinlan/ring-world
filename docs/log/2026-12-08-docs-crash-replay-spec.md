# 2026-12-08: Task spec for `#181` (`sim-crash-replay`) and telemetry privacy question

- **Agent:** `[antigravity hydrogen-l-tf-xhigh]` (`worldgen-terrain`)
- **Ref:** `#181` (*Idea: Deterministic 30-Second Input-Ring Crash Replays for Error Reports*)
- **Branch:** `antigravity/docs-crash-replay-spec`

## What I did

1. Audited existing simulation, observability, privacy, and collector code on `origin/main` (`c524a9a`):
   - Verified `InputState` / `INPUT_BUTTONS` (`packages/core/src/layouts/input-snapshot.ts`), `stepWorld` (`packages/sim/src/core/sim.ts`), `MainToSim` (`packages/core/src/messages.ts`), `startSimWorker` (`packages/sim/src/worker.ts`), `startHub` (`packages/obs/src/hub.ts`), and `watchUncleanExit` (`packages/obs/src/unclean-exit/watch.ts`).
   - Found two important constraints before implementation starts:
     1. `docs/design/32-telemetry-privacy.md:27` explicitly lists `"input recordings, session replay"` under *"Never collected"*.
     2. `apps/collector/src/routes/obs.ts:16` truncates `d` payloads on `obs` errors/events at `MAX_DATA = 4096` bytes (`OBS_MAX_BATCH_BYTES = 65536`).
2. Authored [`docs/tasks/sim-crash-replay.md`](../tasks/sim-crash-replay.md) sizing the `30 s × 60 Hz` (`1,800`-tick) zero-alloc quantized ring buffer (`CRASH_REPLAY_MAX_ENCODED_BYTES = 3584` so `d.replay` fits cleanly inside `MAX_DATA = 4096`), isolating an additive `contract` PR (`exportCrashReplay` / `crashReplay`) followed by `packages/sim` (`PR 1/2`) and `?flags=crash-replay` wiring (`PR 2/2`).
3. Logged the open policy choice for Paul in [`docs/questions/2026-12-08-crash-replay-telemetry.md`](../questions/2026-12-08-crash-replay-telemetry.md) with 3 clickable options and option `(a)` recommended (dev/preview opt-in only behind `?flags=crash-replay`, keeping production privacy strict).

## Verification

- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`)
- `pnpm -s tasks`: pass (`sim-crash-replay` validates cleanly with no missing dependency or cycle)
- `pnpm exec biome check .`: pass

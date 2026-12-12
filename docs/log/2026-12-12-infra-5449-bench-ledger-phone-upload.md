# 2026-12-12 — Infra Wave 34: Commit-by-Commit Perf Ledger & `/bench/phone/` Upload (`#5449`)

Task: [docs/tasks/infra-bench-commit-ledger-and-phone-upload.md](../tasks/infra-bench-commit-ledger-and-phone-upload.md)
Issue: [#5449](https://github.com/PaulKinlan/ring-world/issues/5449) (`Refs #5421`, `Refs #5376`)
Depends on: `#5448` (closed via `PR #5483`, merged in `bc39b44ef`)

## What Was Built

### 1. Commit-by-Commit Synthetic Perf Ledger (`tools/bench/src/ledger/`)

- [tools/bench/src/ledger/schema.ts](../../tools/bench/src/ledger/schema.ts) (`103` LOC): Defines `PassTiming` (`{ p50, p95 }`) and `PerfLedgerEntry` (`v: 1`, `commit`, `recordedAt`, `hostClass`, `adapter`, `isSoftwareAdapter`, `gpuPassesMs`, `frameTotalMs`, optional `bundleGzipKb` and `watVsTsRatio`), plus strict prototype-pollution-guarded validation (`validateLedgerEntry`).
- [tools/bench/src/ledger/store.ts](../../tools/bench/src/ledger/store.ts) (`63` LOC): Implements append-only NDJSON storage (`appendLedgerEntry`, `readLedger`). By default `appendLedgerEntry` rejects entries flagged as `isSoftwareAdapter` or matching `isSoftwareAdapter(...)` from `tools/bench/src/compare.ts` unless `{ allowSoftware: true }` is explicitly passed.
- [tools/bench/src/ledger/regression.ts](../../tools/bench/src/ledger/regression.ts) (`218` LOC):
  - `detectLedgerRegressions(entries, opts)`: Compares the latest hardware entry against the preceding hardware entry matching `hostClass` (default `thresholdPct: 5`, `minAbsoluteDeltaMs: 0.05` so sub-`0.05 ms` timer jitter is ignored). Flags regressions on `gpuPassesMs.*.p50/p95`, `frameTotalMs.*.p50/p95`, `bundleGzipKb.*` increases (`> thresholdPct`), and `watVsTsRatio.*` drops (`> thresholdPct`).
  - `findRegressionWindow(entries, metricKey, thresholdPct, minAbsoluteDeltaMs)`: Locates the earliest `(goodCommit, badCommit)` transition where `metricKey` regressed past threshold for `git bisect start <bad> <good>`.
  - `formatLedgerDiffMarkdown(entries, regressions)`: Emits a compact Markdown table comparing baseline vs current values and `%` deltas.
- [tools/bench/src/ledger/cli.ts](../../tools/bench/src/ledger/cli.ts) (`66` LOC): Standalone CLI (`node --experimental-strip-types tools/bench/src/ledger/cli.ts append|check|bisect [--ledger path] [--threshold pct]`) exiting `1` when `check` finds regressions.
- [tools/bench/src/ledger/index.ts](../../tools/bench/src/ledger/index.ts) (`11` LOC) and [tools/bench/src/ledger/ledger.test.ts](../../tools/bench/src/ledger/ledger.test.ts) (`144` LOC).

### 2. Standardized `/bench/phone/` Export & Opt-In `/_/perf-run` Upload (`apps/web/src/bench/phone/`)

- [apps/web/src/bench/phone/upload.ts](../../apps/web/src/bench/phone/upload.ts) (`117` LOC):
  - `serializePhonePerfRun(report, build?)`: Normalizes a `PhoneReport` into `StandardizedPerfRunPayload` matching `apps/collector/src/routes/perf-run.ts` (`source: 'phone'`, `deviceClass: 'phone'`, `build`, `sceneId`, `quality`, `address`, `fpsP50`, `frameP50Ms`, `frameP95Ms`, `frameP99Ms`, `worstMs`, `over20Ratio`, `coldBootMs`, `gpuVendor`, `gpuArch`, `adapter`, `canvas`, `frames`, `measuredS`, `durationS`, `timestamps`, `features`).
  - `submitPhonePerfRun(report, { telemetryAllowed, build?, fetcher? })`: Strictly short-circuits with `{ ok: false, skippedReason: 'telemetry-off' }` when `telemetryAllowed` is false; posts JSON to `/_/perf-run` only when opted in, and treats `404` (`endpoint-unavailable`), HTTP errors (`http-error`), and thrown fetch errors (`network-error`) non-fatally so local dev and offline phones still retain JSON export.
- [apps/web/src/bench/phone/view.ts](../../apps/web/src/bench/phone/view.ts) (`297` LOC): Adds `Copy JSON` (`[data-phone="copy-json"]`), `Download JSON` (`[data-phone="download-json"]`), and `[data-phone="upload-status"]` badge (`setUploadStatus`) alongside the existing `Copy full line` (`[data-phone="copy-run"]`), preserving `>= 44x44` touch targets.
- [apps/web/src/bench/phone/entry.ts](../../apps/web/src/bench/phone/entry.ts) (`88` LOC): Calls `submitPhonePerfRun(outcome.report, { telemetryAllowed: app.hub.telemetry })` after completion and updates `[data-phone="upload-status"]`.
- [apps/web/src/bench/phone/upload.test.ts](../../apps/web/src/bench/phone/upload.test.ts) (`120` LOC) & [apps/web/src/bench/phone/phone.browser.test.ts](../../apps/web/src/bench/phone/phone.browser.test.ts) (`189` LOC).

## Sample CLI Output (`node --experimental-strip-types tools/bench/src/ledger/cli.ts`)

Tested on a 3-commit synthetic NDJSON sample (`aaaa1111` -> `bbbb2222` within tolerance, `bbbb2222` -> `cccc3333` regression):

```text
$ node --experimental-strip-types tools/bench/src/ledger/cli.ts bisect --ledger ledger-sample.ndjson --metric "terrain-lod.p95"
Regression for terrain-lod.p95: bbbb2222 -> cccc3333 (63.1%)
git bisect start cccc3333 bbbb2222

$ node --experimental-strip-types tools/bench/src/ledger/cli.ts check --ledger ledger-sample.ndjson
### Perf Ledger Diff (bbbb2222 -> cccc3333)

| Metric | Baseline | Current | Delta |
| --- | ---: | ---: | ---: |
| `terrain-lod.p50` | 1.12 | 1.85 | +65.2% |
| `terrain-lod.p95` | 1.41 | 2.3 | +63.1% |
| `frameTotal:from-the-ridge.p50` | 8.25 | 9.8 | +18.8% |
| `frameTotal:from-the-ridge.p95` | 9.55 | 11.9 | +24.6% |
| `bundleGzipKb:main` | 412 | 448 | +8.7% |
| `watVsTsRatio:noise` | 3.4 | 2.9 | -14.7% |
(exit code 1)
```

## Checks & Measurements

- Pre-check package runs (before `origin/main` merge `bc39b44ef`):
  - `@arcward/tool-bench`: `tsc --noEmit`, `biome check .` (`93` files), `vitest run` (`15/15` test files, `94/94` tests in `28.18 s`, incl. `ledger.test.ts` `3/3` in `9 ms`) passed.
  - `@arcward/web`: `tsc --noEmit`, `biome check .` (`1391` files), `src/bench/phone/{upload,locks,summary}.test.ts` (`3/3` files, `22/22` tests in `1.51 s`, incl. `upload.test.ts` `3/3` in `13 ms`) passed.
  - `node --experimental-strip-types tools/check/src/cli.ts`: `20/20` repo checks passed; max new/changed file LOC `318 <= 600`.
- Full off-GPU and Chromium checks will be recorded on the PR commits once completed.

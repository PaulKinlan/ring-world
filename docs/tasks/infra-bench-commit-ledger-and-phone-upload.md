---
id: infra-bench-commit-ledger-and-phone-upload
title: "Commit-by-commit synthetic perf ledger with regression bisect and /bench/phone/ upload"
milestone: M4
wave: 34
package: tools/bench
owns:
  - tools/bench/src/ledger/**
  - apps/web/bench/phone/**
  - apps/web/src/bench/phone/**
depends_on: []
critical_path: false
size: M
design: [08-performance-and-observability.md, 32-telemetry-privacy.md, 45-cool-before-it-stutters.md]
---

## Goal

Persist synthetic performance measurements commit-by-commit so regressions can be caught immediately and bisected accurately, and upgrade `/bench/phone/` to export and submit standardized real-device JSON runs to `/_/perf-run` (umbrella `#5421`, Wave C). Build an append-only NDJSON/JSON commit ledger under `tools/bench/src/ledger/` tracking Metal 3 GPU pass p50/p95 timings, cold-boot bundle kB, and WAT-vs-TS kernel scores with an automated `> 5%` regression detector & bisect helper, and wire `/bench/phone/` with standardized JSON export + opt-in `/_/perf-run` upload (respecting telemetry opt-out cleanly).

## Consumes

- `tools/bench/src/scoreboard.ts` (`SCOREBOARD_FRAME_BUDGET_MS`, `SCOREBOARD_PASS_BUDGETS_MS`, `SceneGpuScoreboard`)
- `tools/bench/src/types.ts` (`BenchRunReport`, `SceneReport`, `HistSummary`)
- `tools/bench/src/compare.ts` (`formatAdapter`, `isSoftwareAdapter`)
- `apps/web/bench/phone/index.html`
- `apps/web/src/bench/phone/entry.ts`, `run.ts`, `summary.ts`, `view.ts` (`PhoneReport`, `PHONE_REPORT_VERSION`, `createPhoneView`)

## Produces

- `tools/bench/src/ledger/schema.ts`:
  - `PerfLedgerEntry`: `{ readonly v: 1; readonly commit: string; readonly recordedAt: string; readonly hostClass: string; readonly adapter: string; readonly isSoftwareAdapter: boolean; readonly gpuPassesMs: Readonly<Record<string, { p50: number; p95: number }>>; readonly frameTotalMs: Readonly<Record<string, { p50: number; p95: number }>>; readonly bundleGzipKb?: Readonly<Record<string, number>>; readonly watVsTsRatio?: Readonly<Record<string, number>> }`
  - `validateLedgerEntry(raw: unknown): PerfLedgerEntry`
- `tools/bench/src/ledger/store.ts`:
  - `appendLedgerEntry(ledgerPath: string, entry: PerfLedgerEntry): Promise<void>` (atomic append-only NDJSON write, rejects software-adapter runs unless `allowSoftware: true`)
  - `readLedger(ledgerPath: string): Promise<PerfLedgerEntry[]>` (skips blank lines, validates every record, preserves commit chronology)
- `tools/bench/src/ledger/regression.ts`:
  - `DEFAULT_REGRESSION_THRESHOLD_PCT = 5`
  - `detectLedgerRegressions(entries: readonly PerfLedgerEntry[], opts?: { thresholdPct?: number; minAbsoluteDeltaMs?: number }): LedgerRegression[]` — compares latest commit against prior hardware baseline (ignoring tiny sub-`0.05 ms` noise via `minAbsoluteDeltaMs`), flagging any `> 5%` slowdown in GPU pass p50/p95, frame total, bundle kB, or WAT-vs-TS speedup ratio
  - `findRegressionWindow(entries: readonly PerfLedgerEntry[], metricKey: string, thresholdPct?: number): { goodCommit: string; badCommit: string; deltaPct: number } | null` — emits ready-to-run `git bisect` range
- `tools/bench/src/ledger/cli.ts` & `tools/bench/src/ledger/ledger.test.ts`:
  - Standalone CLI (`node tools/bench/src/ledger/cli.ts append|check|bisect ...`) with Markdown scoreboard diff output
- `apps/web/src/bench/phone/upload.ts` & `apps/web/src/bench/phone/upload.test.ts` (wired into `entry.ts` and `view.ts`):
  - `PERF_RUN_ENDPOINT = '/_/perf-run'` (matching `infra-admin-perf-command-center`, gracefully treating `404` as non-fatal until collector endpoint merges)
  - `serializePhonePerfRun(report: PhoneReport): StandardizedPerfRunPayload`
  - `submitPhonePerfRun(report: PhoneReport, opts: { telemetryAllowed: boolean; fetcher?: typeof fetch }): Promise<{ ok: boolean; status?: number; skippedReason?: string }>`
  - Adds a **Copy JSON** / **Download JSON** button and upload status badge on the `/bench/phone/` result card (`view.ts`), respecting `app.hub.telemetry` opt-out strictly

## Steps

1. Write unit tests first in `tools/bench/src/ledger/ledger.test.ts` and `apps/web/src/bench/phone/upload.test.ts` covering:
   - Append-only NDJSON serialization/deserialization, malformed-line rejection, and rejection of SwiftShader/software-adapter entries by default.
   - `detectLedgerRegressions`: flags `+5.1%` GPU pass regression, ignores `+4.9%` or sub-`0.05 ms` micro-jitter, detects bundle kB growth and WAT-vs-TS ratio drops.
   - `findRegressionWindow`: accurately identifies `(goodCommit, badCommit)` pair across a multi-commit ledger history.
   - `submitPhonePerfRun`: skips network send when `telemetryAllowed === false`; posts sanitized JSON to `/_/perf-run` when allowed; handles `404` / network failure without throwing or breaking the report screen.
2. Implement `tools/bench/src/ledger/{schema,store,regression,cli,index}.ts` with zero external dependencies (respecting layer 8 rules of `tools/bench`).
3. Implement `apps/web/src/bench/phone/upload.ts` and wire it cleanly into `apps/web/src/bench/phone/entry.ts` and `view.ts` (preserving `>= 44×44` mobile touch targets and readable arm's-length layout on `apps/web/bench/phone/index.html`).
4. Run `pnpm --filter @arcward/tool-bench test`, `pnpm --filter @arcward/web test:node`, `apps/web/src/bench/phone/phone.browser.test.ts`, and `pnpm check --strict`.

## Definition of done

- `tools/bench/src/ledger/` supports append-only commit ledger persistence, `> 5%` regression detection across GPU passes / bundle kB / WAT-vs-TS scores, and `good..bad` bisect window discovery.
- `/bench/phone/` exports standardized JSON (Copy/Download) and posts to `/_/perf-run` when telemetry is enabled, failing gracefully when `/_/perf-run` is unavailable or telemetry is opted out.
- `tools/bench/src/ledger/ledger.test.ts`, `apps/web/src/bench/phone/*.test.ts`, and `pnpm check --strict` pass.
- Work and sample ledger diff output logged in `docs/log/YYYY-MM-DD-infra-bench-commit-ledger-and-phone-upload.md`.

## Out of scope

- Implementing server-side `POST /_/perf-run` and `/admin/perf` UI (`infra-admin-perf-command-center`).
- Automated 4-view visual screenshot PR gallery (`infra-visual-pr-diff-gallery`, Wave 35).
- Running hardware Metal 3 sweeps across historical commits (this task delivers the ledger & tooling).

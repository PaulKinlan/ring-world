# 2026-12-14 — `web: run regression tests for complete player journeys` (`#5992`)

- **Task:** `#5992` (`apps/web/src/player-journeys/**`)
- **Branch:** `antigravity/feat-5992-complete-player-journey-regressions` (from `origin/main` `a43235ef4`)
- **Scope:** Dedicated test harness & suite in `apps/web/src/player-journeys/` (`types.ts`, `storage-rig.ts`, `scenarios-core.ts`, `scenarios-discovery.ts`, `scenarios-extended.ts`, `runner.ts`, `player-journeys.test.ts`, `player-journeys.browser.test.ts`, `README.md`).

## 10-Row Scenario Matrix (All 10 Passing with Fresh-Reader Verification)

| Row | Issue | Status | Reproduced Fault Proof | Layer | Fresh Reader |
| --- | --- | --- | --- | --- | --- |
| `first-lap-resume` | `#4929` | `pass` | — | Node (`~4 ms`) | `createFirstLapModel({ storage })` restores cairn, direction & progress |
| `two-tabs` | `#5976` | `pass` | Yes (stale tab overwrite clobbers progress -> fail with `scenario`/`lastCompletedStep`/`seed`/`expected`/`observed`, then pass) | Node + Browser (`~2 ms`) | Fresh tab C reads Tab A progress & post-abandonment idle state |
| `add-a-world` | `#5974` | `pass` | Yes (naive replace drops local bookmarks -> fail, then merge passes) | Node + Browser (`~26 ms`) | Fresh `createGameSaveRegistry` sees preserved bookmarks/settings, new record once & foreign `holdsText` marks |
| `failed-import` | `#5975` | `pass` | Yes (`throw` + `ignore` rollback faults -> `WorldRecoveryError`, `retry()===false` while broken, `retry()===true` restored) | Node + Browser (`~8 ms`) | Fresh registry snapshot byte-identical to pre-import snapshot |
| `discovery` | `#5979` | `pass` | — | Node (`~141 ms`) | Fresh `attachLoreDecoder` preserves clue across ring switch + reload with `0` duplicate completions |
| `ring-switch` | `#5992` | `pass` | — | Node (`~2 ms`) | A -> B -> A (`amber-hollow` / `amber-hollow-2`) keeps independent saves and drops `onRingChange` listeners to `0` on `stop()` |
| `arrival` | `#5977` | `pass` | — | Node (`~1 ms`) | Great ring skips unstartable First Lap while keeping Vista Hunt / Waypoints; cylinder starts First Lap cleanly |
| `live-options` | `#5982` | `pass` | — | Node (`~1 ms`) | Mid-walk quality & Living Ring density switch updates guidance & persists preset without interrupting active lap |
| `reconnect` | `#5992` | `pass` | — | Node (`~3 ms`) | `createLivePresenceClient` offline backoff prevents premature sockets and wakes cleanly with `0` duplicates |
| `journal` | `#5978` | `pass` | — | Node + Browser (`~3 ms`) | `QuotaExceededError` surfaces quiet warning + Export Log fallback; recovery persists 1 entry cleanly in fresh `loadJournalStore` |

## Commands & Repeatability

- Single scenario: `pnpm --filter @arcward/web exec vitest run --project node src/player-journeys/player-journeys.test.ts -t "two-tabs"`
- Quick smoke subset: `pnpm --filter @arcward/web exec vitest run --project node src/player-journeys/player-journeys.test.ts -t "smoke"` (`5/5`: `two-tabs`, `add-a-world`, `failed-import`, `arrival`, `journal`)
- Full 10-row Node matrix: `pnpm --filter @arcward/web exec vitest run --project node src/player-journeys/player-journeys.test.ts` (`13/13` tests passed in `377 ms`, including running all 10 scenarios twice from clean state in forward + reverse order with `0` leakage).
- Browser integration boundaries (run during `[chromium-slot]` turn): `player-journeys.browser.test.ts` (`chromium-isolated` and `vitest.copy.config.ts`).

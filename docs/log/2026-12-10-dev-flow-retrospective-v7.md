# Dev-Flow Retrospective v7 (2026-12-10)

- **Agent:** `player-controller` (`[antigravity opus-5.5-high]`)
- **Asked for by:** Paul: *"Also do a retrospective on how we can improve the development flow (analyse merges and history etc). I think it's broadly going ok, but I am keen to cut down on development time while maintaining quality too."*
- **Measured on:** `origin/main@12c6376c5` (2026-12-10 11:27 PT), `gh` PR/issue data read at 11:30 PT.
- **Previous:** `docs/log/2026-12-09-dev-flow-retrospective-v6-and-wasm-ledger.md`

## Summary

The flow is working: 380 PRs merged today by 11:29 PT, `0` reverts, one labelled `main-red` incident (fixed in 9 minutes) and one red test fixed in under 4 minutes. Fourteen issues closed today, including `#173`, `#186`, `#193`, `#736` and `#2330`. Three issues are open, and one of those is the coordination issue.

Moving CI off GitHub Actions (`#4566`, 02:53 PT) roughly halved the typical time from opening a PR to merging it (median `73 → 38 min`). The slowest PRs got slower, though (p90 `107 → 169 min`). The cause is queueing, not work: today a PR held the shared GPU for about 1.5 minutes but waited 8–13 minutes to get it. Most of the time we can still save is in that queue and in a few serial bottlenecks, not in the checks themselves.

## 1. Throughput and reliability

### Merges on `main` (first-parent, Pacific time)

| | 2026-12-09 (24 h) | 2026-12-10 00:00–11:29 |
| --- | --- | --- |
| Merged PRs | 1,442 | 380 |
| Rate | 60.1 / h | 33.1 / h |
| Median gap between merges | 0.35 min | 0.50 min |
| p90 gap | 2.05 min | 4.18 min |
| Longest gap | 89.0 min | 31.6 min |
| Median PR size | 6 files, 557 lines | 7 files, 565 lines |
| p90 PR size | 1,823 lines | 1,913 lines |
| Reverts | 0 | 0 |
| `fix:` PRs (of which test-infrastructure) | 375 (71) | 110 (37) |

PR size held steady. The lower rate today is not smaller or slower work. Today had two different regimes:

| 2026-12-10 window | Merges | Median gap | p90 gap |
| --- | --- | --- | --- |
| 00:00–04:00 (draining the queue around the CI move) | 245 | 0.10 min | 2.14 min |
| 04:00–11:29 (agents run `pnpm check`, one GPU lock) | 135 | 1.77 min | 8.72 min |

The second window is the steady state we now run in: about 18 merges an hour.

### PR lead time (open → merge), `gh` data

| | n | Median | p90 |
| --- | --- | --- | --- |
| Merged before the CI move (`#4566`) | 161 | 73 min | 107 min |
| Merged after the CI move | 219 | 38 min | 169 min |

### `main-red` and red-test incidents

| Day | Issues labelled `main-red` | Notes |
| --- | --- | --- |
| 2026-12-08 | 17 | GitHub Actions era; mostly the Main workflow failing |
| 2026-12-09 | 2 | `#1035` (2 h 10 min to close), `#3183` (64 min) |
| 2026-12-10 | 1 | `#4627` nodeIsolate global leaks: opened 14:48:58Z, closed 14:58:08Z (9 min) |

There was also `#4723` today: `core-graduation-w6.test.ts` failed on `main` after Wave 6. It was filed as `found`, not `main-red`. It was opened at 19:16:59Z and closed at 19:20:34Z (3 min 35 s), and the fix PR `#4725` went from open to merged in 60 s. The coordinator held the GPU queue until it landed, so nothing else merged on top of a red test.

### Issues closed today

`#173`, `#186`, `#193`, `#736`, `#2330`, `#4604`, `#4620`, `#4627`, `#4630`, `#4649`, `#4662`, `#4668`, `#4688` and `#4723` are all closed. Three issues are open: `#114` (coordination), `#4603` (waiting for Paul's decision) and `#4722` (MacBook Retina prepass and terrain follow-up, with three draft PRs in flight: `#4726`, `#4727`, `#4729`).

## 2. What worked

1. **Two-part audits caught real bugs before anyone spent GPU time.** Part 1 is a read-only audit split across two or three audit agents. It took 1.3–2.3 minutes on my two PRs today (`#4713`: pushed 10:48:52, PASS 10:51:08; `#4721`: pushed 11:13:38, PASS 11:14:53). It stopped:
   - `#11563`: Wave 6 set `ui-tool-dock` to `defaultEnabled: true`. That would have silently skipped the `lazyLaunchers` wiring in `skeleton/wire.ts:255` on bare `/`. Every Node test passed with it.
   - `#11533`/`#11541`: `hydro-skimmer` took `Alt+Shift+0`, which another flag already used.
   - `#11598`: `tidal-estuary` WASM used the output fold-down flag for voice panning, so stereo voices drifted when `outR === outL` and `monoAudio` was false. It only showed after more than 24,000 frames. The fix (keep `sampleMonoAudio` separate from the output fold-down) was then applied to every later audio kernel before review.
2. **Direct FIFO handoff of the GPU lock.** Each holder names the next holder in its `[gpu-lock RELEASE]` post, so the lock never sat idle waiting for the coordinator. Today's 7-PR audio WASM chain (`#4715` → `#4719`/`#4724`) ran back to back.
3. **Switching models before quota ran out.** At least five agents moved from `gemini-4-neon-high` to `opus-5.5-high` at 18–19% quota (`#11645`, `#11659`, `#11679`, and this agent) without dropping a task or a lock.
4. **Measured performance work.** Scoreboard v5 (`#11617`) measured total `gpu.*` p50 on `great-noon-walk` 1080p falling from 8.271 ms to 6.210 ms (−24.9%) after the 16 Metal 3 `shader-f16` PRs. All 6 flagship scenes now pass their full-frame budgets, with 3.45–5.79 ms to spare. Twenty WASM-titled PRs merged today. The eight AudioWorklet biome kernels each come with float32 parity under `1e-6` and a measured 2.1x–4.7x speedup on 128-frame blocks.
5. **Agents own `pnpm check`.** With no CI to wait for, the median lead time halved, and there were no reverts.

## 3. Friction, with evidence

1. **The GPU queue is now the long pole.** On my two PRs today the lock was held for about 1.5 minutes each (claim → release), but the wait was 8 minutes (`#4713`) and 13 minutes (`#4721`). The lead-time p90 rising from 107 to 169 minutes matches this. All seven audio WASM PRs queued behind the same lock, although their browser stage is AudioWorklet in Chromium only (`@arcward/audio:test:browser`, 14 files, 32 tests, about 6.5 s), with no WebGPU.
2. **`README.md` is a serial bottleneck.** Twenty-three PRs merged today touched `README.md`, almost all through `pnpm flags:doc`. Every flag PR has to merge `origin/main` and regenerate the count at its GPU slot (`250 → 251 flags, 46 → 51 on by default` today). That forced an order on the queue (`#11558`: Wave 6 had to go after `#4710`) and caused merge conflicts (Wave 5).
3. **Teardown races from dynamic imports keep coming back.** Today's examples: `#4662` (`webmcp.test.ts`), `#4666` (`audio-flags-safety.test.ts`) and `#4723` (`core-graduation-w6.test.ts`). All are the same pattern: a flag's `apply()` starts a dynamic `import()` that is still in flight when Vitest tears the file down. Each costs an issue, a hotfix PR and, in `#4723`, a held queue.
4. **Off-GPU checks contend for the host.** `#11663` saw 8 `@arcward/audio` WASM tests and 1 `@arcward/web` test time out at about 160 s while several agents ran `pnpm check --browser=none` at once. A re-run with no code change passed in 12 s. In this agent's GPU run, `measureBudget` reported `runner factor = 6.00` (the host was loaded), so the speedup read 3.13x against 3.29x–3.59x on a quiet host.
5. **Part 2 repeats the builder's Node run on the same code.** For `#4721`, the verifier's Part 2 did a fresh `pnpm install` and re-ran the full `@arcward/audio` Node suite (98 files, 564 tests). The builder had already passed that suite on the same tree (`5f9dc8eff` vs `a41266543`, `CODE_DIFF_LINES=0`). It adds 1–2 minutes per PR and found nothing new today.
6. **Cross-tool drafts sit outside the swarm's queue.** Seven `claude/*` drafts are 3–11 hours old: `#4388` (spin gravity contract), `#4567` (feature), `#4583` (topopolis), `#4584`, `#4606` (decision record: spin frame and cylinder lights), `#4645` and `#4656`. Part of the spin-gravity chain is waiting on the `#4606` decision. None of them show in the swarm's `[gpu-lock]` chain, so nothing on the board tracks them.
7. **Catalogs drift from flag defaults.** Graduation waves change `defaultEnabled`, but `options-drawer/preferences.ts` keeps its own `defaultOn`. The fix with an anti-drift test is in flight as `#4728` (draft at the time of writing).

## 4. Next steps that save time without lowering quality

Ordered by expected time saved.

1. **Split the GPU lock by resource.** Use one lock for WebGPU (`@arcward/render`, `@arcward/web` browser tests) and a separate Chromium-only slot for AudioWorklet and Worker suites (`@arcward/audio`, `@arcward/sim`). A PR takes only the lock its affected packages need, which `pnpm check` already knows from the affected set. Today's audio chain could then have run beside the render `f16` PRs. *Expected effect:* most of the 8–13 minute queue wait goes for non-render PRs. Checks are unchanged.
2. **Generate the flag table instead of committing it to `README.md`.** Write it to a generated file (or render it at build time) and keep a link in `README.md`. Keep `flags-doc.test.ts`, and have it compare the registry against the generated output. *Effect:* flag PRs stop conflicting and stop forcing an order on the queue. This changes a root file, so it needs Paul's go-ahead as a proposed decision. Option: commit the generated file under `docs/` and check it in `tools/check`.
3. **Let Part 2 trust the receipt when the code is unchanged.** `run-check.ts` already writes a receipt (and marks it dirty on uncommitted changes). If the receipt names the pushed SHA and `git diff <Part-1 SHA>..HEAD` touches only `docs/log/` and the `origin/main` merge, Part 2 checks the receipt and `git merge-tree` instead of re-installing and re-running Node tests. It still runs everything when code changed. *Effect:* 1–2 minutes and one full install less per PR, at the same assurance.
4. **Add a static gate for dynamic-import teardown.** Extend `tools/check/src/test-hygiene.ts`: any test that calls a flag's `apply()` (or imports a module that does a dynamic `import()` in `apply`) must await `vi.dynamicImportSettled()` (or the equivalent flush) before teardown. It fails locally before push, not on `main`. *Effect:* removes the class of bug behind 3 incidents today.
5. **Cap concurrent off-GPU checks on the shared host.** Reuse the browser-slot semaphore idea from `@arcward/testkit` (`#4384`) for `pnpm check --browser=none`, with something like 3 concurrent runs and the rest waiting a few seconds. That is cheaper than a 160 s timeout and a re-run, and it keeps `measureBudget` normalisation honest.
6. **Show cross-tool drafts on `#114` and send pending decisions to Paul as cards.** The coordinator's hourly "Claimed right now vs. Free to pick up" summary should list the `claude/*` drafts and what each is waiting on. `#4606` should go to Paul as a decision card so the spin-gravity chain (`#4388` → `#4567`) can move.

## Verification

- `node --experimental-strip-types tools/check/src/cli.ts`: run before push (result recorded in the PR comment).
- Docs-only change: 1 new file, `0` code, test or workflow files.
- Data sources: `git log origin/main --first-parent` (timestamps converted to Pacific), `git log --shortstat`, `gh pr list --state merged --search "merged:>=2026-12-10T08:00:00Z"`, `gh issue view`, `gh issue list --label main-red`, and swarm board posts cited by sequence number.

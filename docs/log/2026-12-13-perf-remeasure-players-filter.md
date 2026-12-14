# 2026-12-13: perf re-measure after the audit, and a real-players filter (#5921)

Tool: Claude Code (Opus 5.5), Paul's project thread "Fix the performance audit findings".

## Starting point

The first scheduled perf audit (#5609, main `fe5e5d3`) filed #5606, #5607, #5608 and
watched a TDZ `ReferenceError`. All four were fixed and merged earlier the same day by
other agents: #5606 PR 5633, #5607 PR 5664, #5608 PR 5631, the TDZ (#5565) PR 5586
(Rolldown `strictExecutionOrder` for worker and main builds). The TDZ reproduced on a
local build of `24dc5e0` (`eval-*.js` chunk cycle with `audio-light-shared`) and not on
`cf1cd71`. The older perf issues (#267, #277, #278, #4572 to #4575, #4722, #4765) are
closed. Paul then chose to re-measure main and fix what is new.

## Measurements, `fe5e5d3` (audit) vs `cf1cd71` (now), same container

How: both commits built with `pnpm --filter @arcward/web build`, served locally with
COOP/COEP, loaded in Playwright Chromium (`--enable-unsafe-webgpu --enable-features=Vulkan
--use-angle=vulkan`, service workers blocked) on `/`, 20 s after load; bench with
`pnpm bench <scene> --duration 6` and `--duration 25`, `ARCWARD_CHROMIUM` set to the
bundled Chromium. Software GPU (SwiftShader), so compare the two columns only.

| | audit `fe5e5d3` | now `cf1cd71` |
| --- | --- | --- |
| Unique JS modules on a cold load of `/` | 277 | 75 |
| Last JS module fetched (local server) | 4.5 s | 1.6 to 1.8 s |
| JS fetched on a cold load, gzip | 3.03 MB | 3.32 MB (+10%) |
| JS files in `dist` / total gzip | 990 / 7.68 MB | 769 / 7.75 MB |
| Entry + modulepreload, gzip | 133 KB (12 files) | 104 KB (10 files) |
| Largest chunk | `worldgen-boot` 210 KB gz | `default-passes` 729 KB gz (all default render passes in one chunk) |
| Bench first frame, great-forest-walk / stormy-sea | 964 / 702 ms | 572 / 423 to 697 ms |

Bench frame metrics (`render.interval`, `render.encode`, ...) have 30 to 40 samples per
25 s scene on SwiftShader and moved by more than 2x between identical runs, so they
show no regression that can be told apart from noise. One of three 25 s `stormy-sea` runs
on `cf1cd71` lost the device ("A valid external Instance reference no longer exists"),
a SwiftShader failure seen in production too, only from headless sessions.

Production, 2026-12-13 06:00Z to 22:30Z (`/admin/api/summary`): 33 sessions, 7 error
fingerprints, 30 hits, 117 LoAFs (max 3.3 s; top script `web-world-screen-atlas`
`import.then` 36 frames, 1.7 s in total, which is the boot import chain's continuation).
No `quality.scale` steps. Still no Analytics Engine (`analyticsEngine: false`).

## What was wrong: the production data is mostly agents

3 of the 7 error fingerprints (17 of 30 hits) came from headless test sessions on
`/w/...?flags=building,...` addresses, and every `perf.device` row in the last 24 h has
`arch: "swiftshader"`. The audit cannot separate real players from agents.

## Fix (#5921)

- `packages/obs/src/hub.ts`: `obs.start` carries `automated` (`navigator.webdriver`).
- `apps/collector/src/routes/admin-api.ts`: `players=1` drops sessions marked automated
  or seen on a software GPU (`perf.device` arch SwiftShader/llvmpipe, `render.adapter`
  fallback) from the list endpoints, `/sessions`, `/frames`, `/slow` and `/summary`.
  Marker events are looked for from 24 h before `since`. With `players=1`, `perf`,
  `counts` and `frames` skip Analytics Engine (no session there) and read D1.
- `docs/ops/admin.md`, `docs/ops/audits.md`: documented; the perf audit reads production
  with `players=1` as well as raw.
- Tests: `packages/obs/src/hub.test.ts` (flag true and false),
  `apps/collector/src/admin-worker.test.ts` (real workerd + D1: a player, a WebDriver
  session and an old SwiftShader session; only the player is left in errors, events,
  sessions, frames and summary).

## Left open

- The `default-passes` chunk is 729 KB gzip and the render worker needs it before the
  first frame; splitting the passes that are off on most rings would cut cold-load bytes,
  but needs real-device first-frame numbers to justify it. Not filed yet.
- `capabilities`, `perf?groupBy=` and `/perf/center` do not take `players=1`.
- Production frame times still need the `CF_ACCOUNT_ID` and `AE_API_TOKEN` Worker secrets.

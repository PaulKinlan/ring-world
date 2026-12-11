# 2026-12-11: M3 "The Living Ring" on by default

- Tool: Claude Code (Fable 5.2), project thread "Turn on ready feature flags by default".
- Decision `2026-12-11-flags-on-as-much-as-possible` (Paul). Refs #4853.

## What changed

Eight flags are on with a bare link: `fauna`, `ecology`, `weather`, `weather-precip`,
`overview-plants`, `underground-caves`, `caves-lighting`, `terminator-weather`
(`LIVING_RING_DEFAULT_FLAGS` in `apps/web/src/skeleton/wire.ts`, part of
`SKELETON_DEFAULT_FLAGS` so the names reach the render and sim workers).

- **Not on a low-quality start.** `apps/web/src/skeleton/low-start.ts` answers "will this
  page start on low?" (`?q=low`, a phone or tablet, the forced phone tier, or a remembered
  "use lighter graphics"); the eight are then left out. A link that names a flag still
  switches it on anywhere.
- **Ways back:** `?flags=no-<name>` for one, `?flags=no-living-ring` for all eight; they
  also go when the M1.5 stack is switched off (`no-render-hifi`). The Flags panel shows
  and switches each.
- **Panels stay closed.** The weather and ecology readouts opened themselves when the
  flag was in the link. On by default they start closed (Shift+W, Shift+E open them);
  a link that names the flag still opens them at once (`skeleton/explicit-flag.ts`).
- Options catalog: `weather-precip` now `defaultOn: true` (parity test).
- Clean-view guard: the weather panel builds its DOM in `weather/boot.ts` and keeps its
  stylesheet, with the Clean View rules, in `weather/profiles.ts`; the guard now checks
  the stylesheet module for such pairs.

## Checked (cloud container, software WebGPU: SwiftShader through ANGLE Vulkan)

Headless Chromium 1280x720 on the dev server, `/r/amber-hollow`:

| | main | this branch | this branch `?q=low` |
| --- | --- | --- | --- |
| first frame drawn | yes | yes | yes |
| page flags applied | 41 | 49 | 41 |
| visible buttons, inputs, selects | 64 | 64 | 63 |
| page errors, console errors, telemetry errors | 0 | 0 | 0 |

New on the page: the wildlife guide panel (`fauna-guide`) and the Flags button. Each of
the eight was also started alone on main at 640x360: first frame in 9 to 11 s like the
baseline, no errors.

## Not checked: needs a real GPU

Frame cost. This machine draws in software, so milliseconds here mean nothing. The plan's
M3 budgets (`docs/plan/2026-12-09-future-milestones.md` section 3: hero <= 12.0 ms total,
laptop <= 8.0 ms, fauna <= 0.45 ms, caves lighting <= 0.35 ms) have per-pass numbers in
the tasks' own logs but no whole-page run with all eight on. Until someone runs
`pnpm bench --gpu-check` or sends a `?flags=perf-profiler` snapshot from a real machine,
the safeguards are: off on low starts, the lighter-graphics offer when frames stay slow,
and `no-living-ring`. The pull request carries `needs-gpu-check`.

## Left

- Quality changed while playing does not add or remove these; the set is chosen at load.
- An Options entry per area (issue #4853) and the written M3 exit gate are still to do.

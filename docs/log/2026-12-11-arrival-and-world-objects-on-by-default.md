# 2026-12-11: Arrival, models and the M2 world objects on by default

- Tool: Claude Code (Fable 5.2), project thread "Turn on ready feature flags by default".
- Decisions `2026-12-11-flags-on-as-much-as-possible` and
  `2026-12-09-extra-m2-features-kept` (Paul). Refs #4853, #4854.

## What changed

| Flag | How | Why |
| --- | --- | --- |
| `first-light` | `defaultEnabled` (page only) | The first-30-seconds arrival from design 31 |
| `app-sector-link-landing` | `defaultEnabled` (page only) | Sector links and bare ring links land in front of the sector's best feature |
| `models` | `WORLD_OBJECTS_DEFAULT_FLAGS` in `wire.ts` | 3D ruins, stations, props and craft models (#4854: craft launched from the default page without their models) |
| `signal-cairns`, `echo-stones`, `physical-artifacts`, `sky-living-artefact-signals` | same list | Approved M2 extras |

The five with a render pass are left out on a low-quality start (`low-start.ts`), like the
living ring. `?flags=no-<name>` switches any one off. Options catalog: `models` and
`echo-stones` now `defaultOn: true` (parity test).

Not turned on: `ui-survey-callouts`. On a phone its panel sits in the left thumb zone
(`mobile/integration.browser.test.ts` caught it); it needs a phone position first.

Not turned on: `postcard`. Photo mode, already on, has the same postcard export, so a
second button would only add clutter.

## Checked (cloud container, software WebGPU)

Headless Chromium 1280x720, `/r/amber-hollow`:

| | main | this branch | this branch `?q=low` |
| --- | --- | --- | --- |
| first frame drawn | yes | yes | yes |
| page flags applied | 49 | 56 | 43 |
| visible buttons, inputs, selects | 64 | 68 | 64 |
| page, console and telemetry errors | 0 | 0 | 0 |

New panels on the default page: cairns, echo stones, artifacts (4 more visible controls).

## Not checked: needs a real GPU

Frame cost of the model, cairn, echo-stone, artifact and sky-signal passes together, and
what the models look like (#4854 asks for a check by eye). `needs-gpu-check`.

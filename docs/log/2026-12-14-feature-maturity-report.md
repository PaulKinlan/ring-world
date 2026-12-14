# 2026-12-14 — feature maturity report (#5991)

Issue #5991 (Arcward audit A01): give maintainers a usable feature inventory built from the
existing flag registry, with a "needs attention" view, without changing the existing hard checks.

## What I built

An advisory tool under `tools/check/src/flag-maturity/`. It never fails `pnpm check`.

- `parse.ts` reads `apps/web/src/flags/*.ts` as text, with no flag module, render pass or game
  import. It follows string constants one import hop, both relative modules and `@arcward/<pkg>`
  sources, so all 178 flag names resolve. It also reads `DEFAULT_GROUP_POLICY`,
  `RENDER_ONLY_DEFAULTS`, `SCENERY_DEFAULT_FLAGS`, and the flag that each render `pass.ts` exports.
- `inventory.ts` builds one row per page flag: stage, owner issue, review date, defaults by tier
  (high, low start, `no-render-hifi`), declared dependencies, discovered tests, and hand-supplied
  evidence (devices, budgets, persistence, graduation). Each fact is `measured`, `declared`,
  `unknown`, `n/a` or `overdue`. Lifecycle errors come from the existing `checkFlagLifecycle`,
  run against the authoritative `LEGACY_UNSTAGED_FLAGS`, which this PR reads but does not change.
- `attention.ts` lists actionable findings with the file to edit and the next step.
- `report.ts` and `cli.ts` produce JSON and Markdown for a fixed tree, evidence file and
  `--date`.
- `evidence.json` holds one fully sourced example, `hero-landmarks`. Its GPU budget and
  measurement come from PR #5858's Metal 3 receipt.
- `README.md` covers the columns, how to supply evidence, and a worked trace of `hero-landmarks`
  from incomplete evidence to a justified graduation.

`flag-lifecycle.ts`, `flag-helpers.ts`, `apps/web/src/flags/**` and `tools/check/src/cli.ts` are
unchanged. The report is not wired into the repo checks, because the issue asks that new advisory
checks stay separate from hard failures.

## Generated summary (`--date 2026-12-14`)

| | Count |
| --- | --- |
| Page flag files | 178 |
| Inventory rows | 178 |
| With a valid lifecycle stage | 9 |
| Legacy, unstaged (frozen list 174) | 169 |
| On by default at some tier | 55 |
| Excluded: render pass flags with no page file | 99 (16 default-on via render-only defaults) |
| Excluded: render passes whose flag name cannot be read statically | 5 |

169 legacy rows plus 9 staged rows make 178. The frozen list has 174 entries because 5 of those
files have since gained a stage, which the lifecycle check already allows.

Needs attention: `experiment-without-review` 1 (`sidekick`), `default-on-unstaged` 49,
`default-on-no-budget` 54, `default-on-no-persistence` 54, `default-on-no-tests` 5. No
lifecycle errors and no orphan evidence. The 54 counts are the default-on flags without evidence:
55 default-on flags minus `hero-landmarks`, which now has it.

Sample rows:

| Flag | Stage | Owner | Defaults by tier | Depends on | Budgets | Persistence | Tests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `fauna` (legacy) | unknown (legacy, unstaged) | n/a | high on / low off / no-hifi off | none declared | unknown | unknown | 22 files |
| `sidekick` (experimental) | experimental | #4881 | opt-in | none declared | unknown | unknown | 6 files |
| `hero-landmarks` (graduated) | core | n/a | high on / low off / no-hifi off | none declared | p50 0.0667 ms vs 0.25 ms (PR #5858) | n/a | 2 files |
| `weather-precip` (legacy, with dependency) | unknown (legacy, unstaged) | n/a | high on / low off / no-hifi off | weather | unknown | unknown | 4 files |

No deprecated flag exists in the repo today. The fixture tests cover that stage.

## Performance

Building the inventory costs about 200 ms of CPU on the live tree. Test discovery first ran 178
regexes per test file (about 700 ms per build); a single tokenizing pass per file, intersected
with the flag-name set, produced identical output. The CLI end to end is about 1 s of CPU, and the
test file runs in about 0.4 s.

## Tests

`tools/check/src/flag-maturity/flag-maturity.test.ts`, 9 tests:

- a fully evidenced core feature with no findings;
- defaults by tier for living-ring (umbrella), bare-root-lazy, `defaultEnabled`, and opt-in;
- unknown dependencies (a render-only default counts as known), a two-flag cycle, and a
  default-on flag implying an opt-in one;
- an overdue review that is not overdue with an earlier reference date, and an experiment with
  no review date;
- a bad `ownerIssue`, a missing stage, and orphan evidence through the authoritative lifecycle
  check, with the frozen legacy list exempting only its own file;
- an intentional exception, and a deprecated flag still shipped;
- registry-style tests (more than 25 flag names) ignored by test discovery;
- static parsing through constants, nested `defaults`, `hub.implies`, and comment traps;
- the live repository: rows equal flag files, names unique, no unlisted legacy rows, no lifecycle
  errors, the `hero-landmarks` evidence applied, and byte-identical JSON across two builds.

The existing `flag-lifecycle.test.ts` still passes unchanged; it pins the legacy list at 174.

## Not done here

- Costs per default feature (#5993) and player-journey tests (#5992) are still open. When they
  land, their outputs can feed `budgets` and `integrationTests` instead of hand evidence.
- Devices, budgets and persistence are recorded only for `hero-landmarks`. The other gaps are now
  listed with the file to edit; filling them in needs real measurements, and I did not invent any.

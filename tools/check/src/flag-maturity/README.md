# Feature maturity report

Answers, for every page feature flag: who owns it, where it is on by default, what it costs,
what happens to saved data when it is turned off, and which test proves it works with the
rest of the game (#5991). Advisory only: it never fails `pnpm check`. The hard rules stay in
`tools/check/src/flag-lifecycle.ts`, and the report folds in that check's errors rather than
re-implementing them.

## Run it

```sh
node tools/check/src/flag-maturity/cli.ts                       # totals + needs attention
node tools/check/src/flag-maturity/cli.ts --date 2026-12-14     # fix the reference date
node tools/check/src/flag-maturity/cli.ts --json report.json --md report.md
node tools/check/src/flag-maturity/cli.ts --flag sidekick       # one row and its findings
```

The output depends only on the checked-out tree, `evidence.json`, and `--date` (default: today
in UTC; review dates before it are overdue). It needs no network or GitHub access and imports no
game code: everything is read from source text.

## What a row holds

| Column | Where it comes from |
| --- | --- |
| Stage, owner issue, review date | The flag file (`stage`, `ownerIssue`, `reviewBy`). Legacy files with no stage show `unknown (legacy, unstaged)`. |
| Defaults by tier | `defaults.group` mapped through `DEFAULT_GROUP_POLICY` in `apps/web/src/skeleton/default-flags.ts`: on, off or lazy at a high start, a low start, and `no-render-hifi`. `defaultEnabled` is on everywhere; neither is opt-in. Being on by default is **not** evidence that a device can run it. |
| Depends on | `hub.implies`. "none declared" means the file declares none. |
| Tests | Test files under `apps/web` that name the flag (a quoted name or a `?flags=` entry). Registry-style tests that name more than 25 flags are ignored. |
| Devices, budgets, persistence, graduation | `evidence.json`, by hand. The code cannot show these. |

Each fact has a state: `measured` (backed by a source), `declared` (the flag file says so),
`unknown` (nobody has recorded it), `n/a` (an explicit, reasoned "does not apply"), or
`overdue` (a review date in the past).

Excluded from rows, and counted in the totals so they reconcile: render pass flags with no page
file (some are default-on through `RENDER_ONLY_DEFAULTS` / `SCENERY_DEFAULT_FLAGS`), because they
carry no lifecycle fields; and any render pass whose flag name cannot be read statically.

## Needs attention

| Reason | Severity | Meaning |
| --- | --- | --- |
| `lifecycle-error` | error | The authoritative lifecycle check fails; `pnpm check` already blocks this. |
| `review-overdue` | warn | `reviewBy` is before the reference date. |
| `experiment-without-review` | warn | An experimental or deprecated flag has no `reviewBy`. |
| `unknown-dependency` | warn | `hub.implies` names something nothing registers. |
| `dependency-cycle` | warn | `hub.implies` forms a cycle. |
| `default-implies-opt-in` | warn | A default-on flag implies an opt-in one. |
| `orphan-evidence` | warn | `evidence.json` describes a flag that does not exist. |
| `deprecated-still-shipped` | info | A deprecated flag is still loaded. |
| `default-on-unstaged` | info | On by default with no lifecycle stage. |
| `default-on-no-budget` / `-no-persistence` / `-no-tests` | info | On by default with that evidence missing. |

The `info` rows are the historical gaps (most default-on flags predate lifecycle stages). They
stay advisory until those gaps are understood. Nothing here moves into the hard check without its
own reviewed change.

## Supplying missing evidence

Add an entry to `evidence.json` under the flag's name:

```json
{
  "flags": {
    "my-flag": {
      "devices": { "value": "High and Medium; dropped on low start", "source": "PR #1234" },
      "budgets": { "value": "gpu.my-flag < 0.2 ms at 1440p High; p50 0.08 ms", "source": "bench id or PR" },
      "persistence": { "na": "stores nothing", "source": "apps/web/src/flags/my-flag.ts" },
      "graduation": { "value": "what made it core, or why it was retired", "source": "issue or PR" },
      "exception": "optional: a reviewed reason to skip the default-on evidence rules"
    }
  }
}
```

Use `value` + `source` for a measured fact, or `na` + reason when it does not apply. A fact you
leave out stays `unknown`, which is the honest state. Do not write a value you have not measured.

## Worked example: `hero-landmarks`, from incomplete to graduated

Before any evidence (`--flag hero-landmarks` with an empty `evidence.json`):

- Stage `core`; defaults `high on / low off / no-hifi off` (living-ring, umbrella opt-out).
- Tests: 2 files (`integration/worldgen-link.test.ts`, `skeleton/minimal-hud.browser.test.ts`).
- Devices, budgets, persistence, graduation: `unknown`.
- Needs attention: `default-on-no-budget`, `default-on-no-persistence`.

The questions it raises, and where the answers came from:

1. **What does it cost?** PR #5858's exact-head Apple Metal 3 run measured `gpu.hero-landmarks`
   at p50 0.0667 ms, p95 0.0993 ms at 1080p High against its 0.25 ms budget, so `budgets` is now
   `measured`.
2. **What happens to saved data when it is off?** The flag file has no `apply()`; it is a render
   pass that stores nothing, so `persistence` is `n/a` with that reason.
3. **On which devices is it usable?** The living-ring policy drops it on a low start and
   with `no-render-hifi`, and it was measured on Apple Metal 3, so `devices` records both.

After those entries the row has no findings, and its `graduation` entry states the decision:
core and default-on in living-ring, with the GPU budget measured on target hardware and no saved
data at stake. A retirement works the same way: the evidence shows the flag is unused or replaced,
the stage moves to `deprecated` with an owner issue and `reviewBy`, and `deprecated-still-shipped`
tracks it until the file is removed.

## Adding a flag

Create the flag file as `docs/ops/skeleton.md` describes, then run the CLI with `--flag <name>`.
The findings list exactly what remains: a stage and owner for an experiment, a review date, and,
before it goes default-on, the budget, persistence and test evidence.

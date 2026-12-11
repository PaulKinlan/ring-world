# Turn finished flags on by default, and give every flag an easy switch

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul (in conversation, project chat, 15:51 UTC)

## Context

The gap audit of 2026-12-11 found 197 of 253 feature flags off, including all of M3.
Paul's words: "I've got really no easy way to test a bunch of these feature flags ... a
lot of the things are just stuff I've always wanted and I wanted them to get landed ... I
want them all to be enabled right now as much as possible ... analyse all of the feature
flags that actually really need to be enabled by default and then let's get them in."

Earlier records held most of this back: `2026-12-09-extra-m2-features-kept` kept M3 and
later work off "until Paul has tried it".

## Decision

1. A flag that works and is ready is turned on by default. The hold "off until Paul has
   tried it" is lifted for planned work (M2 to M6 tasks in `docs/tasks/`).
2. Every flag has an easy switch in the game: the Flags panel (`flag-hub`) is on by
   default, lists every flag with its real state, and writes short links.
3. Each turn-on is its own small pull request, so any one can be traced and reverted.
4. These stay off, whatever their state:
   - anything that pushes a frame budget over (performance comes first), until it fits;
   - shared-world features that write or show other people without a server-issued
     identity (security issue #4859), and demo presence (#4852);
   - features named after other works (#4855), until renamed;
   - debug and developer flags (`debug-grid`, `shader-debug*`, `copy-snapshots`, `fly`);
   - features Antigravity added that Paul never chose: those go to him as one card.
5. Every default keeps its `?flags=no-<name>` way back.

## Consequences

- `2026-12-09-extra-m2-features-kept` is superseded where it holds M3 and later work off
  until tried. Its "finished and checked" bar and "performance comes first" still stand.
- Frame cost cannot be measured in the cloud containers the agents run in (software
  WebGPU only). A turn-on pull request there checks startup, errors and tests, carries
  `needs-gpu-check`, and names the link Paul can open to see it on a real GPU.
- Before public launch the Flags panel should be hidden by default again (noted on the
  launch checklist, #4856).

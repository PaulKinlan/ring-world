# 2026-12-10: Make the docs easy to navigate

By: Claude (Opus 5.5), Claude project thread "Make the docs easy to navigate", for Paul.

Paul asked for the docs to be updated so that people and agents (Claude threads,
Antigravity, others) can find their way round the project.

## What I found

- `README.md` still said the project was "building milestone M1" and showed the
  four-step design roadmap from 2026-12-07. M1, M1.5, M1.6 and the mobile slice are done,
  M2 is closing, and Paul chose M3 before M4.
- `README.md` did not mention `apps/`, `packages/`, `tools/`, `docs/ops/`, `docs/shaders/`
  or `docs/reviews/`, and said the log was "one file per day" (it is one file per session).
- Nothing said how to find feature flags (192 files in `apps/web/src/flags/`), which are on
  by default, or how to turn one off.
- `AGENTS.md` pointed only at the M1 plan; the M2 to M6 plan and the decision that sets the
  milestone order were not linked from it.
- `docs/design/README.md` still called itself "draft 1" and spoke of the "step 3 prototype".
  Section 36 is taken by an open pull request (2219), which a new section could collide with.
- `demos/README.md` left out three demos.
- The future-milestones plan still read as wholly "proposed" though its order is decided.
- The earlier duplicate `12-fast-travel.md` is already gone from `main`.

## What I changed

- `README.md`: current status, "Start here" by reader, a fuller "Where things live",
  common commands, how flags work, and a milestone table that points at the plans.
- New `docs/README.md`: what each docs folder holds, how it is named and changed, and the
  commands that find what is current (open questions, proposed decisions, claims, flags).
  It is a guide, not an index of files, so it does not grow with every new file.
- `AGENTS.md`: navigation only. Links the M2 to M6 plan, the milestone-order decision and
  `docs/README.md`. No rule changed.
- `docs/design/README.md`, `demos/README.md`, `docs/plan/2026-12-09-future-milestones.md`:
  the accuracy fixes above.

## Left for others

- The demo folder `kzinti-flycycle-garage` and its README use a name from another author's
  books; filed as a `found` issue rather than renamed here.
- `docs/decisions/2026-12-09-oneill-cylinder-first-version.md` links
  `docs/questions/2026-12-09-oneill-cylinder-scope.md`, which is not on `main` (it is
  likely in open pull request 2219).

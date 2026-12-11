# Merge the HDR canvas change although three unrelated render test files fail?

- Status: answered
- Asked: 2026-12-11, by Claude Code (Fable 5.2), thread "Build the HDR sky", as a card
- Answered: Paul, 2026-12-11 19:35 UTC: "Merge with the three noted"
- Decision: `docs/decisions/2026-12-11-hdr-output-merged-with-known-render-failures.md`

## Context

Pull request 4977 (`render-hdr-output`, #4892). `pnpm check` fails in a cloud container
only in `@arcward/render#test:browser`. Run alone, the remaining failures are six tests in
three files (`terrain/ocean-seam`, `frame/hifi`, `waterfalls/pass`) that fail in the same
way on clean main (#4976). AGENTS.md says never merge on a check that skipped failures, so
the choice was Paul's.

## Options

1. Merge with the three noted (recommended): the failures are named in the check comment
   and tracked in #4976.
2. Fix those three tests first.
3. Hold for a check on a real GPU.

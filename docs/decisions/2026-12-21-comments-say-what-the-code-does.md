# Comments say what the code does, not why a shortcut is fine

- Status: accepted
- Date: 2026-12-21
- Decided by: Paul Kinlan, 2026-12-21 (decision card "How far should I go to stop comments excusing workarounds?", option "Rule, check and targeted fixes")

## Context

Paul asked how code comments shape the work of agents, because he does not want agents using
workarounds and then pointing at a comment as the reason. A scan of `main` at `fce098c`
(`.ts` under `apps/`, `packages/`, `tools/`) found:

- Two comments still called code a workaround for issues that had closed (#5497, #148). The
  #5497 code was a duplicate path that the fix had made identical to the normal one.
- About 1,200 distinct issues cited in comments; a random sample of 40 had 38 closed.
- 31 render browser tests gave software WebGPU a second, larger timing limit
  (`isSoftware ? 50 : 5`, up to 500 times the stated budget), each with a comment calling it
  "Rule-9 10x". Two Node tests capped at 67x and 200x their stated budget with the word
  "generous". About 45 hardware timestamp tests described a "SwiftShader cap = 25 ms" that the
  helper never asserts (software timing only logs, #5060).
- One comment pointed at "lines 117-120 above", which now hold different code.
- About 40 lint suppressions, all with reasons that hold up; no `@ts-ignore`.

## Decision

1. `AGENTS.md` gains "Comments say what the code does": no excuses in prose, a real shortcut
   is marked `WORKAROUND(#<open issue>): ...` and comes out when the issue closes, no line
   number pointers, numbers in comments match the code, and a person, issue or rule cited in a
   comment is not a licence. Rule 9 now says one cap on every adapter.
2. `pnpm check` runs `comment-hygiene` (`tools/check/src/comment-hygiene.ts`): shortcut wording
   without the marker and line-number pointers fail everywhere; excuse wording is capped per
   file in `comment-hygiene-allowlist.json` (31 files on this commit), which may only go down.
3. `software-timing-limits` (`tools/check/src/software-timing-limits.ts`) rejects a timing limit picked by a software-adapter flag.
4. The stale workarounds, the software caps and the two over-loose Node caps are fixed in the
   same pull request, with every touched test run on software WebGPU under extra CPU load.

Not done: removing issue numbers from comments in bulk (about 4,600 lines). It would touch
hundreds of files that other agents are working in.

## Consequences

- New excuse comments fail the check, so an agent has to fix the code or open an issue.
- `WORKAROUND(#N):` markers are searchable; when #N closes, `git grep 'WORKAROUND(#N)'` shows
  what to remove.
- The word lists can catch an innocent comment. Reword it to say what the code does; do not
  raise the allowlist.

# Tools (Dig, Draw, Build) are one at a time

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul, 2026-12-11 14:28 UTC, on a card in the thread "Fix the playtest feedback issues" (option "One tool at a time"); proposed by Claude Code (Fable 5.2)

## Context

A first-time player could not tell whether the Tools dock was "pick one" or independent
switches (#4828). With Dig and Build both on, two aim reticles and two labels sat on top of
each other at the centre of the screen.

## Decision

Tools is a single-choice set. Opening Dig puts Build away and the other way round; the dock
buttons carry the radio mark used for every single-choice control. Clicking the selected tool
again still switches it off, so "no tool" stays possible.

Draw's Stamp Kit cannot be asked whether it is open (`WorldMarkingsController` only has
`toggleKit`), so it is not closed when another tool is picked; only its pressed state moves.

## Consequences

- Only one aim reticle is on screen at a time.
- If Paul prefers independent tools, remove the two `closeOtherDockTools` calls in
  `apps/web/src/skeleton/bare-launchers.ts` and mark the dock buttons `data-aw-kind="toggle"`.
- Closing Draw's kit with the others needs an `isOpen` / `setKitOpen` on its controller.

## Update 2026-12-11 (#4827)

Accepted by Paul. Opening Draw now also puts the Dig brush and Builder Kit away. The Stamp Kit
pill stays in the right column once Draw has been used, because the kit cannot yet be asked
whether it is open; it is one small row.

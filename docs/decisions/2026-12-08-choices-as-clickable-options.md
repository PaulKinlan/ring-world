# Every choice for Paul is offered as options he can click

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (11:21 UTC: "Give me options to click so I can make choices (encode this in Agents.md)")

## Context
With two sets of agents working overnight, choices for Paul were arriving as sentences
inside status reports and issue comments ("your pick of the first ring", "accept the
toolchain record"). He reads on the move and wants to answer with a tap.

## Decision
Any choice that is Paul's to make is put to him as a card with two to four options, a
recommendation and its reason, and links to see or try the options where that is
possible. Tools that cannot show a card write the question file and comment
`Choice for Paul:` on the coordination issue; the planning agent turns it into a card
and records the answer. Work continues on the recommended option unless the step cannot
be undone.

## Consequences
- `AGENTS.md` ("Everything is written down") and `docs/questions/README.md` say so.
- Open choices at the time of this decision are re-asked as cards: the first ring (D1),
  the detmath WebAssembly toolchain record, closing M1 with known issues.

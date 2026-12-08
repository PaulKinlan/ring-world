# Questions for Paul

One file per open question, so that questions are never lost in a conversation and two
agents never ask the same thing. Named `YYYY-MM-DD-topic.md`. No index: list the folder,
or `grep -l "Status: open" docs/questions/*.md`.

Older questions live in the design sections that raised them (collected in
`docs/design/06-open-decisions.md`). New ones go here.

## Format

```markdown
# The question, as one sentence

- Status: open | answered (see ../decisions/YYYY-MM-DD-topic.md) | withdrawn
- Asked: YYYY-MM-DD by <tool or model>, for task or section <id>
- Blocks: <what cannot proceed until this is answered, or "nothing yet">

## Context
Two or three sentences. Link the design section or task.

## Options
a) ... What happens if chosen.
b) ... What happens if chosen.

## Recommendation
Which option and why, in a sentence or two. Work continues on this option until Paul
answers, unless the step cannot be undone.
```

## Rules

- Ask real decisions only: things that change what Paul gets, or that cannot be undone.
  Decide small things yourself and record them as a `proposed` decision.
- Every question reaches Paul as options he can click, two to four, one recommended
  (`AGENTS.md`, "Everything is written down"). Put the same options on the card. A tool
  without cards comments `Choice for Paul:` with this file's path on the coordination issue.
- When answered: write the decision record, change this file's status line to point at
  it, and update the design section it affects. All in one pull request.

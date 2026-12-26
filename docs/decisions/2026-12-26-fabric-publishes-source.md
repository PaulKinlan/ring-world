# Publish Arcward's source through the Fabric protocol

- Status: accepted
- Date: 2026-12-26
- Decided by: Paul, on a decision card ("Publish the code through Fabric") and in the project thread:
  Arcward is an open source project, and the point of Fabric is that everything can be worked on. The
  details below are Claude Code's.

## Context

Fabric lets other sites and agents read an app's source, copy it, propose changes and ask questions.
The GitHub repository was private and had no licence file.

## Decision

- Each production build writes a snapshot of the tracked files. `/_fabric/source` serves the text and
  `/_fabric/fork` hands out a script that rebuilds a working checkout, without git.
- Left out: `docs/log`, `docs/ops`, `docs/questions`, `docs/reviews` and `evidence` (work notes and
  operational records that name accounts), git history, and screenshots under `docs`, `demos` and
  `tools`. A file that looks like it holds a key, or a personal email address, is left out and named
  in the build log.
- Proposed edits are checked against the live source, stored, and never run or sent to GitHub.
- A suggestion is private to its sender and Paul until Paul publishes it. Questions are always private.
- No network address, cookie or player id is stored. Limits use the existing rate limit bindings plus
  site-wide caps.
- Answers are written by a person in `/admin/fabric`, behind Cloudflare Access.

## Consequences

- Every deploy publishes what is on `main`, so nothing private may be committed outside those folders.
- Published copies cannot be recalled.
- There is no alert: new messages show up only when someone opens `/admin/fabric`.
- The code is licensed under Apache-2.0 (`LICENSE`), which Paul chose on a second decision card the same
  day. Assets that name their own licence keep it.

# Released world generators are kept as frozen copies

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (decision card in the "Prepare the generator freeze" thread, task launch-generator-freeze-prep #5900)

## Context
Decision 0008 promises that a link keeps opening the same place once the game is public,
while many agents keep changing worldgen. The options are written up in
`docs/ops/generator-release.md` ("After launch") and
`docs/questions/2026-12-13-released-generator-rule.md`.

## Decision
When a released generator version N is succeeded, the pure generator code (`ringspec`,
`worldgen`, `noise`, `rng`, `detmath`, `content` data) at the release commit is built into
an immutable bundle served at `/gen/N/`, behind a small stable interface. Links with
`gen=N`, and saved or shared worlds recorded under N, load that bundle; links without
`gen` open the latest version. Code on `main` stays free to change. Each frozen copy is
registered in `tools/gen-release/src/frozen.ts`, and the golden links test runs every
released fixture through it.

## Consequences
- A follow-up task builds the frozen bundle and the `gen=N` routing in the worldgen worker
  before the first post-launch generator change.
- The app adds `gen=N` to links it makes while showing an older version.
- Saved and shared worlds record the generator version they were made with.
- An adapter is needed per old version when `core`'s tile types change.

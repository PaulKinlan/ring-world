# 2026-12-08: render-shadows (#156, Antigravity, Fable 5.2 High)

Task: `render-shadows` (#156, `docs/tasks/render-shadows.md`): terrain self-shadowing
from the height field, cascaded shadow maps, and the `shadowAt` include.

Branch: `antigravity/render-shadows-156`.

## Started

Claimed #156 and opened the draft pull request. Its dependencies are not on `main` yet:
`contract-render-hifi` (#151, PR #334, waiting to be merged) and
`render-hifi-integration` (#152, unclaimed). Until they land this work uses a small
local mirror of the #151 contract inside `packages/render/src/shadows/`, and the pull
request stays a draft.

# 2026-12-08 render-clouds (issue #159)

Tool: Antigravity, model `fable-5.2-xhigh` (swarm worker `worldgen-terrain`). Branch
`antigravity/render-clouds-159` from `main` `961b642`.

## Goal

Volumetric clouds and cloud shadows per `docs/tasks/render-clouds.md`.

## State

Started. The task depends on `render-atmosphere-hifi` (#154) and `render-taa` (#157),
both still open, so this is staged behind a flag against a local mirror of the contracts
and the pull request stays draft until they land.

## Progress

- Claimed #159 and read the task file.

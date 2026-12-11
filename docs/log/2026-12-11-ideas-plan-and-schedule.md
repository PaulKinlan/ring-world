# 2026-12-11: plan and schedule for ideas W1 to W10 and G1 to G10

Tool: Claude Code (Fable 5.2), thread "Plan and schedule all W and G ideas".

## Why

Paul (2026-12-11 15:51 UTC): "all of the w ideas and the g ideas that you've got let's get
them all planned out and scheduled." HDR sky (W1) had already been chosen to be designed
first. Design only; no code.

## What was done

- Read the gap audit, the HDR decision, the WebXR study (41), the milestones plan, the task
  file rules and a sample of task files and issues.
- Searched `apps/web/src` and `packages/*/src` for what each idea would build on (cairns,
  journal odometer, arch lens, quick jump, photo mode time scrub, postcards, migration,
  season phase, echo stones, system space, the tone map and canvas configuration). Found
  no existing use of device orientation, compute pressure, persistent storage, MIDI, HID,
  push or HDR output.
- Looked up, on 2026-12-11: the WebGPU canvas tone mapping mode (Chrome 129), the HDR
  headroom proposal (not confirmed shipped), WebGPU compatibility mode (Chrome 146, Android
  first) and the Compute Pressure API (Chrome 125, desktop, workers). Search summaries were
  read, not the full pages; each design says so and asks the builder to re-check.
- Wrote design sections 42 to 60, 64 task files, the schedule
  (`docs/plan/2026-12-11-ideas-schedule.md`), the decision record
  `2026-12-11-all-ideas-planned-and-scheduled` and the question `2026-12-11-ideas-pace`.
- Opened one issue per task, #4891 to #4954, labelled `task`, `ideas`, a size and `wave-27` to `wave-30`.

## Choices made here (not Paul's; each can be changed)

- W3 (VR) gets no new section or tasks: section 41 and its open question own it.
- W1 uses "today's picture plus a highlight gain" so that standard screens cannot change.
- W7 uses the Gamepad API for flight sticks first; WebHID only if a real stick needs it.
- W9 writes a template note first, so the feature works with no on-device model.
- W10 is a probe and an audit, not a build.
- G1, G2 and G5 are split into a single-player part (now, or with M3) and a shared part (M4).
- Waves 27 to 30 are used as schedule groups, above every existing wave.
- Smaller choices are listed in each section's "Choices" table with a default.

## Not checked

- No design was tried in a browser. Nothing was built.
- API details for HTML-in-canvas were left to the first W4 task because the trial is
  changing.
- Lap times, season lengths and compatibility mode restrictions are unknown; the first task
  of G3, G8 and W10 measures each.

# Sidekick worker messages (#4864)

Codex GPT-6.3 Astra (fleet gh-4872), 2026-12-12.

Additive core contract for design 39 sections 3, 4 and 7. The public export, channel unions and tag registration are included per the planning clarification on #114. No behaviour, UI or model invocation; consumers remain behind `?flags=sidekick`.

The four channel unions share v1 envelopes. Numeric request ids correlate refs, snapshots and images; command and task ids stay separate. Successful bindings carry typed terrain data only. The sim owns the task-area edit encoding; the snapshot pairs those bytes with the ring spec and queued state. The owner address does not authenticate a sender. Consumers still need session checks, payload validation and id aliasing.

Tests first: the envelope test initially failed on `sidekickSpawn`. With registration in place `pnpm test core` passed 160 tests in 23 files (406 ms Vitest), including a real structured-clone WebP buffer transfer. Core typecheck passed. There is no frame-loop or GPU work to measure. Workspace check evidence is recorded on PR #5439.

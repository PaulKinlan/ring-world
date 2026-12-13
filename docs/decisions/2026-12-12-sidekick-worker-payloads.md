# Sidekick worker request correlation and hand-off

- Status: proposed
- Date: 2026-12-12
- Decided by: Codex GPT-6.3 Astra (fleet gh-4872), for #4864

## Context

[Design 39](../design/39-ai-sidekicks.md) specifies the work to hand off but leaves the worker reply and snapshot formats open. Multiple requests can be outstanding for one sidekick.

## Decision

Echo a numeric request `id` for reference lookups, image capture and snapshot requests. Return successful bindings keyed by `ref`; a requested ref absent from the reply is unresolved. Keep the active task first in the queue. Restore the same snapshot the sim emitted: ring spec, state and task-area edit bytes. Use the worker envelope's `v: 1` for these messages. Keep the server lease version, replay cursor and credentials outside the worker snapshot.

## Consequences

Consumers correlate replies without relying on order and must handle missing references rather than inventing coordinates. The sim still needs to define the edit codec and any additional in-task progress needed for resumption. This is not a persisted server format or an authentication mechanism.

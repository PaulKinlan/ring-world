---
id: contract-sidekick-messages
title: "Additive core messages for sidekicks"
milestone: sidekick
wave: 18
package: packages/core
owns:
  - packages/core/src/sidekick.ts
  - packages/core/src/sidekick.test.ts
depends_on: []
critical_path: false
size: S
design: [39-ai-sidekicks.md]
---

## Goal

Give every sidekick task one shared vocabulary (39 sections 3, 4, 7): the messages between main thread, sim worker, render worker and the collector. Additive only (new optional types), so it can merge at any time under the contract rule.

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

```ts
type SidekickId = string;                       // `${ownerId}:${n}`
type SidekickRef = '@player' | '@target' | `@place:${string}` | `feature:${string}`;
type SidekickBehaviour =
  | { kind: 'follow'; keepDistM: number }
  | { kind: 'go_to'; to: SidekickRef }
  | { kind: 'terraform'; area: SidekickRef; radiusM: number; shape: 'dig'|'fill'|'flatten'|'smooth' }
  | { kind: 'dig_down'; at: SidekickRef; depthM: number }
  | { kind: 'survey'; area: SidekickRef; radiusM: number }
  | { kind: 'wait' } | { kind: 'return' };
interface SidekickTask { id: string; ownerId: string; sidekick: SidekickId; commandId: string; behaviour: SidekickBehaviour }
// MainToSim: sidekickSpawn, sidekickTask, sidekickRecall, sidekickUndo, resolveRefs, sidekickSnapshotRequest, sidekickRestore
// SimToMain: sidekickState (pose, mode, queue, status), sidekickEvent ('done'|'stuck'|'blocked'|'refused', reason code), refsResolved, sidekickSnapshot
// MainToRender: captureForSidekick { maxDim, hideAuthoredBy: 'others'|'none' }; RenderToMain: sidekickCapture { webp: ArrayBuffer }
```
Re-export from `packages/core/src/index.ts` in the same PR (one line).

## Steps

1. Write type tests first (discriminated narrowing, `v` checks) in `sidekick.test.ts`.
2. Add the types and message variants; no runtime code beyond guards.
3. Label the PR `contract`.

## Definition of done

Types merged; `pnpm check` passes workspace-wide; no existing message changed.

## Out of scope

Any behaviour logic, any UI.

# Keep a shore checkpoint while a shared boat is out

- Status: proposed
- Date: 2026-12-17
- Decided by: fleet implementer, pending Paul ([choice](../questions/2026-12-17-harbor-recovery.md))

## Context

A dropped connection must neither strand a walker offshore nor reserve a public craft forever. The two surveyed Umber Reach craft are fixtures, not persistent player inventory.

## Decision

Under [region authority](../design/22-multiplayer.md), the home region owns the ride. Preserve the last trusted shore checkpoint. Brake on disconnect and hold the seat for ten simulation seconds. During that time only the same authenticated player may resume, with a fresh server capability. After expiry discard the excursion and recall the craft. Never save an offshore camera pose as an on-foot location.

## Consequences

This is reversible in the [server prerequisite](../../apps/collector/src/harbor/authority.ts). A normal return commits only a newly swept, dry contact at the original shore. An expired ride gives no placement grant: the host must revalidate the checkpoint against current edits like any other spawn. Live boarding remains off pending #7175.

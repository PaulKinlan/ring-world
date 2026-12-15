---
id: water-house-shared-proof
title: "Verify repair authority and two-client persistence before sharing the water house"
milestone: M4
wave: 56
package: apps/web
owns:
  - apps/web/src/ring-repairs/shared-proof*
depends_on: [water-house-encounter]
critical_path: false
size: M
design: [55-repairs-you-can-see-from-anywhere.md]
---

## Goal

Make the distinction between a local restoration and a shared repair explicit. Establish whether the existing shared protocol can represent this fault before exposing the site on /w/.

## Consumes

Read #5910, the repair controller, packages/sim/src/ring-repairs/log.ts, apps/web/src/shared-world/ring-spec-header.ts and the collector’s shared routes. Use separate preview profiles and a unique preview key.

## Produces

A repeatable two-client proof or a documented protocol gap with narrowly scoped prerequisite issues. Publish the evidence and a go/no-go verdict for shared activation.

## Steps

1. Trace the write from a valid interaction to authoritative acknowledgement and readback. If the existing protocol cannot represent fault work, keep the feature gated and specify idempotency, ownership, validation and snapshot needs. Never overload free-form edits.
2. Where supported, test A and B contributing simultaneously, duplicate delivery, offline reconnect, reload, stale state, different ring and an unauthorised visitor. Check both screens and the durable record, including a region boundary.
3. Record time from acknowledgement to visible change and support a read-only spectator. Repeat under different atmosphere preferences and compare with the established M4 trial.

## Definition of done

- [ ] No production writes. Include commit, devices, preview URL, reproducible steps and observations. Require one logical repair, agreement after reload and no cross-ring leakage for a go verdict.
- [ ] If blocked, link the specific prerequisite and leave /w/ gated. Do not count this as the human #5910 sign-off.
- [ ] Verify the opt-in path on the deployed skeleton and confirm unchanged behaviour with it off. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

No schema migration, direct database writes or speculative network stack.

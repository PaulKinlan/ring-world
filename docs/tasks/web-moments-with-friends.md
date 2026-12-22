---
id: web-moments-with-friends
title: "Moments with friends: one sky, a wave, a light, a dawn watched together"
milestone: ideas
wave: 46
package: apps/web
owns:
  - apps/web/src/shared-moments/**
  - apps/web/src/avatars/gesture.ts
  - apps/web/src/live-presence/local-pose.ts
  - apps/web/src/live-presence/avatar-items.ts
  - packages/render/src/avatars/**
depends_on: []
critical_path: false
size: M
design: [79-moments-with-friends.md, 37-agent-integration-and-multiplayer.md, 61-ring-time.md]
---

## Goal

Two people who open the same `/w/<ring>` link stand under the same sky, see each other,
can wave and hold up a light, and are told when dawn is about to reach them both.

## Consumes

`nextSpectacle`, `dayLengthS` (`@arcward/light`); `ringTimeS` and the clock's `real` mode
(`@arcward/sim`); `LivePresenceController` and the pose packet's existing `emote` field.

## Produces

- `attachSharedMoments(app, presence, options?)` and the pure `SharedMoments` model.
- `AvatarGesture` (`'wave' | 'light'`) carried from the pose packet to the avatar pass.
- `LivePresenceController.setEmote(emote, durationMs)`.
- `LocalPose`: the player's feet, speed and gesture, as others should see them.

## Steps

1. One sky: shared worlds run on ring time, whatever the time in the link.
2. People who stand still stay visible; avatars stand on the ground and walk.
3. The gesture, from key to packet to raised arm and light.
4. The moments: arrival, wave, wave returned, countdown, dawn.

## Definition of done

- [ ] Two browsers on one `/w/` link see each other's wave, and both show the dawn line.
- [ ] Nothing new shows when nobody is near, in a solo world, or in clean view.
- [ ] No new wire message, server change, dependency, browser storage or default-on flag.
- [ ] `pnpm check` passes.

## Out of scope

Text or voice chat (`2026-12-09-multiplayer-v1-shared-edits-nonverbal`), friends lists,
real time in solo worlds, server clock authority.

## Needs a real GPU

How the raised arm and the light look at full quality, at dusk and by day.

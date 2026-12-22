# 79. Moments with friends

Status: **built** (2026-12-22), on in shared worlds. Paul asked for it on 2026-12-22, as one of
four ideas for making the game compelling and delightful. The choices below are proposed in
`docs/decisions/2026-12-22-moments-with-friends.md`.

## The problem

Shared worlds work: two people can open `/w/<ring>` and be on the same ring. But being there
together gave them nothing to do together, and several details got in the way:

- Each player's sky ran from the time in their own link, so one could stand in noon and the
  other in night.
- Someone who stood still, which is what people do when they watch something, sent nothing and
  faded away.
- Others were drawn standing at eye height, 1.65 m above the ground, and slid without walking.
- The pose packet had room for a gesture, but nothing sent one and nothing drew one.

## What happens now

1. **One sky.** A shared world always runs on ring time (61). A time in the link is dropped.
   Looking at another time in the Time panel is still a private preview, marked as one, with
   "Return to now".
2. **Company.** When someone comes within 120 m: "Another explorer is here."
3. **A wave** (key `;`, or the button). The arm goes up. The other person reads "Someone is
   waving to you." If they wave within 12 seconds, both read that they waved to each other.
4. **A light** (key `Shift+;`, or the button). A lamp held up for 8 seconds, which shows from as far as
   avatars are drawn. This is how to find a friend across a valley.
5. **Dawn.** With someone within 200 m, the last two minutes before dawn count down on both
   screens: "Dawn reaches you both in 0:32". When the light arrives: "Dawn. You are watching it
   together." Everyone there holds up a light.

The invite link puts a friend beside you, in the same shared world.

## Rules

- **Moments, not panels** (`2026-12-12-quiet-wonder-discovery-loop`). One line and two small
  buttons, and only while a person is near. Nothing in solo worlds. Hidden in clean view.
- **No words between players** (`2026-12-09-multiplayer-v1-shared-edits-nonverbal`).
- **People, not agents.** AI agents do not set off a moment.
- **Hidden players are left alone.** Someone who chose not to be seen gets no buttons and
  raises no light.
- **Nothing is stored.** Who was met is kept in memory and forgotten when the page closes.

## How it works

- `apps/web/src/flags/shared-worlds.ts` turns ring time on for `/w/`.
- `apps/web/src/live-presence/local-pose.ts` turns the view (an eye, at one moment) into an
  avatar's pose (feet, speed, gesture).
- The gesture uses the `emote` field the 44-byte pose packet already has (37). A change of
  gesture is sent at once. Someone standing still now sends one pose every 4 seconds.
- `packages/render/src/avatars/gesture.ts` eases the arm; `explorer-suit.wgsl` raises it;
  `avatars.wgsl` draws the lamp as one more billboard in the same draw. Someone waving beyond
  120 m, where the suit is a silhouette, shows as a light.
- `apps/web/src/shared-moments/model.ts` holds the rules as pure state, stepped four times a
  second. `boot.ts` shows it.

## Choices

| Id | Choice | Default |
| --- | --- | --- |
| MF1 | Sky in shared worlds | Always ring time; a link's time is dropped |
| MF2 | Reach of a greeting, and of a shared dawn | 120 m, and 200 m |
| MF3 | What happens at dawn | A line, and everyone near holds up a light |

## Later

- Other sights to share: an eclipse, a migration passing, a lap finished together.
- The server's clock as the authority (61), for a device whose clock is wrong.

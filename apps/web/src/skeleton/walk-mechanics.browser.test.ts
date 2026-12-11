import { deltaPosS } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { type Skeleton, startSkeleton } from './wire.ts';

let active: Skeleton | null = null;

afterEach(async () => {
  if (active?.stopAsync) await active.stopAsync();
  else active?.stop();
  active = null;
  document.body.replaceChildren();
});

async function waitMs(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

function keyEvt(type: 'keydown' | 'keyup', code: string, key: string, repeat = false): void {
  window.dispatchEvent(
    new KeyboardEvent(type, {
      key,
      code,
      repeat,
      bubbles: true,
      cancelable: true,
    }),
  );
}

describe('walking mechanics end-to-end on real ring terrain (#4785)', () => {
  it('sustains forward walk, sprint, strafe, reverse, and jump on curved ring terrain without stalling', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 400;
    canvas.style.cssText = 'width:640px;height:400px;display:block';
    const msg = document.createElement('div');
    document.body.append(canvas, msg);

    // Boot bare `/` on `amber-hollow` (hilly bishop ring that previously stalled on 8/8 headings),
    // opting out `expedition-journal` so live walking does not write `walkDistanceM` into shared
    // Chromium origin `localStorage` while sibling `chromium-isolated` suites run (#4818).
    const loc = new URL('http://localhost/r/amber-hollow?flags=no-expedition-journal');
    active = startSkeleton({
      canvas,
      message: msg,
      location: loc as unknown as Location,
      history: { replaceState() {}, state: null } as unknown as History,
      hud: true,
    });
    await active.app.started;
    await active.applied;

    // The first live view can take a while when the full check runs other skeleton boots next to
    // this one (#5131); fail with a clear message instead of a bare `spec missing`.
    const deadline = Date.now() + 30_000;
    while (!active.app.readLiveView() && Date.now() < deadline) {
      await waitMs(25);
    }
    expect(active.app.readLiveView(), 'first live sim view within 30 s').toBeTruthy();
    const spec = active.app.spec;
    expect(spec).not.toBeNull();
    if (!spec) throw new Error('spec missing');

    const readView = active.app.readCurrentView;
    expect(readView).toBeDefined();
    if (!readView) throw new Error('readCurrentView missing');

    const v0 = readView();
    expect(v0).not.toBeNull();
    if (!v0) throw new Error('view missing');
    expect(v0.mode).toBe('walk');

    // 1. Sustained KeyW hold for 1.6 s with OS key-repeat events: every 400 ms window must keep moving.
    keyEvt('keydown', 'KeyW', 'w', false);
    let prev = v0.pos;
    let totalWalkM = 0;
    for (let windowIdx = 0; windowIdx < 4; windowIdx++) {
      for (let r = 0; r < 4; r++) {
        await waitMs(100);
        keyEvt('keydown', 'KeyW', 'w', true);
      }
      const cur = readView();
      expect(cur).not.toBeNull();
      if (!cur) throw new Error('view missing');
      const stepM = Math.hypot(deltaPosS(prev, cur.pos, spec.circumferenceM), cur.pos.u - prev.u);
      expect(stepM, `walk window ${windowIdx}`).toBeGreaterThan(0.6);
      totalWalkM += stepM;
      prev = cur.pos;
    }
    expect(totalWalkM).toBeGreaterThan(3.5);

    // 2. Engage Shift sprint while holding KeyW for 600 ms: speed must exceed walk pace.
    const preSprint = readView()?.pos ?? prev;
    keyEvt('keydown', 'ShiftLeft', 'Shift', false);
    for (let r = 0; r < 6; r++) {
      await waitMs(100);
      keyEvt('keydown', 'KeyW', 'w', true);
    }
    const postSprint = readView()?.pos ?? prev;
    const sprintM = Math.hypot(
      deltaPosS(preSprint, postSprint, spec.circumferenceM),
      postSprint.u - preSprint.u,
    );
    expect(sprintM).toBeGreaterThan(2.5);
    keyEvt('keyup', 'ShiftLeft', 'Shift', false);
    keyEvt('keyup', 'KeyW', 'w', false);

    // 3. Strafe right (KeyD) and walk backward (KeyS) both produce clean movement.
    await waitMs(120);
    const preStrafe = readView()?.pos ?? postSprint;
    keyEvt('keydown', 'KeyD', 'd', false);
    await waitMs(400);
    keyEvt('keyup', 'KeyD', 'd', false);
    const postStrafe = readView()?.pos ?? preStrafe;
    expect(
      Math.hypot(deltaPosS(preStrafe, postStrafe, spec.circumferenceM), postStrafe.u - preStrafe.u),
    ).toBeGreaterThan(0.5);

    const preBack = readView()?.pos ?? postStrafe;
    keyEvt('keydown', 'KeyS', 's', false);
    await waitMs(400);
    keyEvt('keyup', 'KeyS', 's', false);
    const postBack = readView()?.pos ?? preBack;
    expect(
      Math.hypot(deltaPosS(preBack, postBack, spec.circumferenceM), postBack.u - preBack.u),
    ).toBeGreaterThan(0.5);

    // 4. Jump (Space) lifts vertically and lands back in walk mode.
    await waitMs(150);
    const preJumpH = readView()?.pos.h ?? postBack.h;
    keyEvt('keydown', 'Space', ' ', false);
    let maxH = preJumpH;
    for (let i = 0; i < 12; i++) {
      await waitMs(40);
      const h = readView()?.pos.h ?? preJumpH;
      if (h > maxH) maxH = h;
      if (i === 4) keyEvt('keyup', 'Space', ' ', false);
    }
    expect(maxH - preJumpH).toBeGreaterThan(0.4);
    expect(readView()?.mode).toBe('walk');
  }, 60_000);
});

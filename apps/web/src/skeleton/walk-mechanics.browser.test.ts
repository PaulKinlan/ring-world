import { deltaPosS, SIM_TICK_HZ } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { LiveViewPose } from '../app.ts';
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
    const { app } = active;
    const deadline = Date.now() + 30_000;
    let first = app.readLiveView();
    while (!first && Date.now() < deadline) {
      await waitMs(25);
      first = app.readLiveView();
    }
    expect(first, 'first live sim view within 30 s').toBeTruthy();
    const spec = app.spec;
    expect(spec).not.toBeNull();
    if (!spec) throw new Error('spec missing');

    const readView = app.readCurrentView;
    expect(readView).toBeDefined();
    if (!readView) throw new Error('readCurrentView missing');

    const v0 = readView();
    expect(v0).not.toBeNull();
    if (!v0) throw new Error('view missing');
    expect(v0.mode).toBe('walk');

    // readCurrentView can fall back to a twice-per-second worker message on a missed
    // shared read. Never count that sample's age as time spent holding a key (#6189).
    // Measure both distance and elapsed ticks from the same two live snapshots.
    const waitSimDelta = async (
      minDeltaS: number,
      onPoll?: (view: LiveViewPose, elapsedSimS: number) => void,
      maxWallMs = 15_000,
    ) => {
      const deadline = Date.now() + maxWallMs;
      let start = app.readLiveView();
      let elapsedSimS = 0;
      while (Date.now() < deadline) {
        await waitMs(25);
        const end = app.readLiveView();
        if (!end) continue;
        start ??= end;
        elapsedSimS = (end.tick - start.tick) / SIM_TICK_HZ;
        onPoll?.(end, elapsedSimS);
        if (elapsedSimS >= minDeltaS) {
          const distanceM = Math.hypot(
            deltaPosS(start.pos, end.pos, spec.circumferenceM),
            end.pos.u - start.pos.u,
          );
          return { start, end, distanceM };
        }
      }
      throw new Error(
        `sim time stalled: wanted +${minDeltaS.toFixed(2)}s, got +${elapsedSimS.toFixed(3)}s over ${maxWallMs} ms (#5199)`,
      );
    };

    // 1. Sustained KeyW hold for 1.6 s of sim time with OS key-repeat events: every 0.4 s sim window must keep moving.
    keyEvt('keydown', 'KeyW', 'w', false);
    let totalWalkM = 0;
    for (let windowIdx = 0; windowIdx < 4; windowIdx++) {
      let lastRepeatAt = Date.now();
      const { distanceM } = await waitSimDelta(0.4, () => {
        const now = Date.now();
        if (now - lastRepeatAt >= 90) {
          lastRepeatAt = now;
          keyEvt('keydown', 'KeyW', 'w', true);
        }
      });
      expect(distanceM, `walk window ${windowIdx}`).toBeGreaterThan(0.6);
      totalWalkM += distanceM;
    }
    expect(totalWalkM).toBeGreaterThan(3.5);

    // 2. Engage Shift sprint while holding KeyW for 0.6 s of sim time: speed must exceed walk pace.
    keyEvt('keydown', 'ShiftLeft', 'Shift', false);
    let lastSprintRepeatAt = Date.now();
    const sprint = await waitSimDelta(0.6, () => {
      const now = Date.now();
      if (now - lastSprintRepeatAt >= 90) {
        lastSprintRepeatAt = now;
        keyEvt('keydown', 'KeyW', 'w', true);
      }
    });
    expect(
      sprint.distanceM,
      `Shift+W ticks ${sprint.start.tick}–${sprint.end.tick}`,
    ).toBeGreaterThan(2.5);
    keyEvt('keyup', 'ShiftLeft', 'Shift', false);
    keyEvt('keyup', 'KeyW', 'w', false);

    // 3. Strafe right (KeyD) and walk backward (KeyS) both produce clean movement.
    await waitSimDelta(0.12);
    keyEvt('keydown', 'KeyD', 'd', false);
    const strafe = await waitSimDelta(0.4);
    keyEvt('keyup', 'KeyD', 'd', false);
    expect(strafe.distanceM).toBeGreaterThan(0.5);

    keyEvt('keydown', 'KeyS', 's', false);
    const back = await waitSimDelta(0.4);
    keyEvt('keyup', 'KeyS', 's', false);
    expect(back.distanceM).toBeGreaterThan(0.5);

    // 4. Jump (Space) lifts vertically and lands back in walk mode (#5199: sim ticks, not wall sleep).
    const settled = await waitSimDelta(0.18);
    const preJumpH = settled.end.pos.h;
    keyEvt('keydown', 'Space', ' ', false);
    let releasedSpace = false;
    let maxH = preJumpH;
    await waitSimDelta(1.0, (cur, elapsedSimS) => {
      if (cur.pos.h > maxH) maxH = cur.pos.h;
      if (!releasedSpace && elapsedSimS >= 0.18) {
        releasedSpace = true;
        keyEvt('keyup', 'Space', ' ', false);
      }
    });
    if (!releasedSpace) keyEvt('keyup', 'Space', ' ', false);
    expect(maxH - preJumpH).toBeGreaterThan(0.4);
    expect(readView()?.mode).toBe('walk');
  }, 60_000);
});

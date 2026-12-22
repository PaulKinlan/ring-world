import { deltaPosS, SIM_TICK_HZ } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import input from '../flags/input-touch-and-drag-look.ts';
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
    // Movement is measured from live snapshots, not canvas pixels.
    canvas.width = 64;
    canvas.height = 40;
    canvas.style.cssText = 'width:64px;height:40px;display:block';
    const msg = document.createElement('div');
    document.body.append(canvas, msg);

    // Walk the original amber-hollow hills (#4785). Opt out of arrival-mutating flags
    // (sector search #6274, first-light arrival framing #6641) so walk physics is tested
    // deterministically, and avoid writing walkDistanceM to shared storage (#4818).
    const loc = new URL('http://localhost/r/amber-hollow');
    loc.searchParams.set(
      'flags',
      [
        'no-app-sector-link-landing',
        'no-expedition-journal',
        'no-first-light',
        // The sim samples generated ground independently of these render passes.
        'no-render-hifi',
        'no-render-terrain',
        'no-render-atmosphere',
      ].join(','),
    );
    // Keep the default worker flags and real input bindings without loading the
    // entire page flag registry. One generator serves the single walk site.
    active = startSkeleton(
      {
        canvas,
        message: msg,
        location: loc as unknown as Location,
        history: { replaceState() {}, state: null } as unknown as History,
        genWorkers: 1,
        hud: false,
      },
      [input],
    );
    expect(await active.app.started).toBe(true);
    expect(await active.applied).toBe(true);
    await active.app.ringReady;

    expect(active.flags.map((flag) => flag.name)).toEqual([input.name]);
    expect(active.app.flags).toContain('traversal-feel');
    expect(active.app.flags).not.toContain('render-terrain');

    // Wait for a live snapshot before measuring displacement.
    const deadline = Date.now() + 30_000;
    const readView = active.app.readLiveView;
    let first = readView();
    while (!first && Date.now() < deadline) {
      await waitMs(25);
      first = readView();
    }
    if (!first) throw new Error('no live sim view within 30 s');
    const spec = active.app.spec;
    expect(spec).not.toBeNull();
    if (!spec) throw new Error('spec missing');

    expect(active.app.readCurrentView?.()?.mode).toBe('walk');

    // Use the same live sample for both position and time (#6274). A fresh
    // readCurrentView at a boundary can fall back to a half-second-old view
    // message if the worker is writing. readLiveView instead misses that poll.
    type ViewSnapshot = NonNullable<ReturnType<typeof readView>>;
    const distanceM = (from: ViewSnapshot, to: ViewSnapshot) =>
      Math.hypot(deltaPosS(from.pos, to.pos, spec.circumferenceM), to.pos.u - from.pos.u);
    const waitSimDelta = async (
      start: ViewSnapshot,
      minDeltaS: number,
      onPoll?: (view: ViewSnapshot, elapsedSimS: number) => void,
      maxWallMs = 15_000,
    ): Promise<ViewSnapshot> => {
      const deadline = Date.now() + maxWallMs;
      let latest = start;
      while (Date.now() < deadline) {
        await waitMs(25);
        const cur = readView();
        if (cur) {
          latest = cur;
          const elapsedSimS = (cur.tick - start.tick) / SIM_TICK_HZ;
          onPoll?.(cur, elapsedSimS);
          if (elapsedSimS >= minDeltaS) return cur;
        }
      }
      throw new Error(
        `sim time stalled: wanted +${minDeltaS.toFixed(2)}s, got +${((latest.tick - start.tick) / SIM_TICK_HZ).toFixed(3)}s over ${maxWallMs} ms (#5199)`,
      );
    };

    // 1. Sustained KeyW hold for 1.6 s of sim time with OS key-repeat events: every 0.4 s sim window must keep moving.
    keyEvt('keydown', 'KeyW', 'w', false);
    let prev = first;
    let totalWalkM = 0;
    for (let windowIdx = 0; windowIdx < 4; windowIdx++) {
      let lastRepeatAt = Date.now();
      const cur = await waitSimDelta(prev, 0.4, () => {
        const now = Date.now();
        if (now - lastRepeatAt >= 90) {
          lastRepeatAt = now;
          keyEvt('keydown', 'KeyW', 'w', true);
        }
      });
      const stepM = distanceM(prev, cur);
      expect(
        stepM,
        `walk window ${windowIdx} (ticks ${prev.tick}–${cur.tick}, ${totalWalkM.toFixed(2)} m walked)`,
      ).toBeGreaterThan(0.6);
      totalWalkM += stepM;
      prev = cur;
    }
    expect(totalWalkM).toBeGreaterThan(3.5);

    // 2. Engage Shift sprint while holding KeyW for 0.6 s of sim time: speed must exceed walk pace.
    keyEvt('keydown', 'ShiftLeft', 'Shift', false);
    let lastSprintRepeatAt = Date.now();
    const postSprintView = await waitSimDelta(prev, 0.6, () => {
      const now = Date.now();
      if (now - lastSprintRepeatAt >= 90) {
        lastSprintRepeatAt = now;
        keyEvt('keydown', 'KeyW', 'w', true);
      }
    });
    expect(distanceM(prev, postSprintView)).toBeGreaterThan(2.5);
    keyEvt('keyup', 'ShiftLeft', 'Shift', false);
    keyEvt('keyup', 'KeyW', 'w', false);

    // 3. Strafe right (KeyD) and walk backward (KeyS) both produce clean movement.
    const preStrafe = await waitSimDelta(postSprintView, 0.12);
    keyEvt('keydown', 'KeyD', 'd', false);
    const postStrafe = await waitSimDelta(preStrafe, 0.4);
    keyEvt('keyup', 'KeyD', 'd', false);
    expect(distanceM(preStrafe, postStrafe)).toBeGreaterThan(0.5);

    keyEvt('keydown', 'KeyS', 's', false);
    const postBack = await waitSimDelta(postStrafe, 0.4);
    keyEvt('keyup', 'KeyS', 's', false);
    expect(distanceM(postStrafe, postBack)).toBeGreaterThan(0.5);

    // 4. Jump (Space) lifts vertically and lands back in walk mode (#5199: drive by sim ticks rather than wall sleep).
    const settled = await waitSimDelta(postBack, 0.18);
    const preJumpH = settled.pos.h;
    keyEvt('keydown', 'Space', ' ', false);
    let releasedSpace = false;
    let maxH = preJumpH;
    const postJump = await waitSimDelta(settled, 1.0, (cur, elapsedSimS) => {
      if (cur.pos.h > maxH) maxH = cur.pos.h;
      if (!releasedSpace && elapsedSimS >= 0.18) {
        releasedSpace = true;
        keyEvt('keyup', 'Space', ' ', false);
      }
    });
    if (!releasedSpace) keyEvt('keyup', 'Space', ' ', false);
    if (postJump.pos.h > maxH) maxH = postJump.pos.h;
    expect(maxH - preJumpH).toBeGreaterThan(0.4);
    expect(active.app.readCurrentView?.()?.mode).toBe('walk');
  }, 60_000);
});

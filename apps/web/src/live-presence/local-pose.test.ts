import { EYE_HEIGHT_M } from '@arcward/sim';
import { describe, expect, it } from 'vitest';
import { LocalPose } from './local-pose.ts';

const C = 31_460;
const eye = (s: number, u = 0, h = 10) => ({ pos: { ts0: 0, s, u, h }, yaw: 0, pitch: 0 });

describe('the pose others see', () => {
  it('stands on its feet, not at eye height', () => {
    expect(new LocalPose().sample(eye(0), 0, C).pos.h).toBeCloseTo(10 - EYE_HEIGHT_M, 6);
  });

  it('leaves a craft where it is', () => {
    const craft = { ...eye(0), mode: 'ship' as const };
    expect(new LocalPose().sample(craft, 0, C).pos.h).toBe(10);
  });

  it('has the speed the player walks at, and none when they stop', () => {
    const p = new LocalPose();
    p.sample(eye(0), 0, C);
    const walking = p.sample(eye(0.3, 0.1), 100, C);
    expect(walking.vx).toBeCloseTo(3, 6);
    expect(walking.vy).toBeCloseTo(1, 6);
    // A second read of the same moment does not stop them.
    expect(p.sample(eye(0.3, 0.1), 101, C).vx).toBeCloseTo(3, 6);
    expect(p.sample(eye(0.3, 0.1), 200, C).vx).toBe(0);
  });

  it('walks through the seam of the ring, and does not fly off when moved', () => {
    const p = new LocalPose();
    p.sample(eye(C - 0.1), 0, C);
    expect(p.sample(eye(0.2), 100, C).vx).toBeCloseTo(3, 4);
    expect(p.sample(eye(9_000), 200, C)).toMatchObject({ vx: 0, vy: 0, vz: 0 });
    p.sample(eye(9_000), 300, C);
    expect(p.sample(eye(9_004), 60_000, C).vx).toBe(0);
  });

  it('shows a gesture until its time is up', () => {
    const p = new LocalPose();
    p.setEmote('wave', 3_000);
    expect(p.sample(eye(0), 2_999, C).emote).toBe('wave');
    expect(p.sample(eye(0), 3_000, C).emote).toBe('none');
  });
});

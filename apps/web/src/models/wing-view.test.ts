import { INPUT_BUTTONS } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { inspectWing, wingPose, wingTrim } from './wing-view.ts';

describe('thermal wing inspection', () => {
  const glide = { active: true, rollRad: 0.18 };
  it('uses deployment not speed or airborne mode; folds on landing and yields to vehicles', () => {
    expect(wingPose('none', null, 0, 0, false)).toBeNull();
    expect(wingPose('suit', null, 0, 0, false)?.open).toBe(0);
    expect(wingPose('none', glide, 0, 0.15, false)?.open).toBeCloseTo(0.5);
    expect(wingPose('none', glide, 0, 1, false)?.open).toBe(1);
    expect(wingPose('suit', { ...glide, active: false }, 1, 1, false)?.open).toBe(0);
    expect(wingPose('ship', glide, 1, 1, false)).toBeNull();
    expect(wingPose('flycycle', glide, 1, 1, false)).toBeNull();
  });
  it('submits one complete rig only on a live ring with a matching manifest and free slot', () => {
    vi.useFakeTimers();
    const port = { postMessage: vi.fn(), close: vi.fn() } as unknown as MessagePort;
    const refresh = vi.fn();
    const driver = inspectWing(port, refresh, true);
    const manifest = {
      models: [{ id: 'craft/wing-suit', kind: 'craft' } as const],
    };
    const sender = { sendCraftAttitude: vi.fn() };
    const out = new Float32Array(8);
    const pack = (models = manifest, count = 0) =>
      driver.append(out, count, 'ring', 0, models, sender);
    const deliver = (epoch: number) =>
      port.onmessage?.(
        new MessageEvent('message', {
          data: {
            epoch,
            ringKey: 'ring',
            pose: wingPose('none', glide, 1, 1, false),
            eyeHeight: 1.65,
          },
        }),
      );
    try {
      expect(pack()).toBe(0);
      deliver(0);
      expect(pack({ ...manifest, models: [] })).toBe(0);
      expect(pack(manifest, 1)).toBe(1);
      expect(sender.sendCraftAttitude).not.toHaveBeenCalled();
      expect(driver.visible('other')).toBe(false);
      expect(pack()).toBe(1);
      expect(out).toEqual(new Float32Array([7, 0, -1.65, 0, 1, 0, 0.5, 1]));
      expect(sender.sendCraftAttitude).toHaveBeenCalledWith('ring', 0, 0.38, 0.18, 1);
      vi.advanceTimersByTime(32);
      driver.reset();
      deliver(0);
      expect(pack()).toBe(0);
      vi.advanceTimersByTime(100);
      deliver(1);
      expect(pack()).toBe(1);
      vi.advanceTimersByTime(550);
      expect(pack()).toBe(0);
    } finally {
      driver.stop();
      vi.useRealTimers();
    }
    expect(port.close).toHaveBeenCalledOnce();
  });
  it('hides the pilot in first person and unloads the instance immediately on stow', () => {
    const port = { postMessage: vi.fn(), close: vi.fn() } as unknown as MessagePort;
    const driver = inspectWing(port, vi.fn(), false);
    const sendCraftAttitude = vi.fn();
    const out = new Float32Array(8);
    const pack = (active: boolean) => {
      port.onmessage?.(
        new MessageEvent('message', {
          data: {
            epoch: 0,
            ringKey: 'a',
            pose: wingPose('suit', { ...glide, active }, 0, 1, false),
            eyeHeight: 1.65,
          },
        }),
      );
      return driver.append(
        out,
        0,
        'a',
        0,
        { models: [{ id: 'craft/wing-suit', kind: 'craft' }] },
        { sendCraftAttitude },
      );
    };
    try {
      expect(pack(false)).toBe(0);
      expect(pack(true)).toBe(1);
      expect(out[0]).toBeCloseTo(0.75);
      expect(sendCraftAttitude).toHaveBeenCalledWith('a', 0, 0, 0.18, -1);
      expect(pack(false)).toBe(0);
      expect(driver.visible('a')).toBe(false);
    } finally {
      driver.stop();
    }
  });
  it('matches minimum sink trim and snaps without bank in reduced motion', () => {
    expect(wingTrim(0, INPUT_BUTTONS.jump)).toBe(1);
    expect(wingTrim(1, INPUT_BUTTONS.jump)).toBe(0);
    expect(wingTrim(-1, INPUT_BUTTONS.crouch)).toBe(0);
    expect(wingPose('suit', glide, 1, 0, true)).toEqual({ open: 1, bank: 0, flare: 1 });
  });
});

import { INPUT_BUTTONS } from '@arcward/core';
import { expect, it, vi } from 'vitest';
import { inspectWing, wingPose, wingTrim } from './wing-view.ts';

const glide = { active: true, rollRad: 0.18 };
it('uses deployment and trim, not speed or altitude; snaps without bank for reduced motion', () => {
  expect(wingPose('none', null, 0, 0, false)).toBeNull();
  expect(wingPose('suit', null, 0, 0, false)?.open).toBe(0);
  expect(wingPose('none', glide, 0, 0.15, false)?.open).toBeCloseTo(0.5);
  expect(wingPose('none', glide, 0, 1, false)?.open).toBe(1);
  expect(wingPose('ship', glide, 1, 1, false)).toBeNull();
  expect(wingPose('flycycle', glide, 1, 1, false)).toBeNull();
  expect(wingTrim(0, INPUT_BUTTONS.jump)).toBe(1);
  expect(wingTrim(1, INPUT_BUTTONS.jump)).toBe(0);
  expect(wingTrim(-1, INPUT_BUTTONS.crouch)).toBe(0);
  expect(wingPose('suit', glide, 1, 0, true)).toEqual({ open: 1, bank: 0, flare: 1 });
});

it.each([true, false])(
  'scopes one rig to a live ring and free slot (inspection=%s)',
  (inspection) => {
    vi.useFakeTimers();
    const port = { postMessage: vi.fn(), close: vi.fn() } as unknown as MessagePort;
    const driver = inspectWing(port, vi.fn(), inspection);
    const models = [{ id: 'craft/wing-suit', kind: 'craft' } as const];
    const sender = { sendCraftAttitude: vi.fn() };
    const out = new Float32Array(8);
    const pack = (entries = models, count = 0) =>
      driver.append(out, count, 'ring', 0, { models: entries }, sender);
    const deliver = (epoch: number, active = true) => {
      const pose = wingPose('suit', { ...glide, active }, 1, 1, false);
      const data = { epoch, ringKey: 'ring', pose, eyeHeight: 1.65 };
      port.onmessage?.(new MessageEvent('message', { data }));
    };
    try {
      expect(pack()).toBe(0);
      deliver(0, false);
      expect(driver.visible('ring')).toBe(inspection);
      deliver(0);
      expect(pack([])).toBe(0);
      expect(pack(models, 1)).toBe(1);
      expect(sender.sendCraftAttitude).not.toHaveBeenCalled();
      expect(driver.visible('other')).toBe(false);
      expect(pack()).toBe(1);
      const ahead = inspection ? 7 : 0.75;
      expect(out).toEqual(new Float32Array([ahead, 0, -1.65, 0, 1, 0, 0.5, 1]));
      expect(sender.sendCraftAttitude).toHaveBeenCalledWith(
        'ring',
        0,
        0.38,
        0.18,
        inspection ? 1 : -1,
      );
      vi.advanceTimersByTime(32);
      driver.reset();
      deliver(0);
      expect(pack()).toBe(0);
      vi.advanceTimersByTime(100);
      deliver(1);
      expect(pack()).toBe(1);
      vi.advanceTimersByTime(550);
      expect(pack()).toBe(0);
      deliver(1, false);
      expect(pack()).toBe(inspection ? 1 : 0);
    } finally {
      driver.stop();
      vi.useRealTimers();
    }
    expect(port.close).toHaveBeenCalledOnce();
  },
);

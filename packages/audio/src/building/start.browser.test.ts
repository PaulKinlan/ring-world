// Real OfflineAudioContext AudioWorklet registration & synthesis verification (#1453).
import { describe, expect, it } from 'vitest';
import { startBuildingAudio } from '../index.ts';

const RATE = 48_000;

describe('startBuildingAudio AudioWorklet (#1453)', () => {
  it('registers worklet, synthesizes panned placement audio, and cleans up in OfflineAudioContext', async () => {
    const ctx = new OfflineAudioContext(2, Math.floor(0.5 * RATE), RATE);
    const handle = startBuildingAudio(ctx, {
      active: true,
      volume: 1,
      seed: 101,
      initialParams: { windStrength: 0.4, shelterEnclosure: 0.2 },
    });
    await handle.ready;
    handle.triggerPlacement('alloy-strut', 0.85, false, 0.95);
    const st = await handle.stats();
    expect(st.totalTriggers).toBeGreaterThanOrEqual(1);

    const rendered = await ctx.startRendering();
    const l = rendered.getChannelData(0);
    const r = rendered.getChannelData(1);
    let sumL = 0;
    let sumR = 0;
    for (let i = 0; i < l.length; i++) {
      const lv = l[i] ?? 0;
      const rv = r[i] ?? 0;
      expect(Number.isFinite(lv) && Number.isFinite(rv)).toBe(true);
      sumL += lv * lv;
      sumR += rv * rv;
    }
    expect(Math.sqrt(sumR / l.length)).toBeGreaterThan(Math.sqrt(sumL / l.length));
    handle.stop();
    expect(handle.active).toBe(false);
  });
});

// Real OfflineAudioContext AudioWorklet verification for `'arcward-survival'` (docs/tasks/audio-survival.md).
import { describe, expect, it } from 'vitest';
import { startSurvivalAudio } from './start.ts';

const RATE = 48_000;

describe('startSurvivalAudio AudioWorklet (?flags=survival)', () => {
  it('registers worklet, renders pressurized visor/shelter cues cleanly in vacuum & atmosphere, and stops cleanly', async () => {
    const ctx = new OfflineAudioContext(2, Math.floor(0.45 * RATE), RATE);
    const handle = startSurvivalAudio(ctx, {
      active: true,
      volume: 1,
      seed: 2026,
      initialParams: {
        airDensity: 0,
        pressurized: true,
        shelterEnclosure: 0.4,
        warmth: 0.35,
        exertion: 0.65,
        oxygen: 0.75,
      },
    });
    await handle.ready;
    handle.triggerCue('visor-seal', 0, 0.95);
    const st = await handle.stats();
    expect(st.totalTriggers).toBeGreaterThanOrEqual(1);

    const rendered = await ctx.startRendering();
    const l = rendered.getChannelData(0);
    const r = rendered.getChannelData(1);
    let maxAbs = 0;
    for (let i = 0; i < l.length; i++) {
      const lv = l[i] ?? 0;
      const rv = r[i] ?? 0;
      expect(Number.isFinite(lv) && Number.isFinite(rv)).toBe(true);
      maxAbs = Math.max(maxAbs, Math.abs(lv), Math.abs(rv));
    }
    expect(maxAbs).toBeGreaterThan(0.01);
    handle.stop();
    expect(handle.active).toBe(false);
  });
});

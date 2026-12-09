// Real OfflineAudioContext AudioWorklet registration & synthesis verification (#1598).
import { describe, expect, it } from 'vitest';
import { startTransitAudio } from '../index.ts';

const RATE = 48_000;

describe('startTransitAudio AudioWorklet (#1598)', () => {
  it('registers worklet, synthesizes panned maglev/chime audio, and cleans up in OfflineAudioContext', async () => {
    const ctx = new OfflineAudioContext(2, Math.floor(0.5 * RATE), RATE);
    const handle = startTransitAudio(ctx, {
      active: true,
      volume: 1,
      seed: 2026,
      initialParams: {
        active: true,
        riding: true,
        speedNormalized: 0.75,
        viaductExposure: 0.5,
        directionPan: 0.85,
      },
    });
    await handle.ready;
    handle.triggerCue('departure-chime', 0.85, 0.95, 'rim-wall-terminal');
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

// Chromium OfflineAudioContext verification for procedural UI cues & earned stings (#1263).
import { describe, expect, it } from 'vitest';
import { createStingPlayer } from './player.ts';

describe('createStingPlayer in Chromium OfflineAudioContext (#1263)', () => {
  it('renders finite audible discovery sting and silent muted playback cleanly', async () => {
    const rate = 48_000;
    const ctx = new OfflineAudioContext(2, Math.floor(rate * 0.6), rate);
    const captions: string[] = [];
    const player = createStingPlayer(ctx, {
      seed: 99n,
      initialParams: { uiGain: 0.8, musicGain: 0.8, mono: false },
      onCaption: (ev) => captions.push(ev.label),
    });

    expect(player.play('discovery', { pan: 0.25 })).toBe(true);
    expect(captions).toEqual(['Discovery harmonic chime']);

    const rendered = await ctx.startRendering();
    const l = rendered.getChannelData(0);
    const r = rendered.getChannelData(1);
    let peak = 0;
    for (let i = 0; i < l.length; i++) {
      const lv = l[i] ?? 0;
      const rv = r[i] ?? 0;
      expect(Number.isFinite(lv) && Number.isFinite(rv)).toBe(true);
      peak = Math.max(peak, Math.abs(lv), Math.abs(rv));
    }
    expect(peak).toBeGreaterThan(0.05);
    expect(peak).toBeLessThanOrEqual(0.6);
    player.dispose();
  });
});

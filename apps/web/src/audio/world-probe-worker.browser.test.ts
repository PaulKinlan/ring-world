import { describe, expect, it, vi } from 'vitest';
import { buildRing } from '../world.ts';
import { createAudioWorldProbeClient } from './world-probe-client.ts';

describe('audio-world-probe Web Worker (Chromium live off-thread)', () => {
  it('spawns real dedicated Worker, transfers packed probe result, and terminates cleanly', async () => {
    const { spec } = buildRing('amber-hollow', { ringClass: 'tuned' });
    const client = createAudioWorldProbeClient();
    expect(client.offThread).toBe(true);

    try {
      client.requestProbe(spec, { ts0: 0, s: 10, u: 0, h: 20 }, 0, 1, 30_000);
      await vi.waitFor(
        () => {
          const latest = client.getLatest();
          expect(latest.probe).toBeDefined();
          expect(Number.isFinite(latest.probe?.groundH ?? Number.NaN)).toBe(true);
          expect(Number.isFinite(latest.hallResonance)).toBe(true);
        },
        { timeout: 10_000 },
      );
    } finally {
      client.dispose();
    }
  });
});

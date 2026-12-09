import { emptyViewState, VIEW_SNAPSHOT_BYTES, type ViewState, writeView } from '@arcward/core';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { startAudio } from './index.ts';

const RATE = 48000;

function viewBuffer(state: Partial<ViewState> | null): SharedArrayBuffer {
  const { shared, buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
  expect(shared).toBe(true);
  if (state) {
    const w = new SnapshotWriter(buffer, { name: 'view' });
    w.write(writeView, { ...emptyViewState(), ...state });
  }
  return buffer as SharedArrayBuffer;
}

/** Renders `seconds` offline and returns the RMS of the last second. */
async function renderRms(view: SharedArrayBuffer | null, seconds = 3): Promise<number> {
  const ctx = new OfflineAudioContext(2, seconds * RATE, RATE);
  const audio = startAudio(ctx, view, { volume: 1 });
  await audio.ready;
  const out = await ctx.startRendering();
  const l = out.getChannelData(0);
  let sum = 0;
  for (let i = l.length - RATE; i < l.length; i++) sum += (l[i] as number) ** 2;
  return Math.sqrt(sum / RATE);
}

/** A real context starts only after a user gesture, as in the game. */
async function liveContext(): Promise<AudioContext> {
  const button = document.createElement('button');
  button.textContent = 'start';
  document.body.append(button);
  const ctx = new AudioContext({ sampleRate: RATE });
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  button.remove();
  await ctx.resume();
  return ctx;
}

describe('startAudio', () => {
  it('runs cross-origin isolated, so the view is shared memory', () => {
    expect(globalThis.crossOriginIsolated).toBe(true);
  });

  it('plays wind with no shared memory (fixed strength)', async () => {
    expect(await renderRms(null)).toBeGreaterThan(0.005);
  });

  it('is louder high up and moving fast than standing on the ground', async () => {
    const still = await renderRms(viewBuffer({ h: 0, s: 10, prevS: 10 }));
    const flying = await renderRms(viewBuffer({ h: 1500, prevH: 1500, s: 10.6, prevS: 10 })); // 36 m/s
    expect(still).toBeGreaterThan(0);
    expect(flying).toBeGreaterThan(still * 2);
  });

  it('goes back to the fixed strength when an override is cleared', async () => {
    const ctx = await liveContext();
    const audio = startAudio(ctx, null, { fixedStrength: 0.3 });
    await audio.ready;
    audio.override(1);
    let forced = 0;
    await vi.waitFor(
      async () => {
        forced = (await audio.stats()).strength;
        expect(forced).toBeGreaterThan(0.8);
      },
      { timeout: 5000, interval: 40 },
    );
    audio.override(null);
    let back = 1;
    await vi.waitFor(
      async () => {
        back = (await audio.stats()).strength;
        expect(back).toBeLessThan(0.4);
      },
      { timeout: 5000, interval: 40 },
    );
    audio.stop();
    await ctx.close();
    expect(forced).toBeGreaterThan(0.8);
    expect(back).toBeLessThan(0.4);
  });

  it('fails stats requests that stop leaves unanswered, and later ones', async () => {
    const audio = startAudio(new OfflineAudioContext(2, RATE, RATE), null);
    const pending = audio.stats();
    audio.stop();
    await expect(pending).rejects.toThrow('audio stopped');
    await expect(audio.stats()).rejects.toThrow('not running');
  });

  it('sanitizes non-finite/negative volume and override and ignores calls after stop (#616)', async () => {
    const ctx = new OfflineAudioContext(2, RATE, RATE);
    const audio = startAudio(ctx, null, { volume: Number.NaN, fixedStrength: Number.NaN });
    expect(audio.output.gain.value).toBe(0);
    expect(() => audio.setVolume(Number.NaN)).not.toThrow();
    expect(() => audio.setVolume(Number.POSITIVE_INFINITY)).not.toThrow();
    expect(() => audio.setVolume(-1)).not.toThrow();
    audio.setVolume(0.8);
    audio.override(Number.NaN);
    await audio.ready;
    const out = await ctx.startRendering();
    const l = out.getChannelData(0);
    for (let i = 0; i < l.length; i += 64) {
      expect(Number.isFinite(l[i])).toBe(true);
    }
    audio.stop();
    expect(() => audio.setVolume(0.5)).not.toThrow();
    expect(() => audio.override(0.5)).not.toThrow();
  });

  it('follows the snapshot as it changes while playing', async () => {
    const view = viewBuffer({ h: 0 });
    const ctx = await liveContext();
    const audio = startAudio(ctx, view);
    await audio.ready;
    const w = new SnapshotWriter(view, { name: 'view' });
    // 2000 m up, 1 m per tick (60 m/s): full strength.
    w.write(writeView, { ...emptyViewState(), h: 2000, prevH: 2000, s: 1, prevS: 0 });
    let s = await audio.stats();
    await vi.waitFor(
      async () => {
        s = await audio.stats();
        expect(s.blocks).toBeGreaterThan(0);
        expect(s.reads).toBeGreaterThan(0);
        expect(s.strength).toBeGreaterThan(0.8);
      },
      { timeout: 5000, interval: 40 },
    );
    audio.stop();
    await ctx.close();
    expect(s.shared).toBe(true);
    expect(s.blocks).toBeGreaterThan(0);
    expect(s.reads).toBeGreaterThan(0);
    expect(s.failedReads).toBe(0);
    console.info('[audio] stats after ramp', JSON.stringify(s));
    expect(s.strength).toBeGreaterThan(0.8);
  });
});

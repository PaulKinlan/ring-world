import { emptyViewState, VIEW_SNAPSHOT_BYTES, type ViewState, writeView } from '@arcward/core';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { describe, expect, it } from 'vitest';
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
    await sleep(800);
    const forced = (await audio.stats()).strength;
    audio.override(null);
    await sleep(1500);
    const back = (await audio.stats()).strength;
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

  it('follows the snapshot as it changes while playing', async () => {
    const view = viewBuffer({ h: 0 });
    const ctx = await liveContext();
    const audio = startAudio(ctx, view);
    await audio.ready;
    const w = new SnapshotWriter(view, { name: 'view' });
    // 2000 m up, 1 m per tick (60 m/s): full strength.
    w.write(writeView, { ...emptyViewState(), h: 2000, prevH: 2000, s: 1, prevS: 0 });
    await sleep(1500);
    const s = await audio.stats();
    audio.stop();
    await ctx.close();
    expect(s.shared).toBe(true);
    expect(s.blocks).toBeGreaterThan(0);
    expect(s.reads).toBeGreaterThan(0);
    expect(s.failedReads).toBe(0);
    console.info('[audio] stats after 1.5 s', JSON.stringify(s));
    expect(s.strength).toBeGreaterThan(0.8);
  });
});

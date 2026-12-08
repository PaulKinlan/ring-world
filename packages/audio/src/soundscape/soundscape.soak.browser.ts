// Soak: run the procedural macro soundscape worklet (`startSoundscapeAudio`) for SOAK_S seconds
// (default 300; override with `VITE_SOAK_S=10 pnpm soak`) on a live AudioContext while a 60 Hz
// loop streams both the shared ViewSnapshot and lock-free SoundscapeParams updates.
import { emptyViewState, VIEW_SNAPSHOT_BYTES, writeView } from '@arcward/core';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { startSoundscapeAudio } from '../index.ts';

const SOAK_S = Number(import.meta.env.VITE_SOAK_S ?? 300);

it(`plays ${SOAK_S} s of changing procedural soundscape without underruns`, {
  timeout: (SOAK_S + 60) * 1000,
}, async () => {
  const { shared, buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
  expect(shared).toBe(true);
  const view = buffer as SharedArrayBuffer;
  const writer = new SnapshotWriter(view, { name: 'view' });
  const state = emptyViewState();

  const button = document.createElement('button');
  button.textContent = 'start soundscape soak';
  document.body.append(button);
  const ctx = new AudioContext();
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  button.remove();
  await ctx.resume();

  const handle = startSoundscapeAudio(ctx, view, { seed: 0x4152_4357_4152_4402n });
  await handle.ready;

  let tick = 0;
  const timer = setInterval(() => {
    const t = tick / 60;
    state.tick = ++tick;
    state.prevS = state.s;
    state.prevH = state.h;
    state.h = 1200 + 1200 * Math.sin((2 * Math.PI * t) / 30);
    state.s = (state.s + (25 + 25 * Math.sin((2 * Math.PI * t) / 15)) / 60) % 64;
    if (state.s < state.prevS) state.prevS -= 64;
    writer.write(writeView, state);

    handle.setParams({
      rimProximity: 0.5 + 0.5 * Math.sin((2 * Math.PI * t) / 11),
      rimPan: Math.sin((2 * Math.PI * t) / 5),
      highAltitude: 0.5 + 0.5 * Math.cos((2 * Math.PI * t) / 17),
      enclosure: 0.5 + 0.5 * Math.sin((2 * Math.PI * t) / 9),
      caveDepth: 0.5 + 0.5 * Math.cos((2 * Math.PI * t) / 13),
      dripActivity: 0.5 + 0.5 * Math.sin((2 * Math.PI * t) / 7),
      daylight: 0.5 + 0.5 * Math.cos((2 * Math.PI * t) / 19),
      waterProximity: 0.5 + 0.5 * Math.sin((2 * Math.PI * t) / 8 + 1),
      mono: Math.floor(t / 4) % 2 === 1,
    });
  }, 1000 / 60);

  const at: number[] = [];
  let seen = 0;
  const watch = setInterval(() => {
    const u = handle.underruns ?? 0;
    for (; seen < u; seen++) at.push(Math.round(ctx.currentTime));
  }, 1000);

  await new Promise((r) => setTimeout(r, SOAK_S * 1000));
  clearInterval(timer);
  clearInterval(watch);
  console.info('[soundscape soak] underruns at (s):', JSON.stringify(at));
  const s = await handle.stats();
  handle.stop();
  await ctx.close();
  console.info(`[soundscape soak] ${SOAK_S} s, rate ${ctx.sampleRate}:`, JSON.stringify(s));

  expect(s.sharedView).toBe(true);
  expect(s.sharedParams).toBe(true);
  expect(s.blocks).toBeGreaterThan(0);
  expect(s.failedViewReads).toBeLessThanOrEqual(Math.ceil(s.viewReads / 1000));
  expect(s.failedParamReads).toBeLessThanOrEqual(Math.ceil(s.paramReads / 1000));
  expect(s.underruns).toBe(0);
});

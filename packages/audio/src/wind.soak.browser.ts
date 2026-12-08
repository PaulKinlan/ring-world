// Soak: the wind for SOAK_S seconds (default 300) on a real AudioContext while a 60 Hz
// writer moves the player, then the underrun count. Run with `pnpm soak` in this package.
// The task's bar is zero underruns over 5 minutes with the game running; until the
// walking skeleton exists this runs the wind and the snapshot writer only.
import { emptyViewState, VIEW_SNAPSHOT_BYTES, writeView } from '@arcward/core';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { startAudio } from './index.ts';

const SOAK_S = Number(import.meta.env.VITE_SOAK_S ?? 300);

it(`plays ${SOAK_S} s of changing wind`, { timeout: (SOAK_S + 60) * 1000 }, async () => {
  const { buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
  const view = buffer as SharedArrayBuffer;
  const w = new SnapshotWriter(view, { name: 'view' });
  const state = emptyViewState();
  const button = document.createElement('button');
  button.textContent = 'start';
  document.body.append(button);
  const ctx = new AudioContext();
  button.onclick = () => void ctx.resume();
  await userEvent.click(button);
  await ctx.resume();
  const audio = startAudio(ctx, view);
  await audio.ready;
  let tick = 0;
  const timer = setInterval(() => {
    // Climb and fall over 40 s, speed swinging 0 to 50 m/s over 15 s.
    const t = tick / 60;
    state.tick = ++tick;
    state.prevS = state.s;
    state.prevH = state.h;
    state.h = 1000 + 1000 * Math.sin((2 * Math.PI * t) / 40);
    state.s = (state.s + (25 + 25 * Math.sin((2 * Math.PI * t) / 15)) / 60) % 64;
    if (state.s < state.prevS) state.prevS -= 64; // stay in one tile for the speed reading
    w.write(writeView, state);
  }, 1000 / 60);
  // When underruns happen, in seconds from the start, to tell a burst from a trickle.
  const at: number[] = [];
  let seen = 0;
  const watch = setInterval(() => {
    const u = audio.underruns ?? 0;
    for (; seen < u; seen++) at.push(Math.round(ctx.currentTime));
  }, 1000);
  await new Promise((r) => setTimeout(r, SOAK_S * 1000));
  clearInterval(timer);
  clearInterval(watch);
  console.info('[audio soak] underruns at (s):', JSON.stringify(at));
  const s = await audio.stats();
  audio.stop();
  await ctx.close();
  console.info(`[audio soak] ${SOAK_S} s, rate ${ctx.sampleRate}:`, JSON.stringify(s));
  // A failed read keeps the last values for one more read (about 11 ms): harmless, but rare.
  expect(s.failedReads).toBeLessThan(s.reads / 1000);
  expect(s.underruns).toBe(0);
});

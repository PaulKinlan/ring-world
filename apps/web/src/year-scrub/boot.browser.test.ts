// Chromium tests for the year row and its controller (#4950): the three the task names
// (leaving photo mode returns to the real date; reduced motion disables auto-play and the
// fade; scrubbed views do not count for hunts or journeys), the clip, and "sit".
import type { RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import type { ClipCaptureResult, ClipCaptureSession } from '../clip-capture/types.ts';
import { attachYearScrub, type YearScrubController } from './boot.ts';
import { keyframeOffsets, yearInfo } from './model.ts';
import type { YearScrubSender } from './render-bridge.ts';
import type { YearSampler } from './sampler.ts';

const SPEC = { name: 'Amber Hollow' } as unknown as RingSpec;

const sampler: YearSampler = () => ({
  info: yearInfo(7 * 3600, 3600),
  todayTurns: 0.25,
  frames: keyframeOffsets().map((offsetDeg) => ({
    offsetDeg,
    phaseDeg: (90 + offsetDeg) % 360,
    growthScale: 1,
    wetnessScale: 1,
    weather: null,
  })),
});

function setup(over: { reduced?: boolean; clip?: ClipCaptureSession } = {}) {
  const calls: string[] = [];
  const sender: YearScrubSender = {
    keyframes: (f) => void calls.push(`keyframes:${f.length}`),
    show: (deg, reduced) => void calls.push(`show:${deg}:${reduced ? 'step' : 'fade'}`),
    leave: () => void calls.push('leave'),
    close: () => void calls.push('close'),
  };
  const simSend = vi.fn();
  const app = {
    spec: SPEC,
    address: { ring: 'amber-hollow' },
    sim: { send: simSend },
    readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 10, u: 5, h: 2 }, look: [0, 0] }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 10, u: 5, h: 2 },
      look: [0, 0],
      timeS: 1000,
      mode: 'walk',
    }),
    onRingChange: () => () => {},
  } as unknown as App;
  const drawer = document.createElement('div');
  drawer.className = 'aw-photo-drawer';
  drawer.hidden = true;
  const canvas = document.createElement('canvas');
  document.body.append(canvas, drawer);
  const saved: { blob: Blob; name: string }[] = [];
  let opened = 0;
  const ctrl = attachYearScrub(app, {
    renderSender: sender,
    sampler,
    reducedMotion: () => over.reduced === true,
    openPhotoMode: () => {
      opened++;
      drawer.hidden = false;
    },
    ...(over.clip ? { startClip: async () => over.clip as ClipCaptureSession } : {}),
    saveBlob: (blob, name) => void saved.push({ blob, name }),
    nextFrame: () => Promise.resolve(),
    autoRun: false,
  });
  return { ctrl, calls, simSend, drawer, canvas, saved, opened: () => opened };
}

function fakeClip(): ClipCaptureSession & { frames: number } {
  const s = {
    backend: 'webcodecs' as const,
    width: 2,
    height: 2,
    fps: 30,
    maxDurationMs: 14_000,
    maxBytes: 1e6,
    frames: 0,
    captureFrame() {
      s.frames++;
      return true;
    },
    async finish(): Promise<ClipCaptureResult> {
      return {
        ok: true,
        backend: 'webcodecs',
        codec: 'vp9',
        mimeType: 'video/webm',
        width: 2,
        height: 2,
        framesCaptured: s.frames,
        framesDropped: 0,
        durationMs: 12_000,
        blob: new Blob(['x'], { type: 'video/webm' }),
      };
    },
    abort() {},
  };
  return s;
}

describe('year scrub in photo mode', () => {
  let ctrl: YearScrubController | null = null;
  afterEach(() => {
    ctrl?.stop();
    ctrl = null;
    document.body.replaceChildren();
    document.getElementById('aw-year-scrub-style')?.remove();
  });

  it('adds a year row to the open drawer, with the date and season named', async () => {
    const t = setup();
    ctrl = t.ctrl;
    t.drawer.hidden = false;
    ctrl.tick(0);
    const dial = t.drawer.querySelector<HTMLInputElement>('.aw-year-dial');
    expect(dial).not.toBeNull();
    await ctrl.setOffset(90);
    expect(t.calls).toEqual(['keyframes:24', 'show:90:fade']);
    expect(t.drawer.querySelector('.aw-year-date')?.textContent).toBe('Midautumn, day 4 of 7');
    expect(dial?.getAttribute('aria-valuetext')).toBe('Midautumn, day 4 of 7');
    expect(dial?.value).toBe('90');
    // Turning the dial itself does the same.
    if (dial) {
      dial.value = '180';
      dial.dispatchEvent(new Event('input'));
    }
    await vi.waitFor(() => expect(t.calls.at(-1)).toBe('show:180:fade'));
  });

  it('leaving photo mode returns to the real date', async () => {
    const t = setup();
    ctrl = t.ctrl;
    t.drawer.hidden = false;
    ctrl.tick(0);
    await ctrl.setOffset(120);
    expect(ctrl.previewing).toBe(true);
    t.drawer.hidden = true;
    ctrl.tick(0);
    expect(ctrl.previewing).toBe(false);
    expect(ctrl.offsetDeg).toBe(0);
    expect(t.calls.at(-1)).toBe('leave');
    // Opening again starts from today.
    t.drawer.hidden = false;
    ctrl.tick(0);
    expect(t.drawer.querySelector('.aw-year-date')?.textContent).toBe(
      'Today: Midsummer, day 2 of 7',
    );
  });

  it('turning the dial back to today lets go of the preview', async () => {
    const t = setup();
    ctrl = t.ctrl;
    t.drawer.hidden = false;
    ctrl.tick(0);
    await ctrl.setOffset(45);
    await ctrl.setOffset(0);
    expect(t.calls.at(-1)).toBe('leave');
    expect(ctrl.previewing).toBe(false);
  });

  it('auto-play turns the year a little each frame and stops when photo mode closes', async () => {
    const t = setup();
    ctrl = t.ctrl;
    t.drawer.hidden = false;
    ctrl.tick(0);
    ctrl.togglePlay();
    await vi.waitFor(() => expect(ctrl?.playing).toBe(true));
    ctrl.tick(0.1);
    ctrl.tick(0.1);
    expect(ctrl.offsetDeg).toBeCloseTo(2, 6);
    expect(t.calls.at(-1)).toBe('show:2:fade');
    t.drawer.hidden = true;
    ctrl.tick(0.1);
    expect(ctrl.playing).toBe(false);
    expect(t.calls.at(-1)).toBe('leave');
  });

  it('reduced motion disables auto-play and the fade', async () => {
    const t = setup({ reduced: true });
    ctrl = t.ctrl;
    t.drawer.hidden = false;
    ctrl.tick(0);
    ctrl.togglePlay();
    await Promise.resolve();
    ctrl.tick(1);
    expect(ctrl.playing).toBe(false);
    expect(ctrl.offsetDeg).toBe(0);
    const play = [...t.drawer.querySelectorAll('button')].find(
      (b) => b.textContent === 'Play the year',
    );
    expect(play?.disabled).toBe(true);
    // The dial steps from keyframe to keyframe, and tells the renderer not to fade.
    await ctrl.setOffset(100);
    expect(ctrl.offsetDeg).toBe(105);
    expect(t.calls.at(-1)).toBe('show:105:step');
  });

  it('scrubbed views do not count for hunts or journeys: the sim and storage never hear of them', async () => {
    const clip = fakeClip();
    const t = setup({ clip });
    ctrl = t.ctrl;
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    t.drawer.hidden = false;
    ctrl.tick(0);
    await ctrl.setOffset(200);
    ctrl.togglePlay();
    await vi.waitFor(() => expect(ctrl?.playing).toBe(true));
    ctrl.tick(0.1);
    await ctrl.saveYear();
    ctrl.backToToday();
    // No setTime, no setTimeScale, no message of any kind to the sim; nothing stored.
    expect(t.simSend).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });

  it('saves the year as a clip: one turn of the year, then back to where the dial was', async () => {
    const clip = fakeClip();
    const t = setup({ clip });
    ctrl = t.ctrl;
    t.drawer.hidden = false;
    ctrl.tick(0);
    await ctrl.setOffset(60);
    expect(await ctrl.saveYear()).toBe(true);
    expect(clip.frames).toBe(360);
    expect(t.saved).toHaveLength(1);
    expect(t.saved[0]?.name).toBe('arcward-year-amber-hollow.webm');
    expect(t.calls.filter((c) => c.startsWith('show:')).length).toBeGreaterThanOrEqual(361);
    expect(ctrl.offsetDeg).toBe(60);
    expect(t.calls.at(-1)).toBe('show:60:fade');
    expect(t.drawer.querySelector('.aw-year-status')?.textContent).toBe(
      'Saved arcward-year-amber-hollow.webm.',
    );
  });

  it('sit opens photo mode and puts the keyboard on the year dial', async () => {
    const t = setup();
    ctrl = t.ctrl;
    const sitBtn = document.querySelector<HTMLButtonElement>('.aw-year-sit');
    expect(sitBtn?.textContent).toBe('Sit and watch the year');
    sitBtn?.click();
    expect(t.opened()).toBe(1);
    await vi.waitFor(() =>
      expect(document.activeElement?.classList.contains('aw-year-dial')).toBe(true),
    );
    expect(sitBtn?.hidden).toBe(true);
    expect(t.calls).toEqual(['keyframes:24']);
  });
});

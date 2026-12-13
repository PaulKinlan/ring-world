// `?flags=year-scrub` on the page (idea G9, design 59, task web-year-scrub #4950): photo
// mode's drawer gains a year row. Turning its dial shows the view at another day of the
// year; "Play the year" turns it slowly; "Save the year" makes a short clip.
//
// It is a view, not time travel. Nothing here sends the sim a message, sets a time or
// writes storage: only the render worker is told which day's season state to draw with.
// So vista hunts, journeys, laps and anything else that counts see the real date
// throughout (design 61: what counts uses ring time, never a previewed clock).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import type { ClipCaptureCanvasLike, ClipCaptureSession } from '../clip-capture/types.ts';
import {
  clipFrameOffset,
  phaseAtOffset,
  snapForReducedMotion,
  stepAutoPlay,
  wrapDeg,
  YEAR_CLIP_FPS,
  YEAR_CLIP_SECONDS,
  yearDateLabel,
} from './model.ts';
import { createYearScrubSender, type YearScrubSender } from './render-bridge.ts';
import type { YearSample, YearSampler } from './sampler.ts';
import { mountSitButton, mountYearRow, type SitButton, type YearRow } from './ui.ts';

export { YEAR_SCRUB_STYLE_ID } from './ui.ts';

/** How often the page looks for photo mode opening or closing. */
const WATCH_MS = 400;
/** Keyframes are worked out again after this long, or this far. */
const STALE_S = 60;
const STALE_MOVE_M = 500;

export interface AttachYearScrubOptions {
  readonly doc?: Document;
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: YearScrubSender;
  /** False when `?flags=no-season-look` / umbrella / lowStart disabled `season-look` (#5717). */
  readonly seasonLookEnabled?: boolean;
  /** Works out the year's keyframes. Default: worldgen, loaded on first use. */
  readonly sampler?: YearSampler;
  readonly reducedMotion?: () => boolean;
  /** Opens photo mode. Default: its own Shift+P shortcut. */
  readonly openPhotoMode?: () => void;
  readonly startClip?: (canvas: ClipCaptureCanvasLike) => Promise<ClipCaptureSession>;
  readonly saveBlob?: (blob: Blob, filename: string) => void;
  /** Resolves when the next frame has been drawn. Default: two animation frames. */
  readonly nextFrame?: () => Promise<void>;
  /** Real seconds. */
  readonly now?: () => number;
  /** False in tests that drive `tick()` by hand. */
  readonly autoRun?: boolean;
}

export interface YearScrubController {
  /** Degrees of year past today the dial shows; 0 is today. */
  readonly offsetDeg: number;
  readonly playing: boolean;
  readonly previewing: boolean;
  /** Turns the dial. */
  setOffset(offsetDeg: number): Promise<void>;
  togglePlay(): void;
  backToToday(): void;
  saveYear(): Promise<boolean>;
  /** Sits down: lets go of the pointer and opens photo mode with the year row. */
  sit(): void;
  /** One watch step and one auto-play step of `dtS` seconds. */
  tick(dtS: number): void;
  stop(): void;
}

type YearApp = Pick<App, 'spec' | 'address' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>;

function defaultReducedMotion(doc: Document): () => boolean {
  return () => {
    try {
      return Boolean(doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  };
}

function saveBlobAsDownload(doc: Document): (blob: Blob, filename: string) => void {
  return (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const link = doc.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    doc.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
}

function safeSlug(raw: string): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s.slice(0, 48) || 'ring';
}

function isSeasonLookDisabledByAddress(flags: readonly string[] | undefined): boolean {
  if (!Array.isArray(flags)) return false;
  if (flags.includes('no-season-look') || flags.includes('-season-look')) return true;
  if (flags.includes('season-look')) return false;
  return (
    flags.includes('no-living-ring') ||
    flags.includes('-living-ring') ||
    flags.includes('no-render-hifi') ||
    flags.includes('-render-hifi')
  );
}

export function attachYearScrub(
  app: YearApp,
  opts: AttachYearScrubOptions = {},
): YearScrubController {
  const doc = opts.doc ?? globalThis.document;
  const win = doc.defaultView;
  const now = opts.now ?? (() => Date.now() / 1000);
  const reducedMotion = opts.reducedMotion ?? defaultReducedMotion(doc);
  const seasonLookEnabled =
    opts.seasonLookEnabled ?? !isSeasonLookDisabledByAddress(app.address?.flags);
  const sender: YearScrubSender | null =
    opts.renderSender ?? (opts.renderPort ? createYearScrubSender(opts.renderPort) : null);
  const saveBlob = opts.saveBlob ?? saveBlobAsDownload(doc);
  const nextFrame =
    opts.nextFrame ??
    (() =>
      new Promise<void>((resolve) => {
        const raf = win?.requestAnimationFrame?.bind(win);
        if (!raf) setTimeout(resolve, 34);
        else raf(() => raf(() => resolve()));
      }));

  let stopped = false;
  let spec: RingSpec | undefined = app.spec;
  let row: YearRow | null = null;
  let drawer: HTMLElement | null = null;
  let offsetDeg = 0;
  let playing = false;
  let previewing = false;
  let saving = false;
  let sample: YearSample | null = null;
  let sampledAtS = Number.NEGATIVE_INFINITY;
  let sampledPos: RingPos | null = null;
  let sampler: YearSampler | undefined = opts.sampler;
  let wantOpen = false;

  const pose = (): { pos: RingPos; timeS: number } | null => {
    const cur = app.readCurrentView?.();
    if (cur) return { pos: cur.pos, timeS: cur.timeS };
    const live = app.readLiveView();
    return live ? { pos: live.pos, timeS: 0 } : null;
  };

  const dateText = (): string => {
    if (!sample) return offsetDeg === 0 ? 'Today' : '';
    const label = yearDateLabel(sample.info, phaseAtOffset(sample.todayTurns, offsetDeg));
    return offsetDeg === 0 ? `Today: ${label}` : label;
  };

  const sync = (): void => {
    row?.sync({
      offsetDeg,
      dateText: dateText(),
      playing,
      reducedMotion: reducedMotion(),
      saving,
    });
  };

  const leavePreview = (): void => {
    playing = false;
    offsetDeg = 0;
    if (previewing) {
      previewing = false;
      sender?.leave();
    }
    sync();
  };

  /** Makes sure the keyframes for here and now are with the render worker. */
  const ensureSample = async (): Promise<boolean> => {
    if (stopped || !spec) return false;
    const at = pose();
    if (!at) return false;
    const fresh =
      sample !== null &&
      sampledPos !== null &&
      now() - sampledAtS < STALE_S &&
      Math.hypot(at.pos.s - sampledPos.s, at.pos.u - sampledPos.u) < STALE_MOVE_M &&
      at.pos.ts0 === sampledPos.ts0;
    // While a preview is up the picture keeps the keyframes it started with.
    if (sample !== null && (fresh || previewing)) return true;
    try {
      if (!sampler) sampler = (await import('./sampler.ts')).sampleYear;
      if (stopped || !spec) return false;
      sample = sampler(spec, at.pos, at.timeS);
      sampledAtS = now();
      sampledPos = { ...at.pos };
      const framesToSend = seasonLookEnabled
        ? sample.frames
        : sample.frames.map(({ seasonLook: _ignored, ...rest }) => rest);
      sender?.keyframes(framesToSend, seasonLookEnabled);
      return true;
    } catch (err) {
      obs.error(err, { kind: 'year-scrub.sample' });
      row?.say('The year could not be worked out here.');
      return false;
    }
  };

  const showOffset = (deg: number): void => {
    const reduced = reducedMotion();
    offsetDeg = reduced ? snapForReducedMotion(deg) : wrapDeg(deg);
    if (offsetDeg === 0 && !playing && !saving) {
      // Today is the normal view: let go, so the live weather shows again.
      if (previewing) {
        previewing = false;
        sender?.leave();
      }
    } else {
      previewing = true;
      sender?.show(offsetDeg, reduced);
    }
    sync();
  };

  const setOffset = async (deg: number): Promise<void> => {
    if (stopped || saving) return;
    if (!(await ensureSample())) return;
    if (stopped) return;
    showOffset(deg);
  };

  const togglePlay = (): void => {
    if (stopped || saving) return;
    if (playing) {
      playing = false;
      sync();
      return;
    }
    if (reducedMotion()) {
      row?.say('Auto-play is off because your device asks for reduced motion.');
      return;
    }
    void ensureSample().then((ok) => {
      if (!ok || stopped || saving) return;
      playing = true;
      sync();
    });
  };

  const saveYear = async (): Promise<boolean> => {
    if (stopped || saving) return false;
    const canvas = doc.querySelector('canvas') as unknown as ClipCaptureCanvasLike | null;
    if (!canvas) {
      row?.say('There is no picture to save yet.');
      return false;
    }
    if (!(await ensureSample())) return false;
    saving = true;
    playing = false;
    const startOffset = offsetDeg;
    sync();
    row?.say('Saving the year…');
    let session: ClipCaptureSession | null = null;
    try {
      const frames = YEAR_CLIP_SECONDS * YEAR_CLIP_FPS;
      if (opts.startClip) session = await opts.startClip(canvas);
      else {
        const { createFlightClipCapture } = await import('../clip-capture/index.ts');
        session = await createFlightClipCapture({
          canvas,
          fps: YEAR_CLIP_FPS,
          maxDurationMs: (YEAR_CLIP_SECONDS + 2) * 1000,
        });
      }
      if (session.backend === 'unsupported') {
        row?.say('This browser cannot save a clip.');
        return false;
      }
      const reduced = reducedMotion();
      for (let i = 0; i < frames; i++) {
        if (stopped || !saving) {
          session.abort();
          return false;
        }
        const deg = clipFrameOffset(i, frames);
        offsetDeg = reduced ? snapForReducedMotion(deg) : deg;
        previewing = true;
        sender?.show(offsetDeg, reduced);
        sync();
        await nextFrame();
        if (session.backend === 'webcodecs') {
          // A busy encoder refuses a frame: give it a few frames to catch up, not a gap.
          for (let tries = 0; tries < 8 && !session.captureFrame(); tries++) await nextFrame();
        }
        if (i % YEAR_CLIP_FPS === 0) {
          row?.say(`Saving the year… ${Math.round((i / frames) * 100)}%`);
        }
      }
      const result = await session.finish();
      session = null;
      if (!result.ok) {
        row?.say(`The clip could not be saved: ${result.message}`);
        return false;
      }
      const name = `arcward-year-${safeSlug(app.address?.ring || spec?.name || 'ring')}.webm`;
      saveBlob(result.blob, name);
      row?.say(`Saved ${name}.`);
      obs.event('year-scrub.clip', { frames: result.framesCaptured, bytes: result.blob.size });
      return true;
    } catch (err) {
      session?.abort();
      obs.error(err, { kind: 'year-scrub.clip' });
      row?.say('The clip could not be saved.');
      return false;
    } finally {
      saving = false;
      if (!stopped) showOffset(startOffset);
    }
  };

  const openPhotoMode =
    opts.openPhotoMode ??
    (() => {
      const KeyEv = win?.KeyboardEvent;
      if (!win || !KeyEv) return;
      win.dispatchEvent(
        new KeyEv('keydown', {
          code: 'KeyP',
          key: 'P',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

  const sit = (): void => {
    if (stopped) return;
    try {
      doc.exitPointerLock?.();
    } catch {
      // No pointer lock to let go of.
    }
    wantOpen = true;
    if (!drawerOpen()) openPhotoMode();
    watch();
  };

  const findDrawer = (): HTMLElement | null => doc.querySelector<HTMLElement>('.aw-photo-drawer');
  const drawerOpen = (): boolean => {
    const d = findDrawer();
    return !!d && !d.hidden;
  };

  const sitButton: SitButton = mountSitButton(doc, sit);

  /** Follows photo mode: the row exists while the drawer does; closing it ends the preview. */
  const watch = (): void => {
    if (stopped) return;
    const d = findDrawer();
    if (d !== drawer) {
      row?.dispose();
      row = null;
      drawer = d;
      if (d) {
        row = mountYearRow(doc, d, {
          onDial: (deg) => {
            playing = false;
            void setOffset(deg);
          },
          onPlayToggle: togglePlay,
          onSave: () => void saveYear(),
          onToday: leavePreview,
        });
        sync();
      }
    }
    const open = !!d && !d.hidden;
    sitButton.setHidden(open);
    if (open && wantOpen) {
      wantOpen = false;
      void ensureSample().then(() => {
        sync();
        row?.root.querySelector<HTMLInputElement>('.aw-year-dial')?.focus();
      });
    }
    // Leaving photo mode returns to the real date.
    if (!open && (previewing || playing || offsetDeg !== 0) && !saving) leavePreview();
    if (!open && saving) saving = false;
  };

  const tick = (dtS: number): void => {
    if (stopped) return;
    watch();
    if (!playing || saving) return;
    if (reducedMotion()) {
      playing = false;
      sync();
      return;
    }
    showOffset(stepAutoPlay(offsetDeg, dtS, false));
  };

  const offRing = app.onRingChange?.((next) => {
    spec = next.spec;
    sample = null;
    sampledPos = null;
    leavePreview();
  });

  let watchTimer: ReturnType<typeof setInterval> | null = null;
  let rafId = 0;
  let lastMs = 0;
  if (opts.autoRun !== false) {
    watchTimer = setInterval(watch, WATCH_MS);
    const raf = win?.requestAnimationFrame?.bind(win);
    if (raf) {
      const loop = (ms: number): void => {
        if (stopped) return;
        if (playing) tick(lastMs > 0 ? (ms - lastMs) / 1000 : 0);
        lastMs = ms;
        rafId = raf(loop);
      };
      rafId = raf(loop);
    }
  }
  watch();

  return {
    get offsetDeg() {
      return offsetDeg;
    },
    get playing() {
      return playing;
    },
    get previewing() {
      return previewing;
    },
    setOffset,
    togglePlay,
    backToToday: leavePreview,
    saveYear,
    sit,
    tick,
    stop() {
      if (stopped) return;
      if (previewing) sender?.leave();
      stopped = true;
      previewing = false;
      playing = false;
      saving = false;
      if (watchTimer !== null) clearInterval(watchTimer);
      if (rafId) win?.cancelAnimationFrame?.(rafId);
      offRing?.();
      row?.dispose();
      row = null;
      sitButton.dispose();
      sender?.close();
    },
  };
}

import { listWorldGenerators } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { AUDIO_A11Y_CHANGE_EVENT, AUDIO_CAPTIONS_CUE_EVENT } from '../audio/a11y-bridge.ts';
import {
  AUDIO_COMPASS_GLOBAL_KEY,
  AUDIO_COMPASS_HUD_CSS,
  attachAudioCompass,
  shouldHandleAudioCompassEscape,
  shouldIgnoreAudioCompassHotkey,
} from './boot.ts';
import {
  AUDIO_COMPASS_CUE_CATEGORIES,
  buildSpatialCueRadar,
  EMPTY_AUDIO_COMPASS_WEATHER,
  filterSpatialCueRadar,
  formatAcousticSnapshotText,
  formatRadarDistance,
  formatSpatialRadarSummary,
  hasCuratedAudioCompassGenerator,
  listAudioCompassGeneratorIds,
  parseAudioCompassFaunaCallDetail,
  parseAudioCompassShelterDetail,
  parseAudioCompassWeatherDetail,
  resolveAudioCompassHabitatStatus,
  resolveAudioCompassOptionBBandPairs,
  resolveAudioCompassSoundscapeClass,
  wrapAudioCompassAbsS,
} from './radar.ts';
import {
  bearingToStereoPan,
  computeVariometerCue,
  createSpatialAudioCompassSynth,
  describeRelativeDirection,
  detectCardinalCrossing,
  findNearestRingLandmark,
  landmarkDistanceToPitchHz,
  normalizeAngleRad,
  yawRadToBearingDeg,
} from './synth.ts';

function createFakeAudioContext() {
  const oscs: Array<{ freq: number; started: boolean; stopped: boolean; disconnected: boolean }> =
    [];
  const panners: Array<{ pan: number }> = [];
  const closeSpy = vi.fn(async () => {});
  const resumeSpy = vi.fn(async () => {});

  const ctx = {
    currentTime: 1.0,
    destination: { label: 'dest' },
    resume: resumeSpy,
    close: closeSpy,
    createGain() {
      return {
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
    },
    createStereoPanner() {
      const rec = { pan: 0 };
      panners.push(rec);
      return {
        pan: {
          get value() {
            return rec.pan;
          },
          set value(v: number) {
            rec.pan = v;
          },
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
    },
    createOscillator() {
      const rec = { freq: 440, started: false, stopped: false, disconnected: false };
      oscs.push(rec);
      return {
        type: 'sine',
        frequency: {
          get value() {
            return rec.freq;
          },
          set value(v: number) {
            rec.freq = v;
          },
          setTargetAtTime: vi.fn((v: number) => {
            rec.freq = v;
          }),
        },
        onended: null as (() => void) | null,
        connect: vi.fn(),
        disconnect: vi.fn(() => {
          rec.disconnected = true;
        }),
        start: vi.fn(() => {
          rec.started = true;
        }),
        stop: vi.fn(() => {
          rec.stopped = true;
        }),
      };
    },
  } as unknown as BaseAudioContext;

  return { ctx, oscs, panners, closeSpy, resumeSpy };
}

interface FakeEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  type: string;
  attrs: Map<string, string>;
  children: FakeEl[];
  parent: FakeEl | null;
  listeners: Map<string, Set<(ev: unknown) => void>>;
  focused: boolean;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  appendChild(c: FakeEl): FakeEl;
  remove(): void;
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  removeEventListener(type: string, fn: (ev: unknown) => void): void;
  focus(): void;
}

function createFakeDom() {
  const winListeners = new Map<string, Set<{ fn: (ev: unknown) => void; capture: boolean }>>();
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const docEvents: Array<{ type: string; detail: unknown }> = [];
  const byId = new Map<string, FakeEl>();
  let clean = false;
  let modalOpen = false;

  const makeEl = (tag: string): FakeEl => ({
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    hidden: false,
    type: '',
    attrs: new Map(),
    children: [],
    parent: null,
    listeners: new Map(),
    focused: false,
    setAttribute(k, v) {
      this.attrs.set(k, v);
      if (k === 'id') {
        this.id = v;
        byId.set(v, this);
      }
    },
    getAttribute(k) {
      return this.attrs.get(k) ?? null;
    },
    appendChild(child) {
      child.parent = this;
      this.children.push(child);
      if (child.id) byId.set(child.id, child);
      return child;
    },
    remove() {
      if (this.id) byId.delete(this.id);
      if (this.parent) {
        const i = this.parent.children.indexOf(this);
        if (i >= 0) this.parent.children.splice(i, 1);
        this.parent = null;
      }
    },
    addEventListener(type, fn) {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    },
    focus() {
      this.focused = true;
    },
  });

  const head = makeEl('head');
  const body = makeEl('body');

  const doc = {
    head,
    body,
    documentElement: {
      classList: { contains: (cls: string) => cls === 'aw-clean' && clean },
    },
    createElement: (tag: string) => makeEl(tag),
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: (sel: string) => {
      if (sel.includes('aw-clean')) return clean ? ({} as Element) : null;
      if (sel.includes('dialog')) return modalOpen ? ({} as Element) : null;
      return null;
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      const detail = (ev as CustomEvent<unknown>).detail;
      docEvents.push({ type: ev.type, detail });
      for (const fn of Array.from(docListeners.get(ev.type) ?? [])) fn(ev);
      return true;
    },
  };

  const isCaptureOpt = (opt: boolean | AddEventListenerOptions | undefined): boolean =>
    typeof opt === 'object' && opt !== null ? Boolean(opt.capture) : Boolean(opt);

  const win: Record<string, unknown> & {
    addEventListener: (
      type: string,
      fn: (ev: unknown) => void,
      capture?: boolean | AddEventListenerOptions,
    ) => void;
    removeEventListener: (
      type: string,
      fn: (ev: unknown) => void,
      capture?: boolean | AddEventListenerOptions,
    ) => void;
    dispatchKey: (ev: Partial<KeyboardEvent>) => { defaultPrevented: boolean; stopped: boolean };
  } = {
    addEventListener(type: string, fn: (ev: unknown) => void, capture = false) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add({ fn, capture: isCaptureOpt(capture) });
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture = false) {
      const set = winListeners.get(type);
      if (!set) return;
      const cap = isCaptureOpt(capture);
      for (const entry of Array.from(set)) {
        if (entry.fn === fn && entry.capture === cap) set.delete(entry);
      }
    },
    dispatchKey(partial: Partial<KeyboardEvent>) {
      let defaultPrevented = Boolean(partial.defaultPrevented);
      let stopped = false;
      const ev = {
        code: '',
        repeat: false,
        isComposing: false,
        keyCode: 0,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        target: null,
        composedPath: () => [],
        ...partial,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
      };
      const all = Array.from(winListeners.get('keydown') ?? []);
      for (const l of all.filter((x) => x.capture)) {
        l.fn(ev);
        if (stopped) return { defaultPrevented, stopped };
      }
      for (const l of all.filter((x) => !x.capture)) {
        l.fn(ev);
        if (stopped) return { defaultPrevented, stopped };
      }
      return { defaultPrevented, stopped };
    },
  };

  return {
    win,
    doc,
    body,
    byId,
    docEvents,
    setClean: (v: boolean) => {
      clean = v;
    },
    setModalOpen: (v: boolean) => {
      modalOpen = v;
    },
    emitDoc: (type: string, detail: unknown) => {
      doc.dispatchEvent({ type, detail } as unknown as Event);
    },
    winListenerCount: (type: string) => winListeners.get(type)?.size ?? 0,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('audio-compass — pure bearing, landmark pitch, variometer & Web Audio synth', () => {
  it('detects cardinal crossings, maps bearing to stereo/mono pan, and scales landmark pitch by distance', () => {
    expect(normalizeAngleRad(Math.PI * 3)).toBeCloseTo(Math.PI, 4);
    expect(yawRadToBearingDeg(-Math.PI / 2)).toBe(270);

    expect(detectCardinalCrossing(-0.08, 0.06)?.id).toBe('spinward');
    expect(detectCardinalCrossing(Math.PI * 0.5 - 0.1, Math.PI * 0.5 + 0.05)?.id).toBe('port-rim');
    expect(detectCardinalCrossing(0.2, 0.35)).toBeNull();
    // Large snap turns (>= pi/2) do not fire spurious cardinal ticks
    expect(detectCardinalCrossing(-1.0, 1.0)).toBeNull();

    expect(bearingToStereoPan(Math.PI / 2, false)).toBe(1);
    expect(bearingToStereoPan(-Math.PI / 2, false)).toBe(-1);
    expect(bearingToStereoPan(Math.PI / 2, true)).toBe(0);

    expect(describeRelativeDirection(0.05).phrase).toBe('ahead');
    expect(describeRelativeDirection(Math.PI / 2).phrase).toBe('right');
    expect(describeRelativeDirection(-Math.PI / 2).phrase).toBe('left');

    const closeHz = landmarkDistanceToPitchHz(40);
    const farHz = landmarkDistanceToPitchHz(3500);
    expect(closeHz).toBeGreaterThan(farHz * 1.8);

    const spec = { seed: 0x1234n, widthM: 1_000_000, circumferenceM: 20_480 };
    const lm0 = findNearestRingLandmark(spec, { ts0: 0, s: 20, u: 50 });
    const lmFar = findNearestRingLandmark(spec, { ts0: 200, s: 20, u: 50 });
    expect(lm0.distanceM).toBeGreaterThanOrEqual(5);
    expect(lm0.distanceM).toBeLessThan(2000);
    // Distant tiles (`ts0 = 0` vs `ts0 = 200`, 12.8 km apart) resolve distinct landmarks.
    expect(Math.hypot(lmFar.s - lm0.s, lmFar.u - lm0.u)).toBeGreaterThan(2000);

    // Moving 100 m along `lm0.bearingRad` strictly decreases distance to `lm0`.
    const stepS = 20 + Math.cos(lm0.bearingRad) * 100;
    const stepU = 50 + Math.sin(lm0.bearingRad) * 100;
    const closer = findNearestRingLandmark(spec, {
      ts0: Math.floor(stepS / 64),
      s: ((stepS % 64) + 64) % 64,
      u: stepU,
    });
    expect(closer.distanceM).toBeLessThan(lm0.distanceM);

    // Circumference wrap seam (`ts0 = 319, s = 60` -> `20,476 m` on `20,480 m` cylinder) wraps cleanly.
    const seam = findNearestRingLandmark(spec, { ts0: 319, s: 60, u: 50 });
    expect(seam.distanceM).toBeLessThan(1500);
  });

  it('computes WCAG-calm airborne variometer (silent grounded/level, rising climb, no pulse under reducedMotion) and never closes shared ctx', () => {
    // Grounded or level cruise is strictly silent
    expect(computeVariometerCue(10, 4.0, false).kind).toBe('silent');
    expect(computeVariometerCue(120, 0.2, false).kind).toBe('silent');
    expect(computeVariometerCue(120, -0.8, false).kind).toBe('silent');

    // Airborne climb rises in pitch & pulses; reducedMotion removes pulse cadence
    const climb = computeVariometerCue(120, 3.2, false);
    expect(climb.kind).toBe('climb');
    expect(climb.freqHz).toBeGreaterThan(600);
    expect(climb.pulseHz).toBeGreaterThan(1.4);

    const climbReduced = computeVariometerCue(120, 3.2, true);
    expect(climbReduced.kind).toBe('climb');
    expect(climbReduced.pulseHz).toBe(0);

    const sink = computeVariometerCue(120, -4.5, false);
    expect(sink.kind).toBe('sink');
    expect(sink.freqHz).toBeLessThan(330);
    expect(sink.pulseHz).toBe(0);

    // Synth respects shared context ownership (never calls close() on stop!)
    const fake = createFakeAudioContext();
    const synth = createSpatialAudioCompassSynth({ context: fake.ctx });
    const ping = synth.playLandmarkPing(Math.PI / 2, 240, {
      gain: 1,
      mono: false,
      reducedMotion: false,
      muted: false,
    });
    expect(ping.played).toBe(true);
    expect(ping.pan).toBe(1);
    expect(fake.panners[0]?.pan).toBe(1);

    const monoPing = synth.playLandmarkPing(Math.PI / 2, 240, {
      gain: 1,
      mono: true,
      reducedMotion: false,
      muted: false,
    });
    expect(monoPing.pan).toBe(0);
    expect(fake.panners[1]?.pan).toBe(0);

    synth.updateVariometer(120, 2.5, true, {
      gain: 1,
      mono: false,
      reducedMotion: false,
      muted: false,
    });
    synth.stop();
    expect(fake.closeSpy).not.toHaveBeenCalled();
  });
});

describe('audio-compass — boot HUD, Alt+Shift+8 guards, captions & 120 Hz-safe variometer', () => {
  it('enforces #5106 Alt+Shift+8 guards, capture Escape, landmark ping captions, a11y sync & idempotent stop()', () => {
    const dom = createFakeDom();
    const fake = createFakeAudioContext();
    const viewHandlers = new Set<(m: Record<string, unknown>) => void>();
    let now = 1_000;

    const app = {
      spec: { seed: 0x9999n, widthM: 1_000_000 },
      sim: {
        on(type: string, fn: (m: Record<string, unknown>) => void) {
          if (type === 'view') {
            viewHandlers.add(fn);
            return () => viewHandlers.delete(fn);
          }
          return () => {};
        },
      },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 0, u: 0, h: 4 },
        look: [-0.08, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 0, u: 0, h: 4 },
        look: [-0.08, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachAudioCompass(app, {
      win: dom.win as unknown as Window & Record<string, unknown>,
      doc: dom.doc as unknown as Document,
      storage: null,
      context: fake.ctx,
      nowMs: () => now,
      resolveNearestLandmark: () => ({
        label: 'Arch Cairn',
        bearingRad: Math.PI / 2,
        distanceM: 320,
        s: 0,
        u: 320,
      }),
    });

    expect(dom.win[AUDIO_COMPASS_GLOBAL_KEY]).toBe(ctrl);
    expect(dom.byId.has('aw-audio-compass-style')).toBe(true);
    expect(ctrl.open).toBe(false);

    // Hotkey guard matrix (`Alt+Shift+8`)
    const baseKey = {
      code: 'Digit8',
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 56,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      target: null,
      composedPath: () => [],
    };
    expect(shouldIgnoreAudioCompassHotkey(baseKey, dom.doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnoreAudioCompassHotkey({ ...baseKey, altKey: false }, dom.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreAudioCompassHotkey({ ...baseKey, ctrlKey: true }, dom.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreAudioCompassHotkey(
        { ...baseKey, isComposing: true },
        dom.doc as unknown as Document,
      ),
    ).toBe(true);
    dom.setClean(true);
    expect(shouldIgnoreAudioCompassHotkey(baseKey, dom.doc as unknown as Document)).toBe(true);
    dom.setClean(false);
    dom.setModalOpen(true);
    expect(shouldIgnoreAudioCompassHotkey(baseKey, dom.doc as unknown as Document)).toBe(true);
    dom.setModalOpen(false);

    // Alt+Shift+8 opens drawer; capture-phase Escape respects #2678 guards (IME 229, Clean View,
    // editable doc.activeElement, generic [aria-modal="true"]) and closes on valid bare Escape.
    expect(
      shouldIgnoreAudioCompassHotkey(baseKey, {
        activeElement: { tagName: 'TEXTAREA' },
        querySelector: () => null,
      } as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreAudioCompassHotkey(baseKey, {
        querySelector: (sel: string) =>
          sel.includes('[aria-modal="true"]:not([hidden])') ? ({} as Element) : null,
      } as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreAudioCompassHotkey(
        {
          ...baseKey,
          target: {
            getAttribute: () => {
              throw new Error('restricted');
            },
          } as unknown as EventTarget,
        },
        dom.doc as unknown as Document,
      ),
    ).toBe(false);
    expect(
      shouldHandleAudioCompassEscape(
        { ...baseKey, code: 'Escape', key: 'Escape', altKey: false, shiftKey: false, keyCode: 229 },
        dom.doc as unknown as Document,
      ),
    ).toBe(false);

    expect(
      dom.win.dispatchKey({ code: 'Digit8', altKey: true, shiftKey: true }).defaultPrevented,
    ).toBe(true);
    expect(ctrl.open).toBe(true);

    // Clean View blocks capture Escape and avoids focusing hidden pillBtn.
    dom.setClean(true);
    const escClean = dom.win.dispatchKey({ code: 'Escape' });
    expect(escClean.defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(true);
    dom.setClean(false);

    // IME keyCode 229 and modifier Escape must not steal Escape.
    expect(dom.win.dispatchKey({ code: 'Escape', keyCode: 229 }).defaultPrevented).toBe(false);
    expect(dom.win.dispatchKey({ code: 'Escape', shiftKey: true }).defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(true);

    const esc = dom.win.dispatchKey({ code: 'Escape' });
    expect(esc.defaultPrevented).toBe(true);
    expect(esc.stopped).toBe(true);
    expect(ctrl.open).toBe(false);

    // Cardinal crossing emits a caption cue; landmark ping emits stereo pan + polite announcement.
    now += 200;
    for (const fn of viewHandlers) {
      fn({ pos: { ts0: 0, s: 0, u: 0, h: 4 }, look: [0.06, 0] });
    }
    expect(dom.docEvents.some((e) => e.type === AUDIO_CAPTIONS_CUE_EVENT)).toBe(true);

    const pingRes = ctrl.pingNearestLandmark();
    expect(pingRes.announcement).toContain('Arch Cairn');
    expect(pingRes.announcement).toContain('320 metres');
    expect(pingRes.pan).toBeGreaterThan(0.8);

    // Switching to mono folds landmark pan to exact 0.
    dom.emitDoc(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      effectsGain: 0.8,
      reducedMotion: true,
    });
    expect(ctrl.getStatus().mono).toBe(true);
    expect(ctrl.getStatus().reducedMotion).toBe(true);
    expect(ctrl.pingNearestLandmark().pan).toBe(0);

    // Establish airborne baseline at h = 40 m, then climb smoothly at +5 m/s across 120 Hz (8 ms) ticks.
    now += 6000;
    for (const fn of viewHandlers) {
      fn({ pos: { ts0: 0, s: 0, u: 0, h: 40 }, look: [0.06, 0] });
    }
    for (let i = 1; i <= 10; i++) {
      now += 8;
      for (const fn of viewHandlers) {
        fn({ pos: { ts0: 0, s: 0, u: 0, h: 40 + i * 0.04 }, look: [0.06, 0] });
      }
    }
    expect(ctrl.getStatus().vario.kind).toBe('climb');
    expect(ctrl.getStatus().vario.pulseHz).toBe(0); // reducedMotion active

    // Clean idempotent teardown removes DOM, <style>, listeners, and preserves shared ctx.
    ctrl.stop();
    ctrl.stop();
    expect(dom.body.children).toHaveLength(0);
    expect(dom.byId.has('aw-audio-compass-style')).toBe(false);
    expect(dom.win[AUDIO_COMPASS_GLOBAL_KEY]).toBeUndefined();
    expect(dom.winListenerCount('keydown')).toBe(0);
    expect(fake.closeSpy).not.toHaveBeenCalled();
  });

  it('resolves habitat acoustic mode (Atmospheric vs Airless Vacuum — Silent), O’Neill Option B strips (even 6 & odd 3), category filtering & live weather cues', () => {
    const circM = 20_480;
    const stripLen = circM / 6;
    const oneillOdd = {
      ends: 'caps' as const,
      bands: 3,
      circumferenceM: circM,
      radiusM: 3_200,
      widthM: 32_000,
      oceanFraction: 0.4,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1] as const, haze: 0.2 },
    };
    const oneillEven = { ...oneillOdd, bands: 6 };
    const airlessSpec = {
      ends: 'rim' as const,
      bands: 0,
      circumferenceM: circM,
      radiusM: 3_259,
      widthM: 32_000,
      oceanFraction: 0,
      atmosphere: { density: 0.01, tintRGB: [0.6, 0.8, 1] as const, haze: 0 },
    };

    // 1. Even (6) & odd (3) Option B bands both normalize to 3 Land + 3 Glass Window strips.
    const oddLand = resolveAudioCompassHabitatStatus(oneillOdd, {
      ts0: 0,
      s: stripLen * 0.5,
      u: 0,
      h: 10,
    });
    const oddWin = resolveAudioCompassHabitatStatus(oneillOdd, {
      ts0: 0,
      s: stripLen * 1.5,
      u: 0,
      h: 10,
    });
    const evenWin = resolveAudioCompassHabitatStatus(oneillEven, {
      ts0: 0,
      s: stripLen * 3.5,
      u: 0,
      h: 10,
    });
    expect(oddLand.isAirless).toBe(false);
    expect(oddLand.stripKind).toBe('land');
    expect(oddLand.detailLabel).toBe('Land Strip 1/3');
    expect(oddWin.stripKind).toBe('window');
    expect(oddWin.detailLabel).toBe('Glass Window Strip 1/3');
    expect(evenWin.stripKind).toBe('window');
    expect(evenWin.detailLabel).toBe('Glass Window Strip 2/3');

    // 2. Airless vacuum silences nature & weather cues while keeping navigation visual bearing.
    const airlessHab = resolveAudioCompassHabitatStatus(airlessSpec, { ts0: 0, s: 0, u: 0, h: 5 });
    expect(airlessHab.isAirless).toBe(true);
    expect(airlessHab.modeLabel).toBe('Airless Vacuum — Silent');
    const airlessCues = buildSpatialCueRadar({
      spec: airlessSpec as unknown as App['spec'],
      pos: { ts0: 0, s: 0, u: 0, h: 5 },
      yawRad: 0,
      mono: false,
      habitat: airlessHab,
      weather: EMPTY_AUDIO_COMPASS_WEATHER,
      landmark: { label: 'Rim Spire', bearingRad: 0, distanceM: 420, s: 420, u: 0 },
    });
    expect(airlessCues).toHaveLength(1);
    expect(airlessCues[0]?.category).toBe('navigation');
    expect(filterSpatialCueRadar(airlessCues, 'nature')).toEqual([]);
    expect(filterSpatialCueRadar(airlessCues, 'weather')).toEqual([]);

    // 3. Pressurized Option B window strip + live storm weather cues + category filter + summary.
    const stormWeather = parseAudioCompassWeatherDetail({
      windSpeedMps: 26,
      stormIntensity: 0.85,
      severity: 'storm',
      stormCellDistM: 1_850,
      stormAzRad: Math.PI / 2,
    });
    const fullCues = buildSpatialCueRadar({
      spec: oneillOdd as unknown as App['spec'],
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 10 },
      yawRad: 0,
      mono: false,
      habitat: oddWin,
      weather: stormWeather,
      landmark: { label: 'Ridge Beacon', bearingRad: 0, distanceM: 280, s: 280, u: 0 },
    });
    expect(fullCues.map((c) => c.category)).toEqual(['navigation', 'nature', 'weather', 'habitat']);
    expect(fullCues[1]?.label).toBe('Glass Window Shimmer (Surface Muted)');
    expect(fullCues[3]?.label).toContain('Coriolis Hull Bed');
    expect(oddWin.zoneStatusLabel).toBe('Glass Window · Muted');
    expect(oddLand.zoneStatusLabel).toBe('Land Strip 1/3');
    expect(fullCues[2]?.label).toContain('Storm Front');
    expect(fullCues[2]?.panDirection).toBe('right');
    expect(formatRadarDistance(1_850)).toBe('1.9 km');
    expect(formatRadarDistance(280)).toBe('280 m');

    const weatherOnly = filterSpatialCueRadar(fullCues, 'weather');
    expect(weatherOnly).toHaveLength(1);
    const summary = formatSpatialRadarSummary(weatherOnly, 'weather', oddWin);
    expect(summary).toContain('Glass Window Strip 1/3');
    expect(summary).toContain('Storm Front');

    // 4. Live attachAudioCompass controller filter, weather event sync, ring swap & clean teardown.
    const dom = createFakeDom();
    const fake = createFakeAudioContext();
    let currentSpec: Record<string, unknown> = { ...oneillOdd };
    const ringHandlers: Array<
      (next: { spawn: { ts0: number; s: number; u: number; h: number } }) => void
    > = [];
    const app = {
      get spec() {
        return currentSpec;
      },
      sim: { on: () => () => {} },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 10 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 10 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: (
        fn: (next: { spawn: { ts0: number; s: number; u: number; h: number } }) => void,
      ) => {
        ringHandlers.push(fn);
        return () => {};
      },
    } as unknown as App;

    const ctrl = attachAudioCompass(app, {
      win: dom.win as unknown as Window & Record<string, unknown>,
      doc: dom.doc as unknown as Document,
      storage: null,
      context: fake.ctx,
    });
    expect(ctrl.getCategoryFilter()).toBe('all');
    expect(ctrl.getStatus().habitat.detailLabel).toBe('Glass Window Strip 1/3');
    expect(ctrl.getVisibleCues()).toHaveLength(4);

    dom.emitDoc('arcward:weather', {
      windSpeedMps: 24,
      stormIntensity: 0.8,
      severity: 'storm',
      stormCellDistM: 1_200,
    });
    ctrl.setCategoryFilter('weather');
    expect(ctrl.getCategoryFilter()).toBe('weather');
    expect(ctrl.getVisibleCues()).toHaveLength(1);
    expect(ctrl.getVisibleCues()[0]?.label).toContain('Storm Front');
    expect(ctrl.getStatus().lastAnnouncement).toContain('Weather:');

    // Ring swap to airless vacuum clears weather & reports Airless Vacuum — Silent.
    currentSpec = airlessSpec;
    for (const fn of ringHandlers) fn({ spawn: { ts0: 0, s: 0, u: 0, h: 5 } });
    expect(ctrl.getStatus().habitat.isAirless).toBe(true);
    expect(ctrl.getVisibleCues()).toHaveLength(0);

    ctrl.stop();
    expect(dom.winListenerCount('arcward:weather')).toBe(0);
    expect(dom.winListenerCount('arcward:weather-coupled')).toBe(0);
  });

  it('maps all 20 built-in generators (plus future-proof fallback for live generators) to soundscape classes, silences wrecked hulks, filters habitat cues & exports 1-click acoustic snapshots', async () => {
    expect(AUDIO_COMPASS_CUE_CATEGORIES).toEqual([
      'all',
      'navigation',
      'nature',
      'weather',
      'habitat',
    ]);
    const liveGeneratorIds = new Set(listWorldGenerators().map((g) => g.id));
    const compassGeneratorIds = new Set(listAudioCompassGeneratorIds());
    expect(liveGeneratorIds.size).toBeGreaterThanOrEqual(24);
    expect(compassGeneratorIds.size).toBeGreaterThanOrEqual(26);
    // Future-proof: every live generator (including 27+ added later) always resolves a non-empty soundscape class.
    for (const id of liveGeneratorIds) {
      expect(
        resolveAudioCompassSoundscapeClass({ ends: 'rim', bands: 0, generator: id }).length,
      ).toBeGreaterThan(0);
    }
    expect(
      resolveAudioCompassSoundscapeClass({
        ends: 'rim',
        bands: 0,
        generator: 'future-ring-biome-v99',
      }),
    ).toBe('Ring Habitat Temperate');
    expect(
      resolveAudioCompassSoundscapeClass({
        ends: 'caps',
        bands: 6,
        generator: 'future-ring-biome-v99',
      }),
    ).toBe("O'Neill Banded Interior");

    const expectedGenerators: ReadonlyArray<readonly [string, string]> = [
      ['ring-v1', 'Ring Habitat Temperate'],
      ['oneill-habitat-v1', "O'Neill Interior FDN"],
      ['oneill-banded-v1', "O'Neill Banded Interior"],
      ['volcanic-caldera-v1', 'Volcanic Geothermal'],
      ['glacial-icecap-v1', 'Glacial Icecap'],
      ['alpine-fjord-v1', 'Alpine Fjord & Calving'],
      ['braided-delta-v1', 'Braided Delta Rapids'],
      ['coral-atoll-v1', 'Coral Atoll Surf'],
      ['archipelago-v1', 'Archipelago Surf'],
      ['karst-towers-v1', 'Karst Falls & Echoes'],
      ['canyon-rift-v1', 'Canyon Rift Reverb'],
      ['cloud-forest-v1', 'Tepui Cloud Forest'],
      ['salt-flats-v1', 'Salar Salt-Flat Stillness'],
      ['desert-dunes-v1', 'Desert Dune Wind'],
      ['mesa-buttes-v1', 'Mesa Canyon Wind'],
      ['basalt-columns-v1', 'Basalt Sea-Stack Surf'],
      ['terraced-garden-v1', 'Terraced Garden Breeze'],
      ['fist-of-god-v1', 'High-Peak Alpine Wind'],
      ['badlands-hoodoos-v1', 'Painted Badlands · Aeolian Hoodoo Flutes'],
      ['glacial-lagoons-v1', 'Proglacial Lagoon · Calving Ice & Brash Slush'],
      ['sea-stacks-v1', 'Sea-Stack Headland · Booming Surf & Gulls'],
      ['limestone-cenotes-v1', 'Turquoise Cenote · Cavern Drip & Echoes'],
      ['mangrove-deltas-v1', 'Tidal Mangrove Delta · Estuarine Current & Chorus'],
      ['obsidian-steppes-v1', 'Obsidian Basalt Steppes · Scarp Wind & Rift Echo'],
      ['bioluminescent-fjords-v1', 'Bioluminescent Fjord · Tidal Wash & Cliff Echo'],
      ['redwood-calderas-v1', 'Redwood Mist Caldera · Canopy Wind & Thermal Springs'],
    ];
    for (const [gen, label] of expectedGenerators) {
      expect(compassGeneratorIds.has(gen)).toBe(true);
      expect(resolveAudioCompassSoundscapeClass({ ends: 'rim', bands: 0, generator: gen })).toBe(
        label,
      );
    }

    // Wrecked hulk silences nature & weather cues identically to vacuum while labeling Wrecked Hulk — Silent.
    const wreckedSpec = {
      ends: 'rim' as const,
      bands: 0,
      circumferenceM: 20_480,
      radiusM: 3_200,
      widthM: 32_000,
      oceanFraction: 0.3,
      condition: 'wrecked' as const,
      generator: 'volcanic-caldera-v1',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1] as const, haze: 0.2 },
    };
    const wreckedHab = resolveAudioCompassHabitatStatus(wreckedSpec, { ts0: 0, s: 0, u: 0, h: 12 });
    expect(wreckedHab.isWrecked).toBe(true);
    expect(wreckedHab.isSilent).toBe(true);
    expect(wreckedHab.modeLabel).toBe('Wrecked Hulk — Silent');
    expect(wreckedHab.soundscapeClass).toBe('Volcanic Geothermal');
    const wreckedCues = buildSpatialCueRadar({
      spec: wreckedSpec as unknown as App['spec'],
      pos: { ts0: 0, s: 0, u: 0, h: 12 },
      yawRad: 0,
      mono: false,
      habitat: wreckedHab,
      weather: EMPTY_AUDIO_COMPASS_WEATHER,
      landmark: { label: 'Hull Spire', bearingRad: 0, distanceM: 180, s: 180, u: 0 },
    });
    expect(wreckedCues).toHaveLength(1);
    expect(wreckedCues[0]?.label).toBe('Hull Spire (visual bearing)');

    // Generator-aware nature cues across volcanic, glacial, braided-delta, and desert worlds.
    const baseSpec = {
      ends: 'rim' as const,
      bands: 0,
      circumferenceM: 20_480,
      radiusM: 3_200,
      widthM: 32_000,
      oceanFraction: 0.2,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1] as const, haze: 0.2 },
    };
    const natureCases: ReadonlyArray<readonly [string, string]> = [
      ['volcanic-caldera-v1', 'Geothermal Steam Vents & Sub-Tremor'],
      ['glacial-icecap-v1', 'Glacial Ice-Shelf & Spindrift'],
      ['alpine-fjord-v1', 'Glacial Ice-Shelf & Spindrift'],
      ['glacial-lagoons-v1', 'Proglacial Calving Ice & Brash Slush'],
      ['badlands-hoodoos-v1', 'Aeolian Hoodoo Flutes & Arroyos'],
      ['sea-stacks-v1', 'Sea-Stack Headland Surf & Gulls'],
      ['limestone-cenotes-v1', 'Turquoise Cenote · Cavern Drip & Echoes'],
      ['mangrove-deltas-v1', 'Tidal Mangrove Current & Chorus'],
      ['obsidian-steppes-v1', 'Obsidian Scarp Wind & Rift Echo'],
      ['bioluminescent-fjords-v1', 'Bioluminescent Fjord Tidal Wash & Cliff Echo'],
      ['redwood-calderas-v1', 'Redwood Caldera Canopy Wind & Thermal Springs'],
      ['braided-delta-v1', 'River Rapids & Cascades'],
      ['desert-dunes-v1', 'Arid Basin Wind'],
    ];
    for (const [gen, expectedLabel] of natureCases) {
      const spec = { ...baseSpec, generator: gen };
      const hab = resolveAudioCompassHabitatStatus(spec, { ts0: 0, s: 0, u: 0, h: 30 });
      const cues = buildSpatialCueRadar({
        spec: spec as unknown as App['spec'],
        pos: { ts0: 0, s: 0, u: 0, h: 30 },
        yawRad: 0,
        mono: false,
        habitat: hab,
        weather: EMPTY_AUDIO_COMPASS_WEATHER,
        landmark: { label: 'Marker', bearingRad: 0, distanceM: 200, s: 200, u: 0 },
      });
      expect(cues.find((c) => c.category === 'nature')?.label).toBe(expectedLabel);
    }

    // Pure snapshot formatter + live controller copyAcousticSnapshot() with opts.copyText & stop() cleanup.
    const volcSpec = { ...baseSpec, generator: 'volcanic-caldera-v1' };
    const volcHab = resolveAudioCompassHabitatStatus(volcSpec, { ts0: 0, s: 0, u: 0, h: 25 });
    const volcCues = buildSpatialCueRadar({
      spec: volcSpec as unknown as App['spec'],
      pos: { ts0: 0, s: 0, u: 0, h: 25 },
      yawRad: 0,
      mono: false,
      habitat: volcHab,
      weather: EMPTY_AUDIO_COMPASS_WEATHER,
      landmark: { label: 'Caldera Rim', bearingRad: 0, distanceM: 310, s: 310, u: 0 },
    });
    const snap = formatAcousticSnapshotText({
      habitat: volcHab,
      bearingDeg: 0,
      cardinal: 'Spinward',
      aglM: 25,
      mono: false,
      cues: volcCues,
    });
    expect(snap).toContain('Arcward Acoustic Snapshot — Volcanic Geothermal');
    expect(snap).toContain('Geothermal Steam Vents & Sub-Tremor');
    expect(snap).toContain('Caldera Rim');

    const dom = createFakeDom();
    const fake = createFakeAudioContext();
    const copiedTexts: string[] = [];
    const app = {
      spec: volcSpec,
      sim: { on: () => () => {} },
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 25 }, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 0, u: 0, h: 25 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;
    const ctrl = attachAudioCompass(app, {
      win: dom.win as unknown as Window & Record<string, unknown>,
      doc: dom.doc as unknown as Document,
      storage: null,
      context: fake.ctx,
      copyText: async (text) => {
        copiedTexts.push(text);
      },
    });
    const ok = await ctrl.copyAcousticSnapshot();
    expect(ok).toBe(true);
    expect(copiedTexts).toHaveLength(1);
    expect(copiedTexts[0]).toBe(ctrl.getAcousticSnapshotText());
    expect(ctrl.getStatus().lastAnnouncement).toBe('Copied acoustic snapshot to clipboard.');
    ctrl.setCategoryFilter('habitat');
    expect(ctrl.getCategoryFilter()).toBe('habitat');
    expect(ctrl.getVisibleCues()).toHaveLength(1);
    expect(ctrl.getVisibleCues()[0]?.category).toBe('habitat');
    ctrl.stop();
  });

  it('surfaces live M5 shelter hearth/beacons, M3 wildlife calls (with TTL expiry), M4/M5 transit relays & M6 orbital relay corridor cues', () => {
    const dom = createFakeDom();
    const fake = createFakeAudioContext();
    let clockMs = 1_000;
    let currentPos = { ts0: 0, s: 100, u: 0, h: 12 };
    let currentSpec: Record<string, unknown> = {
      ends: 'rim',
      bands: 0,
      circumferenceM: 20_480,
      radiusM: 3_200,
      widthM: 32_000,
      oceanFraction: 0.3,
      generator: 'sea-stacks-v1',
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    };
    const ringHandlers: Array<
      (next: { spawn: { ts0: number; s: number; u: number; h: number } }) => void
    > = [];
    const viewHandlers: Array<
      (m: {
        pos: { ts0: number; s: number; u: number; h: number };
        look: readonly [number, number];
      }) => void
    > = [];
    const app = {
      get spec() {
        return currentSpec;
      },
      sim: {
        on: (
          ev: string,
          fn: (m: {
            pos: { ts0: number; s: number; u: number; h: number };
            look: readonly [number, number];
          }) => void,
        ) => {
          if (ev === 'view') viewHandlers.push(fn);
          return () => {};
        },
      },
      readLiveView: () => ({ tick: 1, pos: currentPos, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: currentPos,
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: (
        fn: (next: { spawn: { ts0: number; s: number; u: number; h: number } }) => void,
      ) => {
        ringHandlers.push(fn);
        return () => {};
      },
    } as unknown as App;

    const ctrl = attachAudioCompass(app, {
      win: dom.win as unknown as Window & Record<string, unknown>,
      doc: dom.doc as unknown as Document,
      storage: null,
      context: fake.ctx,
      nowMs: () => clockMs,
    });

    // 1. Live M5 shelter hearth + deployed respawn beacon cues.
    dom.emitDoc('arcward:building-enclosure', {
      enclosure: 0.88,
      hearthWarmth: 0.9,
      dominantMaterial: 'timber',
    });
    dom.emitDoc('arcward:gear-beacon-deployed', {
      active: true,
      distanceM: 64,
      bearingRad: Math.PI / 2,
    });
    expect(ctrl.getVisibleCues().some((c) => c.id === 'habitat-shelter-hearth')).toBe(true);
    expect(ctrl.getVisibleCues().find((c) => c.id === 'habitat-shelter-hearth')?.label).toContain(
      'Timber (88% enclosed)',
    );
    const beaconCue = ctrl.getVisibleCues().find((c) => c.id === 'nav-shelter-beacon');
    expect(beaconCue?.label).toBe('Shelter Respawn Beacon');
    expect(beaconCue?.distanceM).toBe(64);
    expect(beaconCue?.panDirection).toBe('right');

    // 2. Live M3 wildlife herd call (`arcward:fauna-call`) appears and expires after 15 s TTL.
    dom.emitDoc('arcward:fauna-call', {
      kind: 'beckon',
      responders: 4,
      distanceM: 90,
      bearingRad: -Math.PI / 2,
    });
    const callCue = ctrl.getVisibleCues().find((c) => c.id === 'nature-fauna-call');
    expect(callCue?.label).toBe('Wildlife Call · Beckon (4 responding)');
    expect(callCue?.panDirection).toBe('left');

    clockMs += 16_000;
    expect(ctrl.getVisibleCues().some((c) => c.id === 'nature-fauna-call')).toBe(false);

    // 3. Live M4/M5 transit relay repair (`arcward:transit-relay-repaired`) + M6 orbital corridor cue.
    dom.emitDoc('arcward:transit-relay-repaired', {
      stage: 'online',
      corridorKind: 'rim-wall',
      distanceM: 420,
      bearingRad: 0,
    });
    const relayCue = ctrl.getVisibleCues().find((c) => c.id === 'nav-transit-relay');
    expect(relayCue?.label).toBe('Transit Relay · Online (Rim-Wall)');
    expect(relayCue?.distanceM).toBe(420);

    currentPos = { ts0: 0, s: 100, u: 0, h: 28_000 };
    for (const fn of viewHandlers) fn({ pos: currentPos, look: [0, 0] });
    const orbitalCue = ctrl.getVisibleCues().find((c) => c.id === 'nav-orbital-relay');
    expect(orbitalCue?.label).toBe('Orbital Relay & Rim Launch Corridor');

    // 4. Airless vacuum keeps pressurized shelter dome hearth + radio beacon homing while silencing nature/weather.
    currentSpec = {
      ...currentSpec,
      atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
    };
    dom.emitDoc('arcward:building-enclosure', {
      enclosure: 0.92,
      hearthWarmth: 0.85,
      dominantMaterial: 'composite',
      pressurized: true,
    });
    expect(ctrl.getVisibleCues().find((c) => c.id === 'habitat-shelter-hearth')?.label).toContain(
      'Pressurized Shelter Dome · Hearth Lit',
    );
    expect(ctrl.getVisibleCues().find((c) => c.id === 'nav-shelter-beacon')?.label).toContain(
      'radio bearing',
    );
    expect(ctrl.getVisibleCues().some((c) => c.category === 'weather')).toBe(false);

    // 5. Ring swap clears all transient live signals cleanly, and stop() detaches every listener.
    for (const fn of ringHandlers) fn({ spawn: { ts0: 0, s: 0, u: 0, h: 10 } });
    expect(ctrl.getVisibleCues().some((c) => c.id === 'habitat-shelter-hearth')).toBe(false);
    expect(ctrl.getVisibleCues().some((c) => c.id === 'nav-shelter-beacon')).toBe(false);
    expect(ctrl.getVisibleCues().some((c) => c.id === 'nav-transit-relay')).toBe(false);
    expect(ctrl.getVisibleCues().some((c) => c.id === 'nav-orbital-relay')).toBe(false);

    ctrl.stop();
    expect(dom.winListenerCount('arcward:building-enclosure')).toBe(0);
    expect(dom.winListenerCount('arcward:gear-beacon-deployed')).toBe(0);
    expect(dom.winListenerCount('arcward:fauna-call')).toBe(0);
    expect(dom.winListenerCount('arcward:transit-relay-repaired')).toBe(0);
  });

  it('v5: normalizes defaulted oneill-banded-v1 to 3L+3W (while explicit bands:1 stays Option A), guards 26/26 prototype-safe generators, 4-selector Clean View, mobile clamp & forced-colors', () => {
    const defaultedBanded = {
      ends: 'caps' as const,
      bands: undefined as unknown as number,
      circumferenceM: 20_480,
      generator: 'oneill-banded-v1',
      oceanFraction: 0.2,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1] as const, haze: 0.2 },
    };
    const explicitOptionA = {
      ...defaultedBanded,
      bands: 1,
    };
    expect(resolveAudioCompassOptionBBandPairs(defaultedBanded)).toBe(3);
    expect(resolveAudioCompassOptionBBandPairs(explicitOptionA)).toBe(0);
    expect(resolveAudioCompassOptionBBandPairs({ ends: 'caps', bands: 6 })).toBe(3);
    expect(resolveAudioCompassOptionBBandPairs({ ends: 'caps', bands: 3 })).toBe(3);
    expect(
      resolveAudioCompassOptionBBandPairs({
        ends: 'rim',
        bands: 6,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(0);

    const defLand = resolveAudioCompassHabitatStatus(defaultedBanded, {
      ts0: 0,
      s: (20_480 / 6) * 0.5,
      u: 0,
      h: 5,
    });
    const defWin = resolveAudioCompassHabitatStatus(defaultedBanded, {
      ts0: 0,
      s: (20_480 / 6) * 1.5,
      u: 0,
      h: 5,
    });
    const optAHab = resolveAudioCompassHabitatStatus(explicitOptionA, {
      ts0: 0,
      s: (20_480 / 6) * 1.5,
      u: 0,
      h: 5,
    });
    expect(defLand.isOneillOptionB).toBe(true);
    expect(defLand.stripKind).toBe('land');
    expect(defLand.stripTotalOfKind).toBe(3);
    expect(defLand.detailLabel).toBe('Land Strip 1/3');
    expect(defWin.isOneillOptionB).toBe(true);
    expect(defWin.stripKind).toBe('window');
    expect(defWin.detailLabel).toBe('Glass Window Strip 1/3');
    expect(defWin.zoneStatusLabel).toBe('Glass Window · Muted');
    expect(optAHab.isOneillOptionB).toBe(false);
    expect(optAHab.detailLabel).toBe('Enclosed Cylinder');

    // Every live generator is curated & prototype keys are safely rejected.
    for (const g of listWorldGenerators()) {
      expect(hasCuratedAudioCompassGenerator(g.id)).toBe(true);
    }
    expect(hasCuratedAudioCompassGenerator('future-ring-biome-v99')).toBe(false);
    expect(hasCuratedAudioCompassGenerator('constructor')).toBe(false);
    expect(hasCuratedAudioCompassGenerator('toString')).toBe(false);
    expect(hasCuratedAudioCompassGenerator('__proto__')).toBe(false);

    // body.aw-clean suppresses both Alt+Shift+8 and Escape.
    const bodyCleanDoc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
      activeElement: null,
    } as unknown as Document;
    expect(
      shouldIgnoreAudioCompassHotkey(
        {
          code: 'Digit8',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 56,
          target: null,
          composedPath: () => [],
        },
        bodyCleanDoc,
      ),
    ).toBe(true);
    expect(
      shouldHandleAudioCompassEscape(
        {
          code: 'Escape',
          key: 'Escape',
          altKey: false,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 27,
          target: null,
          composedPath: () => [],
        },
        bodyCleanDoc,
      ),
    ).toBe(false);

    // Scoped CSS invariants: zero !important, 4-selector Clean View, live 4-panel .aw-top-right
    // monotonic clearance (60 -> 108 -> 152 -> 156 -> 204px), post-base mobile 600px clamp, forced-colors.
    expect(AUDIO_COMPASS_HUD_CSS).not.toContain('!important');
    expect(AUDIO_COMPASS_HUD_CSS).toContain('html.aw-clean .aw-ac-host');
    expect(AUDIO_COMPASS_HUD_CSS).toContain('body.aw-clean .aw-ac-host');
    expect(AUDIO_COMPASS_HUD_CSS).toContain('.aw-clean .aw-ac-host');
    expect(AUDIO_COMPASS_HUD_CSS).toContain('.aw-ui.aw-clean .aw-ac-host');
    expect(AUDIO_COMPASS_HUD_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-ac-host');
    expect(AUDIO_COMPASS_HUD_CSS).toContain('.aw-ac-host{position:fixed;top:60px;right:12px;');
    expect(AUDIO_COMPASS_HUD_CSS).toContain(
      ':where(body:has(.aw-p-help:not([hidden]))) .aw-ac-host{top:108px;}',
    );
    expect(AUDIO_COMPASS_HUD_CSS).toContain(
      ':where(body:has(.aw-p-options:not([hidden]))) .aw-ac-host{top:156px;}',
    );
    expect(AUDIO_COMPASS_HUD_CSS).toContain(
      ':where(body:has(.aw-p-tool-dock:not([hidden]))) .aw-ac-host{top:204px;}',
    );
    expect(AUDIO_COMPASS_HUD_CSS).toContain('@media (max-width: 600px)');
    expect(AUDIO_COMPASS_HUD_CSS.indexOf('@media (max-width: 600px)')).toBeGreaterThan(
      AUDIO_COMPASS_HUD_CSS.indexOf('.aw-ac-drawer{'),
    );
    expect(AUDIO_COMPASS_HUD_CSS.indexOf('@media (max-width: 600px)')).toBeGreaterThan(
      AUDIO_COMPASS_HUD_CSS.indexOf('.aw-p-tool-dock'),
    );
    expect(AUDIO_COMPASS_HUD_CSS.indexOf('.aw-p-audio-captions')).toBeGreaterThan(
      AUDIO_COMPASS_HUD_CSS.indexOf('@media (max-width: 600px)'),
    );
    expect(AUDIO_COMPASS_HUD_CSS).toContain('@media (forced-colors: active)');
    expect(AUDIO_COMPASS_HUD_CSS).toContain('forced-color-adjust:auto');

    // Case-insensitive & whitespace-tolerant Option B / curated generator lookups.
    expect(
      resolveAudioCompassOptionBBandPairs({
        ends: 'caps',
        bands: undefined,
        generator: '  ONeill-Banded-V1  ',
      }),
    ).toBe(3);
    expect(hasCuratedAudioCompassGenerator('  Redwood-Calderas-V1 ')).toBe(true);
    expect(
      resolveAudioCompassSoundscapeClass({
        ends: 'rim',
        bands: undefined,
        generator: '  Redwood-Calderas-V1 ',
      }),
    ).toBe('Redwood Mist Caldera · Canopy Wind & Thermal Springs');
  });

  it('guards 100dvw/100dvh CSS, extreme ts0 Option B strip wrap (no NaN), prototype-inherited event details, and nullish opts', () => {
    expect(AUDIO_COMPASS_HUD_CSS).toContain('calc(100dvw - 24px)');
    expect(AUDIO_COMPASS_HUD_CSS).toContain('calc(100dvh - 280px)');
    expect(AUDIO_COMPASS_HUD_CSS).not.toContain('100vw');
    expect(AUDIO_COMPASS_HUD_CSS).not.toContain('100vh');

    // Extreme ts0 = 1e305 no longer produces "Land Strip NaN/3" in Option B status.
    const optBSpec = {
      ends: 'caps' as const,
      bands: 6,
      circumferenceM: 24_000,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1] as const, haze: 0.2 },
      oceanFraction: 0.3,
      generator: 'oneill-banded-v1',
    };
    const wrapped = wrapAudioCompassAbsS({ ts0: 1e305, s: 1e306 }, 1e307);
    expect(Number.isFinite(wrapped)).toBe(true);
    const habExtreme = resolveAudioCompassHabitatStatus(optBSpec, {
      ts0: 1e305,
      s: 1e308,
      u: 0,
      h: 20,
    });
    expect(habExtreme.detailLabel).not.toContain('NaN');
    expect(habExtreme.stripNumber).toBeGreaterThanOrEqual(1);
    expect(habExtreme.stripNumber).toBeLessThanOrEqual(3);

    // Trimmed uppercase ' WRECKED ' condition silences audio compass.
    const wreckedHab = resolveAudioCompassHabitatStatus(
      { ...optBSpec, condition: ' WRECKED ' as unknown as 'wrecked' },
      { ts0: 0, s: 0, u: 0, h: 10 },
    );
    expect(wreckedHab.isWrecked).toBe(true);
    expect(wreckedHab.isSilent).toBe(true);

    // Prototype-inherited detail payloads are ignored cleanly.
    const protoShelter = Object.create({ enclosure: 0.9, hearthLit: true });
    expect(parseAudioCompassShelterDetail(protoShelter)).toBeNull();
    const protoFauna = Object.create({ kind: 'beckon', responders: 4 });
    expect(parseAudioCompassFaunaCallDetail(protoFauna, 1000)).toBeNull();
    const protoWeather = Object.create({ windSpeedMps: 40, stormIntensity: 0.9 });
    expect(parseAudioCompassWeatherDetail(protoWeather).stormIntensity).toBe(0);

    // Nullish opts does not throw in attachAudioCompass.
    const app = {
      spec: optBSpec,
      sim: { on: () => () => {} },
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App;
    const ctrl = attachAudioCompass(
      app,
      null as unknown as Parameters<typeof attachAudioCompass>[1],
    );
    expect(ctrl.getStatus().habitat.isOneillOptionB).toBe(true);
    ctrl.stop();
  });

  it('ramps landmark overtone and variometer LFO gain smoothly to prevent oscillator clicks (#5273)', () => {
    const gains: Array<{
      value: number;
      setValueAtTime: ReturnType<typeof vi.fn>;
      exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
      setTargetAtTime: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];
    const oscs: Array<{
      type: string;
      frequency: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      onended?: (() => void) | null;
    }> = [];
    const fakeCtx = {
      currentTime: 10,
      destination: {},
      createGain: () => {
        const g = {
          value: 1,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
          disconnect: vi.fn(),
        };
        gains.push(g);
        return { gain: g, connect: vi.fn(), disconnect: g.disconnect };
      },
      createOscillator: () => {
        const o = {
          type: 'sine',
          frequency: { value: 440, setTargetAtTime: vi.fn() },
          start: vi.fn(),
          stop: vi.fn(),
          connect: vi.fn(),
          disconnect: vi.fn(),
          onended: null as (() => void) | null,
        };
        oscs.push(o);
        return o;
      },
      createStereoPanner: () => ({ pan: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() }),
    } as unknown as AudioContext;

    const synth = createSpatialAudioCompassSynth({ context: fakeCtx });
    synth.playLandmarkPing(0.3, 400, { muted: false, gain: 1, mono: false, reducedMotion: false });
    // Second gain node is the triangle overtone gain; it must fade exponentially before stop.
    const overGain = gains[1];
    expect(overGain?.setValueAtTime).toHaveBeenCalledWith(0.28, 10);
    expect(overGain?.exponentialRampToValueAtTime).toHaveBeenCalledTimes(1);

    // Variometer climb with pulsing LFO: depth starts at 0 and ramps up smoothly.
    synth.updateVariometer(50, 3.5, true, {
      muted: false,
      gain: 1,
      mono: false,
      reducedMotion: false,
    });
    const lfoDepth = gains.at(-1);
    const lfoOsc = oscs.at(-1);
    expect(lfoDepth?.value).toBe(0);
    expect(lfoDepth?.setTargetAtTime).toHaveBeenCalledWith(expect.any(Number), 10, 0.03);

    // Switching to steady descent (pulseHz = 0) ramps LFO depth to 0 before stopping after tail.
    synth.updateVariometer(50, -3.5, true, {
      muted: false,
      gain: 1,
      mono: false,
      reducedMotion: false,
    });
    expect(lfoDepth?.setTargetAtTime).toHaveBeenLastCalledWith(0, 10, 0.02);
    expect(lfoOsc?.stop).toHaveBeenCalledWith(10 + 0.09);

    synth.stop();
  });
});

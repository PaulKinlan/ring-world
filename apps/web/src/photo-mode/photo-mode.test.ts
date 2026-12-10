import type { MainToSim, SimToMain } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import photoModeFlag, { PHOTO_MODE_FLAG } from '../flags/photo-mode.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { timeForT } from '../world.ts';
import { attachPhotoMode, PHOTO_MODE_EVENT } from './boot.ts';
import {
  hasCuratedPhotoModeGenerator,
  isPhotoModePosInOptionBWindow,
  PHOTO_MODE_CURATED_GENERATORS,
  PHOTO_MODE_FALLBACK_PROFILE,
  resolvePhotoModeGeneratorId,
  resolvePhotoModeOptionBBandPairs,
  resolvePhotoModeSceneGuide,
  wrapPhotoModeAbsS,
} from './flavor.ts';
import { buildPhotoPostcardCaption } from './postcard.ts';
import {
  clampTimelapseSpeed,
  createInitialPhotoModeState,
  nextPhotoModeGuide,
  PHOTO_MODE_MAX_TIMELAPSE_SPEED,
  PHOTO_MODE_TOGGLE_KEY,
  shouldIgnorePhotoModeEscape,
  shouldIgnorePhotoModeHotkey,
  stepTimelapseFraction,
  wrapDayFraction,
} from './state.ts';
import { createPhotoModeUi, PHOTO_MODE_HUD_CSS } from './ui.ts';

class StubDoc extends EventTarget {
  activeElement: Element | null = null;
  openDialog = false;
  ariaModal = false;
  uiClean = false;
  readonly classes = new Set<string>();
  readonly bodyClasses = new Set<string>();
  readonly uiClasses = new Set<string>();

  readonly documentElement = {
    classList: {
      add: (c: string) => this.classes.add(c),
      remove: (c: string) => this.classes.delete(c),
      contains: (c: string) => this.classes.has(c),
    },
  };

  readonly body = {
    classList: {
      add: (c: string) => this.bodyClasses.add(c),
      remove: (c: string) => this.bodyClasses.delete(c),
      contains: (c: string) => this.bodyClasses.has(c),
    },
  };

  readonly uiRoot = {
    classList: {
      add: (c: string) => {
        this.uiClasses.add(c);
        if (c === 'aw-clean') this.uiClean = true;
      },
      remove: (c: string) => {
        this.uiClasses.delete(c);
        if (c === 'aw-clean') this.uiClean = false;
      },
      contains: (c: string) => this.uiClasses.has(c),
    },
  };

  querySelector(sel: string): Element | null {
    if (sel === 'dialog[open]' && this.openDialog) return {} as Element;
    if (sel === '[aria-modal="true"]:not([hidden])' && this.ariaModal) return {} as Element;
    if (sel === '.aw-ui.aw-clean' && this.uiClean) return this.uiRoot as unknown as Element;
    if (sel === '.aw-ui') return this.uiRoot as unknown as Element;
    return null;
  }

  querySelectorAll(sel: string): Element[] {
    if (sel === '.aw-ui') return [this.uiRoot as unknown as Element];
    return [];
  }
}

function fakeKey(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  let prevented = false;
  return {
    code: PHOTO_MODE_TOGGLE_KEY,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    isComposing: false,
    get defaultPrevented() {
      return prevented || Boolean(overrides.defaultPrevented);
    },
    preventDefault() {
      prevented = true;
    },
    target: { tagName: 'BODY', isContentEditable: false } as unknown as EventTarget,
    ...overrides,
  } as unknown as KeyboardEvent;
}

describe('photo-mode state & #5106 keyboard guards', () => {
  it('wraps solar fractions, clamps timelapse speed, and steps safely without NaN', () => {
    expect(Object.is(wrapDayFraction(-0), 0)).toBe(true);
    expect(wrapDayFraction(1.25)).toBeCloseTo(0.25, 12);
    expect(wrapDayFraction(-0.25)).toBeCloseTo(0.75, 12);
    expect(wrapDayFraction(Number.NaN)).toBe(0);

    expect(Object.is(clampTimelapseSpeed(-0), 0)).toBe(true);
    expect(clampTimelapseSpeed(-10)).toBe(0);
    expect(clampTimelapseSpeed(500)).toBe(PHOTO_MODE_MAX_TIMELAPSE_SPEED);
    expect(clampTimelapseSpeed(Number.POSITIVE_INFINITY)).toBe(1);

    expect(stepTimelapseFraction(0.5, 10, 60, 6000)).toBeCloseTo(0.6, 12);
    expect(stepTimelapseFraction(0.5, 10, 0, 6000)).toBeCloseTo(0.5, 12);
    expect(stepTimelapseFraction(0.5, Number.NaN, 10, 6000)).toBeCloseTo(0.5, 12);

    expect(nextPhotoModeGuide('thirds')).toBe('golden');
    expect(nextPhotoModeGuide('cinema-239')).toBe('none');
    expect(createInitialPhotoModeState(1.38).dayFraction).toBeCloseTo(0.38, 12);
  });

  it('guards Shift+P and Escape against IME composing, Shadow DOM inputs, and aria-modal (#5106)', () => {
    const doc = new StubDoc();
    const asDoc = doc as unknown as Document;

    expect(shouldIgnorePhotoModeHotkey(null, null)).toBe(true);
    expect(shouldIgnorePhotoModeHotkey(fakeKey(), asDoc)).toBe(false);
    expect(shouldIgnorePhotoModeHotkey(fakeKey({ shiftKey: false }), asDoc)).toBe(true);
    expect(shouldIgnorePhotoModeHotkey(fakeKey({ isComposing: true }), asDoc)).toBe(true);
    expect(shouldIgnorePhotoModeHotkey(fakeKey({ repeat: true }), asDoc)).toBe(true);
    expect(shouldIgnorePhotoModeHotkey(fakeKey({ ctrlKey: true }), asDoc)).toBe(true);
    expect(
      shouldIgnorePhotoModeHotkey(
        fakeKey({
          composedPath: () => [
            { tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget,
          ],
        }),
        asDoc,
      ),
    ).toBe(true);

    doc.ariaModal = true;
    expect(shouldIgnorePhotoModeHotkey(fakeKey(), asDoc)).toBe(true);
    expect(shouldIgnorePhotoModeEscape(fakeKey({ code: 'Escape', shiftKey: false }), asDoc)).toBe(
      true,
    );
    doc.ariaModal = false;

    // User Clean View (.aw-clean / .aw-ui.aw-clean) blocks opening Shift+P, while active Photo Mode can still close via Shift+P or Escape.
    doc.classes.add('aw-clean');
    expect(shouldIgnorePhotoModeHotkey(fakeKey(), asDoc, false)).toBe(true);
    expect(shouldIgnorePhotoModeHotkey(fakeKey(), asDoc, true)).toBe(false);
    expect(shouldIgnorePhotoModeEscape(fakeKey({ code: 'Escape', shiftKey: false }), asDoc)).toBe(
      false,
    );
    doc.classes.delete('aw-clean');
    doc.uiClean = true;
    expect(shouldIgnorePhotoModeHotkey(fakeKey(), asDoc, false)).toBe(true);
    expect(shouldIgnorePhotoModeHotkey(fakeKey(), asDoc, true)).toBe(false);
    doc.uiClean = false;

    const throwingDoc = {
      activeElement: null,
      documentElement: doc.documentElement,
      querySelector: () => {
        throw new Error('query failed');
      },
    } as unknown as Document;
    expect(shouldIgnorePhotoModeHotkey(fakeKey(), throwingDoc)).toBe(false);
  });

  it('builds canonical Ring-Address postcard captions with wrapped day fraction and safe fallback origin', () => {
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
    const caption = buildPhotoPostcardCaption({
      spec,
      baseAddress: { ring: 'amber-reach', overrides: {}, flags: [PHOTO_MODE_FLAG] },
      pos: { ts0: 0, s: 20, u: 0, h: 12 },
      look: [0.5, 0.1],
      timeS: 0,
      dayFractionOverride: 1.5,
      origin: 'https://arcward.app',
    });
    expect(caption.title).toBe('amber-reach');
    expect(caption.clock).toBe('12:00');
    expect(caption.fullUrl).toContain('https://arcward.app/r/amber-reach');

    // Empty, omitted, and opaque `'null'` origins fall back safely to https://arcward.app without throwing.
    for (const badOrigin of ['', undefined, 'null'] as const) {
      const fallbackCaption = buildPhotoPostcardCaption({
        spec,
        baseAddress: { ring: 'amber-reach', overrides: {}, flags: [PHOTO_MODE_FLAG] },
        pos: { ts0: 0, s: 20, u: 0, h: 12 },
        look: [0.5, 0.1],
        timeS: 0,
        origin: badOrigin,
      });
      expect(fallbackCaption.fullUrl).toContain('https://arcward.app/r/amber-reach');
    }
  });

  it('toggles via Shift+P/Escape, restores clean-HUD & timeScale, isolates malformed sim updates, and registers flag cleanly', () => {
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
    const pos = { ts0: 0, s: 100, u: 0, h: 20 };
    const sentSim: MainToSim[] = [];
    const viewListeners = new Set<(m: SimToMain) => void>();
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      spec,
      address: { ring: 'amber-reach', overrides: {}, flags: [PHOTO_MODE_FLAG], t: 0.38 },
      flags: [PHOTO_MODE_FLAG],
      sim: {
        send: (m: MainToSim) => sentSim.push(m),
        on: (kind: string, cb: (m: SimToMain) => void) => {
          if (kind === 'view') {
            viewListeners.add(cb);
            return () => viewListeners.delete(cb);
          }
          return () => {};
        },
      },
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos,
        look: [0, 0] as const,
        timeS: timeForT(spec, pos, 0.38),
        mode: 'fly' as const,
      }),
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
    } as unknown as App;

    const doc = new StubDoc();
    const win = new EventTarget();
    const events: unknown[] = [];
    doc.addEventListener(PHOTO_MODE_EVENT, (ev) => {
      events.push((ev as CustomEvent).detail);
    });

    const obsSpy = vi.spyOn(obs, 'event').mockImplementation(() => {
      throw new Error('obs unavailable');
    });

    try {
      const ctrl = attachPhotoMode(app, {
        doc: doc as unknown as Document,
        win: win as unknown as Window,
        mountUi: false,
      });

      expect(ctrl.state.active).toBe(false);
      expect(doc.classes.has('aw-clean')).toBe(false);

      // Shift+P activates photo mode and applies .aw-clean when hideHud=true.
      win.dispatchEvent(
        Object.assign(new Event('keydown'), {
          code: PHOTO_MODE_TOGGLE_KEY,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          isComposing: false,
        }),
      );
      expect(ctrl.state.active).toBe(true);
      expect(doc.classes.has('aw-clean')).toBe(true);
      expect(doc.uiClasses.has('aw-clean')).toBe(true);

      // Scrubbing solar fraction and setting timelapse sends expected IPC messages.
      ctrl.setDayFraction(0.75);
      ctrl.setSpeed(300); // clamped to 120
      expect(ctrl.state.timeSpeed).toBe(PHOTO_MODE_MAX_TIMELAPSE_SPEED);
      expect(sentSim.some((m) => m.type === 'setTime')).toBe(true);
      expect(sentSim).toContainEqual({
        v: 1,
        type: 'setTimeScale',
        x: PHOTO_MODE_MAX_TIMELAPSE_SPEED,
      });

      // Malformed sim view payloads are ignored safely.
      for (const cb of viewListeners) {
        expect(() => cb(null as unknown as SimToMain)).not.toThrow();
        expect(() => cb({ kind: 'view', timeS: Number.NaN } as unknown as SimToMain)).not.toThrow();
      }

      // Escape closes photo mode cleanly and restores timeScale=1 & removes .aw-clean from both root and .aw-ui.
      win.dispatchEvent(
        Object.assign(new Event('keydown'), {
          code: 'Escape',
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          isComposing: false,
        }),
      );
      expect(ctrl.state.active).toBe(false);
      expect(doc.classes.has('aw-clean')).toBe(false);
      expect(doc.uiClasses.has('aw-clean')).toBe(false);
      expect(sentSim.at(-1)).toEqual({ v: 1, type: 'setTimeScale', x: 1 });
      expect(events.length).toBeGreaterThan(0);

      ctrl.stop();
      ctrl.stop();
      expect(viewListeners.size).toBe(0);
      expect(ringListeners.size).toBe(0);
    } finally {
      obsSpy.mockRestore();
    }

    // Registered via import.meta.glob and strictly OFF on bare `/` defaults.
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(PHOTO_MODE_FLAG);
    expect(allFlags().some((f) => f.name === PHOTO_MODE_FLAG)).toBe(true);
    expect(photoModeFlag.configure).toBeUndefined();
  });

  it('isolates Space/action keydown events inside the Photo Mode drawer while letting Escape and Shift+P bubble', () => {
    interface MiniEl {
      tag: string;
      attrs: Record<string, string>;
      children: MiniEl[];
      listeners: Map<string, Set<(ev: unknown) => void>>;
      hidden: boolean;
      textContent: string;
      value: string;
      style: Record<string, string>;
      setAttribute(k: string, v: string): void;
      append(...els: MiniEl[]): void;
      appendChild(child: MiniEl): MiniEl;
      replaceChildren(...els: MiniEl[]): void;
      remove(): void;
      addEventListener(type: string, fn: (ev: unknown) => void): void;
      removeEventListener(type: string, fn: (ev: unknown) => void): void;
    }
    const makeEl = (tag: string): MiniEl => {
      const el: MiniEl = {
        tag,
        attrs: {},
        children: [],
        listeners: new Map(),
        hidden: false,
        textContent: '',
        value: '',
        style: {},
        setAttribute(k: string, v: string) {
          el.attrs[k] = v;
        },
        append(...els: MiniEl[]) {
          el.children.push(...els);
        },
        appendChild(child: MiniEl) {
          el.children.push(child);
          return child;
        },
        replaceChildren(...els: MiniEl[]) {
          el.children.length = 0;
          el.children.push(...els);
        },
        remove() {},
        addEventListener(type: string, fn: (ev: unknown) => void) {
          let s = el.listeners.get(type);
          if (!s) {
            s = new Set();
            el.listeners.set(type, s);
          }
          s.add(fn);
        },
        removeEventListener(type: string, fn: (ev: unknown) => void) {
          el.listeners.get(type)?.delete(fn);
        },
      };
      return el;
    };

    const head = makeEl('head');
    const body = makeEl('body');
    const rootClasses = new Set<string>();
    const doc = {
      head,
      body,
      documentElement: {
        classList: {
          add: (c: string) => rootClasses.add(c),
          remove: (c: string) => rootClasses.delete(c),
          toggle: (c: string, force?: boolean) => {
            const on = force ?? !rootClasses.has(c);
            if (on) rootClasses.add(c);
            else rootClasses.delete(c);
            return on;
          },
          contains: (c: string) => rootClasses.has(c),
        },
      },
      createElement: (tag: string) => makeEl(tag),
    } as unknown as Document;

    const ui = createPhotoModeUi(doc, {
      onSetDayFraction() {},
      onSetSpeed() {},
      onSetGuide() {},
      onSetHideHud() {},
      onExport() {},
      onClose() {},
    });

    const css = head.children[0]?.textContent ?? '';
    expect(css).toContain('outline: 2px solid Highlight');
    expect(css).toContain('.aw-photo-bar-top');
    expect(css).toContain('left: 50%');
    expect(css).toContain('transform: translateX(-50%)');
    expect(css).toContain('html.aw-photo-hide-hud .aw-ui .aw-area > :not(.aw-photo-drawer)');

    const overlay = body.children[0];
    const drawer = overlay?.children[1];
    expect(drawer?.attrs['data-panel']).toBe('photo-mode');
    expect(drawer?.attrs['data-photo-mode'] ?? drawer?.attrs.role).toBe('region');
    expect(drawer?.hidden).toBe(true);
    const handlers = [...(drawer?.listeners.get('keydown') ?? [])];
    expect(handlers.length).toBe(1);

    // Sync toggles drawer.hidden and html.aw-photo-hide-hud accurately.
    ui.sync({ active: true, dayFraction: 0.38, timeSpeed: 1, guide: 'thirds', hideHud: true });
    expect(drawer?.hidden).toBe(false);
    expect(rootClasses.has('aw-photo-hide-hud')).toBe(true);

    ui.sync({ active: true, dayFraction: 0.38, timeSpeed: 1, guide: 'thirds', hideHud: false });
    expect(drawer?.hidden).toBe(false);
    expect(rootClasses.has('aw-photo-hide-hud')).toBe(false);

    ui.sync({ active: true, dayFraction: 0.38, timeSpeed: 1, guide: 'thirds', hideHud: true });
    expect(rootClasses.has('aw-photo-hide-hud')).toBe(true);

    let stopped = 0;
    for (const fn of handlers) {
      fn({
        code: 'Space',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stopped++;
        },
      });
    }
    expect(stopped).toBe(1);

    for (const fn of handlers) {
      fn({
        code: 'Escape',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stopped++;
        },
      });
      fn({
        code: 'KeyP',
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stopped++;
        },
      });
    }
    expect(stopped).toBe(1);

    ui.dispose();
    expect(rootClasses.has('aw-photo-hide-hud')).toBe(false);
    expect(drawer?.listeners.get('keydown')?.size ?? 0).toBe(0);
  });

  it('registers Escape handler in capture phase so boot-time bubble preventDefault does not block closing Photo Mode', () => {
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
    const pos = { ts0: 0, s: 100, u: 0, h: 20 };
    const app = {
      spec,
      address: { ring: 'amber-reach', overrides: {}, flags: [PHOTO_MODE_FLAG], t: 0.38 },
      flags: [PHOTO_MODE_FLAG],
      sim: { send: () => {}, on: () => () => {} },
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos,
        look: [0, 0] as const,
        timeS: timeForT(spec, pos, 0.38),
        mode: 'fly' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const doc = new StubDoc();
    const added: Array<{ type: string; capture: boolean; fn: EventListenerOrEventListenerObject }> =
      [];
    const removed: Array<{
      type: string;
      capture: boolean;
      fn: EventListenerOrEventListenerObject;
    }> = [];
    const bubbleListeners: EventListener[] = [];
    const captureListeners: EventListener[] = [];
    const win = {
      addEventListener(type: string, fn: EventListener, capture?: boolean) {
        const cap = Boolean(capture);
        added.push({ type, capture: cap, fn });
        if (type === 'keydown') {
          (cap ? captureListeners : bubbleListeners).push(fn);
        }
      },
      removeEventListener(type: string, fn: EventListener, capture?: boolean) {
        const cap = Boolean(capture);
        removed.push({ type, capture: cap, fn });
        if (type === 'keydown') {
          const list = cap ? captureListeners : bubbleListeners;
          const idx = list.indexOf(fn);
          if (idx >= 0) list.splice(idx, 1);
        }
      },
      dispatchKeyDown(ev: Event) {
        for (const fn of [...captureListeners]) fn(ev);
        for (const fn of [...bubbleListeners]) fn(ev);
      },
    };

    // Simulate boot-time packages/input/src/capture.ts bubble listener calling preventDefault() on Escape.
    win.addEventListener(
      'keydown',
      (ev) => {
        if ((ev as KeyboardEvent).code === 'Escape') ev.preventDefault();
      },
      false,
    );

    const ctrl = attachPhotoMode(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      mountUi: false,
    });
    expect(added.some((entry) => entry.type === 'keydown' && entry.capture === true)).toBe(true);

    ctrl.setActive(true);
    expect(ctrl.state.active).toBe(true);

    const esc = Object.assign(new Event('keydown', { cancelable: true }), {
      code: 'Escape',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
    });
    win.dispatchKeyDown(esc);
    expect(ctrl.state.active).toBe(false);

    ctrl.stop();
    expect(removed.some((entry) => entry.type === 'keydown' && entry.capture === true)).toBe(true);
  });

  it('covers 26/26 live world generators (Object.hasOwn-safe + 27+ fallback), defaulted Option B 3L+3W skylight framing, body.aw-clean, IME 229, and applyBestLight', () => {
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(26);
    for (const id of liveIds) {
      expect(hasCuratedPhotoModeGenerator(id), `missing curated photo guide for ${id}`).toBe(true);
      const profile = PHOTO_MODE_CURATED_GENERATORS[id];
      expect(profile).toBeTruthy();
      expect(profile?.recommendedT).toBeGreaterThanOrEqual(0);
      expect(profile?.recommendedT).toBeLessThan(1);
    }

    // Prototype safety & 27+ custom generator fallback.
    expect(hasCuratedPhotoModeGenerator('toString')).toBe(false);
    expect(hasCuratedPhotoModeGenerator('constructor')).toBe(false);
    expect(hasCuratedPhotoModeGenerator('__proto__')).toBe(false);
    expect(hasCuratedPhotoModeGenerator('future-biome-27-v1')).toBe(false);
    expect(resolvePhotoModeGeneratorId({ generator: '  Bioluminescent-Fjords-V1  ' })).toBe(
      'bioluminescent-fjords-v1',
    );
    const customGuide = resolvePhotoModeSceneGuide({
      generator: 'future-biome-27-v1',
      ends: 'rim',
      circumferenceM: 120_000,
    });
    expect(customGuide.curated).toBe(false);
    expect(customGuide.label).toBe(PHOTO_MODE_FALLBACK_PROFILE.label);
    expect(customGuide.optionBBandPairs).toBe(0);

    // Defaulted O'Neill Option B (`oneill-banded-v1` with omitted `bands`) -> 3 pairs (3L+3W),
    // Option A (`bands: 1`) -> 0, open ring -> 0, multi-tile wrap-safe skylight check.
    expect(resolvePhotoModeOptionBBandPairs({ ends: 'caps', generator: 'oneill-banded-v1' })).toBe(
      3,
    );
    expect(
      resolvePhotoModeOptionBBandPairs({ ends: 'caps', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(3);
    expect(
      resolvePhotoModeOptionBBandPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      resolvePhotoModeOptionBBandPairs({ ends: 'rim', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(0);

    const bandedSpec = {
      generator: 'oneill-banded-v1',
      ends: 'caps' as const,
      circumferenceM: 25_132.74,
    };
    const landGuide = resolvePhotoModeSceneGuide(bandedSpec, { ts0: 0, s: 500 });
    const winGuide = resolvePhotoModeSceneGuide(bandedSpec, { ts0: 0, s: 5_500 });
    expect(landGuide.optionBBandPairs).toBe(3);
    expect(landGuide.inOptionBWindow).toBe(false);
    expect(landGuide.tip).toContain('3L+3W land strip');
    expect(winGuide.inOptionBWindow).toBe(true);
    expect(winGuide.tip).toContain('3L+3W skylight bay');
    expect(isPhotoModePosInOptionBWindow(bandedSpec, { ts0: 0, s: 5_500 })).toBe(true);

    // body.aw-clean & IME keyCode 229 guards.
    const doc = new StubDoc();
    const asDoc = doc as unknown as Document;
    doc.bodyClasses.add('aw-clean');
    expect(shouldIgnorePhotoModeHotkey(fakeKey(), asDoc, false)).toBe(true);
    expect(shouldIgnorePhotoModeHotkey(fakeKey(), asDoc, true)).toBe(false);
    doc.bodyClasses.delete('aw-clean');
    expect(shouldIgnorePhotoModeHotkey(fakeKey({ keyCode: 229 }), asDoc, false)).toBe(true);
    expect(
      shouldIgnorePhotoModeEscape(
        fakeKey({ code: 'Escape', shiftKey: false, keyCode: 229 }),
        asDoc,
      ),
    ).toBe(true);

    // applyBestLight snaps to the active generator's curated solar fraction & framing guide.
    const { spec } = ringSpecFromName('amber-reach', {
      ringClass: 'small',
      generator: 'bioluminescent-fjords-v1',
    });
    const sent: MainToSim[] = [];
    const app = {
      spec,
      address: { ring: 'amber-reach', overrides: {}, flags: [PHOTO_MODE_FLAG], t: 0.5 },
      flags: [PHOTO_MODE_FLAG],
      sim: { send: (m: MainToSim) => sent.push(m), on: () => () => {} },
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0] as const,
        timeS: timeForT(spec, { ts0: 0, s: 0, u: 0, h: 10 }, 0.5),
        mode: 'fly' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;
    const ctrl = attachPhotoMode(app, {
      doc: asDoc,
      win: new EventTarget() as unknown as Window,
      mountUi: false,
    });
    expect(ctrl.state.sceneLabel).toBe('Bioluminescent Fjords');
    ctrl.applyBestLight();
    expect(ctrl.state.dayFraction).toBeCloseTo(0.06, 6);
    expect(ctrl.state.guide).toBe('cinema-239');
    expect(sent.some((m) => m.type === 'setTime')).toBe(true);
    ctrl.stop();
  });

  it('caps Option B band pairs, wraps extreme ts0 without overflow, rejects non-http(s) postcard origins, and preserves mobile caption/toast CSS cascade order', () => {
    // 1. Cap Option B pairs at 12
    expect(resolvePhotoModeOptionBBandPairs({ ends: 'caps', bands: 1e9 })).toBe(12);
    expect(
      resolvePhotoModeSceneGuide({
        ends: 'caps',
        bands: 1e9,
        circumferenceM: 25_132.74,
      }).tip,
    ).toContain('12L+12W');

    // 2. Extreme ts0 = 1e16 precision & 1e305 overflow safety on Option B skylight check
    const banded = {
      generator: 'oneill-banded-v1',
      ends: 'caps' as const,
      circumferenceM: 20_480,
    };
    const tilesPerCirc = 20_480 / 256;
    const hugeTs0 = Math.floor(1e16 / tilesPerCirc) * tilesPerCirc;
    expect(isPhotoModePosInOptionBWindow(banded, { ts0: hugeTs0, s: 5_120 })).toBe(true);
    expect(isPhotoModePosInOptionBWindow(banded, { ts0: hugeTs0, s: 1_000 })).toBe(false);
    expect(typeof isPhotoModePosInOptionBWindow(banded, { ts0: 1e305, s: 5_120 })).toBe('boolean');

    // 3. Reject javascript: / file: / data: origins in buildPhotoPostcardCaption
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
    for (const badOrigin of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi']) {
      const cap = buildPhotoPostcardCaption({
        spec,
        baseAddress: { ring: 'amber-reach', overrides: {}, flags: [] },
        pos: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0],
        timeS: 0,
        origin: badOrigin,
      });
      expect(cap.fullUrl.startsWith('https://arcward.app/')).toBe(true);
    }

    // 4. Mobile drawer clamp appears strictly BEFORE :where(body:has(...)) caption/toast yields
    const mobileClampIdx = PHOTO_MODE_HUD_CSS.indexOf('max-height: calc(100dvh - 128px)');
    const captionYieldIdx = PHOTO_MODE_HUD_CSS.indexOf(
      ':where(body:has(.aw-p-audio-captions:not([hidden])',
    );
    const forcedIdx = PHOTO_MODE_HUD_CSS.indexOf('@media (forced-colors: active)');
    expect(mobileClampIdx).toBeGreaterThan(-1);
    expect(captionYieldIdx).toBeGreaterThan(mobileClampIdx);
    expect(forcedIdx).toBeGreaterThan(captionYieldIdx);
    expect(PHOTO_MODE_HUD_CSS).not.toContain('!important');
    expect(PHOTO_MODE_HUD_CSS).toContain('.aw-toast.aw-show');
  });

  it('v4: exact modular wrap at huge circumferenceM, full composedPath() walk, control-char origin rejection, 100dvw CSS & safe array opts', () => {
    // 1. Exact modular mulModFinite stays finite when ts0 = 1e305 AND circumferenceM = 1e307.
    const hugeC = 1e307;
    const wrapped = wrapPhotoModeAbsS({ ts0: 1e305, s: 17.5 }, hugeC);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(hugeC);
    expect(Object.is(wrapPhotoModeAbsS({ ts0: 0, s: -0 }, 1000), -0)).toBe(false);
    expect(wrapPhotoModeAbsS([] as unknown as { ts0: number; s: number }, 1000)).toBe(0);
    expect(resolvePhotoModeGeneratorId([] as unknown as { generator?: string })).toBe('ring-v1');
    expect(resolvePhotoModeOptionBBandPairs([] as unknown as { ends?: 'rim' | 'caps' })).toBe(0);

    // 2. Full composedPath() walk catches editable ancestor beyond path[0].
    const doc = new StubDoc();
    const nestedKey = {
      code: PHOTO_MODE_TOGGLE_KEY,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      target: { tagName: 'SPAN' },
      composedPath: () => [{ tagName: 'SPAN' }, { tagName: 'INPUT' }],
    } as unknown as KeyboardEvent;
    expect(shouldIgnorePhotoModeHotkey(nestedKey, doc as unknown as Document, false)).toBe(true);

    // 3. Control-character origin strings fall back to canonical https://arcward.app.
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
    const cap = buildPhotoPostcardCaption({
      spec,
      baseAddress: { ring: 'amber-reach', overrides: {}, flags: [] },
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
      look: [0, 0],
      timeS: 0,
      origin: 'https://evil.example\r\nX-Injected: 1',
    });
    expect(cap.fullUrl.startsWith('https://arcward.app/')).toBe(true);

    // 4. Dynamic viewport width (100dvw, zero 100vw).
    expect(PHOTO_MODE_HUD_CSS).toContain('calc(100dvw - 24px)');
    expect(PHOTO_MODE_HUD_CSS).not.toContain('100vw');

    // 5. Array opts and missing ring-change spawn do not throw.
    let ringCb: ((next: AppRingUpdate) => void) | undefined;
    const fakeApp = {
      spec,
      address: { ring: 'amber-reach', overrides: {}, flags: [] },
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringCb = cb;
        return () => {};
      },
    } as unknown as App;
    const ctrl = attachPhotoMode(fakeApp, [] as unknown as Parameters<typeof attachPhotoMode>[1]);
    expect(() =>
      ringCb?.({ spec, spawn: undefined, timeS: Number.NaN } as unknown as AppRingUpdate),
    ).not.toThrow();
    ctrl.stop();
  });
});

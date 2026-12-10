// Deterministic Node unit tests for `?flags=photo-studio` (Photo Studio v4).
import { ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import photoStudioFlag, { PHOTO_STUDIO_FLAG } from '../flags/photo-studio.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachPhotoStudio, PHOTO_STUDIO_CSS } from './boot.ts';
import {
  applyPhotoStudioContextUpdate,
  getPhotoStudioContextBadges,
  MAX_PHOTO_STUDIO_CONTEXT_LABEL_CHARS,
  PHOTO_STUDIO_CONTEXT_EVENTS,
  PHOTO_STUDIO_FAUNA_EVENT,
  PHOTO_STUDIO_FAUNA_TTL_MS,
  PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT,
  PHOTO_STUDIO_SHELTER_EVENT,
  parsePhotoStudioContextEvent,
  prunePhotoStudioContextTags,
  resolveOptionBStripBadge,
  sanitizePhotoStudioContextLabel,
} from './context-stamps.ts';
import {
  buildPostcardStamp,
  computeLetterboxCrop,
  describeHabitatPreset,
  formatAltitudeLabel,
  formatBearingLabel,
  formatGeneratorLabel,
  formatLocalSolarTime,
  formatOneillGravityLabel,
  formatShotMetadataCard,
  GOLDEN_SPIRAL_DIVIDERS,
  GOLDEN_SPIRAL_PATH_D,
  HORIZON_CROSSHAIR_LINES,
  HORIZON_CROSSHAIR_RING_R,
  isSharedWorldPath,
  MAX_PHOTO_STUDIO_LABEL_CHARS,
  MAX_PHOTO_STUDIO_OPTION_B_PAIRS,
  PHOTO_STUDIO_ASPECTS,
  PHOTO_STUDIO_GUIDES,
  PHOTO_STUDIO_LIGHTING_PRESETS,
  RULE_OF_THIRDS_LINES,
  resolvePhotoStudioBandPairs,
  resolvePhotoStudioHabitatClass,
  resolvePhotoStudioOrigin,
  resolvePhotoStudioStripLabel,
  sanitizePhotoStudioText,
  shouldIgnorePhotoStudioHotkey,
  wrapPhotoStudioAbsS,
} from './model.ts';

function makeFakeApp(
  opts: { ends?: 'rim' | 'caps'; bands?: number; h?: number; s?: number; generator?: string } = {},
) {
  const { spec: baseSpec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
  let currentSpec = {
    ...baseSpec,
    ...(opts.ends ? { ends: opts.ends } : {}),
    ...(opts.bands !== undefined ? { bands: opts.bands } : {}),
    ...(opts.generator ? { generator: opts.generator } : {}),
  };
  let currentPos = { ts0: 0, s: opts.s ?? 120, u: 0, h: opts.h ?? 42 };
  const sent: unknown[] = [];
  const ringListeners = new Set<(update: { spec: typeof currentSpec }) => void>();
  const app = {
    get spec() {
      return currentSpec;
    },
    address: { ring: 'amber-hollow', overrides: {}, flags: [PHOTO_STUDIO_FLAG] },
    flags: [PHOTO_STUDIO_FLAG],
    sim: {
      send(msg: unknown) {
        sent.push(msg);
      },
    },
    readLiveView: () => ({
      tick: 1,
      pos: currentPos,
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos: currentPos,
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as const,
    }),
    onRingChange(cb: (update: { spec: typeof currentSpec }) => void) {
      ringListeners.add(cb);
      return () => ringListeners.delete(cb);
    },
  } as unknown as App;
  return {
    app,
    sent,
    setPos(next: { ts0: number; s: number; u: number; h: number }) {
      currentPos = next;
    },
    switchRing(next: typeof currentSpec) {
      currentSpec = next;
      for (const fn of ringListeners) fn({ spec: next });
    },
    get ringListenerCount() {
      return ringListeners.size;
    },
  };
}

function makeStubDom(pathname = '/r/amber-hollow') {
  const winListeners = new Map<string, Map<(ev: unknown) => void, boolean>>();
  const docListeners = new Map<string, Map<(ev: unknown) => void, boolean>>();
  const createdNodes: Array<{
    tag: string;
    id: string;
    className: string;
    textContent: string;
    hidden: boolean;
    disabled: boolean;
    style: Record<string, string>;
    dataset: Record<string, string>;
    attrs: Record<string, string>;
    dispatch(type: string, ev: unknown): void;
  }> = [];
  let triggerFocused = false;
  let hasOpenDialog = false;
  let hasBodyClean = false;
  let removedCount = 0;

  const makeEl = (tag: string) => {
    const elListeners = new Map<string, Set<(ev: unknown) => void>>();
    const node = {
      tag,
      id: '',
      type: '',
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      title: '',
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      attrs: {} as Record<string, string>,
      children: [] as unknown[],
      setAttribute(k: string, v: string) {
        this.attrs[k] = v;
        if (k === 'hidden') this.hidden = true;
      },
      removeAttribute(k: string) {
        delete this.attrs[k];
        if (k === 'hidden') this.hidden = false;
      },
      appendChild(child: unknown) {
        this.children.push(child);
        return child;
      },
      focus() {
        if (this.className === 'aw-ps-trigger') triggerFocused = true;
      },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let set = elListeners.get(type);
        if (!set) {
          set = new Set();
          elListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        elListeners.get(type)?.delete(fn);
      },
      dispatch(type: string, ev: unknown) {
        for (const fn of elListeners.get(type) ?? []) fn(ev);
      },
      remove() {
        removedCount += 1;
      },
    };
    createdNodes.push(node);
    return node;
  };

  const bodyEl = Object.assign(makeEl('body'), {
    classList: { contains: (cls: string) => cls === 'aw-clean' && hasBodyClean },
  });

  const doc = {
    head: makeEl('head'),
    body: bodyEl,
    documentElement: { classList: { contains: () => false } },
    activeElement: null as unknown,
    querySelector: (sel: string) => {
      if (hasOpenDialog && sel.includes('dialog[open]')) return { tagName: 'DIALOG' };
      return null;
    },
    getElementById: (id: string) => createdNodes.find((n) => n.id === id) ?? null,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    addEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      let map = docListeners.get(type);
      if (!map) {
        map = new Map();
        docListeners.set(type, map);
      }
      map.set(fn, Boolean(capture));
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      const map = docListeners.get(type);
      if (map && map.get(fn) === Boolean(capture)) map.delete(fn);
    },
    dispatchEvent: () => true,
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    location: { pathname, search: '?flags=photo-studio', hash: '' },
    addEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      let map = winListeners.get(type);
      if (!map) {
        map = new Map();
        winListeners.set(type, map);
      }
      map.set(fn, Boolean(capture));
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      const map = winListeners.get(type);
      if (map && map.get(fn) === Boolean(capture)) map.delete(fn);
    },
    dispatchKey(over: Partial<KeyboardEvent>) {
      const ev = {
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 0,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        code: '',
        target: null,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...over,
      };
      for (const fn of winListeners.get('keydown')?.keys() ?? []) fn(ev);
      return ev;
    },
  };

  return {
    doc,
    win,
    createdNodes,
    winListeners,
    docListeners,
    dispatchDocEvent(type: string, detail: unknown, bubbleToWin = false) {
      const ev = { type, detail };
      for (const fn of docListeners.get(type)?.keys() ?? []) fn(ev);
      if (bubbleToWin) {
        for (const fn of winListeners.get(type)?.keys() ?? []) fn(ev);
      }
      return ev;
    },
    dispatchWinEvent(type: string, detail: unknown) {
      const ev = { type, detail };
      for (const fn of winListeners.get(type)?.keys() ?? []) fn(ev);
      return ev;
    },
    setHasBodyClean(v: boolean) {
      hasBodyClean = v;
    },
    setHasOpenDialog(v: boolean) {
      hasOpenDialog = v;
    },
    get triggerFocused() {
      return triggerFocused;
    },
    get removedCount() {
      return removedCount;
    },
  };
}

describe('photo-studio v2 (?flags=photo-studio, #3698)', () => {
  it('stays strictly opt-in off bare `/` defaults and registers cleanly in allFlags()', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(PHOTO_STUDIO_FLAG);
    expect(photoStudioFlag.name).toBe(PHOTO_STUDIO_FLAG);
    expect(allFlags().some((f) => f.name === PHOTO_STUDIO_FLAG)).toBe(true);
    expect(PHOTO_STUDIO_GUIDES.map((g) => g.id)).toEqual([
      'off',
      'thirds',
      'golden-spiral',
      'horizon-crosshair',
    ]);
    expect(PHOTO_STUDIO_ASPECTS.map((a) => a.id)).toEqual(['full', '16:9', '21:9', '4:3', '1:1']);
    expect(PHOTO_STUDIO_LIGHTING_PRESETS.map((l) => l.id)).toEqual([
      'golden-dawn',
      'high-noon',
      'amber-dusk',
      'twilight',
      'archlight-night',
    ]);
    expect(RULE_OF_THIRDS_LINES.length).toBe(4);
    expect(GOLDEN_SPIRAL_DIVIDERS.length).toBe(5);
    expect(GOLDEN_SPIRAL_PATH_D).toContain('A 1000 1000');
    expect(HORIZON_CROSSHAIR_LINES.length).toBe(8);
    expect(HORIZON_CROSSHAIR_RING_R).toBeGreaterThan(0);
  });

  it('computes exact letterbox & pillarbox crop frames across Full, 16:9, 21:9 Cinema & 1:1 Square', () => {
    expect(computeLetterboxCrop(1280, 720, 'full')).toMatchObject({
      sx: 0,
      sy: 0,
      sw: 1280,
      sh: 720,
      barTopPx: 0,
      barBottomPx: 0,
      barLeftPx: 0,
      barRightPx: 0,
    });

    // 21:9 inside 1280x720 -> letterboxed top/bottom
    const cinema = computeLetterboxCrop(1280, 720, '21:9');
    expect(cinema.sw).toBe(1280);
    expect(cinema.sh).toBe(Math.round(1280 / (21 / 9)));
    expect(cinema.barTopPx + cinema.barBottomPx + cinema.sh).toBe(720);
    expect(cinema.barLeftPx).toBe(0);

    // 1:1 inside 1280x720 -> pillarboxed left/right
    const square = computeLetterboxCrop(1280, 720, '1:1');
    expect(square.sw).toBe(720);
    expect(square.sh).toBe(720);
    expect(square.barLeftPx + square.barRightPx + square.sw).toBe(1280);
    expect(square.barTopPx).toBe(0);

    // 16:9 inside portrait 600x900 -> letterboxed top/bottom
    const portrait = computeLetterboxCrop(600, 900, '16:9');
    expect(portrait.sw).toBe(600);
    expect(portrait.sh).toBe(Math.round(600 / (16 / 9)));
    expect(portrait.barTopPx + portrait.barBottomPx + portrait.sh).toBe(900);
  });

  it('detects shared /w/ paths and formats Clean Postcard Stamp metadata with generator, O’Neill g(h) & local solar time', () => {
    expect(isSharedWorldPath('/r/amber-hollow')).toBe(false);
    expect(isSharedWorldPath('/w')).toBe(true);
    expect(isSharedWorldPath('/w/amber-hollow')).toBe(true);
    expect(formatAltitudeLabel(42.4)).toBe('42 m AGL');
    expect(formatAltitudeLabel(1650)).toBe('1.65 km AGL');
    expect(formatGeneratorLabel('alpine-fjord-v1')).toBe('Alpine Fjord');
    expect(formatGeneratorLabel('terraced-garden-v1')).toBe('Terraced Garden');
    expect(formatLocalSolarTime(0.5)).toBe('12:00 LT');
    expect(formatLocalSolarTime(0.75)).toBe('18:00 LT');

    const { app: ringApp } = makeFakeApp({ ends: 'rim', h: 85, generator: 'alpine-fjord-v1' });
    const ringStamp = buildPostcardStamp(ringApp, '21:9', 0.25);
    expect(ringStamp).toMatchObject({
      worldName: 'Amber Hollow',
      habitatPreset: 'Open Ringworld',
      generatorLabel: 'Alpine Fjord',
      altitudeLabel: '85 m AGL',
      gravityLabel: null,
      localTimeLabel: '06:00 LT',
      captionLine: 'Open Ringworld · Alpine Fjord · 85 m AGL · 06:00 LT',
      filename: 'arcward-amber-hollow-21x9.png',
    });

    const { app: bandedApp } = makeFakeApp({
      ends: 'caps',
      bands: 6,
      h: 1200,
      generator: 'terraced-garden-v1',
    });
    expect(describeHabitatPreset(bandedApp.spec)).toBe("O'Neill Cylinder · 3+3 Windows");
    const bandedStamp = buildPostcardStamp(bandedApp, '1:1', 0.785);
    expect(bandedStamp.altitudeLabel).toBe('1.20 km AGL');
    expect(bandedStamp.generatorLabel).toBe('Terraced Garden');
    expect(bandedStamp.gravityLabel).toBe(formatOneillGravityLabel(bandedApp.spec, 1200));
    expect(bandedStamp.gravityLabel).toMatch(/^\d+\.\d{2} g$/);
    expect(bandedStamp.localTimeLabel).toBe('18:50 LT');
    expect(bandedStamp.captionLine).toContain('Terraced Garden');
    expect(bandedStamp.captionLine).toContain('1.20 km AGL');
    expect(bandedStamp.captionLine).toContain('18:50 LT');

    const { app: contApp } = makeFakeApp({ ends: 'caps', bands: 1 });
    expect(describeHabitatPreset(contApp.spec)).toBe("O'Neill Cylinder · Continuous");
  });

  it('enforces collision-free Alt+Shift+9 hotkey guards, solo /r/ lighting vs /w/ lock, capture-phase Escape & #5106 CSS hygiene', () => {
    const { app, sent } = makeFakeApp();
    const dom = makeStubDom('/r/amber-hollow');
    const ctrl = attachPhotoStudio(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
    });

    expect(ctrl.state.open).toBe(false);
    expect(ctrl.state.sharedWorld).toBe(false);
    expect(ctrl.state.stampEnabled).toBe(false);

    // Horizon Crosshair guide toggles explicit hidden + display="none" SVG hygiene cleanly.
    ctrl.setOpen(true);
    ctrl.setGuide('horizon-crosshair');
    const crosshairSvg = dom.createdNodes.find(
      (n) => n.tag === 'svg' && n.attrs['data-guide-svg'] === 'horizon-crosshair',
    );
    const thirdsSvg = dom.createdNodes.find(
      (n) => n.tag === 'svg' && n.attrs['data-guide-svg'] === 'thirds',
    );
    expect(crosshairSvg?.hidden).toBe(false);
    expect(crosshairSvg?.attrs.display).toBeUndefined();
    expect(thirdsSvg?.hidden).toBe(true);
    expect(thirdsSvg?.attrs.display).toBe('none');
    ctrl.setOpen(false);

    // Keydown listener is registered in capture phase.
    const keydownMap = dom.winListeners.get('keydown');
    expect(Array.from(keydownMap?.values() ?? [])).toEqual([true]);

    // Alt+Shift+9 toggles open cleanly; bare Digit9 and Shift+9 are ignored.
    dom.win.dispatchKey({ code: 'Digit9' });
    expect(ctrl.state.open).toBe(false);
    dom.win.dispatchKey({ code: 'Digit9', shiftKey: true });
    expect(ctrl.state.open).toBe(false);
    dom.win.dispatchKey({ code: 'Digit9', altKey: true, shiftKey: true });
    expect(ctrl.state.open).toBe(true);

    // Escape does NOT close studio while a modal <dialog open> sits above it.
    dom.setHasOpenDialog(true);
    dom.win.dispatchKey({ code: 'Escape' });
    expect(ctrl.state.open).toBe(true);

    // Once modal closes, capture-phase Escape closes studio & restores trigger focus.
    dom.setHasOpenDialog(false);
    dom.win.dispatchKey({ code: 'Escape' });
    expect(ctrl.state.open).toBe(false);
    expect(dom.triggerFocused).toBe(true);

    // Solo /r/ lighting sends setTime to sim cleanly (incl. new Twilight preset).
    expect(ctrl.setLighting('golden-dawn')).toBe(true);
    expect(ctrl.state.lighting).toBe('golden-dawn');
    expect(ctrl.setLighting('twilight')).toBe(true);
    expect(ctrl.state.lighting).toBe('twilight');
    expect(sent.length).toBe(2);
    expect((sent[1] as { type: string }).type).toBe('setTime');

    // Hotkey guard edge cases.
    const mkKey = (over: Record<string, unknown> = {}): KeyboardEvent =>
      ({
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 57,
        ctrlKey: false,
        metaKey: false,
        altKey: true,
        shiftKey: true,
        code: 'Digit9',
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;
    expect(shouldIgnorePhotoStudioHotkey(mkKey(), dom.doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnorePhotoStudioHotkey(mkKey({ keyCode: 229 }), dom.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnorePhotoStudioHotkey(
        mkKey({ composedPath: () => [{ tagName: 'TEXTAREA' }] }),
        dom.doc as unknown as Document,
      ),
    ).toBe(true);

    // `#5106` CSS hygiene check.
    const styleNode = dom.createdNodes.find((n) => n.tag === 'style');
    expect(styleNode?.textContent).not.toContain('!important');
    expect(styleNode?.textContent).not.toContain('.aw-ui[hidden]');
    expect(styleNode?.textContent).toContain('body:has(.aw-ui.aw-clean)');
    expect(styleNode?.textContent).toContain('pointer-events: none');

    ctrl.stop();
    ctrl.stop();
    expect(dom.winListeners.get('keydown')?.size).toBe(0);
    expect(dom.removedCount).toBeGreaterThanOrEqual(2);

    // Shared /w/ world locks solo lighting presets cleanly (zero sim.send calls).
    const { app: sharedApp, sent: sharedSent } = makeFakeApp();
    const sharedDom = makeStubDom('/w/amber-hollow');
    const sharedCtrl = attachPhotoStudio(sharedApp, {
      doc: sharedDom.doc as unknown as Document,
      win: sharedDom.win as unknown as Window,
    });
    expect(sharedCtrl.state.sharedWorld).toBe(true);
    expect(sharedCtrl.setLighting('amber-dusk')).toBe(false);
    expect(sharedSent.length).toBe(0);
    sharedCtrl.stop();
  });
});

describe('photo-studio capture-phase Escape guards (#2654)', () => {
  it('never hijacks Escape from ARIA modals, IME, repeat, modifiers, editable focus, or Clean View', () => {
    const { app } = makeFakeApp();
    const dom = makeStubDom('/r/amber-hollow');
    let ariaModalOpen = false;
    let htmlClean = false;
    let uiClean = false;

    dom.doc.documentElement.classList.contains = ((cls: string) =>
      cls === 'aw-clean' && htmlClean) as unknown as () => boolean;
    const origQuery = dom.doc.querySelector;
    dom.doc.querySelector = (sel: string) => {
      if (ariaModalOpen && sel.includes('[aria-modal="true"]:not([hidden])')) {
        return { tagName: 'DIV' };
      }
      if (uiClean && sel.includes('.aw-ui.aw-clean')) return { tagName: 'DIV' };
      return origQuery(sel);
    };

    const ctrl = attachPhotoStudio(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
    });

    // Escape ignored while closed.
    const closedEv = dom.win.dispatchKey({ code: 'Escape' });
    expect(closedEv.defaultPrevented).toBe(false);
    expect(ctrl.state.open).toBe(false);

    // Open studio.
    ctrl.setOpen(true);
    expect(ctrl.state.open).toBe(true);

    // Blocked by ARIA modal without <dialog>.
    ariaModalOpen = true;
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.state.open).toBe(true);
    ariaModalOpen = false;

    // Blocked by IME composition (isComposing and keyCode === 229), repeat, and modifiers.
    for (const blocked of [
      { code: 'Escape', isComposing: true },
      { code: 'Escape', keyCode: 229 },
      { code: 'Escape', repeat: true },
      { code: 'Escape', ctrlKey: true },
      { code: 'Escape', altKey: true },
      { code: 'Escape', shiftKey: true },
      { code: 'Escape', metaKey: true },
      { code: 'Escape', defaultPrevented: true },
    ]) {
      dom.win.dispatchKey(blocked);
      expect(ctrl.state.open).toBe(true);
    }

    // Blocked by editable target, composedPath()[0], doc.activeElement, and ARIA combobox.
    expect(
      dom.win.dispatchKey({
        code: 'Escape',
        target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget,
      }).defaultPrevented,
    ).toBe(false);
    expect(
      dom.win.dispatchKey({
        code: 'Escape',
        composedPath: () => [{ tagName: 'SELECT' } as unknown as EventTarget],
      }).defaultPrevented,
    ).toBe(false);
    dom.doc.activeElement = { tagName: 'TEXTAREA' };
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    dom.doc.activeElement = {
      tagName: 'DIV',
      getAttribute: (name: string) => (name === 'role' ? 'combobox' : null),
    };
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    dom.doc.activeElement = null;
    expect(ctrl.state.open).toBe(true);

    // Blocked by Clean View (html.aw-clean and .aw-ui.aw-clean) and never focuses hidden trigger.
    htmlClean = true;
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.state.open).toBe(true);
    expect(dom.triggerFocused).toBe(false);
    htmlClean = false;

    uiClean = true;
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.state.open).toBe(true);
    expect(dom.triggerFocused).toBe(false);
    uiClean = false;

    // Unblocked Escape closes studio cleanly and restores focus.
    const closeEv = dom.win.dispatchKey({ code: 'Escape' });
    expect(closeEv.defaultPrevented).toBe(true);
    expect(ctrl.state.open).toBe(false);
    expect(dom.triggerFocused).toBe(true);

    ctrl.stop();
  });
});

describe('photo-studio v3 O’Neill strip stamp, guide role=group, capture auto-hide & shot-card export (#4028)', () => {
  it('normalizes Option B even (6) & odd (3) bands, classifies Ringworld / Island Three / Rama & formats strip labels', () => {
    const { spec: baseSpec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
    const openRing = { ...baseSpec, ends: 'rim' as const, bands: 0 };
    const bandedEven = { ...baseSpec, ends: 'caps' as const, bands: 6, circumferenceM: 12_000 };
    const bandedOdd = { ...baseSpec, ends: 'caps' as const, bands: 3, circumferenceM: 12_000 };
    const continuous = {
      ...baseSpec,
      ends: 'caps' as const,
      bands: 1,
      radiusM: 3200,
      circumferenceM: Math.round(2 * Math.PI * 3200),
    };
    const rama = {
      ...baseSpec,
      ends: 'caps' as const,
      bands: 0,
      generator: 'rama-sea-v1',
      radiusM: 8000,
      circumferenceM: Math.round(2 * Math.PI * 8000),
    };

    expect(resolvePhotoStudioBandPairs(openRing)).toBe(0);
    expect(resolvePhotoStudioBandPairs(bandedEven)).toBe(3);
    expect(resolvePhotoStudioBandPairs(bandedOdd)).toBe(3);
    expect(resolvePhotoStudioBandPairs(continuous)).toBe(0);

    expect(resolvePhotoStudioHabitatClass(openRing)).toBe('Ringworld');
    expect(resolvePhotoStudioHabitatClass(bandedEven)).toBe('Island Three');
    expect(resolvePhotoStudioHabitatClass(continuous)).toBe('Island Three');
    expect(resolvePhotoStudioHabitatClass(rama)).toBe('Rama');

    expect(describeHabitatPreset(bandedOdd)).toBe("O'Neill Cylinder · 3+3 Windows");

    expect(resolvePhotoStudioStripLabel(openRing, { ts0: 0, s: 500, u: 0, h: 10 })).toBeNull();
    expect(resolvePhotoStudioStripLabel(continuous, { ts0: 0, s: 500, u: 0, h: 10 })).toBe(
      'Continuous Land',
    );
    // 6 strips across 12,000 m -> 2,000 m each: [0..2000) Land 1/3, [2000..4000) Window 1/3, [4000..6000) Land 2/3, ...
    expect(resolvePhotoStudioStripLabel(bandedEven, { ts0: 0, s: 500, u: 0, h: 10 })).toBe(
      'Land Strip 1/3',
    );
    expect(resolvePhotoStudioStripLabel(bandedOdd, { ts0: 0, s: 2500, u: 0, h: 10 })).toBe(
      'Window Strip 1/3',
    );
    expect(resolvePhotoStudioStripLabel(bandedEven, { ts0: 0, s: 10500, u: 0, h: 10 })).toBe(
      'Window Strip 3/3',
    );

    // Wave 500-600 generator labels resolve cleanly.
    expect(formatGeneratorLabel('karst-towers-v1')).toBe('Karst Towers');
    expect(formatGeneratorLabel('braided-delta-v1')).toBe('Braided Delta');
    expect(formatGeneratorLabel('mesa-buttes-v1')).toBe('Mesa Buttes');
    expect(formatGeneratorLabel('basalt-columns-v1')).toBe('Basalt Columns');
    expect(formatGeneratorLabel('oneill-banded-v1')).toBe("O'Neill Banded 3+3");
  });

  it('stamps Option B strip into caption, formats 1-click Shot Metadata & Link card, exposes guide role=group & forced-colors CSS', async () => {
    const { app } = makeFakeApp({
      ends: 'caps',
      bands: 3,
      h: 420,
      generator: 'karst-towers-v1',
    });
    const dom = makeStubDom('/r/amber-hollow');
    const copied: string[] = [];

    const ctrl = attachPhotoStudio(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      copyText: async (text) => {
        copied.push(text);
      },
    });

    // Guide row carries semantic role="group" + aria-label; CSS carries forced-colors & html.aw-clean.
    const guideRow = dom.createdNodes.find(
      (n) => n.attrs.role === 'group' && n.attrs['aria-label'] === 'Composition guide',
    );
    expect(guideRow).toBeDefined();
    const copyBtn = dom.createdNodes.find((n) => n.dataset.action === 'copy-shot-card');
    expect(copyBtn?.textContent).toBe('Copy Shot Metadata & Link');

    const styleNode = dom.createdNodes.find((n) => n.tag === 'style');
    expect(styleNode?.textContent).toContain('@media (forced-colors: active)');
    expect(styleNode?.textContent).toContain('html.aw-clean .aw-ps-dock');
    expect(styleNode?.textContent).not.toContain('!important');
    expect(styleNode?.textContent).not.toContain('.aw-ui[hidden]');

    // Copy Shot Metadata & Link formats exact world/strip/pose/aspect/lighting/deep-link card.
    ctrl.setOpen(true);
    ctrl.setAspect('21:9');
    ctrl.setLighting('golden-dawn');
    const card = await ctrl.copyShotCard();
    expect(card).not.toBeNull();
    expect(copied.length).toBe(1);
    expect(card).toContain('Arcward Shot Card — Amber Hollow (amber-hollow)');
    expect(card).toContain('karst-towers-v1 (Karst Towers) · Island Three · Land Strip 1/3');
    expect(card).toContain('420 m AGL');
    expect(card).toContain('Frame: 21:9 Cinema · Lighting: Dawn');
    expect(card).toContain('Link: https://arcward.app/r/amber-hollow');
    expect(ctrl.state.status).toBe('Copied shot metadata & shareable link to clipboard.');

    // Direct formatShotMetadataCard helper omits optional strip/gravity cleanly on Open Ring.
    const { app: ringApp } = makeFakeApp({ ends: 'rim', h: 90, generator: 'braided-delta-v1' });
    const ringStamp = buildPostcardStamp(ringApp, '16:9', 0.5);
    const ringCard = formatShotMetadataCard({
      stamp: ringStamp,
      aspect: '16:9',
      lighting: null,
      deepLinkUrl: 'https://arcward.app/r/amber-hollow',
    });
    expect(ringCard).toContain('braided-delta-v1 (Braided Delta) · Ringworld\n');
    expect(ringCard).toContain('Frame: 16:9 · Lighting: Live Solar');

    // Stage auto-hides while capturePostcard() is awaiting frame capture, then restores cleanly.
    ctrl.setGuide('thirds');
    const stageNode = dom.createdNodes.find((n) => n.className === 'aw-ps-stage');
    expect(stageNode?.hidden).toBe(false);
    let stageHiddenDuringCapture: boolean | null = null;
    const ctrl2 = attachPhotoStudio(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      captureFrame: async () => {
        const stages = dom.createdNodes.filter((n) => n.className === 'aw-ps-stage');
        stageHiddenDuringCapture = stages[stages.length - 1]?.hidden ?? null;
        throw new Error('stub abort after checking hidden state');
      },
    });
    ctrl2.setOpen(true);
    ctrl2.setGuide('thirds');
    const stage2 = dom.createdNodes.filter((n) => n.className === 'aw-ps-stage').at(-1);
    expect(stage2?.hidden).toBe(false);
    await ctrl2.capturePostcard();
    expect(stageHiddenDuringCapture).toBe(true);
    expect(stage2?.hidden).toBe(false);

    ctrl2.stop();
    ctrl.stop();
  });
});

describe('photo-studio v4 20+ generators, 4:3 aspect, live bearing stamp & 8-state HUD yield', () => {
  it('resolves all 20+ live generators dynamically, formats compass bearings, computes 4:3 crops & ships #5106-clean yield CSS', () => {
    const liveGens = listWorldGenerators();
    expect(liveGens.length).toBeGreaterThanOrEqual(20);
    for (const g of liveGens) {
      const label = formatGeneratorLabel(g.id);
      expect(label.length).toBeGreaterThan(2);
      expect(label).not.toMatch(/-v\d+$/i);
    }
    expect(formatGeneratorLabel('salt-flats-v1')).toBe('Mirror Salt Flats');
    expect(formatGeneratorLabel('cloud-forest-v1')).toBe('Cloud Forest');
    expect(formatGeneratorLabel('badlands-hoodoos-v1')).toBe('Painted Badlands & Hoodoos');
    expect(formatGeneratorLabel('glacial-lagoons-v1')).toBe('Iceberg Glacial Lagoons');
    const liveById = new Map(liveGens.map((g) => [g.id, g.label]));
    expect(formatGeneratorLabel('sea-stacks-v1')).toBe(liveById.get('sea-stacks-v1'));
    expect(formatGeneratorLabel('limestone-cenotes-v1')).toBe(liveById.get('limestone-cenotes-v1'));
    expect(formatGeneratorLabel('unregistered-future-biome-v9')).toBe('Unregistered Future Biome');

    // Live bearing formatting (0..359° + 8-point cardinal).
    expect(formatBearingLabel(0)).toEqual({ bearingDeg: 0, bearingLabel: '000° N' });
    expect(formatBearingLabel(Math.PI / 4)).toEqual({ bearingDeg: 45, bearingLabel: '045° NE' });
    expect(formatBearingLabel(Math.PI / 2)).toEqual({ bearingDeg: 90, bearingLabel: '090° E' });
    expect(formatBearingLabel(Math.PI)).toEqual({ bearingDeg: 180, bearingLabel: '180° S' });
    expect(formatBearingLabel(-Math.PI / 2)).toEqual({ bearingDeg: 270, bearingLabel: '270° W' });

    // 4:3 Classic crop math inside 1280x720 (pillarboxed -> 960x720) & portrait 600x900 (letterboxed -> 600x450).
    const classicLand = computeLetterboxCrop(1280, 720, '4:3');
    expect(classicLand.sw).toBe(960);
    expect(classicLand.sh).toBe(720);
    expect(classicLand.barLeftPx + classicLand.barRightPx + classicLand.sw).toBe(1280);
    expect(classicLand.barTopPx).toBe(0);

    const classicPort = computeLetterboxCrop(600, 900, '4:3');
    expect(classicPort.sw).toBe(600);
    expect(classicPort.sh).toBe(450);
    expect(classicPort.barTopPx + classicPort.barBottomPx + classicPort.sh).toBe(900);

    // Controller live stamp + shot card helpers include bearing & 20-gen name.
    const { app } = makeFakeApp({ ends: 'rim', h: 140, generator: 'badlands-hoodoos-v1' });
    const dom = makeStubDom('/r/amber-hollow');
    const ctrl = attachPhotoStudio(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
    });
    ctrl.setAspect('4:3');
    const stamp = ctrl.getPostcardStamp();
    expect(stamp.generatorLabel).toBe('Painted Badlands & Hoodoos');
    expect(stamp.bearingLabel).toBe('000° N');
    expect(stamp.filename).toBe('arcward-amber-hollow-4x3.png');
    const card = ctrl.getShotCardText();
    expect(card).toContain('badlands-hoodoos-v1 (Painted Badlands & Hoodoos)');
    expect(card).toContain('Hdg 000° N');
    expect(card).toContain('Frame: 4:3 Classic');
    ctrl.stop();

    // `#5106`-clean CSS: zero `!important`, equal-specificity `:where(body:has(...))`, `:not(:empty)` on dormant captions, WCAG AAA `#075985`.
    expect(PHOTO_STUDIO_CSS).not.toContain('!important');
    expect(PHOTO_STUDIO_CSS).toContain('.aw-p-audio-captions:not([hidden]):not(:empty)');
    expect(PHOTO_STUDIO_CSS).toContain('bottom: 64px;');
    expect(PHOTO_STUDIO_CSS).toContain('bottom: 198px;');
    expect(PHOTO_STUDIO_CSS).toContain('#075985');
    expect(PHOTO_STUDIO_CSS).toContain('#f8fafc');
  });
});

describe('photo-studio v5 live M3/M5/M6 context stamps, Option B 3L+3W badge, 24+ generators & hygiene parity', () => {
  it('supports >= 24 live generators, parses M3/M5/M6 context events with 30s fauna TTL, Option B Land/Glass badges, doc->win dedup, ring-swap reset & Clean View/forced-colors parity', () => {
    // 24+ live built-in generators incl. mangrove-deltas-v1 & obsidian-steppes-v1 + synthetic fallback.
    const liveGens = listWorldGenerators();
    expect(liveGens.length).toBeGreaterThanOrEqual(24);
    const liveById = new Map(liveGens.map((g) => [g.id, g.label]));
    expect(formatGeneratorLabel('mangrove-deltas-v1')).toBe(liveById.get('mangrove-deltas-v1'));
    expect(formatGeneratorLabel('obsidian-steppes-v1')).toBe(liveById.get('obsidian-steppes-v1'));
    expect(formatGeneratorLabel('unregistered-future-biome-v9')).toBe('Unregistered Future Biome');

    // Pure context-stamp parsers & Option B 3L+3W Land/Glass badge resolution (even 6 & odd 3).
    const shelterSet = parsePhotoStudioContextEvent(
      PHOTO_STUDIO_SHELTER_EVENT,
      { enclosureFactor: 0.88, hearthActive: true },
      1000,
    );
    expect(shelterSet).toEqual({
      action: 'set',
      tag: { kind: 'shelter', badge: 'Hearth Shelter', receivedAtMs: 1000, expiresAtMs: null },
    });
    expect(
      parsePhotoStudioContextEvent(
        PHOTO_STUDIO_SHELTER_EVENT,
        { enclosed: false, enclosureFactor: 0 },
        1500,
      ),
    ).toEqual({ action: 'clear', kind: 'shelter' });

    const faunaSet = parsePhotoStudioContextEvent(
      PHOTO_STUDIO_FAUNA_EVENT,
      { speciesId: 'sky-heron', callKind: 'chorus' },
      2000,
    );
    expect(faunaSet).toEqual({
      action: 'set',
      tag: {
        kind: 'fauna',
        badge: 'Fauna: Sky Heron',
        receivedAtMs: 2000,
        expiresAtMs: 2000 + PHOTO_STUDIO_FAUNA_TTL_MS,
      },
    });

    const flightSet = parsePhotoStudioContextEvent(
      PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT,
      { regime: 'orbital-handoff', orbitalHandoffReady: true },
      2500,
    );
    expect(flightSet).toEqual({
      action: 'set',
      tag: { kind: 'flight', badge: 'Orbital Handoff', receivedAtMs: 2500, expiresAtMs: null },
    });
    expect(
      parsePhotoStudioContextEvent(
        PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT,
        { regime: 'stratosphere-blend', rcsAuthority: 0.25 },
        2600,
      ),
    ).toEqual({
      action: 'set',
      tag: { kind: 'flight', badge: 'Aero/RCS Blend', receivedAtMs: 2600, expiresAtMs: null },
    });
    expect(
      parsePhotoStudioContextEvent(
        PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT,
        { regime: 'oneill-axial-lowg' },
        2700,
      ),
    ).toEqual({
      action: 'set',
      tag: { kind: 'flight', badge: 'Axial Low-G', receivedAtMs: 2700, expiresAtMs: null },
    });
    expect(
      parsePhotoStudioContextEvent(
        PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT,
        { regime: 'surface-aero' },
        2900,
      ),
    ).toEqual({ action: 'clear', kind: 'flight' });
    expect(
      parsePhotoStudioContextEvent(
        PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT,
        { regime: 'aero-lift' },
        3000,
      ),
    ).toEqual({ action: 'clear', kind: 'flight' });

    expect(parsePhotoStudioContextEvent(PHOTO_STUDIO_SHELTER_EVENT, null, 1000)).toBeNull();
    expect(parsePhotoStudioContextEvent(PHOTO_STUDIO_FAUNA_EVENT, {}, 1000)).toBeNull();

    expect(flightSet && faunaSet && shelterSet).toBeTruthy();
    if (flightSet && faunaSet && shelterSet) {
      let tags = applyPhotoStudioContextUpdate([], flightSet, 2500);
      tags = applyPhotoStudioContextUpdate(tags, faunaSet, 2500);
      tags = applyPhotoStudioContextUpdate(tags, shelterSet, 2500);
      expect(getPhotoStudioContextBadges(tags)).toEqual([
        'Hearth Shelter',
        'Fauna: Sky Heron',
        'Orbital Handoff',
      ]);
      expect(
        getPhotoStudioContextBadges(
          prunePhotoStudioContextTags(tags, 2000 + PHOTO_STUDIO_FAUNA_TTL_MS),
        ),
      ).toEqual(['Hearth Shelter', 'Orbital Handoff']);
    }

    // Option B badge normalization across even `bands: 6` and odd `bands: 3`.
    const { spec: baseSpec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
    for (const bands of [6, 3]) {
      const optB = { ...baseSpec, ends: 'caps' as const, bands, circumferenceM: 24_000 };
      expect(resolveOptionBStripBadge(optB, { ts0: 0, s: 1000, u: 0, h: 0 })).toEqual({
        kind: 'land',
        label: 'Land Strip (3L+3W)',
        stripLabel: 'Land Strip 1/3',
      });
      expect(resolveOptionBStripBadge(optB, { ts0: 0, s: 5000, u: 0, h: 0 })).toEqual({
        kind: 'window',
        label: 'Glass Bay (3L+3W)',
        stripLabel: 'Window Strip 1/3',
      });
    }
    expect(
      resolveOptionBStripBadge({ ...baseSpec, ends: 'rim' }, { ts0: 0, s: 0, u: 0, h: 0 }),
    ).toBeNull();

    // Live controller integration: Option B badge, bubbling doc->win dedup, 30s fauna TTL,
    // shot card Context line, onRingChange reset, Clean View body.aw-clean & forced-colors CSS, stop() detach.
    let nowMs = 5000;
    const fake = makeFakeApp({
      ends: 'caps',
      bands: 3,
      s: 1000,
      h: 240,
      generator: 'mangrove-deltas-v1',
    });
    const dom = makeStubDom('/r/amber-hollow');
    const ctrl = attachPhotoStudio(fake.app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      nowMs: () => nowMs,
    });

    const contextBar = dom.createdNodes.find((n) => n.dataset.psContextBar === 'true');
    const shelterChip = dom.createdNodes.find((n) => n.dataset.psContextChip === 'shelter');
    const faunaChip = dom.createdNodes.find((n) => n.dataset.psContextChip === 'fauna');
    const flightChip = dom.createdNodes.find((n) => n.dataset.psContextChip === 'flight');
    const stampPreview = dom.createdNodes.find((n) => n.dataset.psStampPreview === 'true');

    expect(contextBar?.hidden).toBe(false);
    expect(shelterChip?.hidden).toBe(true);
    expect(fake.ringListenerCount).toBe(1);

    // Bubbling doc->win events processed once via WeakSet<Event>; win-only event also captured.
    dom.dispatchDocEvent(
      PHOTO_STUDIO_SHELTER_EVENT,
      { enclosureFactor: 0.9, hearthActive: true },
      true,
    );
    dom.dispatchDocEvent(
      PHOTO_STUDIO_FAUNA_EVENT,
      { speciesId: 'glider-flock', callKind: 'duet' },
      true,
    );
    dom.dispatchWinEvent(PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT, {
      regime: 'exosphere-rcs',
      rcsAuthority: 0.8,
    });

    expect(ctrl.getContextBadges()).toEqual([
      'Hearth Shelter',
      'Fauna: Glider Flock',
      'RCS Exosphere',
    ]);
    expect(shelterChip?.hidden).toBe(false);
    expect(shelterChip?.textContent).toBe('Hearth Shelter');
    expect(faunaChip?.textContent).toBe('Fauna: Glider Flock');
    expect(flightChip?.textContent).toBe('RCS Exosphere');
    expect(stampPreview?.textContent).toContain(
      'Hearth Shelter · Fauna: Glider Flock · RCS Exosphere',
    );

    const stamp = ctrl.getPostcardStamp();
    expect(stamp.stripKind).toBe('land');
    expect(stamp.contextBadges).toEqual(['Hearth Shelter', 'Fauna: Glider Flock', 'RCS Exosphere']);
    const shotCard = ctrl.getShotCardText();
    expect(shotCard).toContain(
      'Context: Hearth Shelter · Fauna: Glider Flock · RCS Exosphere\nLink:',
    );

    // Advance past 30 s fauna TTL -> fauna badge expires cleanly while shelter & flight persist.
    nowMs += PHOTO_STUDIO_FAUNA_TTL_MS;
    expect(ctrl.getContextBadges()).toEqual(['Hearth Shelter', 'RCS Exosphere']);

    // Live #3410 regime transition: orbital-handoff -> stratosphere-blend -> oneill-axial-lowg -> surface-aero clears flight badge cleanly.
    dom.dispatchWinEvent(PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT, {
      regime: 'orbital-handoff',
      orbitalHandoffReady: true,
    });
    expect(ctrl.getContextBadges()).toEqual(['Hearth Shelter', 'Orbital Handoff']);
    dom.dispatchWinEvent(PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT, {
      regime: 'stratosphere-blend',
      rcsAuthority: 0.2,
    });
    expect(ctrl.getContextBadges()).toEqual(['Hearth Shelter', 'Aero/RCS Blend']);
    dom.dispatchWinEvent(PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT, { regime: 'oneill-axial-lowg' });
    expect(ctrl.getContextBadges()).toEqual(['Hearth Shelter', 'Axial Low-G']);
    dom.dispatchWinEvent(PHOTO_STUDIO_FLIGHT_ENVELOPE_EVENT, { regime: 'surface-aero' });
    expect(ctrl.getContextBadges()).toEqual(['Hearth Shelter']);
    expect(flightChip?.hidden).toBe(true);

    // Ring switch to Open Ring clears all context badges & hides context bar cleanly.
    fake.switchRing({ ...baseSpec, ends: 'rim', generator: 'obsidian-steppes-v1' });
    expect(ctrl.getContextBadges()).toEqual([]);
    expect(contextBar?.hidden).toBe(true);
    expect(shelterChip?.hidden).toBe(true);
    expect(ctrl.getShotCardText()).not.toContain('Context:');

    // Clean View `body.aw-clean` hotkey guard + plain KeyH bubble + forced-colors parity.
    dom.setHasBodyClean(true);
    expect(
      shouldIgnorePhotoStudioHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 57,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: 'Digit9',
          target: null,
        } as unknown as KeyboardEvent,
        dom.doc as unknown as Document,
      ),
    ).toBe(true);
    dom.setHasBodyClean(false);

    const dockNode = dom.createdNodes.find((n) => n.className === 'aw-ps-dock');
    let keyHStopped = false;
    dockNode?.dispatch('keydown', {
      code: 'KeyH',
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      stopPropagation() {
        keyHStopped = true;
      },
    });
    expect(keyHStopped).toBe(false);

    expect(PHOTO_STUDIO_CSS).toContain('body.aw-clean .aw-ps-dock');
    expect(PHOTO_STUDIO_CSS).toContain('body.aw-clean .aw-ps-stage');
    expect(PHOTO_STUDIO_CSS).toContain('.aw-ps-trigger:disabled');
    expect(PHOTO_STUDIO_CSS).toContain('.aw-ps-primary:disabled');
    expect(PHOTO_STUDIO_CSS).toContain('.aw-ps-btn[aria-pressed="true"]:focus-visible');
    expect(PHOTO_STUDIO_CSS).toContain('color: inherit;');
    expect(PHOTO_STUDIO_CSS).not.toContain('!important');

    // Full stop() detaches ALL doc & win context listeners + onRingChange cleanly.
    ctrl.stop();
    expect(fake.ringListenerCount).toBe(0);
    for (const evType of PHOTO_STUDIO_CONTEXT_EVENTS) {
      expect(dom.docListeners.get(evType)?.size ?? 0).toBe(0);
      expect(dom.winListeners.get(evType)?.size ?? 0).toBe(0);
    }
  });

  it('v6: fixes prototype-key leak in formatGeneratorLabel, guards prototype context events, wraps extreme ts0/s, enforces strict http(s) origin, sanitizes labels & orders mobile/caption CSS', () => {
    // 1) Prototype-key lookup in formatGeneratorLabel must NOT return native function strings
    const toStrLabel = formatGeneratorLabel('toString');
    expect(typeof toStrLabel).toBe('string');
    expect(toStrLabel).not.toContain('native code');
    expect(toStrLabel).toBe('Tostring');
    expect(formatGeneratorLabel('constructor')).toBe('Constructor');
    expect(formatGeneratorLabel('__proto__')).toBe('Proto');

    // 2) Option B pair normalization: case-insensitive defaulted oneill-banded-v1, explicit Option A bands: 1, 12-pair cap
    expect(
      resolvePhotoStudioBandPairs({
        ends: 'caps',
        bands: undefined,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);
    expect(
      resolvePhotoStudioBandPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      resolvePhotoStudioBandPairs({ ends: 'caps', bands: 1e9, generator: 'oneill-banded-v1' }),
    ).toBe(MAX_PHOTO_STUDIO_OPTION_B_PAIRS);

    // 3) Overflow-safe wrapPhotoStudioAbsS & resolvePhotoStudioStripLabel on extreme ts0=1e305 / s=1e308
    const wrapped = wrapPhotoStudioAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 10 }, 12_000);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(12_000);
    expect(Object.is(wrapPhotoStudioAbsS({ ts0: -0, s: -0, u: 0, h: 0 }, 12_000), 0)).toBe(true);
    const extremeStrip = resolvePhotoStudioStripLabel(
      { ends: 'caps', bands: 6, generator: 'oneill-banded-v1', circumferenceM: 12_000 },
      { ts0: 1e305, s: 1e308, u: 0, h: 10 },
    );
    expect(extremeStrip).toMatch(/^(Land|Window) Strip [1-3]\/3$/);

    // 4) Prototype-inherited context event properties rejected across all 3 event types
    const protoDetail = Object.create({
      enclosed: true,
      enclosureFactor: 0.9,
      hearthWarmth: 0.8,
      speciesName: 'spoof-heron',
      regime: 'orbital-handoff',
      orbitalHandoffReady: true,
    }) as Record<string, unknown>;
    for (const evName of PHOTO_STUDIO_CONTEXT_EVENTS) {
      expect(parsePhotoStudioContextEvent(evName, protoDetail, 1_000)).toBeNull();
    }

    // 5) Control-char stripping & length caps on context labels and stamp metadata
    const hasCtrl = (s: string) => {
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if ((c >= 0 && c <= 0x1f) || (c >= 0x7f && c <= 0x9f)) return true;
      }
      return false;
    };
    const dirtySpecies = `sky\u0000\u001b[31m-heron\n${'a'.repeat(120)}`;
    const cleanCtx = sanitizePhotoStudioContextLabel(dirtySpecies);
    expect(cleanCtx).not.toBeNull();
    expect(hasCtrl(cleanCtx ?? '')).toBe(false);
    expect(cleanCtx?.length).toBeLessThanOrEqual(MAX_PHOTO_STUDIO_CONTEXT_LABEL_CHARS);

    const dirtyText = `Ring\u0000\r\n${'z'.repeat(180)}`;
    const cleanText = sanitizePhotoStudioText(dirtyText);
    expect(hasCtrl(cleanText)).toBe(false);
    expect(cleanText.length).toBeLessThanOrEqual(MAX_PHOTO_STUDIO_LABEL_CHARS);

    // 6) Strict http(s) origin validation blocks javascript:/file:/data: in Shot Card deep links
    expect(resolvePhotoStudioOrigin('https://arcward.app')).toBe('https://arcward.app');
    expect(resolvePhotoStudioOrigin('http://localhost:5173/foo')).toBe('http://localhost:5173');
    expect(resolvePhotoStudioOrigin('javascript:alert(1)')).toBe('https://arcward.app');
    expect(resolvePhotoStudioOrigin('file:///etc/passwd')).toBe('https://arcward.app');
    expect(resolvePhotoStudioOrigin('data:text/html,hi')).toBe('https://arcward.app');
    expect(resolvePhotoStudioOrigin('null')).toBe('https://arcward.app');

    // 7) CSS cascade order, box-sizing: border-box, dvh, mobile 36px touch targets, zero !important
    const secIdx = PHOTO_STUDIO_CSS.indexOf('.aw-ps-secondary {');
    const mobileIdx = PHOTO_STUDIO_CSS.indexOf('@media (max-width: 600px)');
    const captionIdx = PHOTO_STUDIO_CSS.indexOf(
      ':where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-ps-dock',
    );
    const forcedIdx = PHOTO_STUDIO_CSS.indexOf('@media (forced-colors: active)');
    expect(secIdx).toBeGreaterThan(-1);
    expect(mobileIdx).toBeGreaterThan(secIdx);
    expect(captionIdx).toBeGreaterThan(mobileIdx);
    expect(forcedIdx).toBeGreaterThan(captionIdx);
    expect(PHOTO_STUDIO_CSS).toContain('box-sizing: border-box;');
    expect(PHOTO_STUDIO_CSS).toContain('max-height: min(62dvh, calc(100dvh - 160px));');
    expect(PHOTO_STUDIO_CSS).toContain('min-height: 36px;');
    expect(PHOTO_STUDIO_CSS).toContain('overflow-wrap: anywhere;');
    expect(PHOTO_STUDIO_CSS).not.toContain('!important');
  });

  it('v6: exact modular wrap at huge circumferenceM, full composedPath() walk, control-char origin rejection, 100dvw CSS & safe array opts', () => {
    const hugeC = 1e307;
    const wrapped = wrapPhotoStudioAbsS({ ts0: 1e305, s: 99, u: 0, h: 0 }, hugeC);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(hugeC);
    expect(Object.is(wrapPhotoStudioAbsS({ ts0: 0, s: -0, u: 0, h: 0 }, 1000), -0)).toBe(false);
    expect(
      wrapPhotoStudioAbsS([] as unknown as Parameters<typeof wrapPhotoStudioAbsS>[0], 1000),
    ).toBe(0);

    expect(resolvePhotoStudioOrigin('https://evil.example\r\nX:1')).toBe('https://arcward.app');
    expect(
      resolvePhotoStudioBandPairs(
        [] as unknown as Parameters<typeof resolvePhotoStudioBandPairs>[0],
      ),
    ).toBe(0);
    expect(
      resolvePhotoStudioHabitatClass(
        [] as unknown as Parameters<typeof resolvePhotoStudioHabitatClass>[0],
      ),
    ).toBe('Ringworld');
    expect(
      resolvePhotoStudioStripLabel(
        [] as unknown as Parameters<typeof resolvePhotoStudioStripLabel>[0],
        { ts0: 0, s: 0, u: 0, h: 0 },
      ),
    ).toBeNull();

    // Full composedPath() walk catches nested editable ancestor beyond path[0] and tolerates throwing composedPath().
    const cleanDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      querySelector: () => null,
    } as unknown as Document;
    expect(
      shouldIgnorePhotoStudioHotkey(
        {
          code: 'Digit9',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          defaultPrevented: false,
          target: { tagName: 'SPAN' },
          composedPath: () => [{ tagName: 'SPAN' }, { tagName: 'TEXTAREA' }],
        } as unknown as KeyboardEvent,
        cleanDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnorePhotoStudioHotkey(
        {
          code: 'Digit9',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          defaultPrevented: false,
          target: { tagName: 'DIV' },
          composedPath: () => {
            throw new Error('synthetic');
          },
        } as unknown as KeyboardEvent,
        cleanDoc,
      ),
    ).toBe(false);

    expect(PHOTO_STUDIO_CSS).toContain('calc(100dvw - 24px)');
    expect(PHOTO_STUDIO_CSS).not.toContain('100vw');

    const { app } = makeFakeApp();
    expect(() => {
      const ctrl = attachPhotoStudio(app, [] as unknown as Parameters<typeof attachPhotoStudio>[1]);
      ctrl.stop();
    }).not.toThrow();
  });
});

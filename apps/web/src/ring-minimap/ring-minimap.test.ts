// Deterministic Node tests for `?flags=ring-minimap` (Live Ringworld Orbital & O'Neill Cross-Section Mini-Map, #3377).
import type { RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import ringMinimapFlag, { RING_MINIMAP_FLAG } from '../flags/ring-minimap.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachRingMinimap, RING_MINIMAP_CSS } from './boot.ts';
import {
  buildArcPathD,
  buildHeadingConePathD,
  buildMinimapShareUrl,
  buildSectorWedgePathD,
  classifyDayZone,
  computeCylinderStripSegments,
  computeMinimapSnapshot,
  computeMinimapViewBox,
  computeNearestStripSeamDistanceM,
  computeNextWindowDistanceM,
  computeOrbitalTerminatorSegments,
  createMinimapDiagram,
  formatAltitudeGravityCaption,
  formatAltitudeLabel,
  isRingMinimapCleanViewActive,
  MINIMAP_ZOOM_SCALES,
  resolveCylinderBandPairs,
  resolveGeneratorDisplayName,
  shouldHandleRingMinimapEscape,
  shouldIgnoreRingMinimapHotkey,
} from './diagram.ts';
import {
  formatMinimapPinsSummary,
  MAX_MINIMAP_TACTICAL_PINS,
  MINIMAP_BEACON_EVENT,
  MINIMAP_FAUNA_CALL_EVENT,
  MINIMAP_FAUNA_CALL_TTL_MS,
  MINIMAP_SHELTER_EVENT,
  MINIMAP_TACTICAL_EVENTS,
  MINIMAP_TRANSIT_RELAY_EVENT,
  parseMinimapTacticalEvent,
  projectTacticalPinToSvg,
  pruneExpiredMinimapPins,
  upsertMinimapTacticalPin,
  wrapMinimapPinAbsS,
} from './pins.ts';

function makeRingSpec(over: Partial<RingSpec> = {}): RingSpec {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
  return { ...spec, ...over };
}

function makeFakeApp(initialSpec: RingSpec) {
  let currentSpec = initialSpec;
  let currentPos = { ts0: 0, s: 0, u: 0, h: 12 };
  let currentLook: readonly [number, number] | undefined = [0, 0];
  let currentTimeS = 0;
  const ringListeners = new Set<(update: { spec: RingSpec }) => void>();

  const app = {
    get spec() {
      return currentSpec;
    },
    address: { ring: 'amber-hollow', overrides: {}, flags: [RING_MINIMAP_FLAG] },
    flags: [RING_MINIMAP_FLAG],
    readLiveView: () => ({ tick: 1, pos: currentPos, look: currentLook }),
    readCurrentView: () => ({
      pos: currentPos,
      look: currentLook,
      timeS: currentTimeS,
      mode: 'fly' as const,
    }),
    onRingChange(cb: (update: { spec: RingSpec }) => void) {
      ringListeners.add(cb);
      return () => ringListeners.delete(cb);
    },
  } as unknown as App;

  return {
    app,
    setPose(
      pos: { ts0: number; s: number; u: number; h: number },
      timeS = 0,
      look?: readonly [number, number] | null,
    ) {
      currentPos = pos;
      currentTimeS = timeS;
      if (look === null) currentLook = undefined;
      else if (look !== undefined) currentLook = look;
    },
    switchRing(next: RingSpec) {
      currentSpec = next;
      for (const fn of ringListeners) fn({ spec: next });
    },
    get listenerCount() {
      return ringListeners.size;
    },
  };
}

function makeStubDom() {
  const winListeners = new Map<string, Map<(ev: unknown) => void, boolean>>();
  const docListeners = new Map<string, Map<(ev: unknown) => void, boolean>>();
  const createdNodes: Array<{
    tag: string;
    id: string;
    className: string;
    textContent: string;
    hidden: boolean;
    style: Record<string, string>;
    dataset: Record<string, string>;
    attrs: Record<string, string>;
    children: unknown[];
    dispatch(type: string, ev: unknown): void;
  }> = [];
  let triggerFocused = false;
  let hasOpenDialog = false;
  let hasAriaModal = false;
  let hasHtmlClean = false;
  let hasBodyClean = false;
  let hasUiClean = false;
  let removedRoot = false;

  const makeEl = (tag: string) => {
    const elListeners = new Map<string, Set<(ev: unknown) => void>>();
    const node = {
      tag,
      id: '',
      type: '',
      className: '',
      textContent: '',
      hidden: false,
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      attrs: {} as Record<string, string>,
      children: [] as unknown[],
      get firstChild() {
        return this.children[0] ?? null;
      },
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
      removeChild(child: unknown) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        return child;
      },
      focus() {
        if (this.className === 'aw-rm-trigger') triggerFocused = true;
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
        if (this.className === 'aw-rm-root') removedRoot = true;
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
    documentElement: {
      classList: { contains: (cls: string) => cls === 'aw-clean' && hasHtmlClean },
    },
    activeElement: null as unknown,
    querySelector: (sel: string) => {
      if (hasOpenDialog && sel.includes('dialog[open]')) return { tagName: 'DIALOG' };
      if (hasAriaModal && sel.includes('[aria-modal="true"]')) return { tagName: 'DIV' };
      if (hasUiClean && sel.includes('.aw-ui.aw-clean')) return { tagName: 'DIV' };
      return null;
    },
    getElementById: (id: string) => createdNodes.find((n) => n.id === id) ?? null,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    addEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opts?: boolean | { capture?: boolean },
    ) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      let map = docListeners.get(type);
      if (!map) {
        map = new Map();
        docListeners.set(type, map);
      }
      map.set(fn, cap);
    },
    removeEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opts?: boolean | { capture?: boolean },
    ) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const map = docListeners.get(type);
      if (map && map.get(fn) === cap) map.delete(fn);
    },
    dispatchEvent: (_ev: unknown) => true,
  };

  const win = {
    addEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opts?: boolean | { capture?: boolean },
    ) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      let map = winListeners.get(type);
      if (!map) {
        map = new Map();
        winListeners.set(type, map);
      }
      map.set(fn, cap);
    },
    removeEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opts?: boolean | { capture?: boolean },
    ) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const map = winListeners.get(type);
      if (map && map.get(fn) === cap) map.delete(fn);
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
    setHasOpenDialog(v: boolean) {
      hasOpenDialog = v;
    },
    setHasAriaModal(v: boolean) {
      hasAriaModal = v;
    },
    setHasHtmlClean(v: boolean) {
      hasHtmlClean = v;
    },
    setHasBodyClean(v: boolean) {
      hasBodyClean = v;
    },
    setHasUiClean(v: boolean) {
      hasUiClean = v;
    },
    resetTriggerFocused() {
      triggerFocused = false;
    },
    get triggerFocused() {
      return triggerFocused;
    },
    get removedRoot() {
      return removedRoot;
    },
  };
}

describe('ring-minimap (?flags=ring-minimap, #3377)', () => {
  it('stays strictly opt-in off bare `/` defaults and registers cleanly in allFlags()', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(RING_MINIMAP_FLAG);
    expect(ringMinimapFlag.name).toBe(RING_MINIMAP_FLAG);
    expect(allFlags().some((f) => f.name === RING_MINIMAP_FLAG)).toBe(true);
    expect(buildArcPathD(80, 80, 56, 0, Math.PI / 3)).toContain('A 56.00 56.00 0 0 1');
    expect(classifyDayZone(0.5)).toBe('day');
    expect(classifyDayZone(0.25)).toBe('terminator');
    expect(classifyDayZone(0.05)).toBe('night');
  });

  it('computes Open Ringworld orbital azimuth, 24 daylight/terminator/night segments & rim-wall bar', () => {
    const spec = makeRingSpec({ ends: 'rim' });
    const segments = computeOrbitalTerminatorSegments(spec, 0);
    expect(segments.length).toBe(24);
    expect(segments.some((s) => s.zone === 'day')).toBe(true);

    const quarterS = spec.circumferenceM * 0.25;
    const snap = computeMinimapSnapshot(
      spec,
      { ts0: 0, s: quarterS, u: spec.widthM * 0.25, h: 120 },
      0,
    );
    expect(snap.mode).toBe('orbital');
    expect(snap.isCylinder).toBe(false);
    expect(snap.azimuthDeg).toBeCloseTo(90, 1);
    expect(snap.radialFraction).toBe(1);
    expect(snap.dotX).toBeCloseTo(80 + 56, 1);
    expect(snap.dotY).toBeCloseTo(80, 1);
    expect(snap.acrossNorm).toBeCloseTo(0.75, 2);
    expect(snap.acrossLabel).toContain('Rim');
  });

  it('computes O’Neill Cylinder Option A & Option B 3+3 strips, radial 0g movement & axial end-cap progress', () => {
    const banded = makeRingSpec({
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      radiusM: 3200,
      circumferenceM: 20480,
      widthM: 32000,
    });
    expect(resolveCylinderBandPairs(banded)).toBe(3);
    const strips = computeCylinderStripSegments(3);
    expect(strips.length).toBe(6);
    expect(strips.map((s) => s.kind)).toEqual([
      'land',
      'window',
      'land',
      'window',
      'land',
      'window',
    ]);

    // Ground on first 60 deg land strip (f = 1/12) -> r = 1.0, Land 1/3
    const groundSnap = computeMinimapSnapshot(
      banded,
      { ts0: 0, s: (20480 * 1) / 12, u: 0, h: 0 },
      0,
    );
    expect(groundSnap.mode).toBe('cylinder');
    expect(groundSnap.stripLabel).toBe('Land 1/3');
    expect(groundSnap.radialFraction).toBeCloseTo(1, 3);
    expect(groundSnap.acrossNorm).toBeCloseTo(0.5, 3);

    // Mid-air inside first window strip (f = 3/12 = 0.25) at h = R/2 -> radialFraction = 0.5, Window 1/3
    const midSnap = computeMinimapSnapshot(
      banded,
      { ts0: 0, s: 20480 * 0.25, u: 12000, h: 1600 },
      0,
    );
    expect(midSnap.stripLabel).toBe('Window 1/3');
    expect(midSnap.radialFraction).toBeCloseTo(0.5, 3);
    expect(midSnap.dotX).toBeCloseTo(80 + 28, 1);
    expect(midSnap.dotY).toBeCloseTo(80, 1);
    expect(midSnap.acrossLabel).toBe('End-Cap 4.0 km');

    // At central 0g axis (h = R) -> dot sits at exact SVG center (80, 80), effectiveGravityG = 0
    const axisSnap = computeMinimapSnapshot(banded, { ts0: 0, s: 5120, u: 0, h: 3200 }, 0);
    expect(axisSnap.radialFraction).toBe(0);
    expect(axisSnap.dotX).toBeCloseTo(80, 2);
    expect(axisSnap.dotY).toBeCloseTo(80, 2);
    expect(axisSnap.effectiveGravityG).toBe(0);

    // Option A continuous cylinder (`bands: 1`)
    const cont = makeRingSpec({
      ends: 'caps',
      bands: 1,
      generator: 'oneill-habitat-v1',
      radiusM: 3200,
      circumferenceM: 20480,
      widthM: 32000,
    });
    expect(resolveCylinderBandPairs(cont)).toBe(0);
    const contSnap = computeMinimapSnapshot(cont, { ts0: 0, s: 0, u: 0, h: 0 }, 0);
    expect(contSnap.stripLabel).toBe('Continuous Land');
    expect(contSnap.cylinderStrips.length).toBe(0);
  });

  it('starts collapsed to the trigger pill by default so the card never covers the canvas at boot (#4739)', () => {
    const fake = makeFakeApp(makeRingSpec({ ends: 'rim' }));
    const dom = makeStubDom();
    const ctrl = attachRingMinimap(fake.app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      refreshMs: 10000,
    });
    const card = dom.createdNodes.find((n) => n.className === 'aw-rm-card');
    const trigger = dom.createdNodes.find((n) => n.className === 'aw-rm-trigger');

    expect(ctrl.open).toBe(false);
    expect(card?.hidden).toBe(true);
    expect(trigger?.attrs['aria-expanded']).toBe('false');
    // The snapshot is still computed while collapsed, so opening shows live data immediately.
    expect(ctrl.snapshot?.mode).toBe('orbital');

    // Alt+Shift+5 opens the card; an explicit `startOpen: true` still opens at boot.
    dom.win.dispatchKey({ code: 'Digit5', altKey: true, shiftKey: true });
    expect(ctrl.open).toBe(true);
    expect(card?.hidden).toBe(false);
    expect(trigger?.attrs['aria-expanded']).toBe('true');
    ctrl.stop();

    const dom2 = makeStubDom();
    const opened = attachRingMinimap(makeFakeApp(makeRingSpec({ ends: 'rim' })).app, {
      doc: dom2.doc as unknown as Document,
      win: dom2.win as unknown as Window,
      refreshMs: 10000,
      startOpen: true,
    });
    expect(opened.open).toBe(true);
    expect(dom2.createdNodes.find((n) => n.className === 'aw-rm-card')?.hidden).toBe(false);
    opened.stop();
  });

  it('reacts to onRingChange, enforces collision-free Alt+Shift+5 guards, capture-phase Escape & #5106 CSS hygiene', () => {
    const openSpec = makeRingSpec({ ends: 'rim' });
    const cylSpec = makeRingSpec({
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      radiusM: 3200,
      circumferenceM: 20480,
      widthM: 32000,
    });
    const fake = makeFakeApp(openSpec);
    const dom = makeStubDom();

    const ctrl = attachRingMinimap(fake.app, {
      startOpen: true,
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      refreshMs: 10000,
    });

    expect(ctrl.open).toBe(true);
    expect(ctrl.snapshot?.mode).toBe('orbital');
    expect(fake.listenerCount).toBe(1);

    // Live ring switch to Option B O'Neill Cylinder updates diagram mode immediately.
    fake.switchRing(cylSpec);
    expect(ctrl.snapshot?.mode).toBe('cylinder');
    expect(ctrl.snapshot?.bandPairs).toBe(3);

    // Capture-phase keydown registered; Escape yields to <dialog open> then collapses & restores focus.
    expect(Array.from(dom.winListeners.get('keydown')?.values() ?? [])).toEqual([true]);
    dom.setHasOpenDialog(true);
    dom.win.dispatchKey({ code: 'Escape' });
    expect(ctrl.open).toBe(true);
    dom.setHasOpenDialog(false);
    dom.win.dispatchKey({ code: 'Escape' });
    expect(ctrl.open).toBe(false);
    expect(dom.triggerFocused).toBe(true);

    // Bare Digit5 and Shift+5 are ignored; Alt+Shift+5 toggles open cleanly.
    dom.win.dispatchKey({ code: 'Digit5' });
    expect(ctrl.open).toBe(false);
    dom.win.dispatchKey({ code: 'Digit5', shiftKey: true });
    expect(ctrl.open).toBe(false);
    dom.win.dispatchKey({ code: 'Digit5', altKey: true, shiftKey: true });
    expect(ctrl.open).toBe(true);

    // Hotkey guard checks.
    const mkKey = (over: Record<string, unknown> = {}): KeyboardEvent =>
      ({
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 53,
        ctrlKey: false,
        metaKey: false,
        altKey: true,
        shiftKey: true,
        code: 'Digit5',
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;
    expect(shouldIgnoreRingMinimapHotkey(mkKey(), dom.doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnoreRingMinimapHotkey(mkKey({ keyCode: 229 }), dom.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreRingMinimapHotkey(
        mkKey({ composedPath: () => [{ tagName: 'INPUT', type: 'text' }] }),
        dom.doc as unknown as Document,
      ),
    ).toBe(true);

    // `#5106` CSS hygiene + zero-overlap right/top dock coordinates (`top: 170px; right: 14px`).
    const styleNode = dom.createdNodes.find((n) => n.tag === 'style');
    expect(styleNode?.textContent).not.toContain('!important');
    expect(styleNode?.textContent).not.toContain('.aw-ui[hidden]');
    expect(styleNode?.textContent).toContain('body:has(.aw-ui.aw-clean)');
    expect(styleNode?.textContent).toContain('top: 112px;');
    expect(styleNode?.textContent).toContain('right: 372px;');

    // Full idempotent stop().
    ctrl.stop();
    ctrl.stop();
    expect(dom.removedRoot).toBe(true);
    expect(fake.listenerCount).toBe(0);
    expect(dom.winListeners.get('keydown')?.size).toBe(0);
  });

  it('v2: handles odd & even Option B bands, next-window distance, live heading cone rotation & generator/altitude caption', () => {
    // Even (`bands: 6`) and odd (`bands: 3`) Option B specs both normalize to 3+3 strips.
    const oddBanded = makeRingSpec({
      ends: 'caps',
      bands: 3,
      generator: 'oneill-banded-v1',
      gravityG: 1,
      radiusM: 3200,
      circumferenceM: 20480,
      widthM: 32000,
    });
    expect(resolveCylinderBandPairs(oddBanded)).toBe(3);

    // Midpoint of Land 1/3 (f = 1/12) -> half-strip (~1706.7 m) until Window 1/3 begins.
    expect(computeNextWindowDistanceM(1 / 12, 20480, 3)).toBeCloseTo(20480 / 12, 1);
    expect(computeNextWindowDistanceM(3 / 12, 20480, 3)).toBe(0);
    expect(computeNextWindowDistanceM(0.25, 20480, 0)).toBeNull();

    // Altitude & gravity caption formatting (`m` vs `km`, negative submerged, O'Neill g(h)).
    expect(formatAltitudeLabel(25)).toBe('25 m');
    expect(formatAltitudeLabel(1600)).toBe('1.60 km');
    expect(formatAltitudeLabel(-12.4)).toBe('-12 m');
    expect(formatAltitudeGravityCaption(25, false, 1)).toBe('25 m AGL');
    expect(formatAltitudeGravityCaption(1600, true, 0.5)).toBe('1.60 km · 0.50g');

    // Heading cone rotates deterministically with camera yaw.
    const cone0 = buildHeadingConePathD(80, 24, 0);
    const cone90 = buildHeadingConePathD(80, 24, Math.PI / 2);
    expect(cone0).toMatch(/^M 80\.00 24\.00 L .+ A 18\.00 18\.00 0 0 1 .+ Z$/);
    expect(cone90).not.toBe(cone0);

    const landSnap = computeMinimapSnapshot(
      oddBanded,
      { ts0: 0, s: (20480 * 1) / 12, u: 0, h: 1600 },
      0,
      Math.PI / 2,
    );
    expect(landSnap.bandPairs).toBe(3);
    expect(landSnap.activeStripIndex).toBe(0);
    expect(landSnap.onWindowStrip).toBe(false);
    expect(landSnap.nextWindowLabel).toBe('Next Window 1.7 km');
    expect(landSnap.generatorId).toBe('oneill-banded-v1');
    expect(landSnap.altitudeLabel).toBe('1.60 km');
    expect(landSnap.hasHeading).toBe(true);
    expect(landSnap.headingDeg).toBeCloseTo(90, 1);

    // Default generator fallback when omitted on Open Ring + missing heading flag.
    const defaultGenSpec = makeRingSpec({ ends: 'rim', generator: undefined });
    const noHeadingSnap = computeMinimapSnapshot(defaultGenSpec, { ts0: 0, s: 0, u: 0, h: 42 }, 0);
    expect(noHeadingSnap.generatorId).toBe('ring-v1');
    expect(noHeadingSnap.hasHeading).toBe(false);
    expect(noHeadingSnap.activeStripIndex).toBe(-1);
    expect(noHeadingSnap.nextWindowLabel).toBeNull();

    // Live controller updates generator caption, altitude/g(h) caption, Option B legend & heading cone.
    const fake = makeFakeApp(defaultGenSpec);
    const dom = makeStubDom();
    const ctrl = attachRingMinimap(fake.app, {
      startOpen: true,
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      refreshMs: 10000,
    });
    const genEl = dom.createdNodes.find((n) => n.dataset.minimapCaption === 'generator');
    const altEl = dom.createdNodes.find((n) => n.dataset.minimapCaption === 'altitude');
    const legendEl = dom.createdNodes.find((n) => n.dataset.minimapLegend === 'option-b');
    const coneEl = dom.createdNodes.find((n) => n.attrs['data-marker'] === 'heading-cone');

    expect(genEl?.textContent).toBe('ring-v1');
    expect(altEl?.textContent).toBe('12 m AGL');
    expect(legendEl?.hidden).toBe(true);
    expect(coneEl?.attrs.display).toBeUndefined();
    expect(coneEl?.attrs['data-heading-deg']).toBe('0');

    // Rotate camera yaw + switch to odd-band Option B cylinder at h = 1600 m.
    fake.setPose({ ts0: 0, s: (20480 * 1) / 12, u: 0, h: 1600 }, 0, [Math.PI, 0]);
    fake.switchRing(oddBanded);
    expect(genEl?.textContent).toBe('oneill-banded-v1');
    expect(altEl?.textContent).toBe('1.60 km · 0.50g');
    expect(legendEl?.hidden).toBe(false);
    expect(coneEl?.attrs['data-heading-deg']).toBe('180');

    // Non-finite / missing heading hides cone cleanly with both hidden & display="none".
    fake.setPose({ ts0: 0, s: (20480 * 1) / 12, u: 0, h: 1600 }, 0, null);
    ctrl.refresh();
    expect(coneEl?.hidden).toBe(true);
    expect(coneEl?.attrs.display).toBe('none');

    ctrl.stop();
  });

  it('hardens capture-phase Escape against aria-modal, IME, repeat, modifiers, editable/ARIA targets & Clean View (#2695)', () => {
    const fake = makeFakeApp(makeRingSpec({ ends: 'rim' }));
    const dom = makeStubDom();
    const ctrl = attachRingMinimap(fake.app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      startOpen: true,
      refreshMs: 10000,
    });

    const assertBlockedEscape = (over: Partial<KeyboardEvent> = {}) => {
      dom.resetTriggerFocused();
      const ev = dom.win.dispatchKey({ code: 'Escape', ...over });
      expect(ctrl.open).toBe(true);
      expect(ev.defaultPrevented).toBe(Boolean(over.defaultPrevented));
      expect(dom.triggerFocused).toBe(false);
    };

    // `[aria-modal="true"]:not([hidden])` blocks capture-phase Escape.
    dom.setHasAriaModal(true);
    assertBlockedEscape();
    dom.setHasAriaModal(false);

    // Already prevented, repeat, IME composition, and modified Escape are ignored.
    assertBlockedEscape({ defaultPrevented: true });
    assertBlockedEscape({ repeat: true });
    assertBlockedEscape({ isComposing: true });
    assertBlockedEscape({ keyCode: 229 });
    assertBlockedEscape({ altKey: true });
    assertBlockedEscape({ shiftKey: true });
    assertBlockedEscape({ ctrlKey: true });
    assertBlockedEscape({ metaKey: true });

    // Editable targets via target, composedPath(), doc.activeElement, ARIA roles, and text-node parentElement.
    assertBlockedEscape({
      target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget,
    });
    assertBlockedEscape({
      composedPath: () =>
        [{ tagName: 'SPAN' }, { tagName: 'TEXTAREA' }] as unknown as EventTarget[],
    });
    assertBlockedEscape({
      target: {
        nodeType: 3,
        parentElement: { tagName: 'INPUT', type: 'search' },
      } as unknown as EventTarget,
    });
    for (const role of ['textbox', 'searchbox', 'combobox']) {
      assertBlockedEscape({
        target: {
          getAttribute: (k: string) => (k === 'role' ? role : null),
        } as unknown as EventTarget,
      });
      assertBlockedEscape({
        target: {
          nodeType: 3,
          parentElement: { role },
        } as unknown as EventTarget,
      });
    }
    dom.doc.activeElement = { tagName: 'SELECT' };
    assertBlockedEscape();
    dom.doc.activeElement = { getAttribute: (k: string) => (k === 'role' ? 'combobox' : null) };
    assertBlockedEscape();
    dom.doc.activeElement = null;

    // Clean View (`html.aw-clean` and `.aw-ui.aw-clean`) blocks Escape and NEVER focuses hidden trigger.
    dom.setHasHtmlClean(true);
    assertBlockedEscape();
    dom.setHasHtmlClean(false);

    dom.setHasUiClean(true);
    assertBlockedEscape();
    dom.setHasUiClean(false);

    // If Clean View toggles on while closing, trigger is still never focused.
    const prevDispatch = dom.doc.dispatchEvent;
    dom.doc.dispatchEvent = () => {
      dom.setHasHtmlClean(true);
      return true;
    };
    dom.resetTriggerFocused();
    const cleanClosingEv = dom.win.dispatchKey({ code: 'Escape' });
    expect(cleanClosingEv.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(false);
    expect(dom.triggerFocused).toBe(false);
    dom.doc.dispatchEvent = prevDispatch;
    dom.setHasHtmlClean(false);

    // Normal Escape collapses minimap and restores focus when Clean View is inactive.
    ctrl.setOpen(true);
    dom.resetTriggerFocused();
    const okEv = dom.win.dispatchKey({ code: 'Escape' });
    expect(okEv.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(false);
    expect(dom.triggerFocused).toBe(true);

    ctrl.stop();
  });

  it('allows plain KeyH to bubble in onKeyStop and includes explicit html.aw-clean CSS rule (#2695)', () => {
    const fake = makeFakeApp(makeRingSpec({ ends: 'rim' }));
    const dom = makeStubDom();
    const ctrl = attachRingMinimap(fake.app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      startOpen: true,
      refreshMs: 10000,
    });

    const styleNode = dom.createdNodes.find((n) => n.tag === 'style');
    expect(styleNode?.textContent).toContain('html.aw-clean .aw-rm-root');
    expect(styleNode?.textContent).toContain('body:has(.aw-ui.aw-clean) .aw-rm-root');
    expect(styleNode?.textContent).toContain('.aw-clean .aw-rm-root');
    expect(styleNode?.textContent).not.toContain('!important');
    expect(styleNode?.textContent).not.toContain('.aw-ui[hidden]');

    const rootNode = dom.createdNodes.find((n) => n.className === 'aw-rm-root');
    expect(rootNode).toBeDefined();

    const dispatchOnRoot = (over: Partial<KeyboardEvent>) => {
      let stopped = false;
      rootNode?.dispatch('keydown', {
        code: '',
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        stopPropagation() {
          stopped = true;
        },
        ...over,
      });
      return stopped;
    };

    expect(dispatchOnRoot({ code: 'KeyH' })).toBe(false);
    expect(dispatchOnRoot({ code: 'Escape' })).toBe(false);
    expect(dispatchOnRoot({ code: 'Digit5', altKey: true, shiftKey: true })).toBe(false);
    expect(dispatchOnRoot({ code: 'KeyH', ctrlKey: true })).toBe(true);
    expect(dispatchOnRoot({ code: 'KeyH', shiftKey: true })).toBe(true);
    expect(dispatchOnRoot({ code: 'KeyH', altKey: true })).toBe(true);
    expect(dispatchOnRoot({ code: 'KeyH', metaKey: true })).toBe(true);
    expect(dispatchOnRoot({ code: 'KeyW' })).toBe(true);

    ctrl.stop();
  });

  it('survives throwing DOM stubs in hotkey, Escape, and Clean View guards (#2695)', () => {
    const hostileDoc = {
      get activeElement(): never {
        throw new Error('activeElement unavailable');
      },
      documentElement: {
        classList: {
          contains(): never {
            throw new Error('classList failed');
          },
        },
      },
      querySelector(): never {
        throw new Error('querySelector failed');
      },
    } as unknown as Document;

    const makeHostileEvent = (over: Record<string, unknown>) =>
      ({
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 0,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        composedPath(): never {
          throw new Error('composedPath failed');
        },
        get target(): never {
          throw new Error('target failed');
        },
        ...over,
      }) as unknown as KeyboardEvent;

    expect(isRingMinimapCleanViewActive(hostileDoc)).toBe(false);
    expect(shouldHandleRingMinimapEscape(makeHostileEvent({ code: 'Escape' }), hostileDoc)).toBe(
      true,
    );
    expect(
      shouldIgnoreRingMinimapHotkey(
        makeHostileEvent({ code: 'Digit5', altKey: true, shiftKey: true }),
        hostileDoc,
      ),
    ).toBe(false);
  });

  it('guards non-finite pos/timeS in computeMinimapSnapshot and SVG diagram attributes with zero NaN (#2695)', () => {
    const orbitalSpec = makeRingSpec({
      ends: 'rim',
      circumferenceM: 1_000_000,
      widthM: 20_000,
    });
    const cylinderSpec = makeRingSpec({
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      radiusM: 3200,
      circumferenceM: 20_480,
      widthM: 32_000,
      gravityG: 1.0,
    });

    const badPoses = [
      { ts0: Number.NaN, s: Number.NaN, u: Number.NaN, h: Number.NaN },
      {
        ts0: 0,
        s: Number.POSITIVE_INFINITY,
        u: Number.NEGATIVE_INFINITY,
        h: Number.POSITIVE_INFINITY,
      },
      { ts0: Number.MAX_VALUE, s: Number.MAX_VALUE, u: 0, h: 0 },
      undefined as unknown as { ts0: number; s: number; u: number; h: number },
    ];

    for (const spec of [orbitalSpec, cylinderSpec]) {
      for (const badPos of badPoses) {
        const snap = computeMinimapSnapshot(spec, badPos, Number.NaN);
        expect(Number.isFinite(snap.azimuthFraction)).toBe(true);
        expect(snap.azimuthFraction).toBeGreaterThanOrEqual(0);
        expect(snap.azimuthFraction).toBeLessThan(1);
        expect(Number.isFinite(snap.azimuthDeg)).toBe(true);
        expect(Number.isFinite(snap.radialFraction)).toBe(true);
        expect(Number.isFinite(snap.dotX)).toBe(true);
        expect(Number.isFinite(snap.dotY)).toBe(true);
        expect(Number.isFinite(snap.acrossNorm)).toBe(true);
        expect(Number.isFinite(snap.distToBoundaryM)).toBe(true);
        expect(Number.isFinite(snap.altitudeM)).toBe(true);
        expect(Number.isFinite(snap.effectiveGravityG)).toBe(true);
        expect(snap.stripLabel).not.toContain('NaN');
        expect(snap.stripLabel).not.toContain('Infinity');
        expect(snap.acrossLabel).not.toContain('NaN');
        expect(snap.acrossLabel).not.toContain('Infinity');

        const dom = makeStubDom();
        const diagram = createMinimapDiagram(dom.doc as unknown as Document);
        diagram.update(snap);

        for (const node of dom.createdNodes) {
          for (const [k, v] of Object.entries(node.attrs)) {
            expect(v, `${node.tag}[${k}]`).not.toContain('NaN');
            expect(v, `${node.tag}[${k}]`).not.toContain('Infinity');
          }
        }
      }
    }
  });

  it('supports all 18+ live worldgen generators, Option A/B habitat classes, strip seam distances, scale zoom viewBoxes & canonical Copy Position Link (v3)', async () => {
    const generators = listWorldGenerators();
    expect(generators.length).toBeGreaterThanOrEqual(18);
    for (const g of generators) {
      const label = resolveGeneratorDisplayName(g.id);
      expect(label.length).toBeGreaterThan(0);
    }
    expect(resolveGeneratorDisplayName('custom-mesa-v2')).toBe('Custom Mesa');

    const openSpec = makeRingSpec({
      ends: 'rim',
      generator: 'salt-flats-v1',
      circumferenceM: 1_000_000,
      widthM: 20_000,
    });
    const openSnap = computeMinimapSnapshot(openSpec, { ts0: 0, s: 1000, u: 2500, h: 42 }, 0, 0.5);
    expect(openSnap.habitatClass).toBe('Open Ring');
    expect(openSnap.stripKind).toBe('open');
    expect(openSnap.stripStatusLabel).toBe('Open Ring');
    expect(openSnap.nearestSeamDistanceM).toBeNull();
    expect(openSnap.generatorLabel).toBe(resolveGeneratorDisplayName('salt-flats-v1'));

    const optASpec = makeRingSpec({
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-habitat-v1',
      circumferenceM: 20_480,
      radiusM: 3200,
      widthM: 32_000,
    });
    const optASnap = computeMinimapSnapshot(optASpec, { ts0: 0, s: 100, u: 0, h: 120 }, 0, 0);
    expect(optASnap.habitatClass).toBe("O'Neill Option A");
    expect(optASnap.stripKind).toBe('land');
    expect(optASnap.stripStatusLabel).toBe('Continuous Land');
    expect(optASnap.nearestSeamDistanceM).toBeNull();

    // Option B even `bands: 6` and odd `bands: 3` both normalize to 3+3 strips with identical seam distance.
    for (const bands of [6, 3]) {
      const optBSpec = makeRingSpec({
        ends: 'caps',
        bands,
        generator: 'oneill-banded-v1',
        circumferenceM: 24_000,
        radiusM: 3200,
        widthM: 32_000,
      });
      // Band width = 24_000 / 6 = 4_000 m. At s = 1_200 m (Land 1/3), nearest seam is 1_200 m (to 0 m).
      const landSnap = computeMinimapSnapshot(optBSpec, { ts0: 0, s: 1200, u: 0, h: 80 }, 0, 0);
      expect(landSnap.habitatClass).toBe("O'Neill Option B");
      expect(landSnap.stripKind).toBe('land');
      expect(landSnap.stripStatusLabel).toBe('Land Strip');
      expect(landSnap.nearestSeamDistanceM).toBeCloseTo(1200, 1);
      expect(landSnap.nearestSeamLabel).toBe('Seam 1.2 km');

      // At s = 5_000 m (Window 1/3 spans 4_000..8_000 m), nearest seam is 1_000 m (to 4_000 m).
      const winSnap = computeMinimapSnapshot(optBSpec, { ts0: 0, s: 5000, u: 0, h: 80 }, 0, 0);
      expect(winSnap.stripKind).toBe('window');
      expect(winSnap.stripStatusLabel).toBe('Window Strip');
      expect(winSnap.nearestSeamDistanceM).toBeCloseTo(1000, 1);
      expect(computeNearestStripSeamDistanceM(5000 / 24000, 24000, 3)).toBeCloseTo(1000, 1);
    }

    // Scale zoom viewBox math (`Local | Regional | Full Ring`).
    expect(MINIMAP_ZOOM_SCALES.map((z) => z.id)).toEqual(['local', 'regional', 'full']);
    expect(computeMinimapViewBox(openSnap, 'full')).toBe('0 0 160 160');
    const regVb = computeMinimapViewBox(openSnap, 'regional').split(' ').map(Number);
    const locVb = computeMinimapViewBox(openSnap, 'local').split(' ').map(Number);
    expect(regVb[2]).toBe(92);
    expect(regVb[3]).toBe(92);
    expect(locVb[2]).toBe(52);
    expect(locVb[3]).toBe(52);

    // Canonical Copy Position Link builder + controller copyPositionLink seam + stop() cleanup.
    const optBUrl = buildMinimapShareUrl({
      ringKey: 'island-three',
      pathname: '/r/island-three',
      search: '?flags=oneill-cylinder',
      origin: 'https://arcward.app',
      spec: makeRingSpec({
        ends: 'caps',
        bands: 3,
        generator: 'oneill-banded-v1',
        circumferenceM: 20_480,
        radiusM: 3200,
        widthM: 32_000,
      }),
      pos: { ts0: 0, s: 1234.56, u: -400.25, h: 85.5 },
      yawRad: 1.2345,
    });
    expect(optBUrl).toContain('https://arcward.app/r/island-three?');
    expect(optBUrl).toContain('flags=oneill-cylinder,ring-minimap');
    expect(optBUrl).toContain('gen=oneill-banded-v1');
    expect(optBUrl).toContain('ends=caps');
    expect(optBUrl).toContain('bands=6');
    expect(optBUrl).toContain('s=1234.56');
    expect(optBUrl).toContain('u=-400.25');
    expect(optBUrl).toContain('h=85.5');
    expect(optBUrl).toContain('yaw=1.235');

    const dom = makeStubDom();
    const copied: string[] = [];
    const app = {
      spec: openSpec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [RING_MINIMAP_FLAG] },
      flags: [RING_MINIMAP_FLAG],
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 500, u: 100, h: 42 }, look: [0.5, 0] }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 500, u: 100, h: 42 },
        look: [0.5, 0],
        timeS: 0,
        mode: 'fly' as const,
      }),
    } as unknown as App;
    const ctrl = attachRingMinimap(app, {
      startOpen: true,
      doc: dom.doc as unknown as Document,
      win: {
        location: {
          origin: 'https://arcward.app',
          pathname: '/r/amber-hollow',
          search: '?flags=ring-minimap',
        },
        addEventListener() {},
        removeEventListener() {},
      } as unknown as Window,
      refreshMs: 60_000,
      copyText: async (text) => {
        copied.push(text);
      },
    });
    expect(ctrl.zoom).toBe('full');
    ctrl.setZoom('local');
    expect(ctrl.zoom).toBe('local');
    expect(await ctrl.copyPositionLink()).toBe(true);
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain('gen=salt-flats-v1');
    expect(copied[0]).toContain('s=500');
    ctrl.stop();
  });

  it('v4: renders Option B Land/Glass radial sector shading, parses & projects M3/M4/M5 tactical pins with 15s fauna TTL, doc->win dedup, ring-swap reset & forced-colors/Clean View parity', () => {
    // Radial sector wedge path helper emits clean SVG wedge from center with zero NaN.
    const wedge = buildSectorWedgePathD(80, 80, 56, 0, Math.PI / 3);
    expect(wedge).toMatch(/^M 80\.00 80\.00 L .+ A 56\.00 56\.00 0 0 1 .+ Z$/);

    // Pure tactical pin parser & radial O'Neill projection checks.
    const optBSpec = makeRingSpec({
      ends: 'caps',
      bands: 3,
      generator: 'oneill-banded-v1',
      radiusM: 3200,
      circumferenceM: 20_480,
      widthM: 32_000,
    });
    const fallbackPos = { ts0: 0, s: 0, u: 0, h: 0 };

    const axisProj = projectTacticalPinToSvg(optBSpec, { ts0: 0, s: 5120, u: 0, h: 3200 });
    expect(axisProj.svgX).toBeCloseTo(80, 2);
    expect(axisProj.svgY).toBeCloseTo(80, 2);

    const shelterPin = parseMinimapTacticalEvent(
      MINIMAP_SHELTER_EVENT,
      {
        shelterId: 'camp-1',
        enclosureFactor: 0.85,
        hearthActive: true,
        pos: { ts0: 0, s: 5120, u: 0, h: 0 },
      },
      optBSpec,
      fallbackPos,
      1000,
    );
    expect(shelterPin?.kind).toBe('shelter');
    expect(shelterPin?.label).toBe('Shelter (85% · Hearth)');
    expect(shelterPin?.expiresAtMs).toBeNull();
    expect(shelterPin?.svgX).toBeCloseTo(136, 1);

    const beaconPin = parseMinimapTacticalEvent(
      MINIMAP_BEACON_EVENT,
      { beaconId: 'b-7', label: 'Ridge Beacon', worldPos: { ts0: 0, s: 10240, u: 120, h: 1600 } },
      optBSpec,
      fallbackPos,
      1000,
    );
    expect(beaconPin?.kind).toBe('beacon');
    expect(beaconPin?.expiresAtMs).toBeNull();
    expect(beaconPin?.svgX).toBeCloseTo(80, 1);
    expect(beaconPin?.svgY).toBeCloseTo(108, 1);

    const faunaPin = parseMinimapTacticalEvent(
      MINIMAP_FAUNA_CALL_EVENT,
      { speciesId: 'sky-heron', callKind: 'chorus', pos: { ts0: 0, s: 15360, u: 0, h: 0 } },
      optBSpec,
      fallbackPos,
      2000,
    );
    expect(faunaPin?.kind).toBe('fauna');
    expect(faunaPin?.label).toBe('Sky Heron (chorus)');
    expect(faunaPin?.expiresAtMs).toBe(2000 + MINIMAP_FAUNA_CALL_TTL_MS);

    const relayPin = parseMinimapTacticalEvent(
      MINIMAP_TRANSIT_RELAY_EVENT,
      { stationId: 'rim-north', stage: 'repaired', pos: { ts0: 0, s: 0, u: 0, h: 0 } },
      optBSpec,
      fallbackPos,
      2500,
    );
    expect(relayPin?.kind).toBe('transit');
    expect(relayPin?.label).toBe('Rim North (repaired)');
    expect(relayPin?.expiresAtMs).toBeNull();

    // Malformed payloads are rejected cleanly without throwing.
    expect(
      parseMinimapTacticalEvent(MINIMAP_SHELTER_EVENT, null, optBSpec, fallbackPos, 1000),
    ).toBeNull();
    expect(
      parseMinimapTacticalEvent(MINIMAP_FAUNA_CALL_EVENT, {}, optBSpec, fallbackPos, 1000),
    ).toBeNull();
    expect(
      parseMinimapTacticalEvent(MINIMAP_TRANSIT_RELAY_EVENT, {}, optBSpec, fallbackPos, 1000),
    ).toBeNull();
    expect(
      parseMinimapTacticalEvent('arcward:unknown', { id: 'x' }, optBSpec, fallbackPos, 1000),
    ).toBeNull();

    // TTL pruning & pin capacity cap.
    expect(shelterPin && faunaPin).toBeTruthy();
    if (shelterPin && faunaPin) {
      expect(
        pruneExpiredMinimapPins([shelterPin, faunaPin], 2000 + MINIMAP_FAUNA_CALL_TTL_MS - 1),
      ).toHaveLength(2);
      const afterExpiry = pruneExpiredMinimapPins(
        [shelterPin, faunaPin],
        2000 + MINIMAP_FAUNA_CALL_TTL_MS,
      );
      expect(afterExpiry.map((p) => p.kind)).toEqual(['shelter']);
      expect(formatMinimapPinsSummary([shelterPin, faunaPin])).toBe('Pins: Shelter 1 · Fauna 1');
    }
    let capped: ReturnType<typeof upsertMinimapTacticalPin> = [];
    for (let i = 0; i < MAX_MINIMAP_TACTICAL_PINS + 5; i += 1) {
      const pin = parseMinimapTacticalEvent(
        MINIMAP_BEACON_EVENT,
        { beaconId: `b-${i}`, pos: { ts0: 0, s: i * 100, u: 0, h: 0 } },
        optBSpec,
        fallbackPos,
        1000 + i,
      );
      if (pin) capped = upsertMinimapTacticalPin(capped, pin, 1000 + i);
    }
    expect(capped).toHaveLength(MAX_MINIMAP_TACTICAL_PINS);

    // Live controller integration: Option B strip shading, doc->win bubbling dedup, 15s fauna TTL,
    // onRingChange reset, Clean View body.aw-clean & forced-colors CSS parity, full stop() detach.
    let nowMs = 10_000;
    const openSpec = makeRingSpec({ ends: 'rim' });
    const fake = makeFakeApp(openSpec);
    const dom = makeStubDom();
    const ctrl = attachRingMinimap(fake.app, {
      startOpen: true,
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      refreshMs: 60_000,
      nowMs: () => nowMs,
    });

    const shadingLayer = dom.createdNodes.find((n) => n.attrs['data-layer'] === 'strip-shading');
    const pinsLayer = dom.createdNodes.find((n) => n.attrs['data-layer'] === 'tactical-pins');
    const pinsSummary = dom.createdNodes.find((n) => n.dataset.minimapPinsSummary === 'true');
    expect(shadingLayer?.attrs.display).toBe('none');
    expect(pinsSummary?.hidden).toBe(true);

    // Switch to Option B (`bands: 3` & `bands: 6`) -> 3 land + 3 window shaded sectors + 6 spokes.
    for (const bands of [6, 3]) {
      fake.switchRing({ ...optBSpec, bands });
      expect(shadingLayer?.attrs.display).toBeUndefined();
      const children = (shadingLayer?.children ?? []) as Array<{ attrs: Record<string, string> }>;
      expect(children.filter((c) => c.attrs['data-strip-sector'] === 'land')).toHaveLength(3);
      expect(children.filter((c) => c.attrs['data-strip-sector'] === 'window')).toHaveLength(3);
      expect(children).toHaveLength(6);
    }

    // Dispatch bubbling doc->win events + win-only event; WeakSet<Event> prevents double-processing.
    dom.dispatchDocEvent(
      MINIMAP_SHELTER_EVENT,
      {
        shelterId: 'hub',
        enclosureFactor: 0.9,
        hearthActive: true,
        pos: { ts0: 0, s: 1000, u: 0, h: 0 },
      },
      true,
    );
    dom.dispatchDocEvent(
      MINIMAP_FAUNA_CALL_EVENT,
      { speciesId: 'glider-flock', callKind: 'duet', pos: { ts0: 0, s: 5120, u: 0, h: 400 } },
      true,
    );
    dom.dispatchWinEvent(MINIMAP_BEACON_EVENT, {
      beaconId: 'home-beacon',
      label: 'Camp Beacon',
      pos: { ts0: 0, s: 10240, u: 0, h: 0 },
    });
    dom.dispatchDocEvent(
      MINIMAP_TRANSIT_RELAY_EVENT,
      { stationId: 'spindle-east', stage: 'online', pos: { ts0: 0, s: 15360, u: 0, h: 0 } },
      false,
    );

    expect(ctrl.tacticalPins()).toHaveLength(4);
    expect(pinsLayer?.children).toHaveLength(4);
    expect(pinsSummary?.hidden).toBe(false);
    expect(pinsSummary?.textContent).toBe('Pins: Shelter 1 · Beacon 1 · Fauna 1 · Relay 1');

    // Advance clock past 15 s TTL -> fauna pin expires cleanly on refresh, other 3 persist.
    nowMs += MINIMAP_FAUNA_CALL_TTL_MS;
    ctrl.refresh();
    expect(
      ctrl
        .tacticalPins()
        .map((p) => p.kind)
        .sort(),
    ).toEqual(['beacon', 'shelter', 'transit']);
    expect(pinsLayer?.children).toHaveLength(3);
    expect(pinsSummary?.textContent).toBe('Pins: Shelter 1 · Beacon 1 · Relay 1');

    // Switching rings even while collapsed clears stale pin DOM & hides summary immediately.
    ctrl.setOpen(false);
    fake.switchRing(openSpec);
    expect(ctrl.tacticalPins()).toHaveLength(0);
    expect(pinsLayer?.children).toHaveLength(0);
    expect(pinsSummary?.hidden).toBe(true);
    expect(pinsSummary?.textContent).toBe('');
    expect(shadingLayer?.attrs.display).toBe('none');
    ctrl.setOpen(true);

    // Clean View `body.aw-clean` guard + CSS rules + forced-colors parity (`:disabled`, `[aria-pressed="true"]:focus-visible`, zero `!important`).
    dom.setHasBodyClean(true);
    expect(isRingMinimapCleanViewActive(dom.doc as unknown as Document)).toBe(true);
    dom.setHasBodyClean(false);
    const styleNode = dom.createdNodes.find((n) => n.tag === 'style');
    expect(styleNode?.textContent).toContain('body.aw-clean .aw-rm-root');
    expect(styleNode?.textContent).toContain('.aw-ui.aw-clean .aw-rm-root');
    expect(styleNode?.textContent).toContain('.aw-rm-trigger:disabled');
    expect(styleNode?.textContent).toContain('.aw-rm-zoom-btn:disabled');
    expect(styleNode?.textContent).toContain('.aw-rm-copy-btn:disabled');
    expect(styleNode?.textContent).toContain('GrayText');
    expect(styleNode?.textContent).toContain('opacity: 1;');
    expect(styleNode?.textContent).toContain('[aria-pressed="true"]:focus-visible');
    expect(styleNode?.textContent).toContain('color: inherit;');
    expect(styleNode?.textContent).not.toContain('!important');

    // v5 responsive mobile/tablet 4-panel `.aw-top-right` clearance, bottom yields & Option A `bands: 1` guard.
    expect(RING_MINIMAP_CSS).toContain('@media (max-width: 980px)');
    expect(RING_MINIMAP_CSS).toContain(':where(body:has(.aw-p-help:not([hidden]))) .aw-rm-root');
    expect(RING_MINIMAP_CSS).toContain(':where(body:has(.aw-p-options:not([hidden]))) .aw-rm-root');
    expect(RING_MINIMAP_CSS).toContain(
      ':where(body:has(.aw-p-tool-dock:not([hidden]))) .aw-rm-root',
    );
    expect(RING_MINIMAP_CSS).toContain('@media (max-width: 600px)');
    expect(RING_MINIMAP_CSS.indexOf('@media (max-width: 600px)')).toBeGreaterThan(
      RING_MINIMAP_CSS.indexOf('.aw-rm-card {'),
    );
    expect(RING_MINIMAP_CSS.indexOf('@media (max-width: 600px)')).toBeGreaterThan(
      RING_MINIMAP_CSS.indexOf('.aw-p-tool-dock'),
    );
    expect(RING_MINIMAP_CSS.indexOf('.aw-p-audio-captions')).toBeGreaterThan(
      RING_MINIMAP_CSS.indexOf('@media (max-width: 600px)'),
    );
    expect(
      resolveCylinderBandPairs({
        ends: 'caps',
        bands: 1,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(0);
    expect(
      resolveCylinderBandPairs({
        ends: 'caps',
        bands: 0,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(0);
    expect(
      resolveCylinderBandPairs({
        ends: 'caps',
        bands: undefined as unknown as number,
        generator: '  ONeill-Banded-V1  ',
      }),
    ).toBe(3);
    expect(
      resolveCylinderBandPairs({
        ends: 'rim',
        bands: undefined as unknown as number,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(0);
    expect(resolveGeneratorDisplayName('  Redwood-Calderas-V1  ')).toBe(
      resolveGeneratorDisplayName('redwood-calderas-v1'),
    );

    // Full stop() detaches ALL tactical listeners from BOTH doc and win cleanly.
    ctrl.stop();
    for (const evType of MINIMAP_TACTICAL_EVENTS) {
      expect(dom.docListeners.get(evType)?.size ?? 0).toBe(0);
      expect(dom.winListeners.get(evType)?.size ?? 0).toBe(0);
    }
    expect(ctrl.tacticalPins()).toHaveLength(0);
  });

  it('guards 100dvw/100dvh CSS, extreme ts0 pin projection overflow, prototype-inherited tactical fields, and non-array pins', () => {
    expect(RING_MINIMAP_CSS).toContain('calc(100dvw - 24px)');
    expect(RING_MINIMAP_CSS).toContain('calc(100dvh - 280px)');
    expect(RING_MINIMAP_CSS).not.toContain('100vw');
    expect(RING_MINIMAP_CSS).not.toContain('100vh');

    // Exact modular wrap stays finite at ts0 = 1e305 with huge circumferenceM, and -0 -> 0.
    const hugeCirc = 1e307;
    const wrapped = wrapMinimapPinAbsS({ ts0: 1e305, s: 1e306 }, hugeCirc);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(hugeCirc);
    expect(Object.is(wrapMinimapPinAbsS({ ts0: -0, s: -0 }, 10_000), 0)).toBe(true);

    const optB = makeRingSpec({
      ends: 'caps',
      bands: 6,
      circumferenceM: 24_000,
      radiusM: 3200,
      widthM: 32_000,
    });
    const projExtreme = projectTacticalPinToSvg(optB, { ts0: 1e305, s: 123, u: 0, h: 100 });
    expect(Number.isFinite(projExtreme.svgX)).toBe(true);
    expect(Number.isFinite(projExtreme.svgY)).toBe(true);

    // Prototype-inherited tactical event fields are rejected cleanly.
    const inheritedShelter = Object.create({ enclosureFactor: 0.9, shelterId: 'spoof' });
    expect(
      parseMinimapTacticalEvent(
        MINIMAP_SHELTER_EVENT,
        inheritedShelter,
        optB,
        { ts0: 0, s: 0, u: 0, h: 0 },
        1000,
      ),
    ).toBeNull();
    const inheritedFauna = Object.create({ species: 'hawk', callKind: 'beckon' });
    expect(
      parseMinimapTacticalEvent(
        MINIMAP_FAUNA_CALL_EVENT,
        inheritedFauna,
        optB,
        { ts0: 0, s: 0, u: 0, h: 0 },
        1000,
      ),
    ).toBeNull();

    // Non-array pins are handled cleanly without throwing.
    expect(pruneExpiredMinimapPins(null as unknown as [], 1000)).toEqual([]);
    expect(formatMinimapPinsSummary(null as unknown as [])).toBe('');
  });
});

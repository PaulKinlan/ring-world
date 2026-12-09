// Deterministic Node tests for `?flags=ring-minimap` (Live Ringworld Orbital & O'Neill Cross-Section Mini-Map, #3377).
import type { RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import ringMinimapFlag, { RING_MINIMAP_FLAG } from '../flags/ring-minimap.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachRingMinimap } from './boot.ts';
import {
  buildArcPathD,
  buildHeadingConePathD,
  classifyDayZone,
  computeCylinderStripSegments,
  computeMinimapSnapshot,
  computeNextWindowDistanceM,
  computeOrbitalTerminatorSegments,
  formatAltitudeGravityCaption,
  formatAltitudeLabel,
  resolveCylinderBandPairs,
  shouldIgnoreRingMinimapHotkey,
} from './diagram.ts';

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
  }> = [];
  let triggerFocused = false;
  let hasOpenDialog = false;
  let removedRoot = false;

  const makeEl = (tag: string) => {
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
      addEventListener() {},
      removeEventListener() {},
      remove() {
        if (this.className === 'aw-rm-root') removedRoot = true;
      },
    };
    createdNodes.push(node);
    return node;
  };

  const doc = {
    head: makeEl('head'),
    body: makeEl('body'),
    documentElement: { classList: { contains: () => false } },
    activeElement: null as unknown,
    querySelector: (sel: string) => {
      if (hasOpenDialog && sel.includes('dialog[open]')) return { tagName: 'DIALOG' };
      return null;
    },
    getElementById: (id: string) => createdNodes.find((n) => n.id === id) ?? null,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    dispatchEvent: () => true,
  };

  const win = {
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
    setHasOpenDialog(v: boolean) {
      hasOpenDialog = v;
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
});

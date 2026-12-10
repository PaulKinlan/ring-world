import {
  type AtlasEntry,
  deltaPosS,
  type RingPos,
  type SurveyResult,
  TILE_BASE_M,
} from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import {
  buildSurveyCalloutPin,
  type CalloutRect,
  calloutIconKind,
  resolveCalloutOverlaps,
  resolveSurveyCalloutPos,
  shouldUpdateTransform,
} from './callout.ts';
import { createCalloutMountAdapter, detectHtmlInCanvasSupport } from './html-in-canvas.ts';
import { SURVEY_CALLOUTS_CSS } from './panel.ts';
import {
  MAX_SURVEY_CALLOUT_TEXT_LEN,
  MAX_SURVEY_CALLOUTS,
  normalizeSurveyCalloutsDetail,
} from './types.ts';

const GREAT_RADIUS_M = 1.53e11;
const GREAT_TILES = Math.round((Math.PI * 2 * GREAT_RADIUS_M) / TILE_BASE_M);
const GREAT_CIRC_M = GREAT_TILES * TILE_BASE_M;

const RINGLET_CIRC_M = 65_536 * 2;
const RINGLET_RADIUS_M = RINGLET_CIRC_M / (Math.PI * 2);

function makeNodeHost() {
  const children: MockElement[] = [];
  const attrs = new Map<string, string>();
  const el: MockElement = {
    tagName: 'DIV',
    className: '',
    dataset: {},
    children,
    parentNode: null,
    ownerDocument: null as unknown as MockDocument,
    append(...nodes: MockElement[]) {
      for (const n of nodes) {
        if (n.parentNode) {
          const idx = n.parentNode.children.indexOf(n);
          if (idx >= 0) n.parentNode.children.splice(idx, 1);
        }
        n.parentNode = el;
        children.push(n);
      }
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
    },
    hasAttribute(name: string) {
      return attrs.has(name);
    },
    setAttribute(name: string, value: string) {
      attrs.set(name, value);
    },
    removeAttribute(name: string) {
      attrs.delete(name);
    },
    getAttribute(name: string) {
      return attrs.get(name) ?? null;
    },
  };
  return el;
}

interface MockElement {
  tagName: string;
  className: string;
  dataset: Record<string, string>;
  children: MockElement[];
  parentNode: MockElement | null;
  ownerDocument: MockDocument;
  append(...nodes: MockElement[]): void;
  remove(): void;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getAttribute(name: string): string | null;
  layoutSubtree?: boolean;
  requestPaint?: () => void;
}

interface MockDocument {
  createElement(tag: string): MockElement;
}

function makeMockDocument(): MockDocument {
  const doc: MockDocument = {
    createElement(tag: string) {
      const el = makeNodeHost();
      el.tagName = tag.toUpperCase();
      el.ownerDocument = doc;
      return el;
    },
  };
  return doc;
}

describe('resolveSurveyCalloutPos', () => {
  const baseView = {
    pos: { ts0: 10, s: 12, u: 0, h: 2 },
    yaw: 0,
    pitch: 0,
  };

  it('prefers exact AtlasEntry.pos when survey.feature.ref matches', () => {
    const survey: SurveyResult = {
      kind: 'ground',
      sector: 'tavu-mirel',
      distanceM: 450,
      material: 3,
      feature: {
        ref: { i: 4, j: -2, id: 1 },
        kind: 'peak',
        nameSeed: 12345,
        discovered: true,
      },
    };
    const exactPos: RingPos = { ts0: 17, s: 33.5, u: -120, h: 840 };
    const entries: AtlasEntry[] = [
      {
        ref: { i: 4, j: -2, id: 1 },
        kind: 'peak',
        nameSeed: 12345,
        pos: exactPos,
        atMs: 1000,
        how: 'surveyed',
      },
    ];
    const fallbackSpy = vi.fn<() => RingPos | null>(() => ({ ts0: 1, s: 1, u: 1, h: 1 }));
    const resolved = resolveSurveyCalloutPos(
      survey,
      entries,
      baseView,
      RINGLET_RADIUS_M,
      RINGLET_CIRC_M,
      fallbackSpy,
    );
    expect(resolved).toEqual(exactPos);
    expect(fallbackSpy).not.toHaveBeenCalled();
  });

  it('falls back to getSurveyHitPos and then estimateSurveyHitPos', () => {
    const survey: SurveyResult = {
      kind: 'ground',
      sector: 'tavu-mirel',
      distanceM: 256,
      material: 2,
    };
    const hostPos: RingPos = { ts0: 14, s: 12, u: 5, h: 3 };
    const fromHost = resolveSurveyCalloutPos(
      survey,
      [],
      baseView,
      RINGLET_RADIUS_M,
      RINGLET_CIRC_M,
      () => hostPos,
    );
    expect(fromHost).toEqual(hostPos);

    const estimated = resolveSurveyCalloutPos(
      survey,
      [],
      baseView,
      RINGLET_RADIUS_M,
      RINGLET_CIRC_M,
      () => null,
    );
    expect(estimated).not.toBeNull();
    if (estimated) {
      expect(deltaPosS(baseView.pos, estimated, RINGLET_CIRC_M)).toBeCloseTo(256, 3);
      expect(estimated.u).toBeCloseTo(0, 3);
      expect(estimated.h).toBeCloseTo(2, 3);
    }
  });

  it('returns null for sky hits and non-finite inputs', () => {
    const sky: SurveyResult = { kind: 'sky' };
    expect(resolveSurveyCalloutPos(sky, [], baseView, RINGLET_RADIUS_M, RINGLET_CIRC_M)).toBeNull();

    const ground: SurveyResult = { kind: 'ground', distanceM: Number.NaN };
    expect(
      resolveSurveyCalloutPos(ground, [], baseView, RINGLET_RADIUS_M, RINGLET_CIRC_M),
    ).toBeNull();

    const validGround: SurveyResult = { kind: 'ground', distanceM: 100 };
    expect(resolveSurveyCalloutPos(validGround, [], baseView, Number.NaN)).toBeNull();
    expect(
      resolveSurveyCalloutPos(
        validGround,
        [],
        baseView,
        RINGLET_RADIUS_M,
        Number.POSITIVE_INFINITY,
      ),
    ).toBeNull();
    expect(
      resolveSurveyCalloutPos(
        validGround,
        [],
        { pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 }, yaw: 0, pitch: 0 },
        RINGLET_RADIUS_M,
        RINGLET_CIRC_M,
      ),
    ).toBeNull();
  });

  it('preserves float64 precision at great-ring overhead arch distances and across the s = 0 seam', () => {
    // Looking straight up across the diameter (~2R) from just before the s = 0 seam.
    const view = {
      pos: { ts0: GREAT_TILES - 1, s: 48, u: 1200, h: 100 },
      yaw: 0,
      pitch: Math.PI * 0.5,
    };
    const survey: SurveyResult = {
      kind: 'arch',
      sector: 'far-arch',
      distanceM: 2 * GREAT_RADIUS_M - 100,
      material: 3,
    };
    const resolved = resolveSurveyCalloutPos(survey, [], view, GREAT_RADIUS_M, GREAT_CIRC_M);
    expect(resolved).not.toBeNull();
    if (resolved) {
      expect(Number.isFinite(resolved.ts0)).toBe(true);
      expect(Number.isFinite(resolved.s)).toBe(true);
      expect(resolved.ts0).toBeGreaterThanOrEqual(0);
      expect(resolved.ts0).toBeLessThan(GREAT_TILES);
      // Halfway around the ring from ts0 = GREAT_TILES - 1 is roughly GREAT_TILES / 2.
      const halfDelta = Math.abs(deltaPosS(view.pos, resolved, GREAT_CIRC_M));
      expect(Math.abs(halfDelta - GREAT_CIRC_M * 0.5)).toBeLessThan(1_000);
      expect(resolved.u).toBeCloseTo(1200, 3);
    }

    // Short ground hit straddling the s = 0 seam forward along +s.
    const seamView = {
      pos: { ts0: GREAT_TILES - 1, s: 50, u: 0, h: 2 },
      yaw: 0,
      pitch: 0,
    };
    const seamHit = resolveSurveyCalloutPos(
      { kind: 'ground', distanceM: 100 },
      [],
      seamView,
      GREAT_RADIUS_M,
      GREAT_CIRC_M,
    );
    expect(seamHit).not.toBeNull();
    if (seamHit) {
      expect(seamHit.ts0).toBe(1);
      expect(deltaPosS(seamView.pos, seamHit, GREAT_CIRC_M)).toBeCloseTo(100, 3);
    }
  });
});

describe('buildSurveyCalloutPin', () => {
  const pos: RingPos = { ts0: 2, s: 10, u: 0, h: 12 };

  it('derives fields from formatSurveyReadout and formatScaleHint without duplicating formatting', () => {
    const featureSurvey: SurveyResult = {
      kind: 'ground',
      sector: 'tavu-mirel',
      distanceM: 12_500,
      material: 3,
      feature: {
        ref: { i: 2, j: 0, id: 0 },
        kind: 'peak',
        nameSeed: 42,
        discovered: false,
      },
    };
    const pin = buildSurveyCalloutPin(featureSurvey, pos, true, 'pin-1');
    expect(pin.id).toBe('pin-1');
    expect(pin.isPrimary).toBe(true);
    expect(pin.isNew).toBe(true);
    expect(pin.isArch).toBe(false);
    expect(pin.title.length).toBeGreaterThan(0);
    expect(pin.title).not.toBe('tavu-mirel');
    expect(pin.kindLabel).toBe('Peak');
    expect(pin.material).toBe('Rock');
    expect(pin.scaleHint).toContain('on foot');
    expect(calloutIconKind(pin)).toBe('landmark');

    const archSurvey: SurveyResult = {
      kind: 'arch',
      sector: 'zenith-band',
      distanceM: 3.06e11,
      material: 1,
    };
    const archPin = buildSurveyCalloutPin(archSurvey, pos, false, 'pin-2');
    expect(archPin.title).toBe('zenith-band');
    expect(archPin.kindLabel).toBe('Arch');
    expect(archPin.isArch).toBe(true);
    expect(archPin.isNew).toBe(false);
    expect(archPin.scaleHint).toContain('at 1c');
    expect(calloutIconKind(archPin)).toBe('arch');

    const waterSurvey: SurveyResult = {
      kind: 'ground',
      sector: 'mere-bay',
      distanceM: 300,
      water: { kind: 'sea', depthM: 18 },
    };
    const waterPin = buildSurveyCalloutPin(waterSurvey, pos, false, 'pin-3');
    expect(waterPin.kindLabel).toBe('Water (sea)');
    expect(waterPin.material).toBe('Water');
    expect(waterPin.scaleHint).toBeNull();
    expect(calloutIconKind(waterPin)).toBe('water');
  });
});

describe('resolveCalloutOverlaps & shouldUpdateTransform', () => {
  it('separates 2 and 3 overlapping callout boxes cleanly within viewport bounds without allocating', () => {
    const rects: CalloutRect[] = [
      { x: 640, y: 360, halfW: 90, halfH: 18, active: true },
      { x: 645, y: 360, halfW: 90, halfH: 18, active: true },
      { x: 642, y: 364, halfW: 90, halfH: 18, active: true },
    ];
    resolveCalloutOverlaps(rects, 720, 24, MAX_SURVEY_CALLOUTS);

    for (let i = 0; i < rects.length; i++) {
      const a = rects[i];
      if (!a) continue;
      expect(a.y - a.halfH).toBeGreaterThanOrEqual(24 - 0.1);
      expect(a.y + a.halfH).toBeLessThanOrEqual(720 - 24 + 0.1);
      for (let j = i + 1; j < rects.length; j++) {
        const b = rects[j];
        if (!b) continue;
        expect(Math.abs(a.y - b.y)).toBeGreaterThanOrEqual(a.halfH + b.halfH + 4);
      }
    }
  });

  it('absorbs viewport top/bottom edge clamping when overlapping pins sit near a border', () => {
    const topPinned: CalloutRect[] = [
      { x: 300, y: 20, halfW: 80, halfH: 16, active: true },
      { x: 300, y: 20, halfW: 80, halfH: 16, active: true },
      { x: 300, y: 22, halfW: 80, halfH: 16, active: true },
    ];
    resolveCalloutOverlaps(topPinned, 720, 24, 3);
    for (const r of topPinned) {
      expect(r.y - r.halfH).toBeGreaterThanOrEqual(24 - 0.1);
      expect(r.y + r.halfH).toBeLessThanOrEqual(720 - 24 + 0.1);
    }
    const [t0, t1, t2] = topPinned;
    if (!t0 || !t1 || !t2) throw new Error('expected 3 rects');
    expect(Math.abs(t0.y - t1.y)).toBeGreaterThanOrEqual(36);
    expect(Math.abs(t1.y - t2.y)).toBeGreaterThanOrEqual(36);
  });

  it('leaves horizontally disjoint pins and inactive slots untouched', () => {
    const rects: CalloutRect[] = [
      { x: 200, y: 360, halfW: 70, halfH: 16, active: true },
      { x: 900, y: 360, halfW: 70, halfH: 16, active: true },
      { x: 200, y: 360, halfW: 70, halfH: 16, active: false },
    ];
    resolveCalloutOverlaps(rects, 720, 24, 3);
    expect(rects[0]?.y).toBe(360);
    expect(rects[1]?.y).toBe(360);
    expect(rects[2]?.y).toBe(360);
  });

  it('quantizes transform updates at >= 0.25 px or >= 0.5 deg', () => {
    expect(shouldUpdateTransform(Number.NaN, 100, 0, 100, 100, 0)).toBe(true);
    expect(shouldUpdateTransform(100, 200, 45, 100.2, 200.2, 45.4)).toBe(false);
    expect(shouldUpdateTransform(100, 200, 45, 100.25, 200, 45)).toBe(true);
    expect(shouldUpdateTransform(100, 200, 45, 100, 200.26, 45)).toBe(true);
    expect(shouldUpdateTransform(100, 200, 45, 100, 200, 45.5)).toBe(true);
    expect(shouldUpdateTransform(100, 200, 45, Number.NaN, 200, 45)).toBe(false);
  });
});

describe('detectHtmlInCanvasSupport & createCalloutMountAdapter', () => {
  it('returns false safely in standard environments or on throwing getters', () => {
    expect(detectHtmlInCanvasSupport(null)).toBe(false);
    const plain = makeNodeHost();
    expect(detectHtmlInCanvasSupport(plain as unknown as HTMLCanvasElement)).toBe(false);

    const throwing = {};
    Object.defineProperty(throwing, 'requestPaint', {
      get() {
        throw new Error('restricted');
      },
    });
    expect(detectHtmlInCanvasSupport(throwing as unknown as HTMLCanvasElement)).toBe(false);
  });

  it('selects overlay when unsupported or when reduced-motion / forced-colors is active', () => {
    const doc = makeMockDocument();
    const overlayHost = doc.createElement('div');
    const canvas = doc.createElement('canvas');
    canvas.layoutSubtree = true;
    const requestPaint = vi.fn();
    canvas.requestPaint = requestPaint;

    expect(detectHtmlInCanvasSupport(canvas as unknown as HTMLCanvasElement)).toBe(true);

    const reduced = createCalloutMountAdapter(
      overlayHost as unknown as HTMLElement,
      canvas as unknown as HTMLCanvasElement,
      true,
      false,
    );
    expect(reduced.mode).toBe('overlay');
    expect(overlayHost.children).toHaveLength(1);
    expect(canvas.children).toHaveLength(0);
    reduced.notifyDirty();
    expect(requestPaint).not.toHaveBeenCalled();
    reduced.destroy();

    const forced = createCalloutMountAdapter(
      overlayHost as unknown as HTMLElement,
      canvas as unknown as HTMLCanvasElement,
      false,
      true,
    );
    expect(forced.mode).toBe('overlay');
    forced.destroy();
  });

  it('mounts into html-in-canvas when supported, calls requestPaint on dirty, and falls back to overlay on throw', () => {
    const doc = makeMockDocument();
    const overlayHost = doc.createElement('div');
    const canvas = doc.createElement('canvas');
    canvas.layoutSubtree = true;
    let shouldThrow = false;
    const requestPaint = vi.fn(() => {
      if (shouldThrow) throw new Error('origin trial revoked');
    });
    canvas.requestPaint = requestPaint;

    const adapter = createCalloutMountAdapter(
      overlayHost as unknown as HTMLElement,
      canvas as unknown as HTMLCanvasElement,
      false,
      false,
    );
    expect(adapter.mode).toBe('html-in-canvas');
    expect(canvas.hasAttribute('layoutsubtree')).toBe(true);
    expect(canvas.children).toHaveLength(1);
    expect(overlayHost.children).toHaveLength(0);
    expect(adapter.root.dataset.renderMode).toBe('html-in-canvas');

    // No repaint requested until notifyDirty() is called.
    expect(requestPaint).not.toHaveBeenCalled();
    adapter.notifyDirty();
    expect(requestPaint).toHaveBeenCalledTimes(1);

    // If requestPaint throws at runtime, cleanly migrate root back into overlayHost.
    shouldThrow = true;
    expect(() => adapter.notifyDirty()).not.toThrow();
    expect(adapter.mode).toBe('overlay');
    expect(adapter.root.dataset.renderMode).toBe('overlay');
    expect(canvas.children).toHaveLength(0);
    expect(canvas.hasAttribute('layoutsubtree')).toBe(false);
    expect(overlayHost.children).toHaveLength(1);

    // Further dirty calls in overlay mode do not invoke requestPaint again.
    adapter.notifyDirty();
    expect(requestPaint).toHaveBeenCalledTimes(2);

    adapter.destroy();
    expect(overlayHost.children).toHaveLength(0);
  });

  it('normalizes untrusted survey-callouts payloads, blocks prototype keys, strips control chars, caps pins & ships all 5 Clean View selectors', () => {
    expect(normalizeSurveyCalloutsDetail(null)).toBeNull();
    expect(normalizeSurveyCalloutsDetail([])).toBeNull();

    const proto = Object.create({
      enabled: true,
      visible: true,
      pins: [
        { id: 'p-proto', title: 'Proto', kindLabel: 'Ground', pos: { ts0: 0, s: 0, u: 0, h: 0 } },
      ],
    });
    expect(normalizeSurveyCalloutsDetail(proto)).toEqual({
      enabled: false,
      visible: false,
      pins: undefined,
      readView: undefined,
      canvas: undefined,
    });

    const overPins = Array.from({ length: MAX_SURVEY_CALLOUTS + 4 }, (_, i) => ({
      id: `pin\u0007-${i}`,
      title: `Spire\u0000\u001b ${'T'.repeat(MAX_SURVEY_CALLOUT_TEXT_LEN + 20)}`,
      kindLabel: 'Peak\u007f',
      material: 'Rock\u009b',
      scaleHint: '  \u0000  ',
      pos: { ts0: -0, s: -0, u: -0, h: -0 },
      isPrimary: i === 0,
      isNew: false,
      isArch: false,
    }));
    const clean = normalizeSurveyCalloutsDetail({
      enabled: true,
      visible: true,
      pins: [
        null,
        [],
        {
          id: 'bad-pos',
          title: 'NoPos',
          kindLabel: 'Ground',
          pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
        },
        ...overPins,
      ],
    });
    expect(clean?.pins).toHaveLength(MAX_SURVEY_CALLOUTS);
    expect(clean?.pins?.[0]?.id).toBe('pin-0');
    expect(clean?.pins?.[0]?.title.length).toBe(MAX_SURVEY_CALLOUT_TEXT_LEN);
    expect(clean?.pins?.[0]?.title).not.toContain('\u0000');
    expect(clean?.pins?.[0]?.kindLabel).toBe('Peak');
    expect(clean?.pins?.[0]?.material).toBe('Rock');
    expect(clean?.pins?.[0]?.scaleHint).toBeNull();
    expect(Object.is(clean?.pins?.[0]?.pos.ts0, 0)).toBe(true);

    expect(SURVEY_CALLOUTS_CSS).not.toContain('!important');
    expect(SURVEY_CALLOUTS_CSS).toContain('.aw-clean .aw-panel.aw-p-survey-callouts');
    expect(SURVEY_CALLOUTS_CSS).toContain('body.aw-clean .aw-panel.aw-p-survey-callouts');
    expect(SURVEY_CALLOUTS_CSS).toContain(
      'body:has(.aw-ui.aw-clean) .aw-panel.aw-p-survey-callouts',
    );
    expect(SURVEY_CALLOUTS_CSS).toContain('body.aw-clean .aw-sc-root');
    expect(SURVEY_CALLOUTS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-sc-root');
  });
});

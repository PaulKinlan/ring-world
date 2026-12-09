import type { AtlasEntry, RingPos, SurveyResult } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import {
  buildSurveyCalloutPin,
  type CalloutRect,
  resolveCalloutOverlaps,
  resolveSurveyCalloutPos,
  shouldUpdateTransform,
} from './callout.ts';
import {
  createCalloutMountAdapter,
  detectHtmlInCanvasSupport,
  type HtmlInCanvasHost,
} from './html-in-canvas.ts';

const GREAT_RADIUS_M = 1.53e11;
const GREAT_CIRCUMFERENCE_M = Math.PI * 2 * GREAT_RADIUS_M;

describe('survey-callouts pure helpers', () => {
  it('resolveSurveyCalloutPos prefers AtlasEntry.pos, then getSurveyHitPos, then float64 estimateSurveyHitPos', () => {
    const atlasPos: RingPos = { ts0: 42, s: 120.5, u: -340, h: 88 };
    const atlasEntries: AtlasEntry[] = [
      {
        ref: { i: 12, j: -3, id: 2 },
        kind: 'peak',
        nameSeed: 12345,
        pos: atlasPos,
        atMs: 1000,
        how: 'surveyed',
      },
    ];
    const surveyWithFeature: SurveyResult = {
      kind: 'ground',
      sector: 'tavu-mirel',
      distanceM: 500,
      material: 3,
      feature: {
        ref: { i: 12, j: -3, id: 2 },
        kind: 'peak',
        nameSeed: 12345,
        discovered: false,
      },
    };
    const pose = {
      pos: { ts0: 10, s: 0, u: 0, h: 20 },
      yaw: 0,
      pitch: 0,
    };

    // 1. Exact AtlasEntry.pos wins over callback & estimate.
    const spyHit = vi.fn(() => ({ ts0: 99, s: 1, u: 2, h: 3 }));
    const fromAtlas = resolveSurveyCalloutPos(
      surveyWithFeature,
      atlasEntries,
      pose,
      GREAT_RADIUS_M,
      GREAT_CIRCUMFERENCE_M,
      spyHit,
    );
    expect(fromAtlas).toEqual(atlasPos);
    expect(spyHit).not.toHaveBeenCalled();

    // 2. Callback getSurveyHitPos wins over estimate when atlas entry is absent.
    const bareGround: SurveyResult = {
      kind: 'ground',
      sector: 'tavu-mirel',
      distanceM: 800,
      material: 2,
    };
    const fromCallback = resolveSurveyCalloutPos(
      bareGround,
      atlasEntries,
      pose,
      GREAT_RADIUS_M,
      GREAT_CIRCUMFERENCE_M,
      spyHit,
    );
    expect(fromCallback).toEqual({ ts0: 99, s: 1, u: 2, h: 3 });
    expect(spyHit).toHaveBeenCalledTimes(1);

    // 3. Fallback estimateSurveyHitPos preserves float64 precision on great-ring arch across s=0 seam.
    const seamPose = {
      pos: { ts0: 0, s: 10, u: 500, h: 25 },
      yaw: Math.PI, // looking anti-spinward across s = 0 seam
      pitch: Math.PI * 0.25, // looking up at the overhead arch
    };
    const archHit: SurveyResult = {
      kind: 'arch',
      sector: 'kora-selen',
      distanceM: Math.SQRT2 * GREAT_RADIUS_M,
    };
    const archPos = resolveSurveyCalloutPos(
      archHit,
      [],
      seamPose,
      GREAT_RADIUS_M,
      GREAT_CIRCUMFERENCE_M,
    );
    expect(archPos).not.toBeNull();
    expect(Number.isFinite(archPos?.ts0)).toBe(true);
    expect(Number.isFinite(archPos?.s)).toBe(true);
    expect(Number.isFinite(archPos?.u)).toBe(true);
    expect(Number.isFinite(archPos?.h)).toBe(true);
    expect(archPos?.ts0).toBeGreaterThan(0);

    // 4. Returns null for sky hits and non-finite inputs.
    expect(
      resolveSurveyCalloutPos(
        { kind: 'sky' },
        atlasEntries,
        pose,
        GREAT_RADIUS_M,
        GREAT_CIRCUMFERENCE_M,
      ),
    ).toBeNull();
    expect(
      resolveSurveyCalloutPos(
        { kind: 'ground', distanceM: Number.NaN },
        [],
        pose,
        GREAT_RADIUS_M,
        GREAT_CIRCUMFERENCE_M,
      ),
    ).toBeNull();
    expect(
      resolveSurveyCalloutPos(bareGround, [], null, GREAT_RADIUS_M, GREAT_CIRCUMFERENCE_M),
    ).toBeNull();
  });

  it('buildSurveyCalloutPin formats feature, ground, water, and arch hits without duplicating readout logic', () => {
    const pos: RingPos = { ts0: 5, s: 20, u: 0, h: 10 };
    const primaryArch = buildSurveyCalloutPin(
      { kind: 'arch', sector: 'kora-selen', distanceM: 1.53e11 },
      pos,
      true,
      'sc-1',
    );
    expect(primaryArch.id).toBe('sc-1');
    expect(primaryArch.title).toBe('kora-selen');
    expect(primaryArch.kindLabel).toBe('Arch');
    expect(primaryArch.isArch).toBe(true);
    expect(primaryArch.isPrimary).toBe(true);
    expect(primaryArch.isNew).toBe(false);
    expect(primaryArch.scaleHint).toContain('at 1c');

    const secondaryFeature = buildSurveyCalloutPin(
      {
        kind: 'ground',
        sector: 'tavu-mirel',
        distanceM: 4_500,
        material: 3,
        feature: {
          ref: { i: 12, j: 0, id: 0 },
          kind: 'peak',
          nameSeed: 77,
          discovered: false,
        },
      },
      pos,
      false,
      'sc-2',
    );
    expect(secondaryFeature.isPrimary).toBe(false);
    expect(secondaryFeature.isNew).toBe(true);
    expect(secondaryFeature.material).toBe('Rock');
    expect(secondaryFeature.scaleHint).toBeNull();
    expect(secondaryFeature.title.length).toBeGreaterThan(0);
    expect(secondaryFeature.kindLabel).toBe('Peak');
  });

  it('resolveCalloutOverlaps separates 2-3 overlapping callouts cleanly within viewport bounds in place', () => {
    const rects: CalloutRect[] = [
      { x: 640, y: 360, width: 180, height: 40 },
      { x: 645, y: 362, width: 180, height: 40 },
      { x: 638, y: 360, width: 180, height: 40 },
    ];
    resolveCalloutOverlaps(rects, 720, 24, 3, 6);
    for (const r of rects) {
      expect(r.y - r.height * 0.5).toBeGreaterThanOrEqual(24 - 1e-6);
      expect(r.y + r.height * 0.5).toBeLessThanOrEqual(720 - 24 + 1e-6);
    }
    // Every pair should be separated vertically by at least height + gap.
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i] as CalloutRect;
        const b = rects[j] as CalloutRect;
        expect(Math.abs(b.y - a.y)).toBeGreaterThanOrEqual(45.5);
      }
    }

    // Horizontally disjoint rects stay untouched.
    const disjoint: CalloutRect[] = [
      { x: 200, y: 300, width: 140, height: 40 },
      { x: 900, y: 300, width: 140, height: 40 },
    ];
    resolveCalloutOverlaps(disjoint, 720, 24, 2, 6);
    expect(disjoint[0]?.y).toBe(300);
    expect(disjoint[1]?.y).toBe(300);

    // Clamps tightly near top edge while still separating.
    const topEdge: CalloutRect[] = [
      { x: 500, y: 10, width: 160, height: 40 },
      { x: 500, y: 12, width: 160, height: 40 },
    ];
    resolveCalloutOverlaps(topEdge, 720, 24, 2, 6);
    expect(topEdge[0]?.y).toBeGreaterThanOrEqual(44 - 1e-6);
    expect(Math.abs((topEdge[1]?.y ?? 0) - (topEdge[0]?.y ?? 0))).toBeGreaterThanOrEqual(45.5);
  });

  it('shouldUpdateTransform quantizes updates to >= 0.25 px or >= 0.5 deg', () => {
    expect(shouldUpdateTransform(Number.NaN, 10, 0, 10, 10, 0)).toBe(true);
    expect(shouldUpdateTransform(100, 200, 15, 100.2, 200.2, 15.4)).toBe(false);
    expect(shouldUpdateTransform(100, 200, 15, 100.3, 200, 15)).toBe(true);
    expect(shouldUpdateTransform(100, 200, 15, 100, 200.25, 15)).toBe(true);
    expect(shouldUpdateTransform(100, 200, 15, 100, 200, 15.5)).toBe(true);
  });
});

function createFakeDomNode(tag: string) {
  const attrs = new Map<string, string>();
  const children: FakeNode[] = [];
  const node: FakeNode = {
    tagName: tag.toUpperCase(),
    className: '',
    dataset: {} as Record<string, string>,
    parentNode: null,
    children,
    setAttribute(k: string, v: string) {
      attrs.set(k, v);
    },
    getAttribute(k: string) {
      return attrs.get(k) ?? null;
    },
    hasAttribute(k: string) {
      return attrs.has(k);
    },
    removeAttribute(k: string) {
      attrs.delete(k);
    },
    appendChild(child: FakeNode) {
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = node;
      children.push(child);
      return child;
    },
    remove() {
      if (!node.parentNode) return;
      const idx = node.parentNode.children.indexOf(node);
      if (idx >= 0) node.parentNode.children.splice(idx, 1);
      node.parentNode = null;
    },
    ownerDocument: null as unknown as Document,
  };
  return node;
}

interface FakeNode {
  tagName: string;
  className: string;
  dataset: Record<string, string>;
  parentNode: FakeNode | null;
  children: FakeNode[];
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  hasAttribute(k: string): boolean;
  removeAttribute(k: string): void;
  appendChild(child: FakeNode): FakeNode;
  remove(): void;
  ownerDocument: Document;
  layoutSubtree?: boolean;
  requestPaint?: () => void;
}

function createFakeDoc() {
  return {
    createElement(tag: string) {
      const n = createFakeDomNode(tag);
      n.ownerDocument = this as unknown as Document;
      return n;
    },
  } as unknown as Document;
}

describe('html-in-canvas adapter seam', () => {
  it('returns false safely in Node / standard canvas hosts without experimental API', () => {
    expect(detectHtmlInCanvasSupport(null)).toBe(false);
    expect(detectHtmlInCanvasSupport(undefined)).toBe(false);
    const plainCanvas = createFakeDomNode('canvas');
    expect(detectHtmlInCanvasSupport(plainCanvas as unknown as HTMLCanvasElement)).toBe(false);
  });

  it('selects html-in-canvas when supported and prefs allow, triggers requestPaint on dirty, and falls back on throw', () => {
    const doc = createFakeDoc();
    const overlayHost = createFakeDomNode('div');
    overlayHost.ownerDocument = doc;

    const experimentalCanvas = createFakeDomNode('canvas');
    experimentalCanvas.ownerDocument = doc;
    experimentalCanvas.layoutSubtree = false;
    let shouldThrow = false;
    const paintSpy = vi.fn(() => {
      if (shouldThrow) throw new Error('origin trial revoked');
    });
    experimentalCanvas.requestPaint = paintSpy;

    expect(detectHtmlInCanvasSupport(experimentalCanvas as unknown as HTMLCanvasElement)).toBe(
      true,
    );

    const host: HtmlInCanvasHost = {
      canvas: experimentalCanvas as unknown as HTMLCanvasElement,
      requestPaint: paintSpy,
    };

    // Reduced motion forces overlay mode even when supported.
    const reduced = createCalloutMountAdapter(
      overlayHost as unknown as HTMLElement,
      host,
      true,
      false,
    );
    expect(reduced.mode).toBe('overlay');
    expect(overlayHost.children).toContain(reduced.root as unknown as FakeNode);
    reduced.notifyDirty();
    expect(paintSpy).not.toHaveBeenCalled();
    reduced.destroy();

    // Forced colors forces overlay mode even when supported.
    const forced = createCalloutMountAdapter(
      overlayHost as unknown as HTMLElement,
      host,
      false,
      true,
    );
    expect(forced.mode).toBe('overlay');
    forced.destroy();

    // Normal prefs activate html-in-canvas, invoke requestPaint on dirty, and fall back safely if it throws.
    const active = createCalloutMountAdapter(
      overlayHost as unknown as HTMLElement,
      host,
      false,
      false,
    );
    expect(active.mode).toBe('html-in-canvas');
    expect(experimentalCanvas.hasAttribute('layoutsubtree')).toBe(true);
    expect(experimentalCanvas.children).toContain(active.root as unknown as FakeNode);

    active.notifyDirty();
    expect(paintSpy).toHaveBeenCalledTimes(1);

    shouldThrow = true;
    active.notifyDirty();
    expect(active.mode).toBe('overlay');
    expect(overlayHost.children).toContain(active.root as unknown as FakeNode);
    expect(experimentalCanvas.children).not.toContain(active.root as unknown as FakeNode);

    // Subsequent notifyDirty calls after fallback do not call requestPaint again.
    active.notifyDirty();
    expect(paintSpy).toHaveBeenCalledTimes(2);
    active.destroy();
    expect(overlayHost.children).toHaveLength(0);
    expect(experimentalCanvas.hasAttribute('layoutsubtree')).toBe(false);
  });
});

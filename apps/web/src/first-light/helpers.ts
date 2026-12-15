// Low-level DOM stylesheet ref-counting and pose/send guards for `?flags=first-light` (#3088, #6641).
import { deltaPosS, type RingPos } from '@arcward/core';
import type { App } from '../app.ts';

const ARRIVAL_MOVE_GUARD_M = 0.05;

export function safeSend(app: App, msg: Parameters<NonNullable<App['sim']>['send']>[0]): void {
  try {
    app.sim?.send(msg);
  } catch {
    // Ignore if sim channel is closed.
  }
}

export function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

export function hasMovedHorizontally(a: RingPos, b: RingPos, circumferenceM: number): boolean {
  return Math.hypot(deltaPosS(a, b, circumferenceM), b.u - a.u) > ARRIVAL_MOVE_GUARD_M;
}

const firstLightStyleRefs = new WeakMap<Document, number>();

export function acquireFirstLightStyle(doc: Document, styleId: string, css: string): boolean {
  if (!doc.head || typeof doc.head.append !== 'function') return false;
  const prev = firstLightStyleRefs.get(doc) ?? 0;
  firstLightStyleRefs.set(doc, prev + 1);
  if (!doc.getElementById(styleId)) {
    const style = doc.createElement('style');
    style.id = styleId;
    style.textContent = css;
    doc.head.append(style);
  }
  return true;
}

export function releaseFirstLightStyle(doc: Document | undefined, styleId: string): void {
  if (!doc) return;
  const prev = firstLightStyleRefs.get(doc) ?? 0;
  if (prev <= 1) {
    firstLightStyleRefs.delete(doc);
    try {
      doc.getElementById?.(styleId)?.remove();
    } catch {
      // Ignore teardown errors on minimal stub documents.
    }
  } else {
    firstLightStyleRefs.set(doc, prev - 1);
  }
}

// Shared DOM, SVG, geometry, and clipboard utilities for `?flags=ring-atlas` (`#6926`).
import { floorMod, type RingSpec } from '@arcward/core';
import type { App } from '../../app.ts';
import { wrapAtlasAbsS } from '../types.ts';
import type { AtlasDomRefs, AtlasExplorerPose } from './types.ts';

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const MAP_W = 600;
export const MAP_H = 120;

const DEFAULT_CIRCUMFERENCE_M = 262_144;
const DEFAULT_WIDTH_M = 64_000;

/** Runs a zero-arg teardown or focus callback while isolating synthetic/detached DOM errors. */
export function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors.
  }
}

/** Dispatches a DOM CustomEvent (with synthetic fallback) safely when a document is present. */
export function dispatchDocEvent(doc: Document | null, type: string, detail: unknown): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    const Ev = typeof CustomEvent === 'function' ? CustomEvent : null;
    doc.dispatchEvent(Ev ? new Ev(type, { detail }) : ({ type, detail } as unknown as Event));
  } catch {
    // Isolate synthetic document dispatch failures.
  }
}

/** Creates an SVG element (falling back to createElement for synthetic DOM mocks) with attributes. */
export function createSvgEl(
  doc: Document,
  tag: string,
  attrs: Record<string, string | number>,
): Element {
  const el =
    typeof doc.createElementNS === 'function'
      ? doc.createElementNS(SVG_NS, tag)
      : doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

/** Appends a variadic list of child elements in order. */
export function addChildren(parent: Element, ...children: Element[]): void {
  for (const c of children) parent.appendChild(c);
}

/** Creates a button element wired with an optional `data-action` and click listener. */
export function mkBtn(
  doc: Document,
  label: string,
  cls: string,
  onClick: () => void,
  action?: string,
): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = cls;
  if (action) b.setAttribute('data-action', action);
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

/** Resolves finite positive ring circumference in meters, defaulting to 262,144 m. */
export function activeCircM(spec: RingSpec | undefined): number {
  return typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
    ? spec.circumferenceM
    : DEFAULT_CIRCUMFERENCE_M;
}

/** Resolves finite positive strip width in meters, defaulting to 64,000 m. */
export function activeWidthM(spec: RingSpec | undefined): number {
  return typeof spec?.widthM === 'number' && Number.isFinite(spec.widthM) && spec.widthM > 0
    ? spec.widthM
    : DEFAULT_WIDTH_M;
}

/** Projects ring `(s, u)` coordinates onto SVG strip-map `(x, y)` coordinates. */
export function coordToSvgXY(
  spec: RingSpec | undefined,
  sVal: number,
  uVal: number,
): { x: number; y: number } {
  const circ = activeCircM(spec);
  const widthM = activeWidthM(spec);
  const sFrac = floorMod(sVal, circ) / circ;
  const uFrac = Math.max(0, Math.min(1, uVal / widthM + 0.5));
  return {
    x: Math.round(sFrac * MAP_W * 10) / 10,
    y: Math.round((1 - uFrac) * MAP_H * 10) / 10,
  };
}

/** Reads the explorer's latest live/current pose safely across partial app mocks. */
export function readExplorerPose(app: App, spec: RingSpec | undefined): AtlasExplorerPose {
  let live: ReturnType<NonNullable<App['readLiveView']>> | undefined;
  let cur: ReturnType<NonNullable<App['readCurrentView']>> | undefined;
  try {
    live = app.readLiveView?.();
  } catch {
    live = undefined;
  }
  try {
    cur = app.readCurrentView?.();
  } catch {
    cur = undefined;
  }
  const pos = live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
  const look = live?.look ?? cur?.look ?? [0, 0];
  const mode = cur?.mode === 'fly' ? 'fly' : 'walk';
  return {
    s: wrapAtlasAbsS(pos, activeCircM(spec)),
    u: Number.isFinite(pos.u) ? pos.u : 0,
    h: Number.isFinite(pos.h) ? pos.h : 0,
    yaw: Number.isFinite(look[0]) ? look[0] : 0,
    pitch: Number.isFinite(look[1]) ? look[1] : 0,
    mode,
  };
}

/** Writes `text` via caller hook, Clipboard API, or fallback `execCommand('copy')`. */
export async function copyAtlasText(
  doc: Document | null,
  customCopy: ((text: string) => Promise<void> | void) | undefined,
  text: string,
): Promise<boolean> {
  try {
    if (typeof customCopy === 'function') {
      await customCopy(text);
      return true;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
    if (doc && typeof doc.execCommand === 'function' && doc.body) {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      doc.body.appendChild(ta);
      ta.select();
      const ok = doc.execCommand('copy');
      ta.remove();
      return ok;
    }
  } catch {
    // Clipboard may be blocked in headless or unprivileged contexts.
  }
  return false;
}

/** Returns a cleared DOM refs container after HUD mount or teardown. */
export function emptyAtlasRefs(): AtlasDomRefs {
  return {
    triggerBtn: null,
    dialogEl: null,
    genBadgeEl: null,
    habitatBadgeEl: null,
    mapSvgEl: null,
    mapLegendEl: null,
    mapSectorSummaryEl: null,
    mapReadoutEl: null,
    landmarkFilterBtns: new Map(),
    landmarkSearchEl: null,
    landmarkCountEl: null,
    landmarkListEl: null,
    featuredGridEl: null,
    bookmarkListEl: null,
    labelInputEl: null,
    jsonAreaEl: null,
    statusLineEl: null,
  };
}

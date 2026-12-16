import { floorMod, type RingPos } from '@arcward/core';
import type { App } from '../../app.ts';
import { tAt } from '../../world.ts';
import {
  evaluateFieldGuideContext,
  type FieldGuideContext,
  type StorageLike,
  sanitizeFieldGuideLabel,
} from '../entries.ts';
import { FIELD_GUIDE_SPECIES_CSS } from '../species-panel.ts';
import { FIELD_GUIDE_BASE_CSS } from '../styles.ts';
import { type AttachFieldGuideOptions, STYLE_ID } from './types.ts';

export const FIELD_GUIDE_CSS = `${FIELD_GUIDE_BASE_CSS}\n${FIELD_GUIDE_SPECIES_CSS}`;

const styleRefCounts = new WeakMap<Document, number>();

export function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors.
  }
}

export function acquireStyle(doc: Document): () => void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (prev === 0 && doc.head && typeof doc.createElement === 'function') {
    try {
      if (!doc.getElementById(STYLE_ID)) {
        const style = doc.createElement('style');
        style.id = STYLE_ID;
        style.textContent = FIELD_GUIDE_CSS;
        doc.head.appendChild(style);
      }
    } catch {
      // Tolerate stub documents.
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = styleRefCounts.get(doc) ?? 0;
    if (cur <= 1) {
      styleRefCounts.delete(doc);
      try {
        doc.getElementById(STYLE_ID)?.remove();
      } catch {
        // Ignore cleanup errors.
      }
    } else {
      styleRefCounts.set(doc, cur - 1);
    }
  };
}

export function dispatchDocEvent(
  doc: Document | null | undefined,
  name: string,
  detail: unknown,
): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(name, { detail }));
    } else {
      doc.dispatchEvent({ type: name, detail } as unknown as Event);
    }
  } catch {
    // Isolate listener errors.
  }
}

export function resolveWeatherSeverity(detail: unknown): string | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const rec = detail as Record<string, unknown>;
  const rawSeverity = Object.hasOwn(rec, 'severity')
    ? sanitizeFieldGuideLabel(rec.severity, 32)
    : '';
  if (rawSeverity.length > 0) {
    return rawSeverity;
  }
  const stormCellDistM = Object.hasOwn(rec, 'stormCellDistM') ? rec.stormCellDistM : undefined;
  const precipRate = Object.hasOwn(rec, 'precipRate') ? rec.precipRate : undefined;
  const windSpeedMps = Object.hasOwn(rec, 'windSpeedMps') ? rec.windSpeedMps : undefined;
  const hasDist = typeof stormCellDistM === 'number' && Number.isFinite(stormCellDistM);
  const hasPrecip = typeof precipRate === 'number' && Number.isFinite(precipRate);
  const hasWind = typeof windSpeedMps === 'number' && Number.isFinite(windSpeedMps);
  if (!hasDist && !hasPrecip && !hasWind) return null;
  if (hasDist && stormCellDistM < 8_000) return 'warning';
  if ((hasPrecip && precipRate >= 0.35) || (hasWind && windSpeedMps >= 14)) {
    return 'watch';
  }
  return 'calm';
}

export function defaultStorage(win: Window | null): StorageLike | null {
  try {
    return win?.localStorage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  } catch {
    return null;
  }
}

export function clearNode(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function formatMetricKm(m: number): string {
  if (!Number.isFinite(m) || m <= 0) return '—';
  if (m >= 1_000_000_000) return `${(m / 1_000_000_000).toFixed(2)} Gm`;
  if (m >= 10_000) return `${(m / 1_000).toFixed(1)} km`;
  if (m >= 1_000) return `${(m / 1_000).toFixed(2)} km`;
  return `${Math.round(m)} m`;
}

export function readCurrentFieldGuideContext(
  app: App,
  opts: AttachFieldGuideOptions,
  stormSeverity: string,
): FieldGuideContext {
  let live: ReturnType<NonNullable<App['readLiveView']>> | undefined;
  try {
    live = app.readLiveView?.();
  } catch {
    live = undefined;
  }
  const pos: RingPos = live?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
  let groundH: number | undefined;
  if (typeof opts.readGroundH === 'function') {
    try {
      groundH = opts.readGroundH(pos);
    } catch {
      groundH = undefined;
    }
  }
  let daylight: number | undefined;
  if (typeof opts.readDaylight === 'function') {
    try {
      daylight = opts.readDaylight();
    } catch {
      daylight = undefined;
    }
  } else if (app.spec) {
    try {
      const timeS = app.readCurrentView?.()?.timeS;
      if (typeof timeS === 'number' && Number.isFinite(timeS)) {
        const dayFrac = floorMod(tAt(app.spec, pos, timeS, app.flags), 1);
        daylight = 0.5 - 0.5 * Math.cos(2 * Math.PI * dayFrac);
      }
    } catch {
      daylight = undefined;
    }
  }
  return evaluateFieldGuideContext({
    spec: app.spec,
    pos,
    groundH,
    daylight,
    stormSeverity,
  });
}

export async function copyFieldNoteToClipboard(
  text: string,
  ringName: string,
  opts: AttachFieldGuideOptions,
  win: Window | null,
  doc: Document | null,
  isStopped: () => boolean,
  getCopyStatusEl: () => HTMLParagraphElement | null,
): Promise<boolean> {
  const setStatus = (msg: string) => {
    const el = getCopyStatusEl();
    if (!isStopped() && el) el.textContent = msg;
  };
  if (typeof opts.copyText === 'function') {
    try {
      await opts.copyText(text);
      setStatus(`Copied field note for ${ringName}.`);
      return true;
    } catch {
      setStatus('Could not copy field note.');
      return false;
    }
  }
  const nav = win?.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
  if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
    try {
      await nav.clipboard.writeText(text);
      setStatus(`Copied field note for ${ringName}.`);
      return true;
    } catch {
      // Fall through to execCommand fallback.
    }
  }
  if (doc && typeof doc.createElement === 'function' && typeof doc.execCommand === 'function') {
    const ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    (doc.body ?? doc.documentElement)?.appendChild(ta);
    try {
      ta.select();
      const ok = doc.execCommand('copy');
      setStatus(ok ? `Copied field note for ${ringName}.` : 'Could not copy field note.');
      return ok;
    } catch {
      setStatus('Could not copy field note.');
      return false;
    } finally {
      ta.remove();
    }
  }
  setStatus('Clipboard unavailable.');
  return false;
}

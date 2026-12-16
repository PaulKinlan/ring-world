// Interactive Non-WebGPU Ringworld Preview & Acoustic Postcard UI (`?flags=preview-fallback`).
// Strictly zero innerHTML (`document.createElement` + `textContent` only), WCAG 2.2 AA accessible,
// works standalone when `!navigator.gpu` OR on demand behind `?flags=preview-fallback`.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { createPreviewAcousticPlayer, type PreviewAcousticPlayer } from './acoustic.ts';
import { renderPreviewHorizon } from './canvas.ts';
import { buildPreviewData, type RingworldPreviewData } from './horizon.ts';

export const PREVIEW_FALLBACK_STYLE_ID = 'aw-preview-fallback-style';

export interface PreviewFallbackController {
  readonly element: HTMLElement;
  readonly active: boolean;
  setRing(spec: RingSpec, pos?: RingPos): void;
  setDayFraction(dayFraction: number): void;
  setAzimuthDeg(azimuthDeg: number): void;
  getData(): RingworldPreviewData;
  stop(): void;
}

export interface MountPreviewFallbackOptions {
  readonly container?: HTMLElement;
  readonly spec: RingSpec;
  readonly pos?: RingPos;
  readonly dayFraction?: number;
  readonly azimuthDeg?: number;
  readonly shareUrl?: string;
  readonly closable?: boolean;
  readonly onClose?: () => void;
  readonly createAcousticPlayer?: (spec: RingSpec) => PreviewAcousticPlayer;
  readonly userAgent?: string;
}

const styleRefsByDoc = new WeakMap<Document, number>();

export const PREVIEW_FALLBACK_CSS = `
.aw-preview-fallback {
  position: fixed;
  inset: 0;
  z-index: 42;
  display: flex;
  flex-direction: column;
  background: #080d18;
  color: #edf4ff;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  box-sizing: border-box;
}
.aw-preview-fallback[hidden] { display: none; }
.aw-preview-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 240px;
  overflow: hidden;
  cursor: grab;
  touch-action: none;
}
.aw-preview-stage:active { cursor: grabbing; }
.aw-preview-canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.aw-preview-header {
  position: absolute;
  top: 12px;
  left: 12px;
  right: 12px;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  pointer-events: none;
}
.aw-preview-badge {
  pointer-events: auto;
  background: rgba(8, 14, 26, 0.82);
  border: 1px solid rgba(173, 206, 255, 0.28);
  border-radius: 10px;
  padding: 10px 14px;
  max-width: min(460px, calc(100dvw - 96px));
  backdrop-filter: blur(8px);
  box-sizing: border-box;
}
.aw-preview-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: 0.02em;
}
.aw-preview-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.4;
  color: #bfd4f2;
}
.aw-preview-dock {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  padding: 12px 16px;
  background: rgba(10, 16, 28, 0.96);
  border-top: 1px solid rgba(173, 206, 255, 0.22);
  box-sizing: border-box;
}
.aw-preview-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  font-size: 12px;
  color: #cde0fa;
}
.aw-preview-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.aw-preview-btn {
  min-height: 38px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid rgba(173, 206, 255, 0.35);
  background: rgba(25, 42, 72, 0.9);
  color: #f4f8ff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  pointer-events: auto;
  box-sizing: border-box;
}
.aw-preview-btn:hover { background: rgba(42, 68, 114, 0.95); }
.aw-preview-btn[aria-pressed="true"] {
  background: rgba(46, 132, 108, 0.95);
  border-color: rgba(132, 240, 205, 0.7);
}
.aw-preview-btn:focus-visible,
.aw-preview-range:focus-visible {
  outline: 2px solid #8ac7ff;
  outline-offset: 2px;
}
.aw-preview-slider-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #d6e6ff;
}
.aw-preview-status {
  font-size: 12px;
  color: #9ed8ff;
  min-width: 120px;
}
@media (max-width: 600px) {
  .aw-preview-badge { max-width: calc(100dvw - 24px); }
  .aw-preview-dock { padding: 10px 12px max(10px, env(safe-area-inset-bottom, 0px)); }
  .aw-preview-btn { min-height: 36px; }
}
@media (forced-colors: active) {
  .aw-preview-badge, .aw-preview-dock { forced-color-adjust: auto; border: 1px solid ButtonText; background: Canvas; color: CanvasText; }
  .aw-preview-btn, .aw-preview-btn:hover { forced-color-adjust: auto; border: 1px solid ButtonText; background: ButtonFace; color: ButtonText; }
  .aw-preview-btn[aria-pressed="true"] { forced-color-adjust: auto; border: 1px solid Highlight; background: Highlight; color: HighlightText; }
  .aw-preview-btn:focus-visible,
  .aw-preview-range:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

function acquireStyle(doc: Document): void {
  const prev = styleRefsByDoc.get(doc) ?? 0;
  styleRefsByDoc.set(doc, prev + 1);
  if (doc.getElementById?.(PREVIEW_FALLBACK_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = PREVIEW_FALLBACK_STYLE_ID;
  style.textContent = PREVIEW_FALLBACK_CSS;
  (doc.head ?? doc.documentElement)?.appendChild?.(style);
}

function releaseStyle(doc: Document | null | undefined): void {
  if (!doc) return;
  const prev = styleRefsByDoc.get(doc) ?? 0;
  const next = prev > 0 ? prev - 1 : 0;
  if (next > 0) {
    styleRefsByDoc.set(doc, next);
    return;
  }
  styleRefsByDoc.delete(doc);
  try {
    doc.getElementById?.(PREVIEW_FALLBACK_STYLE_ID)?.remove?.();
  } catch {
    // Ignore teardown errors.
  }
}

function isEditableEscapeTarget(e: KeyboardEvent, doc: Document | null | undefined): boolean {
  const isEditable = (node: unknown): boolean => {
    if (!node || typeof node !== 'object') return false;
    const el = node as {
      tagName?: unknown;
      isContentEditable?: unknown;
      getAttribute?: (k: string) => string | null;
    };
    if (el.isContentEditable === true) return true;
    if (typeof el.tagName === 'string') {
      const tag = el.tagName.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    }
    if (typeof el.getAttribute === 'function') {
      const ce = el.getAttribute('contenteditable');
      if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
      const role = el.getAttribute('role');
      if (role === 'textbox' || role === 'combobox' || role === 'searchbox') return true;
    }
    return false;
  };
  if (isEditable(e.target)) return true;
  if (typeof e.composedPath === 'function') {
    try {
      for (const n of e.composedPath()) {
        if (isEditable(n)) return true;
      }
    } catch {
      // Ignore synthetic event composedPath failures.
    }
  }
  if (doc) {
    try {
      if (isEditable(doc.activeElement)) return true;
      if (doc.querySelector?.('dialog[open], [aria-modal="true"]:not([hidden])')) return true;
    } catch {
      // Ignore restricted document access.
    }
  }
  return false;
}

function formatClock(dayFraction: number): string {
  if (typeof dayFraction !== 'number' || !Number.isFinite(dayFraction)) return '00:00';
  const totalMin = Math.round((((dayFraction % 1) + 1) % 1) * 24 * 60) % (24 * 60);
  const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
  const mm = String(totalMin % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** Returns `true` when the browser lacks WebGPU (`navigator.gpu`) and should auto-launch preview mode. */
export function shouldAutoFallback(hasWebGPU: boolean): boolean {
  return !hasWebGPU;
}

/**
 * Mounts the standalone Interactive Ringworld Preview & Acoustic Postcard overlay into `container`.
 */
export function mountPreviewFallback(opts: MountPreviewFallbackOptions): PreviewFallbackController {
  const safeOpts: Partial<MountPreviewFallbackOptions> =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.container?.ownerDocument ?? globalThis.document;
  acquireStyle(doc);
  let styleAcquired = true;

  let currentSpec = safeOpts.spec as RingSpec;
  let currentPos = safeOpts.pos;
  let dayFraction =
    typeof safeOpts.dayFraction === 'number' && Number.isFinite(safeOpts.dayFraction)
      ? safeOpts.dayFraction
      : 0.38;
  let azimuthDeg =
    typeof safeOpts.azimuthDeg === 'number' && Number.isFinite(safeOpts.azimuthDeg)
      ? safeOpts.azimuthDeg
      : 0;
  let disposed = false;
  let active = true;

  const makeAcoustic = (spec: RingSpec): PreviewAcousticPlayer => {
    if (typeof safeOpts.createAcousticPlayer === 'function') {
      try {
        return safeOpts.createAcousticPlayer(spec);
      } catch {
        // Fall back to default player if custom factory throws.
      }
    }
    return createPreviewAcousticPlayer(spec);
  };
  let acoustic: PreviewAcousticPlayer = makeAcoustic(currentSpec);

  const root = doc.createElement('section');
  root.className = 'aw-preview-fallback';
  root.dataset.panel = 'preview-fallback';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Interactive Ringworld Preview and Acoustic Postcard');

  const stage = doc.createElement('div');
  stage.className = 'aw-preview-stage';
  stage.tabIndex = 0;
  stage.setAttribute('aria-label', 'Ringworld panoramic horizon (drag or use arrow keys to pan)');

  const canvas = doc.createElement('canvas');
  canvas.className = 'aw-preview-canvas';
  stage.appendChild(canvas);

  const header = doc.createElement('div');
  header.className = 'aw-preview-header';

  const badge = doc.createElement('div');
  badge.className = 'aw-preview-badge';
  const titleEl = doc.createElement('h2');
  titleEl.className = 'aw-preview-title';
  const subtitleEl = doc.createElement('p');
  subtitleEl.className = 'aw-preview-subtitle';
  badge.appendChild(titleEl);
  badge.appendChild(subtitleEl);
  header.appendChild(badge);

  let closeBtn: HTMLButtonElement | null = null;
  if (safeOpts.closable) {
    closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-preview-btn';
    closeBtn.textContent = 'Close Preview (Esc)';
    header.appendChild(closeBtn);
  }
  stage.appendChild(header);
  root.appendChild(stage);

  const dock = doc.createElement('div');
  dock.className = 'aw-preview-dock';

  const statsEl = doc.createElement('div');
  statsEl.className = 'aw-preview-stats';
  dock.appendChild(statsEl);

  const controls = doc.createElement('div');
  controls.className = 'aw-preview-controls';

  const sliderWrap = doc.createElement('label');
  sliderWrap.className = 'aw-preview-slider-wrap';
  const sliderLabel = doc.createElement('span');
  const timeInput = doc.createElement('input');
  timeInput.type = 'range';
  timeInput.className = 'aw-preview-range';
  timeInput.min = '0';
  timeInput.max = '1000';
  timeInput.step = '1';
  timeInput.value = String(Math.round((((dayFraction % 1) + 1) % 1) * 1000));
  timeInput.setAttribute('aria-label', 'Ring local time of day');
  sliderWrap.appendChild(sliderLabel);
  sliderWrap.appendChild(timeInput);
  controls.appendChild(sliderWrap);

  const audioBtn = doc.createElement('button');
  audioBtn.type = 'button';
  audioBtn.className = 'aw-preview-btn';
  audioBtn.setAttribute('aria-pressed', 'false');
  audioBtn.textContent = 'Listen to Soundscape';
  controls.appendChild(audioBtn);

  const copyBtn = doc.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'aw-preview-btn';
  copyBtn.textContent = 'Copy Ring Link';
  controls.appendChild(copyBtn);

  const statusEl = doc.createElement('span');
  statusEl.className = 'aw-preview-status';
  statusEl.setAttribute('aria-live', 'polite');
  controls.appendChild(statusEl);

  dock.appendChild(controls);
  root.appendChild(dock);

  const host = safeOpts.container ?? doc.body;
  host?.appendChild(root);

  let data: RingworldPreviewData = buildPreviewData(currentSpec, {
    dayFraction,
    azimuthDeg,
    pos: currentPos,
    userAgent: safeOpts.userAgent ?? globalThis.navigator?.userAgent ?? '',
  });

  const redraw = (): void => {
    if (disposed) return;
    data = buildPreviewData(currentSpec, {
      dayFraction,
      azimuthDeg,
      pos: currentPos,
      userAgent: safeOpts.userAgent ?? globalThis.navigator?.userAgent ?? '',
    });

    const s = data.summary;
    titleEl.textContent = `${s.name} · ${s.ringClass.toUpperCase()} Ring`;
    subtitleEl.textContent = data.webGpuGuidance;
    sliderLabel.textContent = `Time ${formatClock(data.dayFraction)}`;

    while (statsEl.firstChild) statsEl.removeChild(statsEl.firstChild);
    const statLines = [
      `Radius ${s.radiusKm.toLocaleString()} km`,
      `Width ${s.widthKm.toLocaleString()} km`,
      `Gravity ${s.gravityG}g`,
      `Star ${s.starClass} (${s.lightKind})`,
      `Air: ${s.atmosphereLabel}`,
      `Ocean ${s.oceanPct}%`,
      `Bearing ${Math.round(data.azimuthDeg)}°`,
      data.landmarks.length > 0
        ? `Nearest: ${data.landmarks[0]?.kind} (${data.landmarks[0]?.distKm} km)`
        : 'Open horizon',
    ];
    for (const line of statLines) {
      const span = doc.createElement('span');
      span.textContent = line;
      statsEl.appendChild(span);
    }

    const rect =
      typeof stage.getBoundingClientRect === 'function'
        ? stage.getBoundingClientRect()
        : { width: 960, height: 480 };
    const w = Math.max(320, Math.round(rect.width || 960));
    const h = Math.max(200, Math.round(rect.height || 480));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    try {
      const ctx2d = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      if (ctx2d) renderPreviewHorizon(ctx2d, w, h, data);
    } catch {
      // Headless Node DOM mocks may not implement 2D context.
    }
  };

  let dragging = false;
  let lastX = 0;

  const onPointerDown = (e: PointerEvent): void => {
    dragging = true;
    lastX = e.clientX;
  };
  const onPointerMove = (e: PointerEvent): void => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    lastX = e.clientX;
    azimuthDeg = (((azimuthDeg - dx * 0.25) % 360) + 360) % 360;
    redraw();
  };
  const onPointerUp = (): void => {
    dragging = false;
  };
  const onStageKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      azimuthDeg = (((azimuthDeg - 10) % 360) + 360) % 360;
      redraw();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      azimuthDeg = (((azimuthDeg + 10) % 360) + 360) % 360;
      redraw();
    }
  };
  const onTimeInput = (): void => {
    const val = Number(timeInput.value);
    if (!Number.isFinite(val)) return;
    dayFraction = Math.max(0, Math.min(1, val / 1000));
    acoustic.setDayFraction(dayFraction);
    redraw();
  };
  const onAudioClick = (): void => {
    if (disposed) return;
    if (acoustic.playing) {
      try {
        acoustic.stop();
      } catch {
        // Isolate stop errors.
      }
      audioBtn.setAttribute('aria-pressed', 'false');
      audioBtn.textContent = 'Listen to Soundscape';
      statusEl.textContent = 'Soundscape paused.';
    } else {
      let startPromise: Promise<boolean>;
      try {
        startPromise = Promise.resolve(acoustic.start());
      } catch (err: unknown) {
        startPromise = Promise.reject(err);
      }
      void startPromise.then(
        (ok) => {
          if (disposed) return;
          audioBtn.setAttribute('aria-pressed', ok ? 'true' : 'false');
          audioBtn.textContent = ok ? 'Mute Soundscape' : 'Audio Unavailable';
          statusEl.textContent = ok ? 'Playing ring soundscape.' : 'Web Audio unavailable here.';
        },
        () => {
          if (disposed) return;
          audioBtn.setAttribute('aria-pressed', 'false');
          audioBtn.textContent = 'Audio Unavailable';
          statusEl.textContent = 'Web Audio unavailable here.';
        },
      );
    }
  };
  const onCopyClick = (): void => {
    if (disposed) return;
    let url = typeof safeOpts.shareUrl === 'string' ? safeOpts.shareUrl : '';
    if (!url) {
      try {
        url = globalThis.location?.href ?? '';
      } catch {
        url = '';
      }
    }
    const clip = globalThis.navigator?.clipboard;
    if (url && clip && typeof clip.writeText === 'function') {
      try {
        void Promise.resolve(clip.writeText(url)).then(
          () => {
            if (!disposed) statusEl.textContent = 'Ring link copied!';
          },
          () => {
            if (!disposed) statusEl.textContent = 'Copy from address bar.';
          },
        );
      } catch {
        if (!disposed) statusEl.textContent = 'Copy from address bar.';
      }
    } else {
      statusEl.textContent = 'Copy link from your address bar.';
    }
  };
  const onCloseClick = (): void => {
    controller.stop();
    try {
      safeOpts.onClose?.();
    } catch {
      // Isolate user onClose callback errors.
    }
  };
  const onWindowKeyDown = (e: KeyboardEvent): void => {
    if (disposed || !safeOpts.closable) return;
    if (!e || e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return;
    if (e.key !== 'Escape') return;
    if (isEditableEscapeTarget(e, doc)) return;
    e.preventDefault?.();
    onCloseClick();
  };
  const onResize = (): void => {
    redraw();
  };

  const safeRun = (fn: () => void): void => {
    try {
      fn();
    } catch {
      // Isolate DOM/global listener errors.
    }
  };

  safeRun(() => stage.addEventListener('pointerdown', onPointerDown));
  safeRun(() => globalThis.addEventListener?.('pointermove', onPointerMove));
  safeRun(() => globalThis.addEventListener?.('pointerup', onPointerUp));
  safeRun(() => stage.addEventListener('keydown', onStageKeyDown));
  safeRun(() => timeInput.addEventListener('input', onTimeInput));
  safeRun(() => audioBtn.addEventListener('click', onAudioClick));
  safeRun(() => copyBtn.addEventListener('click', onCopyClick));
  safeRun(() => closeBtn?.addEventListener('click', onCloseClick));
  safeRun(() => globalThis.addEventListener?.('keydown', onWindowKeyDown, true));
  safeRun(() => globalThis.addEventListener?.('resize', onResize));

  redraw();
  try {
    obs.event('fallback.preview.mount', {
      ringClass: data.summary.ringClass,
      closable: Boolean(safeOpts.closable),
    });
  } catch {
    // Isolate telemetry errors.
  }

  const controller: PreviewFallbackController = {
    element: root,
    get active(): boolean {
      return active;
    },
    setRing(spec: RingSpec, pos?: RingPos): void {
      if (disposed || !spec || typeof spec !== 'object' || Array.isArray(spec)) return;
      currentSpec = spec;
      if (pos) currentPos = pos;
      const wasPlaying = acoustic.playing;
      safeRun(() => acoustic.dispose());
      acoustic = makeAcoustic(currentSpec);
      if (wasPlaying) {
        void Promise.resolve()
          .then(() => acoustic.start())
          .catch(() => {});
      }
      redraw();
    },
    setDayFraction(df: number): void {
      if (disposed || typeof df !== 'number' || !Number.isFinite(df)) return;
      dayFraction = ((df % 1) + 1) % 1;
      timeInput.value = String(Math.round(dayFraction * 1000));
      safeRun(() => acoustic.setDayFraction(dayFraction));
      redraw();
    },
    setAzimuthDeg(deg: number): void {
      if (disposed || typeof deg !== 'number' || !Number.isFinite(deg)) return;
      azimuthDeg = ((deg % 360) + 360) % 360;
      redraw();
    },
    getData(): RingworldPreviewData {
      return data;
    },
    stop(): void {
      if (disposed) return;
      disposed = true;
      active = false;
      safeRun(() => acoustic.dispose());
      safeRun(() => stage.removeEventListener('pointerdown', onPointerDown));
      safeRun(() => globalThis.removeEventListener?.('pointermove', onPointerMove));
      safeRun(() => globalThis.removeEventListener?.('pointerup', onPointerUp));
      safeRun(() => stage.removeEventListener('keydown', onStageKeyDown));
      safeRun(() => timeInput.removeEventListener('input', onTimeInput));
      safeRun(() => audioBtn.removeEventListener('click', onAudioClick));
      safeRun(() => copyBtn.removeEventListener('click', onCopyClick));
      safeRun(() => closeBtn?.removeEventListener('click', onCloseClick));
      safeRun(() => globalThis.removeEventListener?.('keydown', onWindowKeyDown, true));
      safeRun(() => globalThis.removeEventListener?.('resize', onResize));
      safeRun(() => root.remove());
      if (styleAcquired) {
        styleAcquired = false;
        releaseStyle(doc);
      }
    },
  };

  return controller;
}

/** Attaches the Interactive Ringworld Preview & Acoustic Postcard overlay to a live `App` (`?flags=preview-fallback`). */
export function attachPreviewFallback(app: App): PreviewFallbackController | null {
  if (!app?.spec) return null;
  let offRing: (() => void) | undefined;
  const detachRing = (): void => {
    const fn = offRing;
    offRing = undefined;
    try {
      fn?.();
    } catch {
      // Isolate ring-change unsubscribe errors.
    }
  };
  const ctrl = mountPreviewFallback({
    spec: app.spec,
    closable: true,
    onClose: detachRing,
  });
  try {
    offRing = app.onRingChange?.((next) => {
      if (next?.spec) ctrl.setRing(next.spec);
    });
  } catch {
    offRing = undefined;
  }
  const origStop = ctrl.stop.bind(ctrl);
  return {
    element: ctrl.element,
    get active(): boolean {
      return ctrl.active;
    },
    setRing: ctrl.setRing.bind(ctrl),
    setDayFraction: ctrl.setDayFraction.bind(ctrl),
    setAzimuthDeg: ctrl.setAzimuthDeg.bind(ctrl),
    getData: ctrl.getData.bind(ctrl),
    stop(): void {
      detachRing();
      origStop();
    },
  };
}

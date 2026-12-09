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

const PREVIEW_CSS = `
.aw-preview-fallback {
  position: fixed;
  inset: 0;
  z-index: 42;
  display: flex;
  flex-direction: column;
  background: #080d18;
  color: #edf4ff;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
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
  max-width: min(460px, calc(100vw - 96px));
  backdrop-filter: blur(8px);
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
@media (forced-colors: active) {
  .aw-preview-badge, .aw-preview-btn, .aw-preview-dock {
    border: 1px solid ButtonText;
    background: Canvas;
    color: CanvasText;
  }
}
`;

function ensureStyle(doc: Document): void {
  if (doc.getElementById(PREVIEW_FALLBACK_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = PREVIEW_FALLBACK_STYLE_ID;
  style.textContent = PREVIEW_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
}

function formatClock(dayFraction: number): string {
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
  const doc = opts.container?.ownerDocument ?? globalThis.document;
  ensureStyle(doc);

  let currentSpec = opts.spec;
  let currentPos = opts.pos;
  let dayFraction =
    opts.dayFraction !== undefined && Number.isFinite(opts.dayFraction) ? opts.dayFraction : 0.38;
  let azimuthDeg =
    opts.azimuthDeg !== undefined && Number.isFinite(opts.azimuthDeg) ? opts.azimuthDeg : 0;
  let disposed = false;
  let active = true;

  let acoustic: PreviewAcousticPlayer =
    typeof opts.createAcousticPlayer === 'function'
      ? opts.createAcousticPlayer(currentSpec)
      : createPreviewAcousticPlayer(currentSpec);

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
  if (opts.closable) {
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

  const host = opts.container ?? doc.body;
  host?.appendChild(root);

  let data: RingworldPreviewData = buildPreviewData(currentSpec, {
    dayFraction,
    azimuthDeg,
    pos: currentPos,
    userAgent: opts.userAgent ?? globalThis.navigator?.userAgent ?? '',
  });

  const redraw = (): void => {
    if (disposed) return;
    data = buildPreviewData(currentSpec, {
      dayFraction,
      azimuthDeg,
      pos: currentPos,
      userAgent: opts.userAgent ?? globalThis.navigator?.userAgent ?? '',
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
    if (acoustic.playing) {
      acoustic.stop();
      audioBtn.setAttribute('aria-pressed', 'false');
      audioBtn.textContent = 'Listen to Soundscape';
      statusEl.textContent = 'Soundscape paused.';
    } else {
      void acoustic.start().then((ok) => {
        if (disposed) return;
        audioBtn.setAttribute('aria-pressed', ok ? 'true' : 'false');
        audioBtn.textContent = ok ? 'Mute Soundscape' : 'Audio Unavailable';
        statusEl.textContent = ok ? 'Playing ring soundscape.' : 'Web Audio unavailable here.';
      });
    }
  };
  const onCopyClick = (): void => {
    const url = opts.shareUrl ?? globalThis.location?.href ?? '';
    const clip = globalThis.navigator?.clipboard;
    if (url && clip && typeof clip.writeText === 'function') {
      void clip.writeText(url).then(
        () => {
          if (!disposed) statusEl.textContent = 'Ring link copied!';
        },
        () => {
          if (!disposed) statusEl.textContent = 'Copy from address bar.';
        },
      );
    } else {
      statusEl.textContent = 'Copy link from your address bar.';
    }
  };
  const onCloseClick = (): void => {
    controller.stop();
    opts.onClose?.();
  };
  const onWindowKeyDown = (e: KeyboardEvent): void => {
    if (opts.closable && e.key === 'Escape') {
      e.preventDefault();
      onCloseClick();
    }
  };
  const onResize = (): void => {
    redraw();
  };

  stage.addEventListener('pointerdown', onPointerDown);
  globalThis.addEventListener?.('pointermove', onPointerMove);
  globalThis.addEventListener?.('pointerup', onPointerUp);
  stage.addEventListener('keydown', onStageKeyDown);
  timeInput.addEventListener('input', onTimeInput);
  audioBtn.addEventListener('click', onAudioClick);
  copyBtn.addEventListener('click', onCopyClick);
  closeBtn?.addEventListener('click', onCloseClick);
  globalThis.addEventListener?.('keydown', onWindowKeyDown, true);
  globalThis.addEventListener?.('resize', onResize);

  redraw();
  try {
    obs.event('fallback.preview.mount', {
      ringClass: data.summary.ringClass,
      closable: Boolean(opts.closable),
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
      if (disposed) return;
      currentSpec = spec;
      if (pos) currentPos = pos;
      const wasPlaying = acoustic.playing;
      acoustic.dispose();
      acoustic =
        typeof opts.createAcousticPlayer === 'function'
          ? opts.createAcousticPlayer(currentSpec)
          : createPreviewAcousticPlayer(currentSpec);
      if (wasPlaying) {
        void acoustic.start();
      }
      redraw();
    },
    setDayFraction(df: number): void {
      if (disposed || !Number.isFinite(df)) return;
      dayFraction = ((df % 1) + 1) % 1;
      timeInput.value = String(Math.round(dayFraction * 1000));
      acoustic.setDayFraction(dayFraction);
      redraw();
    },
    setAzimuthDeg(deg: number): void {
      if (disposed || !Number.isFinite(deg)) return;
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
      acoustic.dispose();
      stage.removeEventListener('pointerdown', onPointerDown);
      globalThis.removeEventListener?.('pointermove', onPointerMove);
      globalThis.removeEventListener?.('pointerup', onPointerUp);
      stage.removeEventListener('keydown', onStageKeyDown);
      timeInput.removeEventListener('input', onTimeInput);
      audioBtn.removeEventListener('click', onAudioClick);
      copyBtn.removeEventListener('click', onCopyClick);
      closeBtn?.removeEventListener('click', onCloseClick);
      globalThis.removeEventListener?.('keydown', onWindowKeyDown, true);
      globalThis.removeEventListener?.('resize', onResize);
      root.remove();
    },
  };

  return controller;
}

/** Attaches the Interactive Ringworld Preview & Acoustic Postcard overlay to a live `App` (`?flags=preview-fallback`). */
export function attachPreviewFallback(app: App): PreviewFallbackController | null {
  if (!app?.spec) return null;
  let offRing: (() => void) | undefined;
  const ctrl = mountPreviewFallback({
    spec: app.spec,
    closable: true,
    onClose: () => {
      offRing?.();
      offRing = undefined;
    },
  });
  offRing = app.onRingChange?.((next) => {
    if (next?.spec) ctrl.setRing(next.spec);
  });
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
      offRing?.();
      offRing = undefined;
      origStop();
    },
  };
}

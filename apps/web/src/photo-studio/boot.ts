// Lazy-loaded Cinematic Photo Studio & Postcard Capture controller (`?flags=photo-studio`, v4).
// `#5106`-clean: zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`.
import { PROTOCOL_VERSION } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { addressPath } from '../base-path.ts';
import {
  attachPhotoStudioClipCapture,
  type ChromeCapsTriggerHandle,
} from '../chrome-caps/ui-triggers.ts';
import type { ClipCaptureCanvasLike } from '../clip-capture/types.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { type CapturedFrame, captureCanvasFrame } from '../postcard/capture.ts';
import {
  createWorkerFrameCapture,
  type WorkerFrameCaptureHandle,
} from '../postcard/worker-capture.ts';
import { addressFromView, timeForT } from '../world.ts';
import {
  applyPhotoStudioContextUpdate,
  getPhotoStudioContextBadges,
  PHOTO_STUDIO_CONTEXT_EVENTS,
  type PhotoStudioContextTag,
  parsePhotoStudioContextEvent,
  prunePhotoStudioContextTags,
  resolveOptionBStripBadge,
} from './context-stamps.ts';
import {
  buildPostcardStamp,
  composeStudioPostcardCanvas,
  computeLetterboxCrop,
  formatShotMetadataCard,
  GOLDEN_SPIRAL_DIVIDERS,
  GOLDEN_SPIRAL_PATH_D,
  GOLDEN_SPIRAL_VIEWBOX,
  HORIZON_CROSSHAIR_LINES,
  HORIZON_CROSSHAIR_RING_R,
  isSharedWorldPath,
  PHOTO_STUDIO_ASPECTS,
  PHOTO_STUDIO_EVENT,
  PHOTO_STUDIO_GUIDES,
  PHOTO_STUDIO_HOTKEY,
  PHOTO_STUDIO_LIGHTING_PRESETS,
  type PhotoStudioAspect,
  type PhotoStudioGuide,
  type PhotoStudioLightingId,
  type PhotoStudioState,
  type PostcardStampMeta,
  RULE_OF_THIRDS_LINES,
  resolvePhotoStudioOrigin,
  shouldIgnorePhotoStudioHotkey,
} from './model.ts';

const STYLE_ID = 'aw-photo-studio-style';
const PANEL_ID = 'aw-photo-studio-toolbar';
const SVG_NS = 'http://www.w3.org/2000/svg';
const COPY_FEEDBACK_MS = 2600;

const styleRefCounts = new WeakMap<Document, number>();

export const PHOTO_STUDIO_CSS = `
.aw-ps-stage {
  position: fixed;
  inset: 0;
  z-index: var(--aw-z-hud-world, 9);
  pointer-events: none;
  overflow: hidden;
}
.aw-ps-stage[hidden] {
  display: none;
}
.aw-ps-bar {
  position: absolute;
  background: rgba(6, 10, 16, 0.78);
  pointer-events: none;
}
.aw-ps-bar--top {
  top: 0;
  left: 0;
  right: 0;
  height: 0;
}
.aw-ps-bar--bottom {
  bottom: 0;
  left: 0;
  right: 0;
  height: 0;
}
.aw-ps-bar--left {
  top: 0;
  bottom: 0;
  left: 0;
  width: 0;
}
.aw-ps-bar--right {
  top: 0;
  bottom: 0;
  right: 0;
  width: 0;
}
.aw-ps-guide-frame {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.aw-ps-guide-svg {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.aw-ps-guide-svg[hidden] {
  display: none;
}
.aw-ps-dock {
  box-sizing: border-box;
  position: fixed;
  bottom: 14px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  color: #edf6ff;
  pointer-events: auto;
}
.aw-ps-dock[data-open="true"],
.aw-ps-dock:has([data-open="true"]),
.aw-ps-dock:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-ps-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.42);
  background: rgba(10, 16, 24, 0.9);
  color: #edf6ff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  backdrop-filter: blur(8px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.34);
}
.aw-ps-trigger:hover,
.aw-ps-trigger:focus-visible {
  background: rgba(24, 38, 56, 0.96);
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
.aw-ps-panel {
  box-sizing: border-box;
  width: min(520px, calc(100vw - 24px));
  max-height: min(62dvh, calc(100dvh - 160px));
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 12px;
  border-radius: 14px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: rgba(10, 16, 24, 0.94);
  backdrop-filter: blur(12px);
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.5);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.aw-ps-panel[hidden] {
  display: none;
}
.aw-ps-stamp-preview {
  padding: 5px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.24);
  background: #121d2b;
  color: #d8e6f5;
  font-size: 11px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.aw-ps-context-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.aw-ps-context-bar[hidden] {
  display: none;
}
.aw-ps-context-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(148, 210, 255, 0.36);
  background: #142233;
  color: #e6f4ff;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.3;
}
.aw-ps-context-tag[hidden] {
  display: none;
}
.aw-ps-context-tag[data-ps-strip-badge="land"] {
  border-color: rgba(63, 212, 144, 0.55);
  background: #0d2b22;
  color: #c8f9e4;
}
.aw-ps-context-tag[data-ps-strip-badge="window"] {
  border-color: rgba(92, 225, 255, 0.55);
  background: #0b2638;
  color: #d4f4ff;
}
.aw-ps-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-ps-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: #edf6ff;
}
.aw-ps-close {
  appearance: none;
  padding: 3px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.32);
  background: rgba(24, 36, 52, 0.84);
  color: #edf6ff;
  font: inherit;
  cursor: pointer;
}
.aw-ps-close:hover,
.aw-ps-close:focus-visible {
  background: rgba(40, 62, 88, 0.95);
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-ps-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.aw-ps-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #9fd0ff;
}
.aw-ps-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-ps-btn {
  appearance: none;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.28);
  background: rgba(24, 36, 52, 0.8);
  color: #edf6ff;
  font: inherit;
  cursor: pointer;
}
.aw-ps-btn:hover:not(:disabled),
.aw-ps-btn:focus-visible {
  background: rgba(38, 60, 86, 0.96);
  border-color: #8cd2ff;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-ps-btn[aria-pressed="true"] {
  border-color: #7be0c3;
  background: #7be0c3;
  color: #071620;
  font-weight: 700;
}
.aw-ps-btn:disabled {
  opacity: 0.52;
  cursor: not-allowed;
}
.aw-ps-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 2px;
}
.aw-ps-switch {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.28);
  background: rgba(24, 36, 52, 0.84);
  color: #edf6ff;
  font: inherit;
  cursor: pointer;
}
.aw-ps-switch:hover,
.aw-ps-switch:focus-visible {
  border-color: #8cd2ff;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-ps-badge {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  background: #1c2a3a;
  color: #d8e6f5;
}
.aw-ps-switch[aria-checked="true"] .aw-ps-badge {
  background: #7be0c3;
  color: #071620;
}
.aw-ps-primary {
  appearance: none;
  padding: 7px 14px;
  border-radius: 9px;
  border: 1px solid #7be0c3;
  background: #7be0c3;
  color: #071620;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
.aw-ps-primary:hover,
.aw-ps-primary:focus-visible {
  background: #9ef0d8;
  outline: 2px solid #edf6ff;
  outline-offset: 2px;
}
.aw-ps-secondary {
  appearance: none;
  padding: 7px 12px;
  border-radius: 9px;
  border: 1px solid #38bdf8;
  background: #075985;
  color: #f8fafc;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
.aw-ps-secondary:hover,
.aw-ps-secondary:focus-visible {
  background: #0369a1;
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
.aw-ps-note,
.aw-ps-status {
  font-size: 11px;
  color: #c4dcf2;
  overflow-wrap: anywhere;
}
@media (max-width: 600px) {
  .aw-ps-panel {
    width: calc(100dvw - 16px);
    max-width: calc(100dvw - 16px);
    padding: 10px;
  }
  .aw-ps-trigger,
  .aw-ps-btn,
  .aw-ps-close,
  .aw-ps-switch,
  .aw-ps-primary,
  .aw-ps-secondary {
    min-height: 36px;
  }
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-ps-dock {
  bottom: 64px;
}
:where(body:has(.aw-toast.aw-show)) .aw-ps-dock {
  bottom: 68px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty)):has(.aw-toast.aw-show)) .aw-ps-dock {
  bottom: 112px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-ps-dock {
  bottom: 116px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-ps-dock {
  bottom: 152px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-ps-dock {
  bottom: 162px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-ps-dock {
  bottom: 198px;
}
:where(body:has(.aw-oneill-pill:not([hidden]), .aw-first-light:not([hidden]))) .aw-ps-panel {
  max-height: min(58dvh, calc(100dvh - 220px));
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty), .aw-toast.aw-show)) .aw-ps-panel {
  max-height: min(56dvh, calc(100dvh - 260px));
}
:where(body:has(.aw-oneill-pill:not([hidden]), .aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]):not(:empty), .aw-toast.aw-show)) .aw-ps-panel {
  max-height: min(50dvh, calc(100dvh - 360px));
}
html.aw-clean .aw-ps-dock,
body.aw-clean .aw-ps-dock,
body:has(.aw-ui.aw-clean) .aw-ps-dock,
.aw-clean .aw-ps-dock,
html.aw-clean .aw-ps-stage,
body.aw-clean .aw-ps-stage,
body:has(.aw-ui.aw-clean) .aw-ps-stage,
.aw-clean .aw-ps-stage {
  display: none;
}
@media (forced-colors: active) {
  .aw-ps-panel,
  .aw-ps-stamp-preview,
  .aw-ps-badge,
  .aw-ps-context-tag,
  .aw-ps-context-tag[data-ps-strip-badge="land"],
  .aw-ps-context-tag[data-ps-strip-badge="window"] {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-ps-title,
  .aw-ps-label,
  .aw-ps-note,
  .aw-ps-status {
    color: inherit;
  }
  .aw-ps-trigger,
  .aw-ps-trigger:hover:not(:disabled),
  .aw-ps-btn,
  .aw-ps-btn:hover:not(:disabled),
  .aw-ps-switch,
  .aw-ps-switch:hover:not(:disabled),
  .aw-ps-secondary,
  .aw-ps-secondary:hover:not(:disabled),
  .aw-ps-close,
  .aw-ps-close:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ps-trigger:hover:not(:disabled),
  .aw-ps-btn:hover:not(:disabled),
  .aw-ps-switch:hover:not(:disabled),
  .aw-ps-secondary:hover:not(:disabled),
  .aw-ps-close:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-ps-trigger:disabled,
  .aw-ps-trigger:disabled:hover,
  .aw-ps-btn:disabled,
  .aw-ps-btn:disabled:hover,
  .aw-ps-switch:disabled,
  .aw-ps-switch:disabled:hover,
  .aw-ps-primary:disabled,
  .aw-ps-primary:disabled:hover,
  .aw-ps-secondary:disabled,
  .aw-ps-secondary:disabled:hover,
  .aw-ps-close:disabled,
  .aw-ps-close:disabled:hover {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ps-btn[aria-pressed="true"],
  .aw-ps-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-ps-btn[aria-pressed="true"]:focus-visible,
  .aw-ps-switch[aria-checked="true"] .aw-ps-badge,
  .aw-ps-primary,
  .aw-ps-primary:hover:not(:disabled),
  .aw-ps-primary:focus-visible {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ps-trigger:focus-visible,
  .aw-ps-btn:focus-visible,
  .aw-ps-switch:focus-visible,
  .aw-ps-primary:focus-visible,
  .aw-ps-secondary:focus-visible,
  .aw-ps-close:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-ps-trigger,
  .aw-ps-btn,
  .aw-ps-switch,
  .aw-ps-primary,
  .aw-ps-secondary,
  .aw-ps-close {
    transition: none;
  }
}
`;

export interface PhotoStudioExportResult {
  readonly canvas: HTMLCanvasElement;
  readonly filename: string;
  readonly stamp: PostcardStampMeta;
  readonly width: number;
  readonly height: number;
}

export interface PhotoStudioController {
  readonly state: PhotoStudioState;
  setOpen(open: boolean): void;
  setGuide(guide: PhotoStudioGuide): void;
  setAspect(aspect: PhotoStudioAspect): void;
  setLighting(presetId: PhotoStudioLightingId): boolean;
  setStampEnabled(enabled: boolean): void;
  getContextBadges(): readonly string[];
  getPostcardStamp(): PostcardStampMeta;
  getShotCardText(): string;
  capturePostcard(): Promise<PhotoStudioExportResult | null>;
  copyShotCard(): Promise<string | null>;
  stop(): void;
}

export interface AttachPhotoStudioOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly captureFrame?: () => Promise<CapturedFrame>;
  readonly onExport?: (result: PhotoStudioExportResult) => void;
  readonly copyText?: (text: string) => Promise<void>;
  readonly nowMs?: () => number;
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate DOM, channel, or download exceptions.
  }
}

function isAriaEditableRole(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as { getAttribute?: (name: string) => string | null };
  if (typeof el.getAttribute !== 'function') return false;
  try {
    const role = el.getAttribute('role');
    return role === 'textbox' || role === 'searchbox' || role === 'combobox';
  } catch {
    return false;
  }
}

function isPhotoStudioEditableNode(node: unknown): boolean {
  try {
    return isEditableKeyTarget(node as EventTarget | null | undefined) || isAriaEditableRole(node);
  } catch {
    return false;
  }
}

function isPhotoStudioEditableEvent(ev: KeyboardEvent, doc: Document | null | undefined): boolean {
  if (isPhotoStudioEditableNode(ev.target)) return true;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      for (let i = 0; i < path.length; i++) {
        if (isPhotoStudioEditableNode(path[i])) return true;
      }
    } catch {
      // Ignore synthetic composedPath failures.
    }
  }
  if (doc) {
    try {
      if (isPhotoStudioEditableNode(doc.activeElement)) return true;
    } catch {
      // Ignore inaccessible activeElement in synthetic documents.
    }
  }
  return false;
}

function hasPhotoStudioOpenModal(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') != null;
  } catch {
    return false;
  }
}

function isPhotoStudioCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore classList errors on minimal stubs.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore body classList errors on minimal stubs.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Ignore querySelector errors on minimal stubs.
    }
  }
  return false;
}

function shouldHandlePhotoStudioEscape(
  ev: KeyboardEvent,
  doc: Document | null | undefined,
): boolean {
  if (!ev || !doc) return false;
  if (ev.code !== 'Escape') return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.altKey || ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (isPhotoStudioEditableEvent(ev, doc)) return false;
  if (hasPhotoStudioOpenModal(doc)) return false;
  if (isPhotoStudioCleanViewActive(doc)) return false;
  return true;
}

function acquireStyle(doc: Document): () => void {
  if (!doc?.head || typeof doc.createElement !== 'function') return () => {};
  let owned = false;
  try {
    const prev = styleRefCounts.get(doc) ?? 0;
    styleRefCounts.set(doc, prev + 1);
    owned = true;
    const existing = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
    if (!existing) {
      const style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = PHOTO_STUDIO_CSS;
      doc.head.appendChild(style);
    }
  } catch {
    // Ignore style failures on minimal stubs.
  }
  return () => {
    if (!owned) return;
    owned = false;
    try {
      const next = Math.max(0, (styleRefCounts.get(doc) ?? 1) - 1);
      if (next === 0) {
        styleRefCounts.delete(doc);
        const el = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
        el?.remove?.();
      } else {
        styleRefCounts.set(doc, next);
      }
    } catch {
      // Ignore cleanup failures.
    }
  };
}

function createSvgEl(doc: Document, tag: string, attrs: Record<string, string | number>): Element {
  const el =
    typeof doc.createElementNS === 'function'
      ? doc.createElementNS(SVG_NS, tag)
      : doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function setSvgVisibility(svg: Element, visible: boolean): void {
  if (visible) {
    svg.removeAttribute('hidden');
    svg.removeAttribute('display');
  } else {
    svg.setAttribute('hidden', '');
    svg.setAttribute('display', 'none');
  }
}

function buildRuleOfThirdsSvg(doc: Document): Element {
  const svg = createSvgEl(doc, 'svg', {
    class: 'aw-ps-guide-svg',
    viewBox: '0 0 1000 1000',
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
    'data-guide-svg': 'thirds',
  });
  for (const line of RULE_OF_THIRDS_LINES) {
    svg.appendChild(
      createSvgEl(doc, 'line', {
        x1: line.x1,
        y1: line.y1,
        x2: line.x2,
        y2: line.y2,
        stroke: 'rgba(237, 246, 255, 0.58)',
        'stroke-width': 2,
        'vector-effect': 'non-scaling-stroke',
      }),
    );
  }
  setSvgVisibility(svg, false);
  return svg;
}

function buildGoldenSpiralSvg(doc: Document): Element {
  const svg = createSvgEl(doc, 'svg', {
    class: 'aw-ps-guide-svg',
    viewBox: GOLDEN_SPIRAL_VIEWBOX,
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
    'data-guide-svg': 'golden-spiral',
  });
  for (const d of GOLDEN_SPIRAL_DIVIDERS) {
    svg.appendChild(
      createSvgEl(doc, 'line', {
        x1: d.x1,
        y1: d.y1,
        x2: d.x2,
        y2: d.y2,
        stroke: 'rgba(237, 246, 255, 0.34)',
        'stroke-width': 1.5,
        'vector-effect': 'non-scaling-stroke',
      }),
    );
  }
  svg.appendChild(
    createSvgEl(doc, 'path', {
      d: GOLDEN_SPIRAL_PATH_D,
      fill: 'none',
      stroke: 'rgba(123, 224, 195, 0.85)',
      'stroke-width': 2.5,
      'vector-effect': 'non-scaling-stroke',
    }),
  );
  setSvgVisibility(svg, false);
  return svg;
}

function buildHorizonCrosshairSvg(doc: Document): Element {
  const svg = createSvgEl(doc, 'svg', {
    class: 'aw-ps-guide-svg',
    viewBox: '0 0 1000 1000',
    preserveAspectRatio: 'xMidYMid meet',
    'aria-hidden': 'true',
    'data-guide-svg': 'horizon-crosshair',
  });
  for (const line of HORIZON_CROSSHAIR_LINES) {
    svg.appendChild(
      createSvgEl(doc, 'line', {
        x1: line.x1,
        y1: line.y1,
        x2: line.x2,
        y2: line.y2,
        stroke: 'rgba(237, 246, 255, 0.62)',
        'stroke-width': 1.8,
        'vector-effect': 'non-scaling-stroke',
      }),
    );
  }
  svg.appendChild(
    createSvgEl(doc, 'circle', {
      cx: 500,
      cy: 500,
      r: HORIZON_CROSSHAIR_RING_R,
      fill: 'none',
      stroke: 'rgba(123, 224, 195, 0.82)',
      'stroke-width': 2,
      'vector-effect': 'non-scaling-stroke',
    }),
  );
  setSvgVisibility(svg, false);
  return svg;
}

function triggerCanvasPngDownload(
  doc: Document,
  canvas: HTMLCanvasElement,
  filename: string,
): void {
  if (typeof canvas.toBlob !== 'function' || typeof URL?.createObjectURL !== 'function') return;
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    try {
      const a = doc.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
    } finally {
      setTimeout(() => safeCall(() => URL.revokeObjectURL(url)), 1500);
    }
  }, 'image/png');
}

interface StudioDom {
  readonly stage: HTMLElement;
  readonly barTop: HTMLElement;
  readonly barBottom: HTMLElement;
  readonly barLeft: HTMLElement;
  readonly barRight: HTMLElement;
  readonly guideFrame: HTMLElement;
  readonly thirdsSvg: Element;
  readonly spiralSvg: Element;
  readonly crosshairSvg: Element;
  readonly dock: HTMLElement;
  readonly trigger: HTMLButtonElement;
  readonly panel: HTMLElement;
  readonly stampPreviewEl: HTMLElement;
  readonly contextBarEl: HTMLElement;
  readonly stripBadgeEl: HTMLElement;
  readonly shelterChipEl: HTMLElement;
  readonly faunaChipEl: HTMLElement;
  readonly flightChipEl: HTMLElement;
  readonly copyShotBtn: HTMLButtonElement;
  readonly actionsEl: HTMLElement;
  readonly statusEl: HTMLElement;
  readonly stampBtn: HTMLButtonElement;
  readonly stampBadge: HTMLElement;
  readonly guideBtns: Map<PhotoStudioGuide, HTMLButtonElement>;
  readonly aspectBtns: Map<PhotoStudioAspect, HTMLButtonElement>;
  readonly lightingBtns: Map<PhotoStudioLightingId, HTMLButtonElement>;
  readonly remove: () => void;
}

function mountStudioDom(
  doc: Document,
  sharedWorld: boolean,
  handlers: {
    onToggleOpen: () => void;
    onClose: () => void;
    onGuide: (g: PhotoStudioGuide) => void;
    onAspect: (a: PhotoStudioAspect) => void;
    onLighting: (l: PhotoStudioLightingId) => void;
    onToggleStamp: () => void;
    onCopyShotCard: () => void;
    onCapture: () => void;
  },
): StudioDom | null {
  if (!doc?.body || typeof doc.createElement !== 'function') return null;
  try {
    const releaseStyle = acquireStyle(doc);
    const removers: Array<() => void> = [];

    // 1. Overlay stage (guides + letterbox bars; strictly pointer-events: none, excluded from PNGs)
    const stage = doc.createElement('div');
    stage.className = 'aw-ps-stage';
    stage.dataset.overlay = 'photo-studio';
    stage.hidden = true;

    const barTop = doc.createElement('div');
    barTop.className = 'aw-ps-bar aw-ps-bar--top';
    const barBottom = doc.createElement('div');
    barBottom.className = 'aw-ps-bar aw-ps-bar--bottom';
    const barLeft = doc.createElement('div');
    barLeft.className = 'aw-ps-bar aw-ps-bar--left';
    const barRight = doc.createElement('div');
    barRight.className = 'aw-ps-bar aw-ps-bar--right';

    const guideFrame = doc.createElement('div');
    guideFrame.className = 'aw-ps-guide-frame';
    const thirdsSvg = buildRuleOfThirdsSvg(doc);
    const spiralSvg = buildGoldenSpiralSvg(doc);
    const crosshairSvg = buildHorizonCrosshairSvg(doc);
    guideFrame.appendChild(thirdsSvg);
    guideFrame.appendChild(spiralSvg);
    guideFrame.appendChild(crosshairSvg);

    stage.appendChild(barTop);
    stage.appendChild(barBottom);
    stage.appendChild(barLeft);
    stage.appendChild(barRight);
    stage.appendChild(guideFrame);

    // 2. Bottom-center accessible dock
    const dock = doc.createElement('div');
    dock.className = 'aw-ps-dock';
    dock.dataset.panel = 'photo-studio';

    const panel = doc.createElement('div');
    panel.id = PANEL_ID;
    panel.className = 'aw-ps-panel';
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', 'Photo Studio');
    panel.hidden = true;

    const head = doc.createElement('div');
    head.className = 'aw-ps-head';
    const title = doc.createElement('h3');
    title.className = 'aw-ps-title';
    title.textContent = 'Photo Studio & Postcard Capture';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-ps-close';
    closeBtn.setAttribute('aria-label', 'Close Photo Studio');
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', handlers.onClose);
    removers.push(() => closeBtn.removeEventListener('click', handlers.onClose));
    head.appendChild(title);
    head.appendChild(closeBtn);
    panel.appendChild(head);

    const stampPreviewEl = doc.createElement('div');
    stampPreviewEl.className = 'aw-ps-stamp-preview';
    stampPreviewEl.dataset.psStampPreview = 'true';
    stampPreviewEl.textContent = 'Open Ringworld · Ring Continents · 0 m AGL · Hdg 000° N';
    panel.appendChild(stampPreviewEl);

    const contextBarEl = doc.createElement('div');
    contextBarEl.className = 'aw-ps-context-bar';
    contextBarEl.dataset.psContextBar = 'true';
    contextBarEl.hidden = true;

    const stripBadgeEl = doc.createElement('span');
    stripBadgeEl.className = 'aw-ps-context-tag';
    stripBadgeEl.hidden = true;

    const shelterChipEl = doc.createElement('span');
    shelterChipEl.className = 'aw-ps-context-tag';
    shelterChipEl.dataset.psContextChip = 'shelter';
    shelterChipEl.hidden = true;

    const faunaChipEl = doc.createElement('span');
    faunaChipEl.className = 'aw-ps-context-tag';
    faunaChipEl.dataset.psContextChip = 'fauna';
    faunaChipEl.hidden = true;

    const flightChipEl = doc.createElement('span');
    flightChipEl.className = 'aw-ps-context-tag';
    flightChipEl.dataset.psContextChip = 'flight';
    flightChipEl.hidden = true;

    contextBarEl.appendChild(stripBadgeEl);
    contextBarEl.appendChild(shelterChipEl);
    contextBarEl.appendChild(faunaChipEl);
    contextBarEl.appendChild(flightChipEl);
    panel.appendChild(contextBarEl);

    // Guide controls
    const guideGroup = doc.createElement('div');
    guideGroup.className = 'aw-ps-group';
    const guideLabel = doc.createElement('span');
    guideLabel.className = 'aw-ps-label';
    guideLabel.textContent = 'Composition Guide (excluded from PNG)';
    const guideRow = doc.createElement('div');
    guideRow.className = 'aw-ps-row';
    guideRow.setAttribute('role', 'group');
    guideRow.setAttribute('aria-label', 'Composition guide');
    const guideBtns = new Map<PhotoStudioGuide, HTMLButtonElement>();
    for (const g of PHOTO_STUDIO_GUIDES) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-ps-btn';
      btn.dataset.guide = g.id;
      btn.setAttribute('aria-pressed', g.id === 'off' ? 'true' : 'false');
      btn.textContent = g.label;
      const fn = () => handlers.onGuide(g.id);
      btn.addEventListener('click', fn);
      removers.push(() => btn.removeEventListener('click', fn));
      guideBtns.set(g.id, btn);
      guideRow.appendChild(btn);
    }
    guideGroup.appendChild(guideLabel);
    guideGroup.appendChild(guideRow);
    panel.appendChild(guideGroup);

    // Aspect controls
    const aspectGroup = doc.createElement('div');
    aspectGroup.className = 'aw-ps-group';
    const aspectLabel = doc.createElement('span');
    aspectLabel.className = 'aw-ps-label';
    aspectLabel.textContent = 'Aspect & Letterbox Frame';
    const aspectRow = doc.createElement('div');
    aspectRow.className = 'aw-ps-row';
    aspectRow.setAttribute('role', 'group');
    aspectRow.setAttribute('aria-label', 'Aspect and letterbox frame');
    const aspectBtns = new Map<PhotoStudioAspect, HTMLButtonElement>();
    for (const a of PHOTO_STUDIO_ASPECTS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-ps-btn';
      btn.dataset.aspect = a.id;
      btn.setAttribute('aria-pressed', a.id === 'full' ? 'true' : 'false');
      btn.textContent = a.label;
      const fn = () => handlers.onAspect(a.id);
      btn.addEventListener('click', fn);
      removers.push(() => btn.removeEventListener('click', fn));
      aspectBtns.set(a.id, btn);
      aspectRow.appendChild(btn);
    }
    aspectGroup.appendChild(aspectLabel);
    aspectGroup.appendChild(aspectRow);
    panel.appendChild(aspectGroup);

    // Lighting presets (solo /r/ only)
    const lightGroup = doc.createElement('div');
    lightGroup.className = 'aw-ps-group';
    const lightLabel = doc.createElement('span');
    lightLabel.className = 'aw-ps-label';
    lightLabel.textContent = 'Quick Lighting (Solo /r/ Only)';
    const lightRow = doc.createElement('div');
    lightRow.className = 'aw-ps-row';
    lightRow.setAttribute('role', 'group');
    lightRow.setAttribute('aria-label', 'Quick lighting presets');
    const lightingBtns = new Map<PhotoStudioLightingId, HTMLButtonElement>();
    for (const l of PHOTO_STUDIO_LIGHTING_PRESETS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-ps-btn';
      btn.dataset.lighting = l.id;
      btn.setAttribute('aria-pressed', 'false');
      btn.title = l.summary;
      btn.disabled = sharedWorld;
      btn.textContent = l.label;
      const fn = () => handlers.onLighting(l.id);
      btn.addEventListener('click', fn);
      removers.push(() => btn.removeEventListener('click', fn));
      lightingBtns.set(l.id, btn);
      lightRow.appendChild(btn);
    }
    lightGroup.appendChild(lightLabel);
    lightGroup.appendChild(lightRow);
    if (sharedWorld) {
      const note = doc.createElement('div');
      note.className = 'aw-ps-note';
      note.dataset.note = 'shared-lighting-locked';
      note.textContent = 'Shared /w/ world — solo lighting presets locked.';
      lightGroup.appendChild(note);
    }
    panel.appendChild(lightGroup);

    // Stamp toggle + Export button
    const actions = doc.createElement('div');
    actions.className = 'aw-ps-actions';

    const stampBtn = doc.createElement('button');
    stampBtn.type = 'button';
    stampBtn.className = 'aw-ps-switch';
    stampBtn.dataset.action = 'toggle-stamp';
    stampBtn.setAttribute('role', 'switch');
    stampBtn.setAttribute('aria-checked', 'false');
    const stampText = doc.createElement('span');
    stampText.textContent = 'Stamp world info on PNG';
    const stampBadge = doc.createElement('span');
    stampBadge.className = 'aw-ps-badge';
    stampBadge.textContent = 'OFF';
    stampBtn.appendChild(stampText);
    stampBtn.appendChild(stampBadge);
    stampBtn.addEventListener('click', handlers.onToggleStamp);
    removers.push(() => stampBtn.removeEventListener('click', handlers.onToggleStamp));

    const copyShotBtn = doc.createElement('button');
    copyShotBtn.type = 'button';
    copyShotBtn.className = 'aw-ps-secondary';
    copyShotBtn.dataset.action = 'copy-shot-card';
    copyShotBtn.textContent = 'Copy Shot Metadata & Link';
    copyShotBtn.addEventListener('click', handlers.onCopyShotCard);
    removers.push(() => copyShotBtn.removeEventListener('click', handlers.onCopyShotCard));

    const captureBtn = doc.createElement('button');
    captureBtn.type = 'button';
    captureBtn.className = 'aw-ps-primary';
    captureBtn.dataset.action = 'capture-png';
    captureBtn.textContent = 'Save Postcard PNG';
    captureBtn.addEventListener('click', handlers.onCapture);
    removers.push(() => captureBtn.removeEventListener('click', handlers.onCapture));

    actions.appendChild(stampBtn);
    actions.appendChild(copyShotBtn);
    actions.appendChild(captureBtn);
    panel.appendChild(actions);

    const statusEl = doc.createElement('div');
    statusEl.className = 'aw-ps-status';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.textContent = `Ready · Press ${PHOTO_STUDIO_HOTKEY} to toggle studio.`;
    panel.appendChild(statusEl);

    // Trigger pill
    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'aw-ps-trigger';
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', PANEL_ID);
    trigger.setAttribute('aria-keyshortcuts', PHOTO_STUDIO_HOTKEY);
    trigger.textContent = `Photo Studio · ${PHOTO_STUDIO_HOTKEY}`;
    trigger.addEventListener('click', handlers.onToggleOpen);
    removers.push(() => trigger.removeEventListener('click', handlers.onToggleOpen));

    const onKeyStop = (ev: Event) => {
      const ke = ev as KeyboardEvent;
      const isPlainKeyH =
        ke.code === 'KeyH' && !ke.altKey && !ke.shiftKey && !ke.ctrlKey && !ke.metaKey;
      if (
        ke.code === 'Escape' ||
        isPlainKeyH ||
        (ke.altKey && ke.shiftKey && !ke.ctrlKey && !ke.metaKey && ke.code === 'Digit9')
      ) {
        return;
      }
      ev.stopPropagation();
    };
    dock.addEventListener('keydown', onKeyStop);
    removers.push(() => dock.removeEventListener('keydown', onKeyStop));

    dock.appendChild(panel);
    dock.appendChild(trigger);
    doc.body.appendChild(stage);
    doc.body.appendChild(dock);

    return {
      stage,
      barTop,
      barBottom,
      barLeft,
      barRight,
      guideFrame,
      thirdsSvg,
      spiralSvg,
      crosshairSvg,
      dock,
      trigger,
      panel,
      stampPreviewEl,
      contextBarEl,
      stripBadgeEl,
      shelterChipEl,
      faunaChipEl,
      flightChipEl,
      copyShotBtn,
      actionsEl: actions,
      statusEl,
      stampBtn,
      stampBadge,
      guideBtns,
      aspectBtns,
      lightingBtns,
      remove() {
        for (const fn of removers) safeCall(fn);
        safeCall(() => stage.remove());
        safeCall(() => dock.remove());
        safeCall(releaseStyle);
      },
    };
  } catch {
    return null;
  }
}

/** Attaches the Cinematic Photo Studio & Postcard Capture dock cleanly to `app`. */
export function attachPhotoStudio(
  app: App,
  opts: AttachPhotoStudioOptions = {},
): PhotoStudioController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const sharedWorld = isSharedWorldPath(win?.location?.pathname);

  let stopped = false;
  let capturing = false;
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
  const getNowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();
  let contextTags: PhotoStudioContextTag[] = [];
  const seenContextEvents = new WeakSet<Event>();
  let state: PhotoStudioState = {
    open: false,
    guide: 'off',
    aspect: 'full',
    lighting: null,
    stampEnabled: false,
    sharedWorld,
    status: `Ready · Press ${PHOTO_STUDIO_HOTKEY} to toggle studio.`,
  };

  const workerCapture: WorkerFrameCaptureHandle | null =
    !safeOpts.captureFrame &&
    app?.render &&
    typeof app.render.on === 'function' &&
    typeof app.render.send === 'function'
      ? createWorkerFrameCapture(app.render)
      : null;

  let dom: StudioDom | null = null;

  const emitState = (): void => {
    if (!doc || typeof doc.dispatchEvent !== 'function') return;
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(PHOTO_STUDIO_EVENT, { detail: state }));
      } else {
        doc.dispatchEvent({ type: PHOTO_STUDIO_EVENT, detail: state } as unknown as Event);
      }
    } catch {
      // Isolate event listener throws.
    }
  };

  const syncStageLayout = (): void => {
    if (!dom) return;
    const showStage =
      !stopped && !capturing && state.open && (state.guide !== 'off' || state.aspect !== 'full');
    dom.stage.hidden = !showStage;
    if (!showStage) return;

    const vw = typeof win?.innerWidth === 'number' && win.innerWidth > 0 ? win.innerWidth : 1280;
    const vh = typeof win?.innerHeight === 'number' && win.innerHeight > 0 ? win.innerHeight : 720;
    const crop = computeLetterboxCrop(vw, vh, state.aspect);

    if (dom.barTop.style) dom.barTop.style.height = `${crop.barTopPx}px`;
    if (dom.barBottom.style) dom.barBottom.style.height = `${crop.barBottomPx}px`;
    if (dom.barLeft.style) dom.barLeft.style.width = `${crop.barLeftPx}px`;
    if (dom.barRight.style) dom.barRight.style.width = `${crop.barRightPx}px`;
    if (dom.guideFrame.style) {
      dom.guideFrame.style.top = `${crop.sy}px`;
      dom.guideFrame.style.left = `${crop.sx}px`;
      dom.guideFrame.style.width = `${crop.sw}px`;
      dom.guideFrame.style.height = `${crop.sh}px`;
    }

    setSvgVisibility(dom.thirdsSvg, state.guide === 'thirds');
    setSvgVisibility(dom.spiralSvg, state.guide === 'golden-spiral');
    setSvgVisibility(dom.crosshairSvg, state.guide === 'horizon-crosshair');
  };

  const getContextBadges = (): readonly string[] => {
    contextTags = prunePhotoStudioContextTags(contextTags, getNowMs());
    return getPhotoStudioContextBadges(contextTags);
  };

  const getPostcardStamp = (): PostcardStampMeta => {
    const activePreset = state.lighting
      ? PHOTO_STUDIO_LIGHTING_PRESETS.find((p) => p.id === state.lighting)
      : undefined;
    return buildPostcardStamp(app, state.aspect, activePreset?.dayFraction, getContextBadges());
  };

  const syncContextBarDom = (): void => {
    if (!dom) return;
    contextTags = prunePhotoStudioContextTags(contextTags, getNowMs());
    let livePos: { ts0: number; s: number; u: number; h: number } | undefined;
    try {
      livePos = app?.readLiveView?.()?.pos ?? app?.readCurrentView?.()?.pos;
    } catch {
      livePos = undefined;
    }
    const stripBadge = resolveOptionBStripBadge(app?.spec, livePos);
    if (stripBadge) {
      dom.stripBadgeEl.setAttribute('data-ps-strip-badge', stripBadge.kind);
      dom.stripBadgeEl.textContent = stripBadge.label;
      dom.stripBadgeEl.hidden = false;
    } else {
      dom.stripBadgeEl.removeAttribute('data-ps-strip-badge');
      dom.stripBadgeEl.textContent = '';
      dom.stripBadgeEl.hidden = true;
    }

    const byKind = new Map(contextTags.map((t) => [t.kind, t.badge]));
    const syncChip = (el: HTMLElement, text: string | undefined): void => {
      if (text) {
        el.textContent = text;
        el.hidden = false;
      } else {
        el.textContent = '';
        el.hidden = true;
      }
    };
    syncChip(dom.shelterChipEl, byKind.get('shelter'));
    syncChip(dom.faunaChipEl, byKind.get('fauna'));
    syncChip(dom.flightChipEl, byKind.get('flight'));

    dom.contextBarEl.hidden = !stripBadge && contextTags.length === 0;
  };

  const syncDom = (): void => {
    if (dom) {
      dom.panel.hidden = !state.open;
      dom.trigger.setAttribute('aria-expanded', state.open ? 'true' : 'false');
      syncContextBarDom();
      const liveStamp = getPostcardStamp();
      dom.stampPreviewEl.textContent = `${liveStamp.captionLine} · Hdg ${liveStamp.bearingLabel}`;
      for (const [id, btn] of dom.guideBtns) {
        btn.setAttribute('aria-pressed', id === state.guide ? 'true' : 'false');
      }
      for (const [id, btn] of dom.aspectBtns) {
        btn.setAttribute('aria-pressed', id === state.aspect ? 'true' : 'false');
      }
      for (const [id, btn] of dom.lightingBtns) {
        btn.setAttribute('aria-pressed', id === state.lighting ? 'true' : 'false');
      }
      dom.stampBtn.setAttribute('aria-checked', state.stampEnabled ? 'true' : 'false');
      dom.stampBadge.textContent = state.stampEnabled ? 'ON' : 'OFF';
      dom.statusEl.textContent = state.status;
      syncStageLayout();
    }
    emitState();
  };

  const update = (patch: Partial<PhotoStudioState>): void => {
    if (stopped) return;
    state = { ...state, ...patch };
    syncDom();
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    update({ open: Boolean(next) });
  };

  const setGuide = (guide: PhotoStudioGuide): void => {
    if (stopped) return;
    const label = PHOTO_STUDIO_GUIDES.find((g) => g.id === guide)?.label ?? guide;
    update({ guide, status: `Composition guide: ${label}.` });
  };

  const setAspect = (aspect: PhotoStudioAspect): void => {
    if (stopped) return;
    const label = PHOTO_STUDIO_ASPECTS.find((a) => a.id === aspect)?.label ?? aspect;
    update({ aspect, status: `Frame aspect: ${label}.` });
  };

  const setLighting = (presetId: PhotoStudioLightingId): boolean => {
    if (stopped) return false;
    if (sharedWorld) {
      update({ status: 'Shared /w/ world — solo lighting presets locked.' });
      return false;
    }
    const preset = PHOTO_STUDIO_LIGHTING_PRESETS.find((p) => p.id === presetId);
    if (!preset) return false;
    if (app?.spec && app?.sim && typeof app.sim.send === 'function') {
      try {
        const live = app.readLiveView?.() ?? app.readCurrentView?.();
        const pos = live?.pos ?? { ts0: 0, s: 0, u: 0, h: 2 };
        const timeS = timeForT(app.spec, pos, preset.dayFraction, app.flags);
        if (Number.isFinite(timeS)) {
          app.sim.send({ v: PROTOCOL_VERSION, type: 'setTime', timeS });
        }
      } catch {
        // Isolate sim worker errors cleanly.
      }
    }
    update({ lighting: preset.id, status: `Lighting set to ${preset.label}.` });
    safeCall(() => obs.event('photo-studio.lighting', { preset: preset.id }));
    return true;
  };

  const setStampEnabled = (enabled: boolean): void => {
    if (stopped) return;
    const next = Boolean(enabled);
    update({
      stampEnabled: next,
      status: next ? 'Clean Postcard Stamp enabled.' : 'Clean Postcard Stamp hidden.',
    });
  };

  const capturePostcard = async (): Promise<PhotoStudioExportResult | null> => {
    if (stopped || capturing || !doc) return null;
    capturing = true;
    update({ status: 'Capturing clean postcard PNG…' });
    let frame: CapturedFrame | null = null;
    try {
      if (typeof safeOpts.captureFrame === 'function') {
        frame = await safeOpts.captureFrame();
      } else if (workerCapture) {
        frame = await workerCapture.provider({ scale: 1 });
      } else {
        const canvasEl =
          typeof doc.querySelector === 'function'
            ? (doc.querySelector('canvas') as HTMLCanvasElement | null)
            : null;
        if (canvasEl) {
          frame = await captureCanvasFrame(canvasEl);
        }
      }
      if (!frame || stopped) {
        update({ status: 'No active canvas frame available to capture.' });
        return null;
      }
      const stamp = getPostcardStamp();
      const outCanvas = composeStudioPostcardCanvas({
        doc,
        source: frame.source,
        sourceWidth: frame.width,
        sourceHeight: frame.height,
        aspect: state.aspect,
        stampEnabled: state.stampEnabled,
        stamp,
      });
      const result: PhotoStudioExportResult = {
        canvas: outCanvas,
        filename: stamp.filename,
        stamp,
        width: outCanvas.width,
        height: outCanvas.height,
      };
      if (typeof safeOpts.onExport === 'function') {
        safeOpts.onExport(result);
      } else {
        triggerCanvasPngDownload(doc, outCanvas, result.filename);
      }
      update({
        status: `Saved ${result.filename} (${result.width}×${result.height}${state.stampEnabled ? ' · stamped' : ''}).`,
      });
      safeCall(() =>
        obs.event('photo-studio.export', {
          aspect: state.aspect,
          stamped: state.stampEnabled,
          width: result.width,
          height: result.height,
        }),
      );
      return result;
    } catch {
      update({ status: 'Postcard capture unavailable on this surface.' });
      return null;
    } finally {
      safeCall(() => frame?.release());
      capturing = false;
      syncStageLayout();
    }
  };

  const buildShotDeepLink = (): string => {
    const origin = resolvePhotoStudioOrigin(win?.location?.origin);
    if (app?.spec && app?.address) {
      try {
        const live = app.readLiveView?.();
        const cur = app.readCurrentView?.();
        const pos = live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
        const rawLook = live?.look ?? cur?.look;
        const look: [number, number] =
          Array.isArray(rawLook) && rawLook.length >= 2 ? [rawLook[0], rawLook[1]] : [0, 0];
        const timeS = typeof cur?.timeS === 'number' && Number.isFinite(cur.timeS) ? cur.timeS : 0;
        const addr = addressFromView(app.spec, app.address, { pos, look, timeS }, app.flags);
        return `${origin}${addressPath(addr)}`;
      } catch {
        // Fall through to current window location.
      }
    }
    const rawPath = typeof win?.location?.pathname === 'string' ? win.location.pathname : '/';
    const path = rawPath.startsWith('/') && !rawPath.startsWith('//') ? rawPath : '/';
    const search = typeof win?.location?.search === 'string' ? win.location.search : '';
    return `${origin}${path}${search}`;
  };

  const writeClipboardText = async (text: string): Promise<void> => {
    if (typeof safeOpts.copyText === 'function') {
      await safeOpts.copyText(text);
      return;
    }
    if (typeof navigator?.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return;
    }
    if (
      doc?.body &&
      typeof doc.createElement === 'function' &&
      typeof doc.execCommand === 'function'
    ) {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      doc.body.appendChild(ta);
      try {
        ta.select();
        if (!doc.execCommand('copy')) throw new Error('execCommand copy failed');
      } finally {
        ta.remove();
      }
      return;
    }
    throw new Error('clipboard unavailable');
  };

  const getShotCardText = (): string => {
    const stamp = getPostcardStamp();
    return formatShotMetadataCard({
      stamp,
      aspect: state.aspect,
      lighting: state.lighting,
      deepLinkUrl: buildShotDeepLink(),
    });
  };

  const copyShotCard = async (): Promise<string | null> => {
    if (stopped) return null;
    const card = getShotCardText();
    try {
      await writeClipboardText(card);
      if (stopped) return null;
      update({ status: 'Copied shot metadata & shareable link to clipboard.' });
      if (dom) {
        dom.copyShotBtn.textContent = 'Copied Shot Card!';
        if (copyResetTimer !== null) {
          const prevTimer = copyResetTimer;
          copyResetTimer = null;
          safeCall(() => clearTimeout(prevTimer));
        }
        if (typeof setTimeout === 'function') {
          copyResetTimer = setTimeout(() => {
            copyResetTimer = null;
            if (!stopped && dom) {
              dom.copyShotBtn.textContent = 'Copy Shot Metadata & Link';
            }
          }, COPY_FEEDBACK_MS);
        }
      }
      safeCall(() =>
        obs.event('photo-studio.copy_shot_card', {
          aspect: state.aspect,
          lighting: state.lighting ?? 'live',
        }),
      );
      return card;
    } catch {
      if (!stopped) update({ status: 'Could not copy shot metadata to clipboard.' });
      return null;
    }
  };

  const focusTriggerOutsideCleanView = (): void => {
    if (isPhotoStudioCleanViewActive(doc)) return;
    safeCall(() => dom?.trigger.focus?.());
  };

  let clipCaptureHandle: ChromeCapsTriggerHandle | null = null;
  if (doc) {
    dom = mountStudioDom(doc, sharedWorld, {
      onToggleOpen: () => setOpen(!state.open),
      onClose: () => {
        setOpen(false);
        focusTriggerOutsideCleanView();
      },
      onGuide: (g) => setGuide(g),
      onAspect: (a) => setAspect(a),
      onLighting: (l) => {
        setLighting(l);
      },
      onToggleStamp: () => setStampEnabled(!state.stampEnabled),
      onCopyShotCard: () => {
        void copyShotCard();
      },
      onCapture: () => {
        void capturePostcard();
      },
    });
    if (dom) {
      clipCaptureHandle = attachPhotoStudioClipCapture({
        doc,
        win,
        actionsHost: dom.actionsEl,
        getCanvas: () =>
          (typeof doc.querySelector === 'function'
            ? doc.querySelector('canvas')
            : null) as ClipCaptureCanvasLike | null,
        getRingSlug: () => app?.address?.ring || app?.spec?.name || 'arcward',
        onStatus: (msg) => {
          if (dom && !stopped) dom.statusEl.textContent = msg;
        },
      });
    }
  }

  const onContextSignal = (ev: Event): void => {
    if (stopped || !ev) return;
    if (seenContextEvents.has(ev)) return;
    seenContextEvents.add(ev);
    const now = getNowMs();
    const detail = (ev as CustomEvent<unknown>).detail;
    const parsed = parsePhotoStudioContextEvent(ev.type, detail, now);
    if (!parsed) return;
    contextTags = applyPhotoStudioContextUpdate(contextTags, parsed, now);
    if (dom) {
      syncContextBarDom();
      const liveStamp = getPostcardStamp();
      dom.stampPreviewEl.textContent = `${liveStamp.captionLine} · Hdg ${liveStamp.bearingLabel}`;
    }
  };
  for (const eventName of PHOTO_STUDIO_CONTEXT_EVENTS) {
    doc?.addEventListener?.(eventName, onContextSignal as EventListener);
    win?.addEventListener?.(eventName, onContextSignal as EventListener);
  }

  const offRingChange =
    typeof app?.onRingChange === 'function'
      ? app.onRingChange(() => {
          if (stopped) return;
          contextTags = [];
          syncDom();
        })
      : undefined;

  const onResize = (): void => {
    if (!stopped) syncStageLayout();
  };
  win?.addEventListener('resize', onResize);

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc) return;
    if (state.open && shouldHandlePhotoStudioEscape(ev, doc)) {
      ev.preventDefault();
      setOpen(false);
      focusTriggerOutsideCleanView();
      return;
    }
    if (shouldIgnorePhotoStudioHotkey(ev, doc)) return;
    ev.preventDefault();
    setOpen(!state.open);
  };
  // Register in capture phase so Escape closes Photo Studio before capture.ts consumes it,
  // while respecting open modals (native & ARIA), IME, editable targets, modifiers, and Clean View.
  win?.addEventListener('keydown', onKeyDown as EventListener, true);

  safeCall(() => obs.event('photo-studio.attach', { sharedWorld }));
  syncDom();

  return {
    get state() {
      return state;
    },
    setOpen,
    setGuide,
    setAspect,
    setLighting,
    setStampEnabled,
    getContextBadges,
    getPostcardStamp,
    getShotCardText,
    capturePostcard,
    copyShotCard,
    stop() {
      if (stopped) return;
      stopped = true;
      contextTags = [];
      state = { ...state, open: false, guide: 'off', aspect: 'full' };
      if (copyResetTimer !== null) {
        const pendingTimer = copyResetTimer;
        copyResetTimer = null;
        safeCall(() => clearTimeout(pendingTimer));
      }
      for (const eventName of PHOTO_STUDIO_CONTEXT_EVENTS) {
        safeCall(() => doc?.removeEventListener?.(eventName, onContextSignal as EventListener));
        safeCall(() => win?.removeEventListener?.(eventName, onContextSignal as EventListener));
      }
      safeCall(offRingChange);
      safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener, true));
      safeCall(() => win?.removeEventListener('resize', onResize));
      safeCall(() => clipCaptureHandle?.dispose());
      clipCaptureHandle = null;
      safeCall(() => workerCapture?.dispose());
      safeCall(() => dom?.remove());
      dom = null;
      emitState();
    },
  };
}

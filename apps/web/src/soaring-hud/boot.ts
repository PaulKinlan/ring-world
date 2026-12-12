// Sailplane Total-Energy Variometer & Cross-Country Soaring HUD (`?flags=soaring-hud`).
// Zero `innerHTML`, WCAG 2.2 AA (>= 4.5:1), `#5106`-clean CSS, right-side zero-overlap dock,
// collision-free `Alt+Shift+6` (`Digit6`), capture-phase `Escape`, and idempotent `stop()`.
import type { RingPos } from '@arcward/core';
import type { App } from '../app.ts';
import { localizeShortcutLabel } from '../keyboard-guards.ts';
import {
  hasCuratedSoaringBiomeGenerator,
  resolveSoaringBiomeThermalContext,
  SOARING_BIOME_GENERATORS,
  SOARING_BIOME_THERMALS,
  type SoaringBiomeThermalContext,
  type SoaringThermalRegimeClass,
} from './biome-thermals.ts';
import {
  createSoaringTracker,
  formatCraftEnvelopeRegimeBadge,
  formatSoaringSpeed,
  formatSoaringTelemetrySnapshot,
  formatSoaringVario,
  formatSystemSpaceBadge,
  formatXcDistanceKm,
  isSoaringCleanViewActive,
  parseCraftEnvelopeEventDetail,
  parseSystemSpaceRenderDetail,
  resetSoaringTracker,
  SOARING_CRAFT_ENVELOPE_EVENT,
  SOARING_HUD_EVENT,
  SOARING_MPS_TO_KMH,
  SOARING_SYSTEM_SPACE_EVENT,
  SOARING_VARIO_RANGE_MPS,
  type SoaringCraftEnvelopeSignal,
  type SoaringSnapshot,
  type SoaringSpeedUnit,
  type SoaringSystemSpaceSignal,
  shouldHandleSoaringHudEscape,
  shouldToggleSoaringHud,
  stepSoaringTracker,
} from './model.ts';

export {
  formatSystemSpaceBadge,
  hasCuratedSoaringBiomeGenerator,
  parseSystemSpaceRenderDetail,
  resolveSoaringBiomeThermalContext,
  SOARING_BIOME_GENERATORS,
  SOARING_BIOME_THERMALS,
  SOARING_SYSTEM_SPACE_EVENT,
  type SoaringBiomeThermalContext,
  type SoaringSystemSpaceSignal,
  type SoaringThermalRegimeClass,
};

const STYLE_ID = 'aw-soaring-hud-style';
const DEFAULT_SAMPLE_MS = 250;

const styleRefCounts = new WeakMap<Document, number>();

export const SOARING_HUD_CSS = `
.aw-sh-root {
  box-sizing: border-box;
  position: fixed;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  display: flex;
  flex-direction: column-reverse;
  align-items: center;
  gap: 6px;
  max-width: calc(100vw - 24px);
  pointer-events: none;
  font: 500 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6ff;
}
.aw-sh-root[data-open="true"],
.aw-sh-root:has([data-open="true"]),
.aw-sh-root:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
body:where(:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-sh-root {
  bottom: 64px;
}
body:where(:has(.aw-toast.aw-show), :has(.aw-p-tool-dock:not([hidden]))) .aw-sh-root {
  bottom: 68px;
}
body:where(
  :has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]):not(:empty)),
  :has(.aw-p-tool-dock:not([hidden])):has(.aw-toast.aw-show),
  :has(.aw-p-tool-dock:not([hidden])):has(.aw-p-audio-captions:not([hidden]):not(:empty))
) .aw-sh-root {
  bottom: 112px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-sh-root {
  bottom: 116px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-sh-root {
  bottom: 152px;
}
body:where(
  :has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])),
  :has(.aw-p-tool-dock:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))
) .aw-sh-root {
  bottom: 162px;
}
body:where(
  :has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])),
  :has(.aw-p-tool-dock:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))
) .aw-sh-root {
  bottom: 198px;
}
body:where(:has(.aw-p-tool-dock:not([hidden])):has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-sh-root {
  bottom: 242px;
}
.aw-sh-pill {
  box-sizing: border-box;
  pointer-events: auto;
  appearance: none;
  max-width: calc(100vw - 24px);
  overflow: hidden;
  text-overflow: ellipsis;
  border: 1px solid rgba(176, 222, 255, 0.36);
  border-radius: 999px;
  background: rgba(10, 16, 26, 0.88);
  color: #f0f6ff;
  font: inherit;
  padding: 6px 12px;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.32);
  backdrop-filter: blur(8px);
}
.aw-sh-pill:hover,
.aw-sh-pill:focus-visible {
  background: rgba(18, 28, 44, 0.94);
  outline: 2px solid #93d5ff;
  outline-offset: 2px;
}
.aw-sh-panel {
  box-sizing: border-box;
  pointer-events: auto;
  width: 262px;
  max-width: calc(100vw - 28px);
  max-height: calc(100dvh - 220px);
  overflow-y: auto;
  overflow-wrap: anywhere;
  border: 1px solid rgba(176, 222, 255, 0.34);
  border-radius: 12px;
  background: rgba(10, 16, 26, 0.92);
  color: #f0f6ff;
  padding: 10px 12px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(10px);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aw-sh-panel[hidden],
.aw-sh-envelope[hidden],
.aw-sh-strip-banner[hidden],
.aw-sh-craft-env[hidden] {
  display: none;
}
.aw-sh-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-sh-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: #f4f9ff;
}
.aw-sh-close,
.aw-sh-reset,
.aw-sh-copy {
  appearance: none;
  border: 1px solid rgba(190, 224, 255, 0.36);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: #f0f6ff;
  font: inherit;
  font-size: 11px;
  padding: 2px 7px;
  cursor: pointer;
}
.aw-sh-copy {
  background: #075985;
  border-color: rgba(125, 211, 252, 0.65);
  color: #f8fafc;
  font-weight: 600;
}
.aw-sh-copy:hover,
.aw-sh-copy:focus-visible {
  background: #0369a1;
  outline: 2px solid #93d5ff;
  outline-offset: 1px;
}
.aw-sh-close:hover,
.aw-sh-close:focus-visible,
.aw-sh-reset:hover,
.aw-sh-reset:focus-visible,
.aw-sh-unit-btn:hover,
.aw-sh-unit-btn:focus-visible {
  background: rgba(255, 255, 255, 0.18);
  outline: 2px solid #93d5ff;
  outline-offset: 1px;
}
.aw-sh-advisor {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 8px;
  font-size: 11px;
  background: #102a43;
  color: #e0f2fe;
  border: 1px solid rgba(125, 211, 252, 0.42);
  font-variant-numeric: tabular-nums;
}
.aw-sh-advisor[data-advisor-mode="thermal-lift"] {
  background: #064e3b;
  color: #d1fae5;
  border-color: rgba(52, 211, 153, 0.55);
}
.aw-sh-advisor[data-advisor-mode="descend"] {
  background: #78350f;
  color: #fef3c7;
  border-color: rgba(251, 191, 36, 0.55);
}
.aw-sh-advisor-mode {
  font-weight: 700;
  white-space: nowrap;
}
.aw-sh-advisor-tip {
  font-size: 10px;
  text-align: right;
  opacity: 0.95;
}
.aw-sh-craft-env {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 8px;
  font-size: 11px;
  background: #102a43;
  color: #e0f2fe;
  border: 1px solid rgba(125, 211, 252, 0.45);
  font-variant-numeric: tabular-nums;
}
.aw-sh-craft-env[data-craft-env-mode="orbital"] {
  background: #3b0764;
  color: #f3e8ff;
  border-color: rgba(192, 132, 252, 0.6);
}
.aw-sh-craft-env[data-craft-env-mode="rcs"],
.aw-sh-craft-env[data-craft-env-mode="blend"] {
  background: #0c4a6e;
  color: #e0f2fe;
  border-color: rgba(56, 189, 248, 0.55);
}
.aw-sh-craft-env[data-craft-env-mode="warn"] {
  background: #78350f;
  color: #fef3c7;
  border-color: rgba(251, 191, 36, 0.65);
}
.aw-sh-craft-env-label {
  font-weight: 700;
  white-space: nowrap;
}
.aw-sh-craft-env-detail {
  font-size: 10px;
  text-align: right;
  opacity: 0.95;
}
.aw-sh-foot-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.aw-sh-copy-status {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.aw-sh-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.aw-sh-regime-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  background: #102a43;
  color: #e0f2fe;
  border: 1px solid rgba(125, 211, 252, 0.45);
}
.aw-sh-regime-badge[data-flight-regime="climbing"] {
  background: #064e3b;
  color: #d1fae5;
  border-color: rgba(52, 211, 153, 0.55);
}
.aw-sh-regime-badge[data-flight-regime="gliding"] {
  background: #78350f;
  color: #fef3c7;
  border-color: rgba(251, 191, 36, 0.55);
}
.aw-sh-regime-badge[data-flight-regime="zero-g-axis"] {
  background: #3b0764;
  color: #f3e8ff;
  border-color: rgba(192, 132, 252, 0.6);
}
.aw-sh-units {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.aw-sh-unit-btn {
  appearance: none;
  border: 1px solid rgba(176, 222, 255, 0.36);
  border-radius: 6px;
  background: #111c2e;
  color: #f0f6ff;
  font: 600 11px/1.2 system-ui, -apple-system, sans-serif;
  padding: 3px 7px;
  cursor: pointer;
}
.aw-sh-unit-btn[aria-pressed="true"] {
  background: #075985;
  border-color: #7dd3fc;
  color: #ffffff;
}
.aw-sh-envelope {
  border: 1px solid rgba(125, 211, 252, 0.32);
  border-radius: 9px;
  background: rgba(14, 24, 42, 0.88);
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-sh-env-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.aw-sh-env-cell {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.aw-sh-env-val {
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: #f4f9ff;
}
.aw-sh-env-val[data-near-ceiling="true"] {
  color: #fde68a;
}
.aw-sh-strip-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 7px;
  font-size: 11px;
  font-weight: 700;
  background: #064e3b;
  color: #d1fae5;
  border: 1px solid rgba(52, 211, 153, 0.5);
}
.aw-sh-strip-banner[data-strip-kind="window"] {
  background: #78350f;
  color: #fef3c7;
  border-color: rgba(251, 191, 36, 0.6);
}
.aw-sh-strip-layout {
  font: 600 10px/1 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  opacity: 0.92;
}
.aw-sh-vario-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.aw-sh-vario-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 11px;
  color: #c8def5;
}
.aw-sh-vario-val {
  font-size: 14px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #f4f9ff;
}
.aw-sh-vario-val[data-regime="climb"] {
  color: #6ee7b7;
}
.aw-sh-vario-val[data-regime="sink"] {
  color: #fcd34d;
}
.aw-sh-bar-track {
  position: relative;
  height: 10px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  overflow: hidden;
}
.aw-sh-bar-zero {
  position: absolute;
  left: 50%;
  top: 0;
  bottom: 0;
  width: 2px;
  transform: translateX(-50%);
  background: rgba(240, 248, 255, 0.6);
}
.aw-sh-bar-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 0%;
  background: #6ee7b7;
  transition: width 120ms linear, left 120ms linear;
}
.aw-sh-bar-fill[data-regime="sink"] {
  background: #fbbf24;
}
.aw-sh-bar-fill[data-regime="neutral"] {
  background: #93c5fd;
}
.aw-sh-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.aw-sh-cell {
  border: 1px solid rgba(176, 222, 255, 0.22);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.05);
  padding: 5px 7px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-sh-label {
  font-size: 10px;
  color: #b8d4f0;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.aw-sh-val {
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: #f4f9ff;
}
.aw-sh-biome {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px 8px;
  border-radius: 8px;
  border: 1px solid rgba(176, 222, 255, 0.28);
  background: rgba(16, 36, 58, 0.78);
  color: #e2f1ff;
  font-size: 10.5px;
  line-height: 1.32;
}
.aw-sh-biome-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.aw-sh-biome-name {
  font-weight: 700;
  color: #93d5ff;
}
.aw-sh-biome-bias {
  font-weight: 600;
  color: #d1fae5;
  white-space: nowrap;
}
.aw-sh-biome-tip {
  color: #c8def5;
  font-size: 10px;
}
.aw-sh-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: #c8def5;
}
@media (max-width: 600px) {
  .aw-sh-panel {
    width: calc(100vw - 24px);
    max-width: calc(100vw - 24px);
    max-height: calc(100dvh - 180px);
    padding: 9px 10px;
  }
  .aw-sh-pill {
    max-width: calc(100vw - 24px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-sh-bar-fill {
    transition: none;
  }
}
html.aw-clean .aw-sh-root,
body.aw-clean .aw-sh-root,
.aw-ui.aw-clean .aw-sh-root,
body:has(.aw-ui.aw-clean) .aw-sh-root,
.aw-clean .aw-sh-root {
  display: none;
}
@media (forced-colors: active) {
  .aw-sh-panel,
  .aw-sh-advisor,
  .aw-sh-craft-env,
  .aw-sh-biome,
  .aw-sh-cell,
  .aw-sh-envelope,
  .aw-sh-regime-badge,
  .aw-sh-strip-banner {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    forced-color-adjust: auto;
  }
  .aw-sh-title,
  .aw-sh-biome-name,
  .aw-sh-biome-bias,
  .aw-sh-biome-tip,
  .aw-sh-label,
  .aw-sh-val,
  .aw-sh-foot {
    color: CanvasText;
  }
  .aw-sh-pill,
  .aw-sh-close,
  .aw-sh-reset,
  .aw-sh-copy,
  .aw-sh-unit-btn {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
    forced-color-adjust: auto;
  }
  .aw-sh-pill:hover:not(:disabled),
  .aw-sh-pill:focus-visible,
  .aw-sh-close:hover:not(:disabled),
  .aw-sh-close:focus-visible,
  .aw-sh-reset:hover:not(:disabled),
  .aw-sh-reset:focus-visible,
  .aw-sh-copy:hover:not(:disabled),
  .aw-sh-copy:focus-visible,
  .aw-sh-unit-btn:hover:not(:disabled),
  .aw-sh-unit-btn:focus-visible {
    background: ButtonFace;
    color: ButtonText;
    border-color: Highlight;
    outline: 2px solid Highlight;
  }
  .aw-sh-pill:disabled,
  .aw-sh-close:disabled,
  .aw-sh-reset:disabled,
  .aw-sh-copy:disabled,
  .aw-sh-unit-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-sh-unit-btn[aria-pressed="true"],
  .aw-sh-unit-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-sh-unit-btn[aria-pressed="true"]:focus-visible {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
`;

export interface AttachSoaringHudOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly sampleMs?: number;
  readonly nowMs?: () => number;
  readonly readGroundH?: (pos: Readonly<RingPos>) => number | undefined;
  readonly mountHud?: boolean;
  readonly initialUnit?: SoaringSpeedUnit;
  readonly copyText?: (text: string) => Promise<void> | void;
}

export interface SoaringHudController {
  readonly expanded: boolean;
  readonly speedUnit: SoaringSpeedUnit;
  setExpanded(next: boolean): void;
  toggleExpanded(): boolean;
  setSpeedUnit(next: SoaringSpeedUnit): void;
  getTelemetrySnapshotText(): string;
  copyTelemetrySnapshot(): Promise<boolean>;
  sampleNow(): SoaringSnapshot;
  resetBest(): SoaringSnapshot;
  getSnapshot(): SoaringSnapshot;
  /** Returns latest passive `arcward:craft-flight-envelope` signal, or `null` if none / cleared. */
  getCraftEnvelope(): SoaringCraftEnvelopeSignal | null;
  /** Returns latest passive `arcward:system-space-render` signal, or `null` if none / cleared. */
  getSystemSpaceSignal(): SoaringSystemSpaceSignal | null;
  /** Returns curated 26+ generator soaring/thermal context for the active ring. */
  getBiomeThermalContext(): SoaringBiomeThermalContext;
  stop(): void;
}

function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors.
  }
}

function acquireStyle(doc: Document): () => void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (prev === 0 && doc.head && typeof doc.createElement === 'function') {
    try {
      if (!doc.getElementById(STYLE_ID)) {
        const style = doc.createElement('style');
        style.id = STYLE_ID;
        style.textContent = SOARING_HUD_CSS;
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

function dispatchDocEvent(
  doc: Document | null | undefined,
  name: string,
  detail: {
    readonly expanded: boolean;
    readonly speedUnit: SoaringSpeedUnit;
    readonly snapshot: SoaringSnapshot;
  },
): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(name, { detail }));
    } else {
      doc.dispatchEvent({ type: name, detail } as unknown as Event);
    }
  } catch {
    // Isolate listener exceptions.
  }
}

/**
 * Attaches the `?flags=soaring-hud` sailplane Total-Energy variometer & cross-country HUD.
 */
export function attachSoaringHud(
  app: App,
  opts: AttachSoaringHudOptions = {},
): SoaringHudController {
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const nowMs = opts.nowMs ?? (() => performance.now());
  const sampleMs =
    typeof opts.sampleMs === 'number' && Number.isFinite(opts.sampleMs) && opts.sampleMs >= 0
      ? opts.sampleMs
      : DEFAULT_SAMPLE_MS;
  const shouldMount = opts.mountHud !== false && doc != null;

  const tracker = createSoaringTracker();
  let stopped = false;
  let expanded = false;
  let speedUnit: SoaringSpeedUnit = opts.initialUnit === 'kmh' ? 'kmh' : 'mps';
  let timer: ReturnType<typeof setInterval> | undefined;
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
  let releaseStyle: (() => void) | null = null;

  let rootEl: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let panelEl: HTMLDivElement | null = null;
  let titleEl: HTMLHeadingElement | null = null;
  let regimeBadgeEl: HTMLSpanElement | null = null;
  let unitMpsBtn: HTMLButtonElement | null = null;
  let unitKmhBtn: HTMLButtonElement | null = null;
  let advisorEl: HTMLDivElement | null = null;
  let advisorModeEl: HTMLSpanElement | null = null;
  let advisorTipEl: HTMLSpanElement | null = null;
  let craftEnvEl: HTMLDivElement | null = null;
  let craftEnvLabelEl: HTMLSpanElement | null = null;
  let craftEnvDetailEl: HTMLSpanElement | null = null;
  let latestCraftEnvelope: SoaringCraftEnvelopeSignal | null = null;
  let latestSystemSpace: SoaringSystemSpaceSignal | null = null;
  let latestBiomeThermal: SoaringBiomeThermalContext = resolveSoaringBiomeThermalContext(app.spec);
  const seenCraftEnvEvents = new WeakSet<Event>();
  const seenSystemSpaceEvents = new WeakSet<Event>();
  let biomeNameEl: HTMLSpanElement | null = null;
  let biomeBiasEl: HTMLSpanElement | null = null;
  let biomeTipEl: HTMLSpanElement | null = null;
  let varioCapEl: HTMLSpanElement | null = null;
  let varioValEl: HTMLSpanElement | null = null;
  let barTrackEl: HTMLDivElement | null = null;
  let barFillEl: HTMLDivElement | null = null;
  let envelopeEl: HTMLDivElement | null = null;
  let gravityValEl: HTMLSpanElement | null = null;
  let headroomValEl: HTMLSpanElement | null = null;
  let stripBannerEl: HTMLDivElement | null = null;
  let stripTextEl: HTMLSpanElement | null = null;
  let stripLayoutEl: HTMLSpanElement | null = null;
  let centeringValEl: HTMLSpanElement | null = null;
  let ldValEl: HTMLSpanElement | null = null;
  let bestValEl: HTMLSpanElement | null = null;
  let legValEl: HTMLSpanElement | null = null;
  let footMetaEl: HTMLSpanElement | null = null;
  let copyBtnEl: HTMLButtonElement | null = null;
  let copyStatusEl: HTMLSpanElement | null = null;
  let lastRegimeAnnouncement = '';

  let latest: SoaringSnapshot = stepSoaringTracker(
    tracker,
    app.spec,
    app.readLiveView?.()?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 },
    app.readLiveView?.()?.look?.[0] ?? 0,
    nowMs(),
  );

  const renderSnapshot = (snap: SoaringSnapshot): void => {
    if (stopped || !pillBtn) return;
    pillBtn.setAttribute('aria-expanded', String(expanded));
    const teText = formatSoaringVario(snap.teClimbMps, speedUnit);
    const shortcutLabel = localizeShortcutLabel('Alt+Shift+6', doc?.defaultView?.navigator);
    pillBtn.textContent = `${teText} · ${snap.centeringLabel} · L/D ${snap.effectiveLD.toFixed(0)}:1 (${shortcutLabel})`;

    if (titleEl) {
      titleEl.textContent = snap.isCylinder
        ? `O'Neill Soaring · ${snap.ringName}`
        : `Soaring Vario · ${snap.ringName}`;
    }
    if (regimeBadgeEl) {
      regimeBadgeEl.dataset.flightRegime = snap.flightRegime;
      if (lastRegimeAnnouncement !== snap.flightRegimeLabel) {
        regimeBadgeEl.textContent = snap.flightRegimeLabel;
        lastRegimeAnnouncement = snap.flightRegimeLabel;
      }
    }
    if (unitMpsBtn) {
      unitMpsBtn.setAttribute('aria-pressed', speedUnit === 'mps' ? 'true' : 'false');
    }
    if (unitKmhBtn) {
      unitKmhBtn.setAttribute('aria-pressed', speedUnit === 'kmh' ? 'true' : 'false');
    }
    if (advisorEl) {
      advisorEl.dataset.advisorMode = snap.liftAdvisor.mode;
    }
    if (advisorModeEl) {
      advisorModeEl.textContent = snap.liftAdvisor.label;
    }
    if (advisorTipEl) {
      advisorTipEl.textContent = snap.liftAdvisor.advice;
    }
    latestBiomeThermal = resolveSoaringBiomeThermalContext(app.spec);
    if (biomeNameEl) biomeNameEl.textContent = latestBiomeThermal.biomeName;
    if (biomeBiasEl) biomeBiasEl.textContent = latestBiomeThermal.liftBiasLabel;
    if (biomeTipEl) biomeTipEl.textContent = latestBiomeThermal.ridgeTip;
    if (craftEnvEl) {
      if (latestSystemSpace?.active) {
        const badge = formatSystemSpaceBadge(latestSystemSpace);
        craftEnvEl.hidden = false;
        craftEnvEl.dataset.craftEnvMode = badge.mode;
        if (craftEnvLabelEl) craftEnvLabelEl.textContent = badge.label;
        if (craftEnvDetailEl) craftEnvDetailEl.textContent = badge.detail;
      } else if (!latestCraftEnvelope) {
        craftEnvEl.hidden = true;
      } else {
        const badge = formatCraftEnvelopeRegimeBadge(latestCraftEnvelope);
        craftEnvEl.hidden = false;
        craftEnvEl.dataset.craftEnvMode = badge.mode;
        if (craftEnvLabelEl) craftEnvLabelEl.textContent = badge.label;
        if (craftEnvDetailEl) craftEnvDetailEl.textContent = badge.detail;
      }
    }
    if (varioCapEl) {
      const rangeVal =
        speedUnit === 'kmh'
          ? (SOARING_VARIO_RANGE_MPS * SOARING_MPS_TO_KMH).toFixed(1)
          : String(SOARING_VARIO_RANGE_MPS);
      const unitLbl = speedUnit === 'kmh' ? 'km/h' : 'm/s';
      varioCapEl.textContent = `Total-Energy Vario (-${rangeVal}..+${rangeVal} ${unitLbl})`;
    }
    if (varioValEl) {
      varioValEl.textContent = teText;
      varioValEl.dataset.regime = snap.regime;
    }
    if (barTrackEl && barFillEl) {
      barTrackEl.setAttribute('aria-valuenow', snap.teClimbMps.toFixed(2));
      barFillEl.dataset.regime = snap.regime;
      const pct = Math.min(50, Math.abs(snap.varioNorm) * 50);
      if (snap.varioNorm >= 0) {
        barFillEl.style.left = '50%';
        barFillEl.style.width = `${pct.toFixed(1)}%`;
      } else {
        barFillEl.style.left = `${(50 - pct).toFixed(1)}%`;
        barFillEl.style.width = `${pct.toFixed(1)}%`;
      }
    }
    if (envelopeEl) {
      envelopeEl.hidden = !snap.oneill.supported;
    }
    if (snap.oneill.supported) {
      if (gravityValEl) {
        gravityValEl.textContent = `${snap.oneill.effectiveGravityG.toFixed(2)} g (${snap.oneill.effectiveGravityMps2.toFixed(1)} m/s²)`;
      }
      if (headroomValEl) {
        headroomValEl.dataset.nearCeiling = snap.oneill.nearCeiling ? 'true' : 'false';
        headroomValEl.textContent =
          snap.oneill.ceilingHeadroomM <= 0
            ? `At Ceiling (${snap.oneill.ceilingM.toLocaleString('en-US')} m)`
            : `+${snap.oneill.ceilingHeadroomM.toLocaleString('en-US')} m (cap ${snap.oneill.ceilingM.toLocaleString('en-US')} m)`;
      }
      if (stripBannerEl) {
        stripBannerEl.hidden = !snap.oneill.strip.supported;
        if (snap.oneill.strip.supported) {
          stripBannerEl.dataset.stripKind = snap.oneill.strip.stripKind;
          if (stripTextEl) stripTextEl.textContent = snap.oneill.strip.stripLabel;
          if (stripLayoutEl) stripLayoutEl.textContent = snap.oneill.strip.layoutLabel;
        }
      }
    }
    if (centeringValEl) centeringValEl.textContent = snap.centeringLabel;
    if (ldValEl) {
      ldValEl.textContent =
        snap.isCylinder && snap.lowGBoostFactor > 1.05
          ? `${snap.effectiveLD.toFixed(1)}:1 (${snap.lowGBoostFactor.toFixed(1)}× 0g)`
          : `${snap.effectiveLD.toFixed(1)}:1`;
    }
    if (bestValEl) bestValEl.textContent = formatXcDistanceKm(snap.bestXcDistM);
    if (legValEl) legValEl.textContent = formatXcDistanceKm(snap.currentXcDistM);
    if (footMetaEl) {
      footMetaEl.textContent = `AGL ${Math.round(snap.aglM)} m · ${formatSoaringSpeed(snap.speedMps, speedUnit)}`;
    }
  };

  const sampleNow = (): SoaringSnapshot => {
    if (stopped) return latest;
    const live = app.readLiveView?.();
    const pos: RingPos = live?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const yawRad = live?.look?.[0] ?? 0;
    let groundH: number | undefined;
    if (typeof opts.readGroundH === 'function') {
      try {
        groundH = opts.readGroundH(pos);
      } catch {
        groundH = undefined;
      }
    }
    latest = stepSoaringTracker(tracker, app.spec, pos, yawRad, nowMs(), groundH);
    renderSnapshot(latest);
    dispatchDocEvent(doc, SOARING_HUD_EVENT, { expanded, speedUnit, snapshot: latest });
    return latest;
  };

  const setExpanded = (next: boolean): void => {
    if (stopped) return;
    expanded = Boolean(next);
    if (panelEl) panelEl.hidden = !expanded;
    if (pillBtn) pillBtn.setAttribute('aria-expanded', String(expanded));
    dispatchDocEvent(doc, SOARING_HUD_EVENT, { expanded, speedUnit, snapshot: latest });
  };

  const setSpeedUnit = (next: SoaringSpeedUnit): void => {
    if (stopped) return;
    const normalized: SoaringSpeedUnit = next === 'kmh' ? 'kmh' : 'mps';
    if (speedUnit === normalized) return;
    speedUnit = normalized;
    renderSnapshot(latest);
    dispatchDocEvent(doc, SOARING_HUD_EVENT, { expanded, speedUnit, snapshot: latest });
  };

  const toggleExpanded = (): boolean => {
    setExpanded(!expanded);
    return expanded;
  };

  const resetBest = (): SoaringSnapshot => {
    if (stopped) return latest;
    resetSoaringTracker(tracker, true);
    return sampleNow();
  };

  const getTelemetrySnapshotText = (): string => formatSoaringTelemetrySnapshot(latest, speedUnit);

  const writeClipboardText = async (text: string): Promise<boolean> => {
    if (typeof opts.copyText === 'function') {
      try {
        await opts.copyText(text);
        return true;
      } catch {
        return false;
      }
    }
    const nav = win?.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
    if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
      try {
        await nav.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to execCommand fallback below.
      }
    }
    if (doc?.body && typeof doc.execCommand === 'function') {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      doc.body.appendChild(ta);
      try {
        ta.select();
        return Boolean(doc.execCommand('copy'));
      } catch {
        return false;
      } finally {
        ta.remove();
      }
    }
    return false;
  };

  const copyTelemetrySnapshot = async (): Promise<boolean> => {
    if (stopped) return false;
    const text = getTelemetrySnapshotText();
    const ok = await writeClipboardText(text);
    if (stopped) return false;
    if (copyStatusEl) {
      copyStatusEl.textContent = ok
        ? 'Copied flight telemetry snapshot to clipboard.'
        : 'Could not copy flight telemetry snapshot.';
    }
    if (copyBtnEl) {
      copyBtnEl.textContent = ok ? 'Copied' : 'Failed';
      if (copyResetTimer !== null) clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => {
        copyResetTimer = null;
        if (!stopped && copyBtnEl) copyBtnEl.textContent = 'Copy';
      }, 1800);
    }
    return ok;
  };

  const onRootKeyDown = (ev: Event): void => {
    const keyEv = ev as KeyboardEvent;
    if (keyEv.code !== 'Escape' && !shouldToggleSoaringHud(keyEv, doc)) {
      ev.stopPropagation();
    }
  };

  if (shouldMount && doc && typeof doc.createElement === 'function') {
    releaseStyle = acquireStyle(doc);
    rootEl = doc.createElement('div');
    rootEl.className = 'aw-sh-root';
    rootEl.setAttribute('role', 'region');
    rootEl.setAttribute('aria-label', 'Sailplane soaring variometer');

    pillBtn = doc.createElement('button');
    pillBtn.type = 'button';
    pillBtn.className = 'aw-sh-pill';
    pillBtn.setAttribute('aria-expanded', 'false');
    pillBtn.addEventListener('click', () => toggleExpanded());

    panelEl = doc.createElement('div');
    panelEl.className = 'aw-sh-panel';
    panelEl.hidden = true;

    const head = doc.createElement('div');
    head.className = 'aw-sh-head';
    titleEl = doc.createElement('h2');
    titleEl.className = 'aw-sh-title';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-sh-close';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => {
      setExpanded(false);
      if (!isSoaringCleanViewActive(doc)) pillBtn?.focus?.();
    });
    head.appendChild(titleEl);
    head.appendChild(closeBtn);

    const toolbar = doc.createElement('div');
    toolbar.className = 'aw-sh-toolbar';
    regimeBadgeEl = doc.createElement('span');
    regimeBadgeEl.className = 'aw-sh-regime-badge';
    regimeBadgeEl.dataset.shFlightRegime = 'true';
    regimeBadgeEl.dataset.flightRegime = 'cruising';
    regimeBadgeEl.setAttribute('role', 'status');
    regimeBadgeEl.setAttribute('aria-live', 'polite');
    regimeBadgeEl.textContent = 'Cruising';

    const unitGroup = doc.createElement('div');
    unitGroup.className = 'aw-sh-units';
    unitGroup.setAttribute('role', 'group');
    unitGroup.setAttribute('aria-label', 'Speed units');
    unitMpsBtn = doc.createElement('button');
    unitMpsBtn.type = 'button';
    unitMpsBtn.className = 'aw-sh-unit-btn';
    unitMpsBtn.dataset.shUnit = 'mps';
    unitMpsBtn.textContent = 'm/s';
    unitMpsBtn.setAttribute('aria-pressed', speedUnit === 'mps' ? 'true' : 'false');
    unitMpsBtn.addEventListener('click', () => setSpeedUnit('mps'));

    unitKmhBtn = doc.createElement('button');
    unitKmhBtn.type = 'button';
    unitKmhBtn.className = 'aw-sh-unit-btn';
    unitKmhBtn.dataset.shUnit = 'kmh';
    unitKmhBtn.textContent = 'km/h';
    unitKmhBtn.setAttribute('aria-pressed', speedUnit === 'kmh' ? 'true' : 'false');
    unitKmhBtn.addEventListener('click', () => setSpeedUnit('kmh'));
    unitGroup.appendChild(unitMpsBtn);
    unitGroup.appendChild(unitKmhBtn);
    toolbar.appendChild(regimeBadgeEl);
    toolbar.appendChild(unitGroup);

    advisorEl = doc.createElement('div');
    advisorEl.className = 'aw-sh-advisor';
    advisorEl.dataset.shLiftAdvisor = 'true';
    advisorEl.dataset.advisorMode = 'ridge-glide';
    advisorModeEl = doc.createElement('span');
    advisorModeEl.className = 'aw-sh-advisor-mode';
    advisorModeEl.dataset.shAdvisorLabel = 'true';
    advisorModeEl.textContent = 'Ridge Glide';
    advisorTipEl = doc.createElement('span');
    advisorTipEl.className = 'aw-sh-advisor-tip';
    advisorTipEl.dataset.shAdvisorTip = 'true';
    advisorEl.appendChild(advisorModeEl);
    advisorEl.appendChild(advisorTipEl);

    craftEnvEl = doc.createElement('div');
    craftEnvEl.className = 'aw-sh-craft-env';
    craftEnvEl.dataset.shCraftEnv = 'true';
    craftEnvEl.dataset.craftEnvMode = 'aero';
    craftEnvEl.setAttribute('role', 'status');
    craftEnvEl.setAttribute('aria-live', 'polite');
    craftEnvEl.hidden = true;
    craftEnvLabelEl = doc.createElement('span');
    craftEnvLabelEl.className = 'aw-sh-craft-env-label';
    craftEnvLabelEl.dataset.shCraftEnvLabel = 'true';
    craftEnvDetailEl = doc.createElement('span');
    craftEnvDetailEl.className = 'aw-sh-craft-env-detail';
    craftEnvDetailEl.dataset.shCraftEnvDetail = 'true';
    craftEnvEl.appendChild(craftEnvLabelEl);
    craftEnvEl.appendChild(craftEnvDetailEl);

    const varioBox = doc.createElement('div');
    varioBox.className = 'aw-sh-vario-box';
    const varioHead = doc.createElement('div');
    varioHead.className = 'aw-sh-vario-head';
    varioCapEl = doc.createElement('span');
    varioCapEl.textContent = 'Total-Energy Vario (-6..+6 m/s)';
    varioValEl = doc.createElement('span');
    varioValEl.className = 'aw-sh-vario-val';
    varioValEl.dataset.regime = 'neutral';
    varioHead.appendChild(varioCapEl);
    varioHead.appendChild(varioValEl);

    barTrackEl = doc.createElement('div');
    barTrackEl.className = 'aw-sh-bar-track';
    barTrackEl.setAttribute('role', 'meter');
    barTrackEl.setAttribute('aria-label', 'Total-Energy variometer climb rate');
    barTrackEl.setAttribute('aria-valuemin', String(-SOARING_VARIO_RANGE_MPS));
    barTrackEl.setAttribute('aria-valuemax', String(SOARING_VARIO_RANGE_MPS));
    barTrackEl.setAttribute('aria-valuenow', '0');
    const zeroMark = doc.createElement('div');
    zeroMark.className = 'aw-sh-bar-zero';
    zeroMark.setAttribute('aria-hidden', 'true');
    barFillEl = doc.createElement('div');
    barFillEl.className = 'aw-sh-bar-fill';
    barFillEl.dataset.regime = 'neutral';
    barTrackEl.appendChild(zeroMark);
    barTrackEl.appendChild(barFillEl);
    varioBox.appendChild(varioHead);
    varioBox.appendChild(barTrackEl);

    envelopeEl = doc.createElement('div');
    envelopeEl.className = 'aw-sh-envelope';
    envelopeEl.dataset.shEnvelope = 'oneill';
    envelopeEl.hidden = true;
    const envGrid = doc.createElement('div');
    envGrid.className = 'aw-sh-env-grid';
    const makeEnvCell = (
      labelText: string,
      dataAttr: 'shGravity' | 'shHeadroom',
    ): HTMLSpanElement => {
      const cell = doc.createElement('div');
      cell.className = 'aw-sh-env-cell';
      const lbl = doc.createElement('span');
      lbl.className = 'aw-sh-label';
      lbl.textContent = labelText;
      const val = doc.createElement('span');
      val.className = 'aw-sh-env-val';
      val.dataset[dataAttr] = 'true';
      cell.appendChild(lbl);
      cell.appendChild(val);
      envGrid.appendChild(cell);
      return val;
    };
    gravityValEl = makeEnvCell('Spin Gravity g(h)', 'shGravity');
    headroomValEl = makeEnvCell('Ceiling (0.85 R)', 'shHeadroom');
    stripBannerEl = doc.createElement('div');
    stripBannerEl.className = 'aw-sh-strip-banner';
    stripBannerEl.dataset.shStrip = 'banner';
    stripBannerEl.dataset.stripKind = 'land';
    stripBannerEl.hidden = true;
    stripTextEl = doc.createElement('span');
    stripTextEl.dataset.shStripText = 'true';
    stripLayoutEl = doc.createElement('span');
    stripLayoutEl.className = 'aw-sh-strip-layout';
    stripLayoutEl.dataset.shStripLayout = 'true';
    stripBannerEl.appendChild(stripTextEl);
    stripBannerEl.appendChild(stripLayoutEl);
    envelopeEl.appendChild(envGrid);
    envelopeEl.appendChild(stripBannerEl);

    const grid = doc.createElement('div');
    grid.className = 'aw-sh-grid';
    const makeCell = (labelText: string): HTMLSpanElement => {
      const cell = doc.createElement('div');
      cell.className = 'aw-sh-cell';
      const lbl = doc.createElement('span');
      lbl.className = 'aw-sh-label';
      lbl.textContent = labelText;
      const val = doc.createElement('span');
      val.className = 'aw-sh-val';
      cell.appendChild(lbl);
      cell.appendChild(val);
      grid.appendChild(cell);
      return val;
    };
    centeringValEl = makeCell('Thermal Core');
    ldValEl = makeCell('Effective L/D');
    bestValEl = makeCell('XC Best');
    legValEl = makeCell('Current Leg');

    const foot = doc.createElement('div');
    foot.className = 'aw-sh-foot';
    footMetaEl = doc.createElement('span');
    const footActions = doc.createElement('div');
    footActions.className = 'aw-sh-foot-actions';
    copyBtnEl = doc.createElement('button');
    copyBtnEl.type = 'button';
    copyBtnEl.className = 'aw-sh-copy';
    copyBtnEl.dataset.shAction = 'copy-snapshot';
    copyBtnEl.setAttribute('aria-label', 'Copy flight telemetry snapshot');
    copyBtnEl.textContent = 'Copy';
    copyBtnEl.addEventListener('click', () => {
      void copyTelemetrySnapshot();
    });
    const resetBtn = doc.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'aw-sh-reset';
    resetBtn.textContent = 'Reset XC';
    resetBtn.addEventListener('click', () => {
      resetBest();
    });
    footActions.appendChild(copyBtnEl);
    footActions.appendChild(resetBtn);
    foot.appendChild(footMetaEl);
    foot.appendChild(footActions);

    copyStatusEl = doc.createElement('span');
    copyStatusEl.className = 'aw-sh-copy-status';
    copyStatusEl.dataset.shCopyStatus = 'true';
    copyStatusEl.setAttribute('role', 'status');
    copyStatusEl.setAttribute('aria-live', 'polite');

    const biomeBox = doc.createElement('div');
    biomeBox.className = 'aw-sh-biome';
    biomeBox.setAttribute('data-sh-biome', 'true');
    const biomeHead = doc.createElement('div');
    biomeHead.className = 'aw-sh-biome-head';
    biomeNameEl = doc.createElement('span');
    biomeNameEl.className = 'aw-sh-biome-name';
    biomeBiasEl = doc.createElement('span');
    biomeBiasEl.className = 'aw-sh-biome-bias';
    biomeHead.appendChild(biomeNameEl);
    biomeHead.appendChild(biomeBiasEl);
    biomeTipEl = doc.createElement('span');
    biomeTipEl.className = 'aw-sh-biome-tip';
    biomeBox.appendChild(biomeHead);
    biomeBox.appendChild(biomeTipEl);

    panelEl.appendChild(head);
    panelEl.appendChild(toolbar);
    panelEl.appendChild(advisorEl);
    panelEl.appendChild(craftEnvEl);
    panelEl.appendChild(biomeBox);
    panelEl.appendChild(varioBox);
    panelEl.appendChild(envelopeEl);
    panelEl.appendChild(grid);
    panelEl.appendChild(foot);
    panelEl.appendChild(copyStatusEl);

    rootEl.appendChild(pillBtn);
    rootEl.appendChild(panelEl);
    rootEl.addEventListener('keydown', onRootKeyDown);
    (doc.body ?? doc.documentElement)?.appendChild(rootEl);
  }

  const onWindowKeyDown = (ev: Event): void => {
    if (stopped) return;
    const keyEv = ev as KeyboardEvent;
    if (expanded && shouldHandleSoaringHudEscape(keyEv, doc)) {
      keyEv.preventDefault?.();
      keyEv.stopPropagation?.();
      setExpanded(false);
      if (!isSoaringCleanViewActive(doc)) pillBtn?.focus?.();
      return;
    }
    if (!shouldToggleSoaringHud(keyEv, doc)) return;
    keyEv.preventDefault?.();
    toggleExpanded();
  };
  // Capture phase ensures Escape closes the HUD before packages/input/capture.ts intercepts it.
  win?.addEventListener?.('keydown', onWindowKeyDown, true);

  const onCraftEnvelope = (ev: Event): void => {
    if (stopped || !ev || seenCraftEnvEvents.has(ev)) return;
    seenCraftEnvEvents.add(ev);
    const parsed = parseCraftEnvelopeEventDetail((ev as CustomEvent<unknown>).detail);
    if (!parsed) return;
    latestCraftEnvelope = parsed;
    renderSnapshot(latest);
  };
  doc?.addEventListener?.(SOARING_CRAFT_ENVELOPE_EVENT, onCraftEnvelope, { passive: true });
  win?.addEventListener?.(SOARING_CRAFT_ENVELOPE_EVENT, onCraftEnvelope, { passive: true });

  const onSystemSpaceRender = (ev: Event): void => {
    if (stopped || !ev || seenSystemSpaceEvents.has(ev)) return;
    seenSystemSpaceEvents.add(ev);
    const parsed = parseSystemSpaceRenderDetail((ev as CustomEvent<unknown>).detail);
    if (!parsed) return;
    latestSystemSpace = parsed.active ? parsed : null;
    renderSnapshot(latest);
  };
  doc?.addEventListener?.(SOARING_SYSTEM_SPACE_EVENT, onSystemSpaceRender, { passive: true });
  win?.addEventListener?.(SOARING_SYSTEM_SPACE_EVENT, onSystemSpaceRender, { passive: true });

  const offView = app.sim?.on('view', () => {
    if (!stopped) sampleNow();
  });

  const offRing = app.onRingChange?.(() => {
    if (stopped) return;
    latestCraftEnvelope = null;
    latestSystemSpace = null;
    latestBiomeThermal = resolveSoaringBiomeThermalContext(app.spec);
    resetSoaringTracker(tracker, true);
    sampleNow();
  });

  renderSnapshot(latest);
  dispatchDocEvent(doc, SOARING_HUD_EVENT, { expanded, speedUnit, snapshot: latest });
  if (sampleMs > 0) {
    timer = setInterval(() => {
      if (!stopped) sampleNow();
    }, sampleMs);
  }

  return {
    get expanded(): boolean {
      return expanded && !stopped;
    },
    get speedUnit(): SoaringSpeedUnit {
      return speedUnit;
    },
    setExpanded,
    toggleExpanded,
    setSpeedUnit,
    getTelemetrySnapshotText,
    copyTelemetrySnapshot,
    sampleNow,
    resetBest,
    getSnapshot: () => latest,
    getCraftEnvelope: () => latestCraftEnvelope,
    getSystemSpaceSignal: () => latestSystemSpace,
    getBiomeThermalContext: () => latestBiomeThermal,
    stop(): void {
      if (stopped) return;
      stopped = true;
      expanded = false;
      latestCraftEnvelope = null;
      latestSystemSpace = null;
      if (copyResetTimer !== null) {
        clearTimeout(copyResetTimer);
        copyResetTimer = null;
      }
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      safeCall(offView);
      safeCall(offRing);
      safeCall(() => doc?.removeEventListener?.(SOARING_CRAFT_ENVELOPE_EVENT, onCraftEnvelope));
      safeCall(() => win?.removeEventListener?.(SOARING_CRAFT_ENVELOPE_EVENT, onCraftEnvelope));
      safeCall(() => doc?.removeEventListener?.(SOARING_SYSTEM_SPACE_EVENT, onSystemSpaceRender));
      safeCall(() => win?.removeEventListener?.(SOARING_SYSTEM_SPACE_EVENT, onSystemSpaceRender));
      safeCall(() => win?.removeEventListener?.('keydown', onWindowKeyDown, true));
      safeCall(() => rootEl?.removeEventListener?.('keydown', onRootKeyDown));
      safeCall(() => rootEl?.remove?.());
      rootEl = null;
      pillBtn = null;
      panelEl = null;
      craftEnvEl = null;
      craftEnvLabelEl = null;
      craftEnvDetailEl = null;
      biomeNameEl = null;
      biomeBiasEl = null;
      biomeTipEl = null;
      copyBtnEl = null;
      copyStatusEl = null;
      safeCall(releaseStyle);
      releaseStyle = null;
    },
  };
}

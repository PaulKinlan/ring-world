// Lazy-loaded `?flags=digging` main-thread controller wiring `@arcward/sim` terrain digging,
// `@arcward/worldgen` `VolumeStore` + `fillPaddedChunk`, auto-discovered `MessagePort` chunk
// streaming into `DiggingPass`, OPFS/IDB/memory per-ring edit-log persistence, conflict-free
// `KeyQ` / `Shift+Q` hotkeys, ARIA `aria-live="polite"` feedback, and `obs` telemetry.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  type ApplyDigOptions,
  type ApplyDigOutcome,
  applyDigAtView,
  applyDigOp,
  createWorld,
  DIG_ANCHOR_OFFSET_M,
  DIGGING_FLAG,
  type DigBrushKind,
  type DigBrushPatch,
  type DigBrushTool,
  drainDirtyChunks,
  getActiveDigVolume,
  getDiggingState,
  MAX_DIG_RADIUS_M,
  MAX_DIG_REACH_M,
  MIN_DIG_CADENCE_TICKS,
  MIN_DIG_RADIUS_M,
  setDigBrush,
  setRing,
  setWorldDigging,
  TICK_HZ,
  teleport,
  undoWorldDig,
  type World,
} from '@arcward/sim';
import {
  chunkKeyId,
  heightAt,
  type PaddedChunkField,
  type RingContext,
  type VolumeBrushOp,
  type VolumeChunkKey,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { type SharedRafHandle, subscribeSharedRaf } from '../shared/raf-loop.ts';
import { SHARED_EDIT_MAX_DIG_RADIUS_M } from '../shared-edits/dig-payload.ts';
import { playerEdits } from '../shared-edits/player-tools.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { isSharedWorldPath } from '../shared-world/pathname.ts';
import { DIG_HOTKEY_CODE, shouldIgnoreDiggingHotkey } from '../skeleton/bare-launcher-flags.ts';
import { buildToolBrushOpForHit, extractDirtyChunkSyncBatch, resolveDigAimHit } from './aim.ts';
import {
  DIG_HOW_TO_HINT,
  DIG_SALVAGE_YIELD_EVENT,
  DIG_STRATA_GENERATORS,
  type DigGeneratorStrataProfile,
  type DigSalvageYieldDetail,
  evaluateWebDigSalvageYield,
  hasCuratedWebDigStrataProfile,
  isWebDigPosOnOptionBWindow,
  resolveWebDigOptionBBandPairs,
  resolveWebDigStrataProfile,
  shouldCloseDiggingOnEscape,
  type WebDigStratum,
} from './excavation-bridge.ts';
import {
  createDiggingRenderSender,
  type DiggingDensityChunkPayload,
  type DiggingRenderSender,
} from './render-bridge.ts';
import { digCommand, sharedBrush } from './shared.ts';
import { createDiggingSimSender, type DiggingSimSender } from './sim-bridge.ts';

export {
  createDiggingSimSender,
  type DiggingSimPortMessage,
  type DiggingSimPortPayload,
  type DiggingSimSender,
  isDiggingSimPortMessage,
} from './sim-bridge.ts';

export {
  DIG_HOTKEY_CODE,
  DIG_HOW_TO_HINT,
  DIG_SALVAGE_YIELD_EVENT,
  DIG_STRATA_GENERATORS,
  type DigGeneratorStrataProfile,
  type DigSalvageYieldDetail,
  hasCuratedWebDigStrataProfile,
  isWebDigPosOnOptionBWindow,
  resolveDigAimHit,
  resolveWebDigOptionBBandPairs,
  resolveWebDigStrataProfile,
  shouldCloseDiggingOnEscape,
  shouldIgnoreDiggingHotkey,
  type WebDigStratum,
};

import {
  createDiggingStore,
  type DiggingPersistedEntry,
  type DiggingRingSave,
  type DiggingStore,
  type DiggingStoreOptions,
  MAX_PERSISTED_DIG_EDITS,
  sanitizeBrushOp,
} from './store.ts';

/** The reticle's words when there is no ground in reach to dig (too far, or looking at the sky). */
export const DIG_MISS_LABEL = `Too far · aim at ground within ${MAX_DIG_REACH_M} m`;
/** Default interactive web brush radius (m) so the first press of Q / Apply carves an unmistakable crater. */
export const DEFAULT_WEB_DIG_RADIUS_M = 2.5;
/** Default interactive web brush strength (`1.0` = full crater depth on the first press). */
export const DEFAULT_WEB_DIG_STRENGTH = 1.0;
/** Duration (ms) of the brief hit-feedback flash on the center aim reticle when a dig lands. */
export const DIG_RETICLE_FLASH_MS = 220;
/** CustomEvent dispatched on `doc` whenever digging state or ARIA status updates. */
export const DIGGING_STATE_EVENT = 'arcward:digging-state';
/** Stylesheet element ID for the ref-counted Terrain Digging HUD rules. */
export const DIGGING_HUD_STYLE_ID = 'aw-digging-hud-styles';

export const DIGGING_HUD_CSS = `
html.aw-clean .aw-digging-hud,
body.aw-clean .aw-digging-hud,
.aw-clean .aw-digging-hud,
body:has(.aw-ui.aw-clean) .aw-digging-hud,
.aw-ui.aw-clean .aw-digging-hud,
html.aw-clean .aw-digging-reticle,
body.aw-clean .aw-digging-reticle,
.aw-clean .aw-digging-reticle,
body:has(.aw-ui.aw-clean) .aw-digging-reticle,
.aw-ui.aw-clean .aw-digging-reticle {
  display: none;
}
.aw-digging-live {
  position: fixed;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.aw-digging-hud {
  position: fixed;
  left: 14px;
  bottom: 64px;
  z-index: var(--aw-z-hud-pill, 15);
  box-sizing: border-box;
  min-width: 0;
  width: min(300px, calc(100dvw - 28px));
  max-width: min(300px, calc(100dvw - 28px));
  overflow-wrap: anywhere;
  overflow-x: hidden;
  padding: 9px 11px;
  border-radius: 10px;
  background: rgba(12, 18, 28, 0.94);
  color: #f0f6fc;
  font: 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  border: 1px solid rgba(147, 197, 253, 0.36);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.48);
  backdrop-filter: blur(6px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])), body:has(.aw-toast.aw-show)) > .aw-digging-hud {
  bottom: 116px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) > .aw-digging-hud {
  bottom: 148px;
}
:where(body:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) > .aw-digging-hud {
  bottom: 168px;
}
:where(body:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) > .aw-digging-hud {
  bottom: 196px;
}
.aw-ui .aw-area .aw-digging-hud,
.aw-area .aw-digging-hud {
  position: static;
  left: auto;
  right: auto;
  bottom: auto;
  pointer-events: auto;
  min-width: 0;
  width: min(300px, calc(100dvw - 24px));
  max-width: 100%;
  overflow-x: hidden;
}
.aw-digging-hint {
  margin: 0 0 6px;
  font: 500 11px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #cbd5e1;
}
.aw-digging-hud[hidden] {
  display: none;
}
.aw-digging-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: 2px 8px;
  margin-bottom: 6px;
}
.aw-digging-shortcut {
  font-size: 11px;
  color: #cbd5e1;
  min-width: 0;
  max-width: 100%;
}
.aw-digging-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}
.aw-digging-btn {
  appearance: none;
  min-height: 28px;
  max-width: 100%;
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid rgba(147, 197, 253, 0.42);
  background: rgba(20, 34, 56, 0.94);
  color: #f0f6fc;
  font: 600 12px/1.2 system-ui, -apple-system, sans-serif;
  white-space: normal;
  text-align: center;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-digging-btn:hover:not(:disabled) {
  background: rgba(30, 52, 86, 0.96);
  border-color: rgba(125, 211, 252, 0.85);
}
.aw-digging-btn[aria-pressed="true"] {
  background: #0e6f8c;
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-digging-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.aw-digging-btn:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-digging-radius {
  align-self: center;
  min-width: 3.4em;
  text-align: center;
  font-variant-numeric: tabular-nums;
  color: #e2e8f0;
}
.aw-digging-strata {
  font: 600 11px/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #bae6fd;
  margin-bottom: 4px;
}
.aw-digging-counts {
  font-size: 11px;
  color: #cbd5e1;
  margin-bottom: 3px;
  font-variant-numeric: tabular-nums;
}
.aw-digging-status {
  font-size: 11.5px;
  color: #f8fafc;
}
.aw-digging-reticle {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  z-index: 9;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  user-select: none;
}
.aw-digging-reticle[hidden] {
  display: none;
}
.aw-digging-reticle-ring {
  position: relative;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 2px solid rgba(226, 232, 240, 0.72);
  box-shadow: 0 0 0 1px rgba(10, 15, 24, 0.75);
  transition: border-color 110ms ease, transform 110ms ease, box-shadow 110ms ease;
}
.aw-digging-reticle-dot {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 4px;
  height: 4px;
  transform: translate(-50%, -50%);
  border-radius: 999px;
  background: rgba(248, 250, 252, 0.92);
  box-shadow: 0 0 2px rgba(0, 0, 0, 0.8);
}
/* The three states differ by shape and size as well as colour (#4830):
   can dig = a larger solid ring with a filled centre; can't reach = a small dashed ring
   struck through; bedrock = a square with a bar across it. */
.aw-digging-reticle-ring::after {
  content: "";
  position: absolute;
  left: 50%;
  top: 50%;
  width: 0;
  height: 3px;
  border-radius: 2px;
  background: currentColor;
  transform: translate(-50%, -50%);
}
.aw-digging-reticle[data-state="hit"] .aw-digging-reticle-ring {
  width: 34px;
  height: 34px;
  border-width: 3px;
  border-color: #7ee7ff;
  box-shadow: 0 0 0 1px rgba(10, 15, 24, 0.8), 0 0 10px rgba(126, 231, 255, 0.45);
  animation: aw-digging-reticle-in 140ms ease-out;
}
.aw-digging-reticle[data-state="hit"] .aw-digging-reticle-dot {
  width: 10px;
  height: 10px;
  background: #7ee7ff;
}
.aw-digging-reticle[data-state="foundation"] .aw-digging-reticle-ring {
  border-color: #fbbf24;
  border-width: 3px;
  border-radius: 5px;
  color: #fbbf24;
}
.aw-digging-reticle[data-state="foundation"] .aw-digging-reticle-ring::after {
  width: 14px;
  height: 4px;
}
.aw-digging-reticle[data-state="foundation"] .aw-digging-reticle-dot {
  display: none;
}
.aw-digging-reticle[data-state="miss"] .aw-digging-reticle-ring {
  border-color: rgba(226, 232, 240, 0.8);
  border-style: dashed;
  color: rgba(226, 232, 240, 0.9);
}
.aw-digging-reticle[data-state="miss"] .aw-digging-reticle-ring::after {
  width: 30px;
  height: 2px;
  transform: translate(-50%, -50%) rotate(-45deg);
  box-shadow: 0 0 0 1px rgba(10, 15, 24, 0.7);
}
.aw-digging-reticle[data-state="miss"] .aw-digging-reticle-dot {
  display: none;
}
@keyframes aw-digging-reticle-in {
  from { transform: scale(0.7); }
  to { transform: scale(1); }
}
.aw-digging-reticle[data-flash="true"] .aw-digging-reticle-ring {
  transform: scale(1.38);
  border-color: #ffffff;
  box-shadow: 0 0 0 2px rgba(126, 231, 255, 0.9), 0 0 16px rgba(126, 231, 255, 0.85);
}
.aw-digging-reticle-label {
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(12, 18, 28, 0.84);
  border: 1px solid rgba(147, 197, 253, 0.32);
  color: #f0f6fc;
  font: 600 12.5px/1.3 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.65);
}
.aw-digging-reticle[data-state="miss"] .aw-digging-reticle-label {
  color: #cbd5e1;
  border-color: rgba(148, 163, 184, 0.28);
}
.aw-digging-reticle[data-state="foundation"] .aw-digging-reticle-label {
  color: #fde68a;
  border-color: rgba(251, 191, 36, 0.45);
}
@media (max-width: 600px) {
  .aw-digging-hud {
    left: 10px;
    right: 10px;
    min-width: 0;
    max-width: calc(100vw - 20px);
  }
  .aw-digging-btn {
    min-height: 32px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-digging-btn,
  .aw-digging-reticle-ring {
    transition: none;
  }
  .aw-digging-reticle[data-flash="true"] .aw-digging-reticle-ring {
    transform: none;
  }
  .aw-digging-reticle[data-state="hit"] .aw-digging-reticle-ring {
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-digging-hud,
  .aw-digging-strata,
  .aw-digging-reticle-label {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-digging-reticle-ring,
  .aw-digging-reticle[data-state] .aw-digging-reticle-ring {
    forced-color-adjust: auto;
    border-color: CanvasText;
    color: CanvasText;
    box-shadow: none;
  }
  .aw-digging-reticle[data-state="hit"] .aw-digging-reticle-dot {
    background: CanvasText;
  }
  .aw-digging-reticle-dot {
    forced-color-adjust: auto;
    background: CanvasText;
    box-shadow: none;
  }
  .aw-digging-shortcut,
  .aw-digging-hint,
  .aw-digging-radius,
  .aw-digging-counts,
  .aw-digging-status {
    color: CanvasText;
  }
  .aw-digging-btn,
  .aw-digging-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-digging-btn[aria-pressed="true"],
  .aw-digging-btn[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-digging-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-digging-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const diggingStyleRefCounts = new WeakMap<Document, number>();

function acquireDiggingStyles(doc: Document | undefined): boolean {
  if (!doc || typeof doc.createElement !== 'function') return false;
  const target = doc.head ?? doc.documentElement;
  if (!target || typeof target.appendChild !== 'function') return false;
  const prev = diggingStyleRefCounts.get(doc) ?? 0;
  diggingStyleRefCounts.set(doc, prev + 1);
  if (
    prev === 0 &&
    (typeof doc.getElementById !== 'function' || !doc.getElementById(DIGGING_HUD_STYLE_ID))
  ) {
    const style = doc.createElement('style');
    style.id = DIGGING_HUD_STYLE_ID;
    style.textContent = DIGGING_HUD_CSS;
    target.appendChild(style);
  }
  return true;
}

function releaseDiggingStyles(doc: Document | undefined): void {
  if (!doc) return;
  const count = diggingStyleRefCounts.get(doc) ?? 0;
  if (count <= 0) return;
  if (count === 1) {
    diggingStyleRefCounts.delete(doc);
    if (typeof doc.getElementById === 'function') {
      doc.getElementById(DIGGING_HUD_STYLE_ID)?.remove();
    }
  } else {
    diggingStyleRefCounts.set(doc, count - 1);
  }
}

const BRUSH_KINDS: readonly DigBrushKind[] = ['dig', 'fill', 'flatten', 'smooth'];
const RADIUS_STEP_M = 0.5;

export interface DigAimStatus {
  readonly hit: boolean;
  readonly distM: number | null;
  readonly hitFoundation: boolean;
  readonly state: 'hit' | 'foundation' | 'miss';
  readonly label: string;
}

export interface DiggingRenderSyncBatch {
  readonly ringKey: string;
  readonly upserts: readonly DiggingDensityChunkPayload[];
  readonly removals: readonly string[];
}

export interface DiggingControllerStats {
  readonly active: boolean;
  readonly ringKey: string;
  readonly panelOpen: boolean;
  readonly seamOverlay: boolean;
  readonly tool: DigBrushTool;
  readonly editCount: number;
  readonly undoDepth: number;
  readonly editedChunkCount: number;
  readonly volumeByteLength: number;
  readonly totalFoundationHits: number;
  readonly lastMessage: string;
  readonly lastReason: string | null;
}

export interface DiggingController {
  readonly ready: Promise<void>;
  readonly store: DiggingStore;
  readonly panelOpen: boolean;
  getTool(): DigBrushTool;
  setTool(patch: DigBrushPatch): DigBrushTool;
  getStats(): DiggingControllerStats;
  setPanelOpen(open: boolean): void;
  setDebugSeamOverlay(enabled: boolean): void;
  getAimStatus(): DigAimStatus;
  digAtView(opts?: ApplyDigOptions): ApplyDigOutcome;
  applyOp(op: VolumeBrushOp, opts?: ApplyDigOptions): ApplyDigOutcome;
  undo(): boolean;
  clearAll(): boolean;
  flush(): Promise<void>;
  /** Returns the most recent M5 excavation salvage yield, or `null` if none yet / after ring swap. */
  getLastSalvageYield(): DigSalvageYieldDetail | null;
  stop(): void;
}

export interface AttachDiggingOptions extends DiggingStoreOptions {
  /** Dedicated MessagePort transferred to `apps/web/src/workers/render.ts`. */
  readonly renderPort?: MessagePort | null;
  /** Optional injected sender for tests. */
  readonly renderSender?: DiggingRenderSender | null;
  /** Dedicated MessagePort transferred to `apps/web/src/workers/sim.ts` for live collision sync. */
  readonly simPort?: MessagePort | null;
  /** Optional injected sim-worker sender for tests. */
  readonly simSender?: DiggingSimSender | null;
  /** Optional pre-built persistence store (not disposed automatically on `stop()`). */
  readonly store?: DiggingStore;
  /** Override document (`globalThis.document`). */
  readonly doc?: Document;
  /** Override window (`globalThis.window`). */
  readonly win?: Window;
  /** Monotonic ms clock for deterministic cadence tests (`() => Date.now()`). */
  readonly nowMs?: () => number;
  /** Mount compact corner HUD + `aria-live="polite"` status node when DOM supports it (default true). */
  readonly mountHud?: boolean;
  /** Test observer invoked on every chunk batch synced toward `DiggingPass`. */
  readonly onRenderSync?: (batch: DiggingRenderSyncBatch) => void;
  /** Test observer invoked when ARIA live feedback changes. */
  readonly onStatusMessage?: (message: string) => void;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function emitEvent(doc: Pick<Document, 'dispatchEvent'>, type: string, detail: unknown): void {
  if (typeof CustomEvent === 'function') {
    doc.dispatchEvent(new CustomEvent(type, { detail }));
  } else {
    doc.dispatchEvent({ type, detail } as unknown as Event);
  }
}

function formatOutcomeMessage(kind: DigBrushKind, outcome: ApplyDigOutcome): string {
  if (outcome.applied) {
    const verb =
      kind === 'dig'
        ? 'Excavated'
        : kind === 'fill'
          ? 'Filled'
          : kind === 'flatten'
            ? 'Flattened'
            : 'Smoothed';
    const chunkCount = outcome.dirtyChunks.length;
    const base = `${verb} ${chunkCount} ${chunkCount === 1 ? 'chunk' : 'chunks'}`;
    return outcome.result?.hitFoundation
      ? `${base} (reached unbreakable ring foundation).`
      : `${base}.`;
  }
  switch (outcome.reason) {
    case 'no-hit':
      return 'No terrain within 16 m reach.';
    case 'out-of-reach':
      return 'Target is out of 16 m reach.';
    case 'cadence':
      return 'Brush cooling down.';
    case 'no-change':
      return outcome.result?.hitFoundation
        ? 'Blocked by unbreakable ring foundation.'
        : 'No terrain change at target.';
    case 'no-ring':
      return 'Waiting for ring to finish loading.';
    case 'disabled':
      return 'Digging is disabled.';
    default:
      return 'Dig edit skipped.';
  }
}

/**
 * Attaches the `?flags=digging` main-thread simulation, OPFS edit-log store,
 * `MessagePort` `DiggingPass` chunk bridge, conflict-free `KeyQ`/`Shift+Q` controls,
 * and `aria-live="polite"` status feedback cleanly to `app`.
 */
export function attachDiggingBridge(
  app: Pick<App, 'spec' | 'sim' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachDiggingOptions = {},
): DiggingController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const nowMs = opts.nowMs ?? (() => Date.now());
  const shared = isSharedWorldPath(win?.location?.pathname) ? playerEdits(app) : null;
  let sharedIds: string[] = [];
  const pendingYields = new Map<string, DigSalvageYieldDetail>();
  const ownsStore = opts.store === undefined;
  const store = opts.store ?? createDiggingStore(opts);
  const ownsSender = opts.renderSender === undefined && opts.renderPort != null;
  const renderSender: DiggingRenderSender | null =
    opts.renderSender ?? (opts.renderPort ? createDiggingRenderSender(opts.renderPort) : null);
  const ownsSimSender = opts.simSender === undefined && opts.simPort != null;
  const cursor = { command: 0, revision: 0 };
  const simSender: DiggingSimSender | null =
    opts.simSender ?? (opts.simPort ? createDiggingSimSender(opts.simPort, cursor) : null);

  const world: World = createWorld([DIGGING_FLAG]);
  setWorldDigging(world, true);
  setDigBrush(world, {
    radiusM: DEFAULT_WEB_DIG_RADIUS_M,
    strength: DEFAULT_WEB_DIG_STRENGTH,
  });

  const startMs = nowMs();
  let tickBase = 0;
  let stopped = false;
  let loadGen = 0;
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = activeSpec ? ringKey(activeSpec) : '';
  let cachedCtxSpec: RingSpec | undefined;
  let cachedCtx: RingContext | null = null;
  let paddedScratch: PaddedChunkField | undefined;
  const syncedColumnCompanions = new Map<string, Set<string>>();

  let panelOpen = false;
  let seamOverlay = false;
  let lastMessage = '';
  let lastReason: string | null = null;
  let lastSalvageYield: DigSalvageYieldDetail | null = null;
  let persistedEntries: DiggingPersistedEntry[] = [];
  let nextPersistedSeq = 1;
  let dirtyPersistence = false;
  let fallbackView: { readonly pos: RingPos; readonly look: readonly [number, number] } | null =
    null;

  // DOM handles (only mounted when `mountHud !== false` and real/capable Document is present).
  let liveRegionEl: HTMLElement | null = null;
  let hudRootEl: HTMLElement | null = null;
  let hudStrataEl: HTMLElement | null = null;
  let hudStatusEl: HTMLElement | null = null;
  let hudKindEl: HTMLElement | null = null;
  let hudRadiusEl: HTMLElement | null = null;
  let hudCountsEl: HTMLElement | null = null;
  let hudSeamBtn: HTMLButtonElement | null = null;
  let reticleEl: HTMLElement | null = null;
  let reticleLabelEl: HTMLElement | null = null;
  let reticleFlashTimer: ReturnType<typeof setTimeout> | null = null;
  let reticleRaf: SharedRafHandle | null = null;
  let hasHudStyles = false;
  let mountObserver: MutationObserver | null = null;

  const getContext = (spec: RingSpec): RingContext | null => {
    if (cachedCtxSpec === spec) return cachedCtx;
    cachedCtxSpec = spec;
    try {
      cachedCtx = sharedMainRingContext(spec);
    } catch {
      cachedCtx = null;
    }
    return cachedCtx;
  };

  const elapsedSessionTicks = (): number =>
    Math.floor(Math.max(0, nowMs() - startMs) * (TICK_HZ / 1000));

  const syncWorldView = (): void => {
    const view = app.readCurrentView?.() ?? app.readLiveView?.() ?? fallbackView;
    if (view && isFinitePos(view.pos)) {
      const yaw = Number.isFinite(view.look?.[0]) ? (view.look[0] as number) : world.view.yaw;
      const pitch = Number.isFinite(view.look?.[1]) ? (view.look[1] as number) : world.view.pitch;
      teleport(world, view.pos, [yaw, pitch]);
    }
    const targetTick = tickBase + elapsedSessionTicks();
    if (targetTick > world.tick) {
      world.tick = targetTick;
    }
  };

  const buildStats = (): DiggingControllerStats => {
    const rt = getDiggingState(world);
    const active = getActiveDigVolume(world);
    return {
      active: Boolean(activeSpec),
      ringKey: activeRingKey,
      panelOpen,
      seamOverlay,
      tool: { ...rt.tool },
      editCount: persistedEntries.length,
      undoDepth: rt.log.length,
      editedChunkCount: active ? active.store.editedChunkCount : 0,
      volumeByteLength: active ? active.store.byteLength : 0,
      totalFoundationHits: rt.totalFoundationHits,
      lastMessage,
      lastReason,
    };
  };

  const formatToolVerb = (kind: DigBrushKind): string => {
    switch (kind) {
      case 'dig':
        return 'Dig';
      case 'fill':
        return 'Fill';
      case 'flatten':
        return 'Flatten';
      case 'smooth':
        return 'Smooth';
    }
  };

  const computeAimStatus = (): DigAimStatus => {
    const rt = getDiggingState(world);
    if (stopped || !activeSpec) {
      return {
        hit: false,
        distM: null,
        hitFoundation: false,
        state: 'miss',
        label: DIG_MISS_LABEL,
      };
    }
    syncWorldView();
    const ctx = getContext(activeSpec);
    if (!ctx) {
      return {
        hit: false,
        distM: null,
        hitFoundation: false,
        state: 'miss',
        label: DIG_MISS_LABEL,
      };
    }
    const activeVol = getActiveDigVolume(world);
    const { hit } = resolveDigAimHit(ctx, activeVol?.store ?? null, world.view, MAX_DIG_REACH_M);
    if (!hit.hit || !Number.isFinite(hit.distM)) {
      return {
        hit: false,
        distM: null,
        hitFoundation: false,
        state: 'miss',
        label: DIG_MISS_LABEL,
      };
    }
    if (hit.hitFoundation) {
      return {
        hit: true,
        distM: hit.distM,
        hitFoundation: true,
        state: 'foundation',
        label: `Bedrock ${hit.distM.toFixed(1)} m · Unbreakable foundation`,
      };
    }
    const verb = formatToolVerb(rt.tool.kind);
    return {
      hit: true,
      distM: hit.distM,
      hitFoundation: false,
      state: 'hit',
      label: `Ground ${hit.distM.toFixed(1)} m · Q to ${verb} (${rt.tool.radiusM.toFixed(1)} m)`,
    };
  };

  const updateReticle = (): void => {
    if (!reticleEl) return;
    reticleEl.hidden = !panelOpen;
    if (!panelOpen) return;
    const aim = computeAimStatus();
    reticleEl.setAttribute('data-state', aim.state);
    if (reticleLabelEl && reticleLabelEl.textContent !== aim.label) {
      reticleLabelEl.textContent = aim.label;
    }
  };

  const triggerReticleFlash = (): void => {
    if (!reticleEl || !panelOpen) return;
    reticleEl.setAttribute('data-flash', 'true');
    if (reticleFlashTimer !== null) {
      clearTimeout(reticleFlashTimer);
      reticleFlashTimer = null;
    }
    const timer = setTimeout(() => {
      reticleFlashTimer = null;
      if (!stopped && reticleEl) {
        reticleEl.setAttribute('data-flash', 'false');
      }
    }, DIG_RETICLE_FLASH_MS);
    (timer as { unref?: () => void }).unref?.();
    reticleFlashTimer = timer;
  };

  const refreshUi = (): void => {
    const stats = buildStats();
    if (liveRegionEl) {
      liveRegionEl.textContent = lastMessage;
    }
    if (hudRootEl) {
      hudRootEl.hidden = !panelOpen;
    }
    if (hudKindEl) {
      hudKindEl.textContent = stats.tool.kind;
    }
    if (hudRadiusEl) {
      hudRadiusEl.textContent = `${stats.tool.radiusM.toFixed(1)} m`;
    }
    if (hudCountsEl) {
      hudCountsEl.textContent = `${stats.editCount} edits · ${stats.editedChunkCount} chunks`;
    }
    if (hudStrataEl) {
      const profile = resolveWebDigStrataProfile(activeSpec);
      const pairs = resolveWebDigOptionBBandPairs(activeSpec);
      const guardSuffix = pairs > 0 ? ` · Option B ${pairs}L+${pairs}W Glass Guard` : '';
      hudStrataEl.textContent = `Strata: ${profile.flavorLabel}${guardSuffix}`;
    }
    if (hudSeamBtn) {
      hudSeamBtn.setAttribute('aria-pressed', seamOverlay ? 'true' : 'false');
      hudSeamBtn.textContent = seamOverlay ? 'Seam Grid: On' : 'Seam Grid: Off';
    }
    if (hudStatusEl) {
      hudStatusEl.textContent = lastMessage || 'Ready (press Q to dig)';
    }
    updateReticle();
    if (doc) {
      emitEvent(doc, DIGGING_STATE_EVENT, stats);
    }
  };

  const announce = (msg: string): void => {
    lastMessage = msg;
    opts.onStatusMessage?.(msg);
    refreshUi();
  };

  const persistCurrentRing = (): void => {
    if (shared || stopped || activeRingKey.length === 0) return;
    dirtyPersistence = false;
    const rt = getDiggingState(world);
    const record: DiggingRingSave = {
      version: 1,
      ringKey: activeRingKey,
      updatedAtMs: Math.max(0, Math.round(nowMs())),
      tool: { ...rt.tool },
      entries: persistedEntries.slice(),
    };
    store.save(record);
  };

  const syncDirtyChunks = (): void => {
    // recordDirtyChunks only reports newly queued keys; consume each batch so a
    // second edit or undo in the very same chunk invalidates the mesh again.
    const dirtyChunks = drainDirtyChunks(world);
    if (stopped || !activeSpec || activeRingKey.length === 0 || dirtyChunks.length === 0) return;
    const ctx = getContext(activeSpec);
    if (!ctx) return;

    const activeVol = getActiveDigVolume(world);
    if (!activeVol) {
      renderSender?.clear(activeRingKey);
      const removals: string[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < dirtyChunks.length; i++) {
        const k = dirtyChunks[i] as VolumeChunkKey;
        const id = chunkKeyId(k.cs, k.cu, k.ch);
        if (!seen.has(id)) {
          seen.add(id);
          removals.push(id);
        }
      }
      opts.onRenderSync?.({ ringKey: activeRingKey, upserts: [], removals });
      return;
    }

    const batch = extractDirtyChunkSyncBatch(
      ctx,
      activeVol.store,
      dirtyChunks,
      paddedScratch,
      syncedColumnCompanions,
    );
    paddedScratch = batch.paddedScratch;
    if (batch.upserts.length === 0 && batch.removals.length === 0) return;
    renderSender?.syncChunks(activeRingKey, batch.upserts, batch.removals);
    opts.onRenderSync?.({
      ringKey: activeRingKey,
      upserts: batch.upserts,
      removals: batch.removals,
    });
  };

  // Only the sim can author this private port's reverse direction. Undo to the
  // common prefix using exact chunk snapshots, then replay surviving strokes.
  // Never use the player path here: no echo, salvage, reach check from the camera,
  // or reticle feedback for work done by the drone.
  const onDigPatch = ({ data }: MessageEvent): void => {
    if (
      stopped ||
      !activeSpec ||
      data?.type !== 'digPatch' ||
      data.ringKey !== activeRingKey ||
      data.command !== cursor.command ||
      !Number.isSafeInteger(data.revision) ||
      data.revision <= cursor.revision ||
      !Number.isSafeInteger(data.keep) ||
      data.keep < 0 ||
      data.keep > persistedEntries.length ||
      persistedEntries.length - data.keep > getDiggingState(world).log.length ||
      !Array.isArray(data.ops) ||
      data.ops.length > MAX_PERSISTED_DIG_EDITS
    )
      return;
    const ops: VolumeBrushOp[] = [];
    for (const raw of data.ops) {
      const op = sanitizeBrushOp(raw);
      if (!op) return;
      ops.push(op);
    }
    cursor.revision = data.revision;
    const rt = getDiggingState(world);
    const lastEditTick = rt.lastEditTick;
    while (persistedEntries.length > data.keep) {
      const undone = undoWorldDig(world);
      if (!undone) return;
      persistedEntries.pop();
    }
    for (const op of ops) {
      const outcome = applyDigOp(world, op, { ignoreCadence: true, reachOrigin: op.centre });
      if (!outcome.entry) continue;
      persistedEntries.push({
        seq: nextPersistedSeq++,
        tick: outcome.entry.tick,
        op: outcome.entry.op,
      });
    }
    rt.lastEditTick = lastEditTick;
    persistCurrentRing();
    syncDirtyChunks();
    refreshUi();
  };
  if (ownsSimSender) {
    opts.simPort?.addEventListener('message', onDigPatch);
    opts.simPort?.start();
  }

  const resetWorldVolumeForRing = (
    spec: RingSpec,
    spawn?: RingPos,
    look?: readonly [number, number],
  ): void => {
    const rt = getDiggingState(world);
    const savedTool = { ...rt.tool };
    setWorldDigging(world, false);
    const liveView = app.readCurrentView?.() ?? app.readLiveView?.() ?? fallbackView;
    const initPos =
      spawn && isFinitePos(spawn) ? spawn : (liveView?.pos ?? { ts0: 0, s: 0, u: 0, h: 10 });
    const initLook: readonly [number, number] =
      look && Number.isFinite(look[0]) && Number.isFinite(look[1])
        ? look
        : (liveView?.look ?? [0, 0]);
    setRing(world, spec, initPos, initLook);
    setWorldDigging(world, true);
    setDigBrush(world, savedTool);
  };

  const loadRingAsync = async (spec: RingSpec, rk: string, gen: number): Promise<void> => {
    if (shared) {
      shared.refresh();
      return;
    }
    let saved: DiggingRingSave | null = null;
    try {
      saved = await store.load(rk);
    } catch (err) {
      obs.error(err, { kind: 'dig.store.load' });
      return;
    }
    if (stopped || gen !== loadGen || activeRingKey !== rk) return;
    if (!saved) {
      refreshUi();
      return;
    }

    if (saved.tool) {
      setDigBrush(world, saved.tool);
    }

    if (saved.entries.length === 0) {
      refreshUi();
      return;
    }

    // Preserve any live edits that occurred while OPFS load was in flight by replaying persisted
    // edits first and appending early local edits cleanly on top.
    const earlyEntries = persistedEntries.slice();
    const combinedOps = [
      ...saved.entries.map((e) => ({ tick: e.tick, op: e.op })),
      ...earlyEntries.map((e) => ({ tick: e.tick, op: e.op })),
    ];

    resetWorldVolumeForRing(spec);
    persistedEntries = [];
    nextPersistedSeq = 1;

    const ctx = getContext(spec);
    for (let i = 0; i < combinedOps.length; i++) {
      const item = combinedOps[i];
      if (!item) continue;
      const op = item.op;
      // Temporarily align view pos close to edit center so replay respects MAX_DIG_REACH_M cleanly.
      teleport(world, op.centre, [world.view.yaw, world.view.pitch]);
      world.tick = Math.max(world.tick, item.tick);
      const outcome = applyDigOp(world, op, { ignoreCadence: true });
      if (outcome.applied && outcome.entry) {
        persistedEntries.push({
          seq: nextPersistedSeq++,
          tick: outcome.entry.tick,
          op: outcome.entry.op,
        });
      }
    }
    const sessionNow = elapsedSessionTicks();
    // Prevent historical OPFS tick numbers from freezing `world.tick` and locking out future digs
    // with `cadence`, while keeping live cadence intact when early local edits were merged (#5781).
    const cadenceHeadroom = earlyEntries.length === 0 ? MIN_DIG_CADENCE_TICKS : 0;
    tickBase = Math.max(tickBase, world.tick - sessionNow + cadenceHeadroom);
    syncWorldView();

    if (earlyEntries.length > 0) {
      persistCurrentRing();
    } else {
      dirtyPersistence = false;
    }

    syncDirtyChunks();
    if (persistedEntries.length > 0) {
      simSender?.restore(
        // The worker still owns early strokes and their authenticated task IDs.
        // Send only the historical prefix, not a second copy of the live edits.
        (ownsSimSender ? saved.entries : persistedEntries).map((e) => e.op),
        activeRingKey,
      );
    }

    const vol = getActiveDigVolume(world);
    const editedChunks = vol ? vol.store.editedChunkCount : 0;
    obs.event('dig.web.restore', {
      entries: persistedEntries.length,
      editedChunks,
      hasCtx: Boolean(ctx),
    });
    announce(
      editedChunks > 0
        ? `Restored ${persistedEntries.length} ${persistedEntries.length === 1 ? 'edit' : 'edits'} across ${editedChunks} ${editedChunks === 1 ? 'chunk' : 'chunks'}.`
        : 'Digging ready.',
    );
  };

  const publishYield = (detail: DigSalvageYieldDetail): void => {
    lastSalvageYield = detail;
    if (doc) emitEvent(doc, DIG_SALVAGE_YIELD_EVENT, detail);
  };

  // Append in the common case. Rebuild only if a rejection, filtering or an
  // earlier server sequence invalidated the prefix already in the volume.
  const offShared = shared?.subscribe((ops, ring) => {
    if (stopped || !activeSpec || ring !== activeRingKey) return;
    const digs = ops.filter((op) => op.kind === 'dig');
    const nextIds = digs.map((op) => op.clientOpId);
    for (const [id, detail] of pendingYields) {
      const entry = digs.find((op) => op.clientOpId === id);
      if (entry?.state === 'pending') continue;
      pendingYields.delete(id);
      if (entry) publishYield(detail);
    }
    const reset = sharedIds.some((id, i) => id !== nextIds[i]);
    if (!reset && digs.length === sharedIds.length) return;
    const rt = getDiggingState(world);
    const lastEditTick = rt.lastEditTick;
    if (reset) {
      syncedColumnCompanions.clear();
      persistedEntries = [];
      sharedIds = [];
      setWorldDigging(world, false);
      setWorldDigging(world, true);
      renderSender?.clear(activeRingKey);
      simSender?.clear(activeRingKey);
      opts.onRenderSync?.({ ringKey: activeRingKey, upserts: [], removals: [] });
    }
    const rock = getContext(activeSpec)?.materialIds.rock ?? rt.tool.fillMaterial;
    for (const entry of digs.slice(sharedIds.length)) {
      const op = sharedBrush(entry, rock);
      if (!op) continue;
      const { entry: applied } = applyDigOp(world, op, {
        ignoreCadence: true,
        reachOrigin: op.centre,
      });
      if (!applied) continue;
      persistedEntries.push({ seq: nextPersistedSeq++, tick: applied.tick, op: applied.op });
      simSender?.applyOp(applied.op, activeRingKey);
    }
    sharedIds = nextIds;
    rt.lastEditTick = lastEditTick;
    syncDirtyChunks();
    refreshUi();
  });

  const applyOutcomeAndSync = (
    outcome: ApplyDigOutcome,
    toolKind: DigBrushKind,
  ): ApplyDigOutcome => {
    lastReason = outcome.reason ?? null;
    if (outcome.applied && outcome.entry) {
      const op = outcome.entry.op;
      const submitted = shared?.submit(activeRingKey, digCommand(op));
      if (shared && !submitted) {
        undoWorldDig(world);
        syncDirtyChunks();
        announce(shared.client?.status().lastNotice ?? 'Shared digging unavailable.');
        return { applied: false, reason: 'invalid-op', entry: null, result: null, dirtyChunks: [] };
      }
      if (submitted && activeSpec) {
        const canonical = sharedBrush(submitted, getContext(activeSpec)?.materialIds.rock ?? 3);
        const same =
          canonical &&
          canonical.kind === op.kind &&
          canonical.radiusM === op.radiusM &&
          canonical.strength === op.strength &&
          (op.kind !== 'fill' ||
            (canonical.kind === 'fill' && canonical.material === op.material)) &&
          (op.kind !== 'flatten' ||
            (canonical.kind === 'flatten' && canonical.targetHM === op.targetHM));
        // An empty id cannot match the wire protocol. Force a canonical replay
        // for rounded strengths, non-rock fill and smooth → flatten.
        sharedIds.push(same ? submitted.clientOpId : '');
      }
      persistedEntries.push({
        seq: nextPersistedSeq++,
        tick: outcome.entry.tick,
        op: outcome.entry.op,
      });
      persistCurrentRing();
      syncDirtyChunks();
      simSender?.applyOp(outcome.entry.op, activeRingKey);
      triggerReticleFlash();
      const vol = getActiveDigVolume(world);
      obs.count('dig.web.apply', 1);
      obs.event('dig.web.apply', {
        kind: toolKind,
        dirtyChunks: outcome.dirtyChunks.length,
        editedChunks: vol ? vol.store.editedChunkCount : 0,
        hitFoundation: Boolean(outcome.result?.hitFoundation),
      });
      if (toolKind === 'dig' && activeSpec) {
        const digCtx = getContext(activeSpec);
        const centre = outcome.entry.op.centre;
        let surfaceH = centre.h;
        if (digCtx) {
          const sampled = heightAt(digCtx, centre.ts0, centre.s, centre.u);
          if (Number.isFinite(sampled)) surfaceH = sampled;
        }
        const yieldDetail = evaluateWebDigSalvageYield(
          activeSpec,
          activeRingKey,
          centre,
          surfaceH,
          outcome.entry.op.radiusM,
          outcome.entry.op.strength ?? getDiggingState(world).tool.strength,
        );
        if (submitted) pendingYields.set(submitted.clientOpId, yieldDetail);
        else publishYield(yieldDetail);
      }
    } else if (outcome.result?.hitFoundation) {
      obs.count('dig.web.foundation', 1);
    } else {
      obs.count('dig.web.miss', 1);
    }
    announce(formatOutcomeMessage(toolKind, outcome));
    return outcome;
  };

  const digAtView = (digOpts: ApplyDigOptions = {}): ApplyDigOutcome => {
    if (stopped || !activeSpec) {
      return {
        applied: false,
        reason: stopped ? 'disabled' : 'no-ring',
        entry: null,
        result: null,
        dirtyChunks: [],
      };
    }
    syncWorldView();
    const rt = getDiggingState(world);
    if (isWebDigPosOnOptionBWindow(activeSpec, world.view.pos, rt.tool.radiusM)) {
      lastReason = 'option-b-window';
      obs.count('dig.web.option_b_blocked', 1);
      announce(
        "Hull Glass Protected — Cannot Excavate Window Bay (O'Neill Option B glass window strip).",
      );
      return {
        applied: false,
        reason: 'invalid-op',
        entry: null,
        result: null,
        dirtyChunks: [],
      };
    }
    const ctx = getContext(activeSpec);
    const activeVol = getActiveDigVolume(world);
    const maxReachM =
      digOpts.maxReachM !== undefined && Number.isFinite(digOpts.maxReachM) && digOpts.maxReachM > 0
        ? Math.min(MAX_DIG_REACH_M, digOpts.maxReachM)
        : MAX_DIG_REACH_M;
    const resolved = ctx
      ? resolveDigAimHit(ctx, activeVol?.store ?? null, world.view, maxReachM)
      : null;
    if (resolved?.usedAssist && resolved.hit.hit) {
      if (isWebDigPosOnOptionBWindow(activeSpec, resolved.hit.pos, rt.tool.radiusM)) {
        lastReason = 'option-b-window';
        obs.count('dig.web.option_b_blocked', 1);
        announce(
          "Hull Glass Protected — Cannot Excavate Window Bay (O'Neill Option B glass window strip).",
        );
        return {
          applied: false,
          reason: 'invalid-op',
          entry: null,
          result: null,
          dirtyChunks: [],
        };
      }
      const op = buildToolBrushOpForHit(rt.tool, resolved.hit);
      const safeOp =
        op.kind === 'dig' && resolved.hit.distM > maxReachM - DIG_ANCHOR_OFFSET_M - 0.01
          ? { ...op, centre: resolved.hit.pos }
          : op;
      const outcome = applyDigOp(world, safeOp, digOpts);
      return applyOutcomeAndSync({ ...outcome, hit: resolved.hit }, rt.tool.kind);
    }
    const outcome = applyDigAtView(world, digOpts);
    return applyOutcomeAndSync(outcome, rt.tool.kind);
  };

  const applyOp = (op: VolumeBrushOp, digOpts: ApplyDigOptions = {}): ApplyDigOutcome => {
    if (stopped || !activeSpec) {
      return {
        applied: false,
        reason: stopped ? 'disabled' : 'no-ring',
        entry: null,
        result: null,
        dirtyChunks: [],
      };
    }
    syncWorldView();
    if (op?.centre && isWebDigPosOnOptionBWindow(activeSpec, op.centre, op.radiusM)) {
      lastReason = 'option-b-window';
      obs.count('dig.web.option_b_blocked', 1);
      announce(
        "Hull Glass Protected — Cannot Excavate Window Bay (O'Neill Option B glass window strip).",
      );
      return {
        applied: false,
        reason: 'invalid-op',
        entry: null,
        result: null,
        dirtyChunks: [],
      };
    }
    const outcome = applyDigOp(world, op, digOpts);
    return applyOutcomeAndSync(outcome, op.kind);
  };

  const undo = (): boolean => {
    if (shared || stopped || !activeSpec) return false;
    syncWorldView();
    const undone = undoWorldDig(world);
    if (!undone) {
      lastReason = 'no-change';
      announce('Nothing to undo.');
      return false;
    }
    lastReason = null;
    if (persistedEntries.length > 0) {
      persistedEntries.pop();
    }
    persistCurrentRing();
    syncDirtyChunks();
    simSender?.undo(activeRingKey);
    obs.event('dig.web.undo', {
      dirtyChunks: undone.dirtyChunks.length,
      remainingEdits: persistedEntries.length,
    });
    announce(`Undid edit (${persistedEntries.length} remaining).`);
    return true;
  };

  const clearAll = (): boolean => {
    if (shared || stopped || !activeSpec) return false;
    const hadAny =
      persistedEntries.length > 0 || (getActiveDigVolume(world)?.store.editedChunkCount ?? 0) > 0;
    persistedEntries = [];
    nextPersistedSeq = 1;
    syncedColumnCompanions.clear();
    resetWorldVolumeForRing(activeSpec);
    persistCurrentRing();
    renderSender?.clear(activeRingKey);
    simSender?.clear(activeRingKey);
    opts.onRenderSync?.({ ringKey: activeRingKey, upserts: [], removals: [] });
    obs.event('dig.web.clear', { ringKey: activeRingKey });
    announce(hadAny ? 'Cleared all ring excavations.' : 'No excavations to clear.');
    return hadAny;
  };

  const setTool = (patch: DigBrushPatch): DigBrushTool => {
    const next = setDigBrush(
      world,
      shared && patch.radiusM !== undefined
        ? { ...patch, radiusM: Math.min(SHARED_EDIT_MAX_DIG_RADIUS_M, patch.radiusM) }
        : patch,
    );
    if (persistedEntries.length > 0) {
      persistCurrentRing();
    }
    announce(`Tool: ${next.kind} (${next.radiusM.toFixed(1)} m)`);
    return next;
  };

  const setPanelOpen = (open: boolean): void => {
    if (stopped) return;
    panelOpen = Boolean(open);
    if (reticleRaf) {
      if (panelOpen) reticleRaf.resume();
      else reticleRaf.pause();
    }
    refreshUi();
  };

  const setDebugSeamOverlay = (enabled: boolean): void => {
    if (stopped) return;
    seamOverlay = Boolean(enabled);
    renderSender?.setDebugSeamOverlay(seamOverlay, activeRingKey || undefined);
    announce(seamOverlay ? 'Voxel seam overlay enabled.' : 'Voxel seam overlay disabled.');
  };

  // Mount compact accessible HUD + discrete aria-live status node if DOM supports it.
  if (
    opts.mountHud !== false &&
    doc &&
    typeof doc.createElement === 'function' &&
    doc.body &&
    typeof doc.body.append === 'function'
  ) {
    hasHudStyles = acquireDiggingStyles(doc);
    const liveEl = doc.createElement('div');
    liveEl.className = 'aw-digging-live';
    liveEl.setAttribute('role', 'status');
    liveEl.setAttribute('aria-live', 'polite');
    liveEl.setAttribute('aria-atomic', 'true');
    doc.body.append(liveEl);
    liveRegionEl = liveEl;

    const pill = doc.createElement('section');
    pill.className = 'aw-digging-hud';
    pill.setAttribute('aria-label', 'Terrain Digging Controls');
    pill.hidden = !panelOpen;

    const header = doc.createElement('div');
    header.className = 'aw-digging-head';
    const title = doc.createElement('strong');
    title.textContent = 'Terrain Digging';
    const shortcut = doc.createElement('span');
    shortcut.className = 'aw-digging-shortcut';
    shortcut.textContent = 'Q carve · Shift+Q panel';
    header.append(title, shortcut);
    pill.append(header);

    const hintEl = doc.createElement('p');
    hintEl.className = 'aw-digging-hint';
    hintEl.setAttribute('data-dig-hint', 'true');
    hintEl.textContent = DIG_HOW_TO_HINT;
    pill.append(hintEl);

    const makeHudBtn = (
      label: string,
      onClick: () => void,
      ariaLabel?: string,
    ): HTMLButtonElement => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-digging-btn';
      btn.textContent = label;
      if (ariaLabel) btn.setAttribute('aria-label', ariaLabel);
      btn.addEventListener('click', (ev: Event) => {
        if ((ev as MouseEvent).detail > 0) btn.blur?.();
        onClick();
      });
      return btn;
    };

    const row = doc.createElement('div');
    row.className = 'aw-digging-row';

    const kindBtn = makeHudBtn('dig', () => {
      const cur = getDiggingState(world).tool.kind;
      const idx = BRUSH_KINDS.indexOf(cur);
      const next = BRUSH_KINDS[(idx + 1) % BRUSH_KINDS.length] ?? 'dig';
      setTool({ kind: next });
    });
    hudKindEl = kindBtn;

    const radDownBtn = makeHudBtn(
      '-',
      () => {
        const cur = getDiggingState(world).tool.radiusM;
        setTool({ radiusM: Math.max(MIN_DIG_RADIUS_M, cur - RADIUS_STEP_M) });
      },
      'Decrease brush radius',
    );

    const radSpan = doc.createElement('span');
    radSpan.className = 'aw-digging-radius';
    hudRadiusEl = radSpan;

    const radUpBtn = makeHudBtn(
      '+',
      () => {
        const cur = getDiggingState(world).tool.radiusM;
        setTool({ radiusM: Math.min(MAX_DIG_RADIUS_M, cur + RADIUS_STEP_M) });
      },
      'Increase brush radius',
    );

    row.append(kindBtn, radDownBtn, radSpan, radUpBtn);
    pill.append(row);

    const actions = doc.createElement('div');
    actions.className = 'aw-digging-row';

    const applyBtn = makeHudBtn('Apply (Q)', () => {
      digAtView({ ignoreCadence: true });
    });
    const undoBtn = makeHudBtn('Undo', () => {
      undo();
    });
    const seamBtn = makeHudBtn('Seam Grid: Off', () => {
      setDebugSeamOverlay(!seamOverlay);
    });
    seamBtn.setAttribute('aria-pressed', 'false');
    hudSeamBtn = seamBtn;
    const clearBtn = makeHudBtn('Reset', () => {
      clearAll();
    });

    // Local undo/reset would diverge from the shared log. Neither is a public dig command.
    if (shared) actions.append(applyBtn, seamBtn);
    else actions.append(applyBtn, undoBtn, seamBtn, clearBtn);
    pill.append(actions);

    const strataEl = doc.createElement('div');
    strataEl.className = 'aw-digging-strata';
    strataEl.setAttribute('data-dig-strata', 'true');
    hudStrataEl = strataEl;

    const countsEl = doc.createElement('div');
    countsEl.className = 'aw-digging-counts';
    hudCountsEl = countsEl;

    const statusEl = doc.createElement('div');
    statusEl.className = 'aw-digging-status';
    hudStatusEl = statusEl;

    pill.append(strataEl, countsEl, statusEl);

    const attachToArea = (): boolean => {
      // Play controls together on the right (#4827): the brush opens in the right column,
      // directly under Walk / Fly / Craft (or under the Tools dock when those are elsewhere).
      const right = doc.querySelector?.('.aw-area.aw-top-right');
      if (right) {
        const above =
          right.querySelector?.(':scope > .aw-p-mode') ??
          right.querySelector?.(':scope > .aw-p-tool-dock');
        if (above) above.after(pill);
        else right.append(pill);
        return true;
      }
      const area =
        doc.querySelector?.('.aw-area.aw-bottom-left') ??
        doc.querySelector?.('.aw-area.aw-bottom-right');
      if (!area) return false;
      area.append(pill);
      return true;
    };

    if (!attachToArea()) {
      doc.body.append(pill);
      if (typeof MutationObserver !== 'undefined') {
        const obsMut = new MutationObserver(() => {
          if (stopped || !hudRootEl) {
            obsMut.disconnect();
            mountObserver = null;
            return;
          }
          if (attachToArea()) {
            obsMut.disconnect();
            mountObserver = null;
          }
        });
        obsMut.observe(doc.body, { childList: true, subtree: true });
        mountObserver = obsMut;
      }
    }
    hudRootEl = pill;

    const reticle = doc.createElement('div');
    reticle.className = 'aw-digging-reticle';
    reticle.setAttribute('data-dig-reticle', 'true');
    reticle.setAttribute('data-state', 'miss');
    reticle.setAttribute('data-flash', 'false');
    reticle.setAttribute('aria-hidden', 'true');
    reticle.hidden = !panelOpen;

    const ringEl = doc.createElement('div');
    ringEl.className = 'aw-digging-reticle-ring';
    const dotEl = doc.createElement('div');
    dotEl.className = 'aw-digging-reticle-dot';
    ringEl.append(dotEl);

    const labelEl = doc.createElement('div');
    labelEl.className = 'aw-digging-reticle-label';
    labelEl.setAttribute('data-dig-reticle-label', 'true');
    labelEl.textContent = DIG_MISS_LABEL;

    reticle.append(ringEl, labelEl);
    doc.body.append(reticle);
    reticleEl = reticle;
    reticleLabelEl = labelEl;

    if (
      win &&
      typeof win.requestAnimationFrame === 'function' &&
      typeof win.cancelAnimationFrame === 'function'
    ) {
      reticleRaf = subscribeSharedRaf(
        () => {
          if (!stopped && panelOpen) updateReticle();
        },
        {
          win,
          doc,
          intervalMs: 120,
          startPaused: !panelOpen,
        },
      );
    }
  }

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !isFinitePos(m.pos)) return;
    fallbackView = {
      pos: m.pos,
      look: [m.look[0], m.look[1]],
    };
  });

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreDiggingHotkey(ev, doc)) return;
    ev.preventDefault();
    if (ev.shiftKey) {
      setPanelOpen(!panelOpen);
    } else {
      if (!panelOpen) setPanelOpen(true);
      digAtView();
    }
  };
  const onEscapeKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !shouldCloseDiggingOnEscape(ev, doc, panelOpen)) return;
    ev.preventDefault();
    ev.stopPropagation?.();
    setPanelOpen(false);
  };
  win?.addEventListener('keydown', onKeyDown as EventListener);
  win?.addEventListener('keydown', onEscapeKeyDown as EventListener, true);

  let readyPromise: Promise<void> = Promise.resolve();
  if (activeSpec) {
    activeRingKey = ringKey(activeSpec);
    resetWorldVolumeForRing(activeSpec);
    refreshUi();
    obs.event('dig.web.ready', { ringKey: activeRingKey });
    const myGen = ++loadGen;
    readyPromise = loadRingAsync(activeSpec, activeRingKey, myGen);
  }

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    if (activeRingKey.length > 0 && dirtyPersistence) {
      persistCurrentRing();
      void store.flush().catch(() => {});
    }
    const prevKey = activeRingKey;
    sharedIds = [];
    pendingYields.clear();
    activeSpec = next.spec;
    activeRingKey = next.spec ? ringKey(next.spec) : '';
    persistedEntries = [];
    nextPersistedSeq = 1;
    syncedColumnCompanions.clear();
    dirtyPersistence = false;
    lastReason = null;
    lastSalvageYield = null;
    if (prevKey) {
      renderSender?.clear(prevKey);
      simSender?.clear(prevKey);
    }
    if (prevKey !== activeRingKey) {
      cursor.command = 0;
      cursor.revision = 0;
    }
    const myGen = ++loadGen;
    if (!next.spec) {
      setWorldDigging(world, false);
      announce('No ring active.');
      return;
    }
    resetWorldVolumeForRing(next.spec, next.spawn, next.look);
    announce('Digging ready for ring.');
    obs.event('dig.web.ready', { ringKey: activeRingKey });
    readyPromise = loadRingAsync(next.spec, activeRingKey, myGen);
  });

  return {
    get ready() {
      return readyPromise;
    },
    get store() {
      return store;
    },
    get panelOpen() {
      return panelOpen;
    },
    getTool: () => ({ ...getDiggingState(world).tool }),
    setTool,
    getStats: buildStats,
    setPanelOpen,
    setDebugSeamOverlay,
    getAimStatus: computeAimStatus,
    digAtView,
    applyOp,
    undo,
    clearAll,
    flush: () => store.flush(),
    getLastSalvageYield: () => lastSalvageYield,
    stop() {
      if (stopped) return;
      if (activeRingKey.length > 0 && dirtyPersistence) {
        persistCurrentRing();
      }
      stopped = true;
      offShared?.();
      loadGen++;
      lastSalvageYield = null;
      offRing?.();
      offView?.();
      win?.removeEventListener('keydown', onKeyDown as EventListener);
      win?.removeEventListener('keydown', onEscapeKeyDown as EventListener, true);
      mountObserver?.disconnect();
      mountObserver = null;
      reticleRaf?.dispose();
      reticleRaf = null;
      if (reticleFlashTimer !== null) {
        clearTimeout(reticleFlashTimer);
        reticleFlashTimer = null;
      }
      reticleEl?.remove();
      reticleEl = null;
      reticleLabelEl = null;
      hudRootEl?.remove();
      hudRootEl = null;
      hudStrataEl = null;
      liveRegionEl?.remove();
      liveRegionEl = null;
      hudStatusEl = null;
      hudKindEl = null;
      hudRadiusEl = null;
      hudCountsEl = null;
      hudSeamBtn = null;
      if (hasHudStyles) {
        hasHudStyles = false;
        releaseDiggingStyles(doc);
      }
      renderSender?.clear(activeRingKey || undefined);
      if (ownsSender) {
        renderSender?.close();
      }
      simSender?.clear(activeRingKey || undefined);
      if (ownsSimSender) {
        opts.simPort?.removeEventListener('message', onDigPatch);
        simSender?.close();
      }
      void store
        .flush()
        .catch(() => {})
        .finally(() => {
          if (ownsStore) {
            try {
              store.dispose();
            } catch {
              // Isolate dispose errors during teardown.
            }
          }
        });
    },
  };
}

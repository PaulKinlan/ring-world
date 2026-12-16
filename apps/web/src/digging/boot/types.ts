import type { RingPos } from '@arcward/core';
import {
  type ApplyDigOptions,
  type ApplyDigOutcome,
  type DigBrushKind,
  type DigBrushPatch,
  type DigBrushTool,
  MAX_DIG_REACH_M,
} from '@arcward/sim';
import type { VolumeBrushOp } from '@arcward/worldgen';
import type { SharedRafHandle } from '../../shared/raf-loop.ts';
import type { DigSalvageYieldDetail } from '../excavation-bridge.ts';
import type { DiggingDensityChunkPayload, DiggingRenderSender } from '../render-bridge.ts';
import type { DiggingSimSender } from '../sim-bridge.ts';
import type { DiggingStore, DiggingStoreOptions } from '../store.ts';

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

export const BRUSH_KINDS: readonly DigBrushKind[] = ['dig', 'fill', 'flatten', 'smooth'];
export const RADIUS_STEP_M = 0.5;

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
  readonly pathname?: string;
  readonly sharedMode?: boolean;
}

export interface DigHudHandles {
  readonly liveRegionEl: HTMLElement;
  readonly hudRootEl: HTMLElement;
  readonly hudStrataEl: HTMLElement;
  readonly hudStatusEl: HTMLElement;
  readonly hudKindEl: HTMLElement;
  readonly hudRadiusEl: HTMLElement;
  readonly hudCountsEl: HTMLElement;
  readonly hudSeamBtn: HTMLButtonElement;
  readonly reticleEl: HTMLElement;
  readonly reticleLabelEl: HTMLElement;
  readonly reticleRaf: SharedRafHandle | null;
  unmount(): void;
}

export interface DigHudCallbacks {
  isStopped(): boolean;
  isPanelOpen(): boolean;
  onCycleKind(): void;
  onStepRadius(delta: number): void;
  onApply(): void;
  onUndo(): void;
  onToggleSeam(): void;
  onReset(): void;
  onReticleFrame(): void;
}

export function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

export function emitEvent(
  doc: Pick<Document, 'dispatchEvent'>,
  type: string,
  detail: unknown,
): void {
  if (typeof CustomEvent === 'function') {
    doc.dispatchEvent(new CustomEvent(type, { detail }));
  } else {
    doc.dispatchEvent({ type, detail } as unknown as Event);
  }
}

export function formatToolVerb(kind: DigBrushKind): string {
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
}

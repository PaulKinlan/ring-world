// Main-thread render relay for `?flags=echo-stones` (#193 / #1720):
// Listens to `ECHO_STONES_EVENT`, `A11Y_SETTINGS_CHANGE_EVENT`, OS `prefers-reduced-motion`,
// and `app.onRingChange` cleanly from outside `boot.ts`, streaming deduplicated visual stone
// batches over the transferred `EchoStonesSender` MessagePort to `EchoStonesPass`.
import { ECHO_AUDIBLE_RANGE_M } from '@arcward/audio';
import type { RingKey } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import {
  A11Y_SETTINGS_CHANGE_EVENT,
  A11Y_SETTINGS_STORAGE_KEY,
  type A11yPreferences,
  ECHO_STONES_EVENT,
  type EchoStonesPanelDetail,
  loadA11yPreferences,
} from '@arcward/ui';
import type { App } from '../app.ts';
import {
  createEchoStonesSender,
  ECHO_STONE_PULSE_EVENT,
  type EchoCadence,
  type EchoStonePulseDetail,
  type EchoStoneRenderItem,
  type EchoStonesSender,
  type EchoTimbre,
  hashEchoStoneId,
  MAX_VISIBLE_ECHO_STONES,
} from './render-bridge.ts';

export interface EchoStonesRenderRelay {
  stop(): void;
}

export interface EchoStonesRenderRelayOptions {
  readonly renderPort?: MessagePort | null;
  readonly doc?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  readonly win?: Pick<Window, 'matchMedia'> & { readonly localStorage?: Storage | null };
  readonly storage?: Pick<Storage, 'getItem'> | null;
}

function clamp01(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

/** Converts `@arcward/ui` `ECHO_STONES_EVENT` detail into visual `EchoStoneRenderItem[]`. */
export function echoStonesDetailToRenderItems(
  detail: EchoStonesPanelDetail | null | undefined,
): EchoStoneRenderItem[] {
  if (!detail?.active || !Array.isArray(detail.stones) || detail.stones.length === 0) {
    return [];
  }
  const playingId = detail.playback?.active ? detail.playback.stoneId : null;
  const nearestId = detail.nearest?.id ?? null;
  const cap = Math.min(detail.stones.length, MAX_VISIBLE_ECHO_STONES);
  const out: EchoStoneRenderItem[] = [];

  for (let i = 0; i < cap; i++) {
    const stone = detail.stones[i];
    if (!stone) continue;
    const activePlaying = playingId !== null && stone.id === playingId;
    const isNearest = nearestId !== null && stone.id === nearestId;
    const distProx = Number.isFinite(stone.distanceM)
      ? clamp01(1 - stone.distanceM / ECHO_AUDIBLE_RANGE_M)
      : 0;
    const activation = activePlaying ? 1 : isNearest ? 0.65 : clamp01(0.18 + distProx * 0.27);
    const scale = activePlaying ? 1.08 : 1;
    out.push({
      pos: stone.pos,
      timbre: stone.timbre as EchoTimbre,
      cadence: stone.cadence as EchoCadence,
      patina: clamp01(stone.patina, 0),
      activation,
      scale,
      seed: hashEchoStoneId(stone.id),
    });
  }
  return out;
}

function buildRenderBatchSignature(rk: RingKey, items: readonly EchoStoneRenderItem[]): string {
  if (items.length === 0) return `${rk}|0`;
  const parts: string[] = [rk, String(items.length)];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) continue;
    const act = Math.round((item.activation ?? 0) * 100);
    const pat = Math.round((item.patina ?? 0) * 100);
    const scl = Math.round((item.scale ?? 1) * 100);
    parts.push(
      `${item.pos.ts0}:${item.pos.s.toFixed(2)}:${item.pos.u.toFixed(2)}:${item.pos.h.toFixed(2)}:${item.timbre}:${item.cadence}:${pat}:${act}:${scl}:${item.seed ?? 0}`,
    );
  }
  return parts.join('|');
}

function resolveInitialReducedMotion(
  win: EchoStonesRenderRelayOptions['win'],
  storageOpt: EchoStonesRenderRelayOptions['storage'],
): boolean {
  let storage = storageOpt;
  if (storage === undefined) {
    try {
      storage = win?.localStorage ?? null;
    } catch {
      storage = null;
    }
  }
  try {
    if (storage?.getItem(A11Y_SETTINGS_STORAGE_KEY)) {
      return Boolean(loadA11yPreferences(storage).reducedMotion);
    }
  } catch {
    // Ignore storage read failures cleanly.
  }
  try {
    return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

/**
 * Attaches the main-thread Echo-Stones render relay cleanly outside `boot.ts`.
 * Safe to invoke before `attachEchoStones(app)` so zero initial `ECHO_STONES_EVENT` dispatches are missed.
 */
export function attachEchoStonesRenderRelay(
  app: Pick<App, 'spec' | 'onRingChange'>,
  opts: EchoStonesRenderRelayOptions = {},
): EchoStonesRenderRelay {
  const port = opts.renderPort;
  if (!port) {
    return { stop() {} };
  }

  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const sender: EchoStonesSender = createEchoStonesSender(port);

  let stopped = false;
  let activeRingKey: RingKey | null = app.spec ? ringKey(app.spec) : null;
  let lastSig: string | null = null;
  let a11yReducedMotion: boolean | null = null;
  let lastSentReduced: boolean | null = null;

  let mediaQuery: MediaQueryList | null = null;
  try {
    mediaQuery = win?.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;
  } catch {
    mediaQuery = null;
  }

  const syncReducedMotion = (forceInitial = false): void => {
    if (stopped) return;
    const osReduced = Boolean(mediaQuery?.matches);
    const effective =
      a11yReducedMotion !== null
        ? a11yReducedMotion || osReduced
        : resolveInitialReducedMotion(win, opts.storage) || osReduced;
    if (forceInitial || effective !== lastSentReduced) {
      lastSentReduced = effective;
      sender.setReducedMotion(effective);
    }
  };

  syncReducedMotion(true);

  const onMediaChange = (): void => {
    syncReducedMotion();
  };
  mediaQuery?.addEventListener?.('change', onMediaChange);

  const onA11yChange = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Partial<A11yPreferences> | undefined>).detail;
    if (!detail || typeof detail !== 'object') return;
    if (typeof detail.reducedMotion === 'boolean') {
      a11yReducedMotion = detail.reducedMotion;
      syncReducedMotion();
    }
  };
  doc?.addEventListener(A11Y_SETTINGS_CHANGE_EVENT, onA11yChange as EventListener);

  const onEchoStonesPanel = (ev: Event): void => {
    if (stopped || !activeRingKey) return;
    const detail = (ev as CustomEvent<EchoStonesPanelDetail | undefined>).detail;
    const items = echoStonesDetailToRenderItems(detail);
    const sig = buildRenderBatchSignature(activeRingKey, items);
    if (sig === lastSig) return;
    lastSig = sig;
    sender.sendStones(activeRingKey, items);
  };
  doc?.addEventListener(ECHO_STONES_EVENT, onEchoStonesPanel as EventListener);

  const onEchoStonePulse = (ev: Event): void => {
    if (stopped || !activeRingKey) return;
    const rawDetail = (ev as CustomEvent<EchoStonePulseDetail | undefined>).detail;
    if (!rawDetail || typeof rawDetail !== 'object' || Array.isArray(rawDetail)) return;
    const active = Object.hasOwn(rawDetail, 'active') ? rawDetail.active : undefined;
    if (typeof active !== 'boolean') return;
    const rawSeed = Object.hasOwn(rawDetail, 'seed') ? rawDetail.seed : undefined;
    const rawId = Object.hasOwn(rawDetail, 'stoneId') ? rawDetail.stoneId : undefined;
    const rawIntensity = Object.hasOwn(rawDetail, 'intensity') ? rawDetail.intensity : undefined;
    let stoneOrSeed: number | string | null = null;
    if (typeof rawSeed === 'number' && Number.isFinite(rawSeed) && rawSeed > 0) {
      stoneOrSeed = Math.trunc(rawSeed) >>> 0 || 1;
    } else if (typeof rawId === 'string' && rawId.length > 0 && rawId.length <= 64) {
      stoneOrSeed = rawId;
    }
    if (stoneOrSeed === null) return;
    const intensity =
      typeof rawIntensity === 'number' && Number.isFinite(rawIntensity)
        ? clamp01(rawIntensity, active ? 1 : 0)
        : undefined;
    sender.pulseStone(activeRingKey, stoneOrSeed, active, intensity);
  };
  doc?.addEventListener(ECHO_STONE_PULSE_EVENT, onEchoStonePulse as EventListener);

  const offRingChange = app.onRingChange?.((next) => {
    if (stopped) return;
    const prevKey = activeRingKey;
    activeRingKey = ringKey(next.spec);
    lastSig = null;
    if (prevKey !== null) {
      sender.clear(prevKey);
    }
  });

  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      doc?.removeEventListener(ECHO_STONE_PULSE_EVENT, onEchoStonePulse as EventListener);
      doc?.removeEventListener(ECHO_STONES_EVENT, onEchoStonesPanel as EventListener);
      doc?.removeEventListener(A11Y_SETTINGS_CHANGE_EVENT, onA11yChange as EventListener);
      mediaQuery?.removeEventListener?.('change', onMediaChange);
      offRingChange?.();
      sender.clear(activeRingKey ?? undefined);
      sender.close();
    },
  };
}

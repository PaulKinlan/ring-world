// Render-worker side of `?flags=season-look` (`#5211`, Design 62), and the page's sender.
// Auto-discovered by `workers/render-bridges-lazy.ts` from `__arcwardSeasonLookPort`.
// Never moves a clock, never sends the sim anything, and never writes storage.
import {
  createSeasonLook,
  type RingSpec,
  type SeasonLook,
  sanitizeSeasonLook,
  type WorkerScope,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import type { SeasonLookTarget, SeasonLookWorkerHooks } from './channel-mirror.ts';

export const SEASON_LOOK_PORT_FLAG = '__arcwardSeasonLookPort';

export interface SeasonLookPortMessage {
  readonly __arcwardSeasonLookPort: true;
  readonly port: MessagePort;
}

export type SeasonLookPayload =
  | { readonly type: 'set'; readonly look: Readonly<SeasonLook> }
  | { readonly type: 'neutral' };

export interface SeasonLookSender {
  set(look: Readonly<SeasonLook>): void;
  neutral(): void;
  close(): void;
}

/** The page's end of the private MessagePort. Sending `close()` posts neutral once first. */
export function createSeasonLookSender(port: MessagePort): SeasonLookSender {
  let closed = false;
  let sentNeutral = false;
  const post = (payload: SeasonLookPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Worker gone; next page load creates a fresh one.
    }
  };
  return {
    set(look: Readonly<SeasonLook>) {
      if (closed) return;
      sentNeutral = false;
      post({ type: 'set', look: { ...look } });
    },
    neutral() {
      if (closed || sentNeutral) return;
      sentNeutral = true;
      post({ type: 'neutral' });
    },
    close() {
      if (closed) return;
      if (!sentNeutral) {
        sentNeutral = true;
        post({ type: 'neutral' });
      }
      closed = true;
      try {
        port.close();
      } catch {
        // Already closed.
      }
    },
  };
}

function own(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

/** Sanitizes an untrusted payload arriving over the MessagePort. */
export function sanitizeSeasonLookPayload(raw: unknown): SeasonLookPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const type = own(r, 'type');
  if (type === 'neutral') return { type: 'neutral' };
  if (type !== 'set') return null;
  const lookRaw = own(r, 'look');
  if (!lookRaw || typeof lookRaw !== 'object' || Array.isArray(lookRaw)) {
    return { type: 'neutral' };
  }
  const lr = lookRaw as Record<string, unknown>;
  const clean = sanitizeSeasonLook(
    {
      leaf: own(lr, 'leaf') as number,
      turn: own(lr, 'turn') as number,
      snow: own(lr, 'snow') as number,
      dry: own(lr, 'dry') as number,
      bloom: own(lr, 'bloom') as number,
      phaseSin: own(lr, 'phaseSin') as number,
      phaseCos: own(lr, 'phaseCos') as number,
      snowLineShiftM: own(lr, 'snowLineShiftM') as number,
    },
    createSeasonLook(),
  );
  return { type: 'set', look: clean };
}

/** Render-worker end: receives `{ __arcwardSeasonLookPort: true, port }` and updates `Renderer.setSeasonLook`. */
export function attachRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: SeasonLookWorkerHooks = {},
): SeasonLookWorkerHooks {
  let target: SeasonLookTarget | null = null;
  let lastLook: SeasonLook | null = null;

  const apply = (look: SeasonLook | null): void => {
    lastLook = look;
    if (!target) return;
    try {
      target.setSeasonLook(look);
    } catch (err) {
      obs.error(err, { kind: 'render.season-look.set' });
    }
  };

  const onPayload = (e: MessageEvent): void => {
    try {
      const payload = sanitizeSeasonLookPayload(e.data);
      if (!payload) return;
      apply(payload.type === 'neutral' ? null : { ...payload.look });
    } catch (err) {
      obs.error(err, { kind: 'render.season-look' });
    }
  };

  scope.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as Partial<SeasonLookPortMessage> | null;
    if (!d || typeof d !== 'object' || d.__arcwardSeasonLookPort !== true || !d.port) return;
    d.port.onmessage = onPayload;
  });

  return {
    ...baseHooks,
    onRing(spec: RingSpec) {
      baseHooks.onRing?.(spec);
      // Reset to neutral on ring change until the page samples the new ring.
      apply(null);
    },
    onSeasonLook(nextTarget: SeasonLookTarget) {
      baseHooks.onSeasonLook?.(nextTarget);
      target = nextTarget;
      if (lastLook !== null) {
        apply(lastLook);
      }
    },
  };
}

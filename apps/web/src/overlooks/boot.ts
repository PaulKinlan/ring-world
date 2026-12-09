// Lazy runtime for `?flags=next-overlook` (#296): computes spatially separated open vistas
// on first request (time-sliced on main with zero startup latency penalty) and lets the
// player hop between them via `G` or a compact accessible floating button.
import { deltaPosS, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { EYE_HEIGHT_M } from '@arcward/sim';
import { baseHeightAt, groundFor, ringContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import {
  type CollectOverlooksOptions,
  collectOverlooksSteps,
  DEFAULT_OVERLOOK_COUNT,
  DEFAULT_OVERLOOK_SEPARATION_M,
  type StartView,
  yieldToPage,
} from '../integration/start-view-search.ts';

const SLICE_MS = 4;
const DEFAULT_MIN_HOP_M = 50;

export interface AttachNextOverlookOptions extends CollectOverlooksOptions {
  /** Override minimum distance from the current pose used when choosing the next hop. */
  minHopM?: number;
  /** Optional custom async collector (used by unit tests to inject deterministic vistas). */
  collect?: (
    spec: RingSpec,
    from: RingPos,
    opts: CollectOverlooksOptions,
    signal: AbortSignal,
  ) => Promise<readonly StartView[]>;
}

/**
 * Picks the next overlook index in round-robin order, skipping the spot the player is
 * already standing near (`< minHopM`) whenever another overlook is farther away.
 */
export function pickNextOverlookIndex(
  overlooks: readonly StartView[],
  currentPos: RingPos | null | undefined,
  currentIndex: number,
  circumferenceM: number,
  minHopM = DEFAULT_MIN_HOP_M,
): number {
  const n = overlooks.length;
  if (n === 0) return -1;
  if (n === 1) return 0;
  const start =
    Number.isFinite(currentIndex) && currentIndex >= 0 ? (Math.floor(currentIndex) + 1) % n : 0;
  if (!currentPos || !(minHopM > 0)) return start;
  const minHopSq = minHopM * minHopM;
  for (let offset = 0; offset < n; offset++) {
    const idx = (start + offset) % n;
    const candidate = overlooks[idx];
    if (!candidate) continue;
    const ds = deltaPosS(currentPos, candidate.pos, circumferenceM);
    const du = currentPos.u - candidate.pos.u;
    if (ds * ds + du * du >= minHopSq) return idx;
  }
  return start;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; type?: string };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = el.type?.toLowerCase();
    return type !== 'button' && type !== 'checkbox' && type !== 'radio' && type !== 'range';
  }
  return false;
}

async function collectOverlooksSliced(
  spec: RingSpec,
  from: RingPos,
  opts: CollectOverlooksOptions,
  signal: AbortSignal,
): Promise<StartView[]> {
  let sliceStart = performance.now();
  const ctx = ringContext(spec);
  if (signal.aborted) return [];
  if (performance.now() - sliceStart >= SLICE_MS) {
    await yieldToPage();
    if (signal.aborted) return [];
    sliceStart = performance.now();
  }
  const it = collectOverlooksSteps(
    spec,
    groundFor(ctx),
    from,
    ctx.waterLevelM,
    (ts0, s, u) => baseHeightAt(ctx, ts0, s, u),
    opts,
  );
  for (;;) {
    const step = it.next();
    if (step.done) return step.value;
    if (signal.aborted) return [];
    if (performance.now() - sliceStart >= SLICE_MS) {
      await yieldToPage();
      if (signal.aborted) return [];
      sliceStart = performance.now();
    }
  }
}

/** Attaches the `?flags=next-overlook` `G` shortcut and floating button once `app.started` resolves. */
export function attachNextOverlook(app: App, opts: AttachNextOverlookOptions = {}): () => void {
  const collectOpts: CollectOverlooksOptions = {
    count: opts.count ?? DEFAULT_OVERLOOK_COUNT,
    minSeparationM: opts.minSeparationM ?? DEFAULT_OVERLOOK_SEPARATION_M,
    ...(opts.maxSquares !== undefined ? { maxSquares: opts.maxSquares } : {}),
  };
  const minHopM = opts.minHopM ?? DEFAULT_MIN_HOP_M;
  const collectFn = opts.collect ?? collectOverlooksSliced;

  let disposed = false;
  let busy = false;
  let cachedSpec: RingSpec | undefined;
  let overlooks: readonly StartView[] | null = null;
  let currentIndex = -1;
  let abortController: AbortController | null = null;
  let button: HTMLButtonElement | null = null;
  let shellObserver: MutationObserver | null = null;
  let offRing: (() => void) | undefined;

  const setLabel = (text: string, disabled: boolean) => {
    if (!button) return;
    button.textContent = text;
    button.disabled = disabled;
    button.setAttribute('aria-busy', disabled ? 'true' : 'false');
  };

  const hop = async () => {
    if (disposed || busy) return;
    const spec = app.spec;
    const sim = app.sim;
    if (!spec || !sim) return;

    if (cachedSpec !== spec) {
      cachedSpec = spec;
      overlooks = null;
      currentIndex = -1;
    }

    const livePos = app.readLiveView()?.pos ?? null;
    if (!overlooks) {
      busy = true;
      abortController = new AbortController();
      const signal = abortController.signal;
      setLabel('Searching vistas…', true);
      try {
        const anchor = livePos ?? fromAbsS(0, spec.circumferenceM, 0, 0);
        const found = await collectFn(spec, anchor, collectOpts, signal);
        if (disposed) return;
        if (signal.aborted || app.spec !== spec) {
          setLabel('Next overlook (G)', false);
          return;
        }
        overlooks = found;
      } catch {
        if (!disposed) setLabel('Next overlook (G)', false);
        return;
      } finally {
        busy = false;
        abortController = null;
      }
    }

    if (disposed || app.spec !== spec || !app.sim) return;
    if (!overlooks || overlooks.length === 0) {
      setLabel('No overlooks found', false);
      return;
    }

    const nextIdx = pickNextOverlookIndex(
      overlooks,
      app.readLiveView()?.pos ?? livePos,
      currentIndex,
      spec.circumferenceM,
      minHopM,
    );
    const target = overlooks[nextIdx];
    if (!target) return;
    currentIndex = nextIdx;
    app.sim.send({ v: 1, type: 'setMode', mode: 'walk' });
    app.sim.send({
      v: 1,
      type: 'teleport',
      pos: { ...target.pos, h: target.pos.h + EYE_HEIGHT_M },
      look: [target.look[0], target.look[1]],
    });
    obs.event('overlook.hop', {
      index: nextIdx,
      count: overlooks.length,
      horizonDeg: (target.horizonRad * 180) / Math.PI,
    });
    setLabel(`Next overlook ${nextIdx + 1}/${overlooks.length} (G)`, false);
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
    if (ev.key !== 'g' && ev.key !== 'G') return;
    if (isEditableTarget(ev.target)) return;
    if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
      if (document.querySelector('dialog[open]')) return;
    }
    ev.preventDefault();
    void hop();
  };

  void app.started.then(
    (ok) => {
      if (!ok || disposed || typeof document === 'undefined') return;
      const btnBaseStyle = [
        'padding:8px 12px',
        'border-radius:999px',
        'border:1px solid rgba(248,250,252,0.32)',
        'background:rgba(15,23,42,0.84)',
        'color:#f8fafc',
        'font:500 13px/1.2 system-ui,-apple-system,sans-serif',
        'cursor:pointer',
        'backdrop-filter:blur(6px)',
      ];
      const applyBtnPlacement = (hosted: boolean) => {
        btn.style.cssText = [
          ...(hosted
            ? ['pointer-events:auto', 'flex:0 0 auto', 'align-self:flex-end']
            : ['position:fixed', 'right:16px', 'bottom:16px', 'z-index:20']),
          ...btnBaseStyle,
        ].join(';');
      };

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.flag = 'next-overlook';
      btn.textContent = 'Next overlook (G)';
      btn.setAttribute('aria-label', 'Jump to next scenic overlook (shortcut G)');
      applyBtnPlacement(false);
      btn.addEventListener('click', () => {
        void hop();
      });

      const mountInBottomRight = (): boolean => {
        const area =
          typeof document.querySelector === 'function'
            ? document.querySelector<HTMLElement>('.aw-area.aw-bottom-right')
            : null;
        if (!area) return false;
        applyBtnPlacement(true);
        const privacy = area.querySelector('[data-panel="telemetry-notice"]');
        if (privacy) {
          area.insertBefore(btn, privacy);
        } else if (btn.parentElement !== area) {
          area.append(btn);
        }
        shellObserver?.disconnect();
        shellObserver = null;
        return true;
      };

      if (!mountInBottomRight()) {
        document.body.append(btn);
        if (typeof MutationObserver !== 'undefined') {
          shellObserver = new MutationObserver(() => {
            if (disposed || button !== btn) {
              shellObserver?.disconnect();
              shellObserver = null;
              return;
            }
            mountInBottomRight();
          });
          shellObserver.observe(document.body, { childList: true, subtree: true });
        }
      }
      button = btn;
      offRing = app.onRingChange?.(() => {
        if (disposed) return;
        abortController?.abort();
        abortController = null;
        busy = false;
        cachedSpec = app.spec;
        overlooks = null;
        currentIndex = -1;
        setLabel('Next overlook (G)', false);
      });
      window.addEventListener('keydown', onKeyDown);
    },
    () => {
      // Optional exploration helper; ignore startup rejection handled by the shell.
    },
  );

  return () => {
    disposed = true;
    offRing?.();
    offRing = undefined;
    abortController?.abort();
    abortController = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onKeyDown);
    }
    shellObserver?.disconnect();
    shellObserver = null;
    button?.remove();
    button = null;
  };
}

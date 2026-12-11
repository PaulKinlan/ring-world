// Lazy runtime for `?flags=worldgen-notable-features`: draws debug posts and score labels over
// notable features near the player so walking-scale density can be inspected on a live run.
import { deltaPosS, type Feature, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { clampFeatureLabelPos, computeBadgeRect } from './layout.ts';

const SEARCH_RADIUS_M = 320;
const POST_HEIGHT_M = 14;
const REFRESH_MOVE_M = 8;
const DEFAULT_FOV_RAD = 2 * Math.atan(Math.tan((80 * Math.PI) / 360) * (9 / 16));

const KIND_COLORS: Readonly<Record<string, string>> = {
  peak: '#f59e0b',
  ridge: '#38bdf8',
  canyon: '#fb7185',
  basin: '#818cf8',
  vista: '#34d399',
  shore: '#fde047',
  waterfall: '#22d3ee',
};

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

/** Prototype-safe lookup for notable feature kind colors. */
export function notableFeatureKindColor(kind: unknown): string {
  return typeof kind === 'string' && Object.hasOwn(KIND_COLORS, kind)
    ? (KIND_COLORS[kind] as string)
    : '#f8fafc';
}

/** Overflow-safe modular `absS` in `[0, circM)` (finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`). */
export function wrapNotableFeatureAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const rawTs0 = Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const tilesPerRing = circM / TILE_BASE_M;
  const tilePart = Number.isInteger(tilesPerRing)
    ? floorMod(rawTs0, tilesPerRing) * TILE_BASE_M
    : floorMod(rawTs0, circM) * TILE_BASE_M;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circM) : 0;
  const sWrapped = Number.isFinite(rawS) ? floorMod(rawS, circM) : 0;
  const sum = tileWrapped + sWrapped;
  const wrapped = Number.isFinite(sum) ? floorMod(sum, circM) : floorMod(tileWrapped, circM);
  return normZero(wrapped);
}

/** Overflow-safe shortest signed `s` delta across a ring (finite at `ts0 = 1e305`, `s = 1e308`). */
export function safeNotableFeatureDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (
    !from ||
    typeof from !== 'object' ||
    Array.isArray(from) ||
    !to ||
    typeof to !== 'object' ||
    Array.isArray(to) ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return 0;
  }
  if (
    Number.isFinite(from.ts0) &&
    Number.isFinite(to.ts0) &&
    Number.isFinite(from.s) &&
    Number.isFinite(to.s) &&
    Math.abs(from.ts0) <= 1e11 &&
    Math.abs(to.ts0) <= 1e11 &&
    Math.abs(from.s) <= circM * 4 &&
    Math.abs(to.s) <= circM * 4
  ) {
    const fast = deltaPosS(from, to, circM);
    if (Number.isFinite(fast)) return normZero(fast);
  }
  const a = wrapNotableFeatureAbsS(from, circM);
  const b = wrapNotableFeatureAbsS(to, circM);
  let d = floorMod(b - a, circM);
  if (d > circM * 0.5) d -= circM;
  return normZero(d);
}

export interface NotableFeaturesPose {
  readonly pos: { ts0: number; s: number; u: number; h: number };
  readonly look: readonly [number, number];
}

export interface NotableFeaturesOverlayHandle {
  onViewPose(pose: NotableFeaturesPose): void;
  dispose(): void;
}

export function attachNotableFeaturesOverlay(
  app: App,
  preferredCanvas: HTMLCanvasElement | undefined,
  overlay: HTMLCanvasElement,
  initialPose?: NotableFeaturesPose,
): NotableFeaturesOverlayHandle | undefined {
  const spec = app?.spec;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || !overlay) return undefined;

  let stopped = false;
  let rafId = 0;

  let ctx2d: CanvasRenderingContext2D | null = null;
  try {
    ctx2d = overlay.getContext?.('2d') ?? null;
  } catch {
    ctx2d = null;
  }
  let latestMsgPose: NotableFeaturesPose | undefined = initialPose;

  const doc = overlay.ownerDocument ?? globalThis.document;
  const win = globalThis.window;

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  // Dynamic import keeps @arcward/worldgen out of the default page bundle when the flag is off.
  let activeSpec = spec;
  let wgMod: typeof import('./worldgen-features-shim.ts') | undefined;
  let worldCtx: RingContext | undefined;
  let queryNear:
    | ((
        ctx: RingContext,
        pos: { ts0: number; s: number; u: number; h: number },
        radiusM: number,
      ) => Feature[])
    | undefined;

  let lastQueryPos: { ts0: number; s: number; u: number; h: number } | undefined;
  let cachedFeatures: Feature[] = [];

  let offRing: (() => void) | undefined;
  try {
    offRing = app.onRingChange?.((next) => {
      if (stopped || !next?.spec) return;
      activeSpec = next.spec;
      lastQueryPos = undefined;
      cachedFeatures = [];
      if (wgMod) {
        try {
          worldCtx = wgMod.ringContext(activeSpec);
        } catch {
          worldCtx = undefined;
        }
      }
    });
  } catch {
    offRing = undefined;
  }

  void import('./worldgen-features-shim.ts')
    .then((wg) => {
      if (stopped) return;
      wgMod = wg;
      activeSpec = app.spec ?? activeSpec;
      try {
        worldCtx = wg.ringContext(activeSpec);
      } catch {
        worldCtx = undefined;
      }
      queryNear = wg.featuresNear;
    })
    .catch((err: unknown) => {
      try {
        obs.error(err, { kind: 'flag.apply', flag: 'worldgen-notable-features' });
      } catch {
        // Isolate telemetry failures.
      }
    });

  const project = (
    vx: number,
    vy: number,
    vz: number,
    yaw: number,
    pitch: number,
    fovY: number,
    width: number,
    height: number,
  ): readonly [number, number, number] | null => {
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);

    const fx = cp * cy;
    const fy = cp * sy;
    const fz = sp;
    const rx = -sy;
    const ry = cy;
    const ux = -sp * cy;
    const uy = -sp * sy;
    const uz = cp;

    const fwd = vx * fx + vy * fy + vz * fz;
    if (!Number.isFinite(fwd) || fwd <= 0.25) return null;
    const right = vx * rx + vy * ry;
    const up = vx * ux + vy * uy + vz * uz;

    const f = 1 / Math.tan(fovY * 0.5);
    const aspect = Math.max(0.25, width / Math.max(1, height));
    const ndcX = (right * (f / aspect)) / fwd;
    const ndcY = (up * f) / fwd;
    if (
      !Number.isFinite(ndcX) ||
      !Number.isFinite(ndcY) ||
      ndcX < -1.2 ||
      ndcX > 1.2 ||
      ndcY < -1.2 ||
      ndcY > 1.2
    ) {
      return null;
    }

    return [(ndcX * 0.5 + 0.5) * width, (0.5 - ndcY * 0.5) * height, fwd];
  };

  const cancelLoop = () => {
    const cancelRaf =
      typeof win?.cancelAnimationFrame === 'function'
        ? win.cancelAnimationFrame.bind(win)
        : typeof globalThis.cancelAnimationFrame === 'function'
          ? globalThis.cancelAnimationFrame
          : undefined;
    if (rafId && cancelRaf) {
      try {
        cancelRaf(rafId);
      } catch {
        // Isolate cancel errors.
      }
      rafId = 0;
    }
  };

  const scheduleLoop = () => {
    if (stopped || isDocHidden() || rafId) return;
    const reqRaf =
      typeof win?.requestAnimationFrame === 'function'
        ? win.requestAnimationFrame.bind(win)
        : typeof globalThis.requestAnimationFrame === 'function'
          ? globalThis.requestAnimationFrame
          : undefined;
    if (reqRaf) {
      rafId = reqRaf(draw);
    }
  };

  const draw = () => {
    rafId = 0;
    if (stopped || isDocHidden()) return;
    scheduleLoop();
    const currentSpec = app.spec ?? activeSpec;
    if (
      !ctx2d ||
      !worldCtx ||
      !queryNear ||
      !(currentSpec.radiusM > 0) ||
      !Number.isFinite(currentSpec.radiusM) ||
      !(currentSpec.circumferenceM > 0) ||
      !Number.isFinite(currentSpec.circumferenceM)
    ) {
      return;
    }

    const rect = (preferredCanvas ?? overlay).getBoundingClientRect();
    const rawDpr = globalThis.devicePixelRatio;
    const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(2, rawDpr) : 1;
    const cssW = Number.isFinite(rect?.width) ? Math.max(1, Math.round(rect.width)) : 1;
    const cssH = Number.isFinite(rect?.height) ? Math.max(1, Math.round(rect.height)) : 1;
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);
    if (overlay.width !== pxW || overlay.height !== pxH) {
      overlay.width = pxW;
      overlay.height = pxH;
    }
    const rectLeft = Number.isFinite(rect?.left) ? rect.left : 0;
    const rectTop = Number.isFinite(rect?.top) ? rect.top : 0;
    overlay.style.left = `${rectLeft}px`;
    overlay.style.top = `${rectTop}px`;
    overlay.style.width = `${cssW}px`;
    overlay.style.height = `${cssH}px`;

    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx2d.clearRect(0, 0, cssW, cssH);

    let livePose: ReturnType<App['readLiveView']> | null | undefined;
    try {
      livePose = app.readLiveView?.();
    } catch {
      livePose = undefined;
    }
    const pose = livePose ?? latestMsgPose;
    if (
      !pose?.pos ||
      !Number.isFinite(pose.pos.ts0) ||
      !Number.isFinite(pose.pos.s) ||
      !Number.isFinite(pose.pos.u) ||
      !Number.isFinite(pose.pos.h) ||
      !Array.isArray(pose.look) ||
      !Number.isFinite(pose.look[0]) ||
      !Number.isFinite(pose.look[1])
    ) {
      return;
    }

    const movedEnough =
      lastQueryPos === undefined ||
      Math.hypot(
        safeNotableFeatureDeltaS(pose.pos, lastQueryPos, currentSpec.circumferenceM),
        pose.pos.u - lastQueryPos.u,
      ) >= REFRESH_MOVE_M;
    if (movedEnough) {
      try {
        cachedFeatures = queryNear(worldCtx, pose.pos, SEARCH_RADIUS_M);
      } catch {
        cachedFeatures = [];
      }
      lastQueryPos = { ts0: pose.pos.ts0, s: pose.pos.s, u: pose.pos.u, h: pose.pos.h };
    }

    const [yaw, pitch] = pose.look;
    const inv2R = 0.5 / currentSpec.radiusM;
    let within250 = 0;

    ctx2d.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx2d.textBaseline = 'middle';

    for (const feat of cachedFeatures) {
      const dx = safeNotableFeatureDeltaS(pose.pos, feat.pos, currentSpec.circumferenceM);
      const dy = feat.pos.u - pose.pos.u;
      const horizDist = Math.hypot(dx, dy);
      if (horizDist <= 250) within250++;

      // Match local curved tangent frame of the ring.
      const curveLift = dx * dx * inv2R;
      const dzBase = feat.pos.h - pose.pos.h + curveLift;
      const pBot = project(dx, dy, dzBase, yaw, pitch, DEFAULT_FOV_RAD, cssW, cssH);
      const pTop = project(dx, dy, dzBase + POST_HEIGHT_M, yaw, pitch, DEFAULT_FOV_RAD, cssW, cssH);
      if (!pTop && !pBot) continue;

      const color = notableFeatureKindColor(feat.kind);
      if (pBot && pTop) {
        ctx2d.strokeStyle = color;
        ctx2d.lineWidth = 2.5;
        ctx2d.beginPath();
        ctx2d.moveTo(pBot[0], pBot[1]);
        ctx2d.lineTo(pTop[0], pTop[1]);
        ctx2d.stroke();

        ctx2d.fillStyle = color;
        ctx2d.beginPath();
        ctx2d.arc(pBot[0], pBot[1], 3.5, 0, Math.PI * 2);
        ctx2d.fill();
      }

      const anchor = pTop ?? pBot;
      if (!anchor) continue;
      const safeScore = Number.isFinite(feat.score) ? feat.score.toFixed(2) : '0.00';
      const label = `${feat.kind} ${safeScore} (${Math.round(horizDist)}m)`;
      const tw = Math.ceil(ctx2d.measureText(label).width) + 10;
      const [lx, ly] = clampFeatureLabelPos(anchor[0], anchor[1], tw, cssW, cssH);
      ctx2d.fillStyle = 'rgba(7, 9, 13, 0.82)';
      ctx2d.fillRect(lx, ly - 9, tw, 18);
      ctx2d.strokeStyle = color;
      ctx2d.lineWidth = 1;
      ctx2d.strokeRect(lx, ly - 9, tw, 18);
      ctx2d.fillStyle = '#f8fafc';
      ctx2d.fillText(label, lx + 5, ly);
    }

    // Compact debug readout centered near the bottom edge so corner HUD panels stay unobstructed.
    const badge = `notable-features: ${within250} <= 250m (${cachedFeatures.length} <= ${SEARCH_RADIUS_M}m)`;
    const bw = Math.ceil(ctx2d.measureText(badge).width) + 14;
    const [bx, by, rectW, rectH] = computeBadgeRect(bw, cssW, cssH);
    ctx2d.fillStyle = 'rgba(7, 9, 13, 0.78)';
    ctx2d.fillRect(bx, by, rectW, rectH);
    ctx2d.fillStyle = '#38bdf8';
    ctx2d.fillText(badge, bx + 7, by + rectH * 0.5);
  };

  const onVisibilityChange = () => {
    if (stopped) return;
    if (isDocHidden()) {
      cancelLoop();
    } else {
      scheduleLoop();
    }
  };
  try {
    doc?.addEventListener?.('visibilitychange', onVisibilityChange);
  } catch {
    // Isolate non-standard document mocks.
  }

  scheduleLoop();

  return {
    onViewPose(pose: NotableFeaturesPose) {
      if (stopped) return;
      latestMsgPose = pose;
    },
    dispose() {
      if (stopped) return;
      stopped = true;
      cancelLoop();
      for (const cleanup of [
        () => doc?.removeEventListener?.('visibilitychange', onVisibilityChange),
        () => offRing?.(),
      ]) {
        try {
          cleanup();
        } catch {
          // Isolate teardown failures.
        }
      }
      offRing = undefined;
    },
  };
}

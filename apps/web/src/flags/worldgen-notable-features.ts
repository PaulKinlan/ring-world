// ?flags=worldgen-notable-features: draws debug posts and score labels over notable
// features near the player so walking-scale density can be inspected on a live run.
import { deltaPosS, type Feature } from '@arcward/core';
import type { RingContext } from '@arcward/worldgen';
import type { FeatureFlag } from '../skeleton/flags.ts';

const SEARCH_RADIUS_M = 320;
const POST_HEIGHT_M = 14;
const REFRESH_MOVE_M = 8;
const DEFAULT_FOV_RAD = 2 * Math.atan(Math.tan((80 * Math.PI) / 360) * (9 / 16));
const LABEL_MARGIN_X = 8;
const LABEL_MIN_Y = 17; // 8 px viewport margin + half of the 18 px callout box height.
const BADGE_HEIGHT = 22;
const BADGE_MARGIN_BOTTOM = 12;

/** Stacking order kept strictly below `.aw-ui` (`z-index: 10`) so HUD panels stay on top. */
export const OVERLAY_Z_INDEX = 5;

/** Clamps a callout label's top-left `x` and vertical-center `y` inside the overlay canvas. */
export function clampFeatureLabelPos(
  anchorX: number,
  anchorY: number,
  boxW: number,
  cssW: number,
  cssH: number,
): readonly [number, number] {
  const maxX = Math.max(LABEL_MARGIN_X, Math.floor(cssW - boxW - LABEL_MARGIN_X));
  const maxY = Math.max(LABEL_MIN_Y, Math.floor(cssH - LABEL_MIN_Y));
  const lx = Math.min(Math.max(Math.round(anchorX - boxW * 0.5), LABEL_MARGIN_X), maxX);
  const ly = Math.min(Math.max(Math.round(anchorY - 14), LABEL_MIN_Y), maxY);
  return [lx, ly];
}

/** Places the compact density summary badge centered along the bottom edge, clear of corner panels and the top-center strip. */
export function computeBadgeRect(
  badgeW: number,
  cssW: number,
  cssH: number,
): readonly [number, number, number, number] {
  const maxX = Math.max(LABEL_MARGIN_X, Math.floor(cssW - badgeW - LABEL_MARGIN_X));
  const bx = Math.min(Math.max(Math.round((cssW - badgeW) * 0.5), LABEL_MARGIN_X), maxX);
  const by = Math.max(LABEL_MARGIN_X, Math.floor(cssH - BADGE_HEIGHT - BADGE_MARGIN_BOTTOM));
  return [bx, by, badgeW, BADGE_HEIGHT];
}

const KIND_COLORS: Readonly<Record<string, string>> = {
  peak: '#f59e0b',
  ridge: '#38bdf8',
  canyon: '#fb7185',
  basin: '#818cf8',
  vista: '#34d399',
  shore: '#fde047',
  waterfall: '#22d3ee',
};

let hostCanvas: HTMLCanvasElement | undefined;

const flag: FeatureFlag = {
  name: 'worldgen-notable-features',
  task: 'worldgen-notable-features',
  turnsOn: 'Debug post + score markers on notable features near the player',
  configure(opts) {
    hostCanvas = opts.canvas;
  },
  apply(app) {
    const spec = app.spec;
    if (!spec) return;

    let stopped = false;
    let rafId = 0;
    let unsubSim: (() => void) | undefined;

    const overlay = document.createElement('canvas');
    overlay.style.cssText = `position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:${OVERLAY_Z_INDEX};`;
    overlay.dataset.flag = 'worldgen-notable-features';

    const parent = hostCanvas?.parentElement ?? document.body;
    parent.append(overlay);
    const ctx2d = overlay.getContext('2d');

    let latestMsgPose:
      | {
          pos: { ts0: number; s: number; u: number; h: number };
          look: readonly [number, number];
        }
      | undefined;
    unsubSim = app.sim?.on('view', (m) => {
      latestMsgPose = { pos: m.pos, look: m.look };
    });

    // Dynamic import keeps @arcward/worldgen out of the default page bundle when the flag is off.
    let worldCtx: RingContext | undefined;
    let queryNear:
      | ((
          ctx: RingContext,
          pos: { ts0: number; s: number; u: number; h: number },
          radiusM: number,
        ) => Feature[])
      | undefined;

    void import('@arcward/worldgen').then((wg) => {
      if (stopped) return;
      worldCtx = wg.ringContext(spec);
      queryNear = wg.featuresNear;
    });

    let lastQueryPos: { ts0: number; s: number; u: number; h: number } | undefined;
    let cachedFeatures: Feature[] = [];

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
      if (fwd <= 0.25) return null;
      const right = vx * rx + vy * ry;
      const up = vx * ux + vy * uy + vz * uz;

      const f = 1 / Math.tan(fovY * 0.5);
      const aspect = Math.max(0.25, width / Math.max(1, height));
      const ndcX = (right * (f / aspect)) / fwd;
      const ndcY = (up * f) / fwd;
      if (ndcX < -1.2 || ndcX > 1.2 || ndcY < -1.2 || ndcY > 1.2) return null;

      return [(ndcX * 0.5 + 0.5) * width, (0.5 - ndcY * 0.5) * height, fwd];
    };

    const draw = () => {
      if (stopped) return;
      rafId = requestAnimationFrame(draw);
      if (!ctx2d || !worldCtx || !queryNear) return;

      const rect = (hostCanvas ?? overlay).getBoundingClientRect();
      const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
      const cssW = Math.max(1, Math.round(rect.width));
      const cssH = Math.max(1, Math.round(rect.height));
      const pxW = Math.round(cssW * dpr);
      const pxH = Math.round(cssH * dpr);
      if (overlay.width !== pxW || overlay.height !== pxH) {
        overlay.width = pxW;
        overlay.height = pxH;
      }
      overlay.style.left = `${rect.left}px`;
      overlay.style.top = `${rect.top}px`;
      overlay.style.width = `${cssW}px`;
      overlay.style.height = `${cssH}px`;

      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.clearRect(0, 0, cssW, cssH);

      const pose = app.readLiveView() ?? latestMsgPose;
      if (!pose) return;

      const movedEnough =
        lastQueryPos === undefined ||
        Math.hypot(
          deltaPosS(pose.pos, lastQueryPos, spec.circumferenceM),
          pose.pos.u - lastQueryPos.u,
        ) >= REFRESH_MOVE_M;
      if (movedEnough) {
        cachedFeatures = queryNear(worldCtx, pose.pos, SEARCH_RADIUS_M);
        lastQueryPos = pose.pos;
      }

      const [yaw, pitch] = pose.look;
      const inv2R = 0.5 / spec.radiusM;
      let within250 = 0;

      ctx2d.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx2d.textBaseline = 'middle';

      for (const feat of cachedFeatures) {
        const dx = deltaPosS(pose.pos, feat.pos, spec.circumferenceM);
        const dy = feat.pos.u - pose.pos.u;
        const horizDist = Math.hypot(dx, dy);
        if (horizDist <= 250) within250++;

        // Match local curved tangent frame of the ring.
        const curveLift = dx * dx * inv2R;
        const dzBase = feat.pos.h - pose.pos.h + curveLift;
        const pBot = project(dx, dy, dzBase, yaw, pitch, DEFAULT_FOV_RAD, cssW, cssH);
        const pTop = project(
          dx,
          dy,
          dzBase + POST_HEIGHT_M,
          yaw,
          pitch,
          DEFAULT_FOV_RAD,
          cssW,
          cssH,
        );
        if (!pTop && !pBot) continue;

        const color = KIND_COLORS[feat.kind] ?? '#f8fafc';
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
        const label = `${feat.kind} ${feat.score.toFixed(2)} (${Math.round(horizDist)}m)`;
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

    rafId = requestAnimationFrame(draw);

    return () => {
      stopped = true;
      cancelAnimationFrame(rafId);
      unsubSim?.();
      overlay.remove();
    };
  },
};

export default flag;

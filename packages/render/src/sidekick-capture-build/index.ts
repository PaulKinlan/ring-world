import { PROTOCOL_VERSION, type ViewState } from '@arcward/core';
import type { Renderer, SnapshotSource } from '../frame/renderer.ts';
import { deltaAlong } from '../frame/view.ts';
import {
  createSidekickCaptureHandler,
  SIDEKICK_CAPTURE_MAX_DIM,
  type SidekickCaptureHost,
} from '../sidekick-capture/index.ts';

// Temporary projection of Pick<BuildJob, 'phase' | 'partsPlaced'> until #7187 lands.
interface Job {
  phase:
    | 'waiting'
    | 'thinking'
    | 'building'
    | 'checking'
    | 'done'
    | 'partial'
    | 'failed'
    | 'stopped';
  partsPlaced: number;
}

/** Bounding spheres in ring metres for this job's committed placements only. */
type Part = Pick<ViewState, 'ts0' | 's' | 'u' | 'h'> & { radius: number };
interface Scene {
  /** Resolved ?flags=sidekick-build from the page's flag registry (#7205). */
  buildEnabled: boolean;
  solo: boolean;
  pathname: string;
  aspect: number;
  circumferenceM: number;
  view: SnapshotSource;
  input: SnapshotSource | null;
}
interface Host extends Pick<SidekickCaptureHost, 'flags' | 'quality' | 'preset' | 'encodeWebp'> {
  renderer: Pick<Renderer, 'captureOneShot' | 'setSnapshots' | 'view'>;
  /** Live worker state, never supplied by the brain. */
  scene(): Scene;
}

function frameParts(parts: readonly Part[], scene: Scene) {
  const { circumferenceM, aspect } = scene;
  const anchor = parts[0];
  if (
    !anchor ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(aspect) ||
    aspect <= 0
  )
    throw new Error('Invalid build scene');
  let s0 = Infinity,
    u0 = Infinity,
    h0 = Infinity;
  let s1 = -Infinity,
    u1 = -Infinity,
    h1 = -Infinity;
  const along = (p: Part) => deltaAlong(anchor.ts0, anchor.s, p.ts0, p.s, circumferenceM);
  for (const p of parts) {
    if (
      !Number.isSafeInteger(p.ts0) ||
      ![p.s, p.u, p.h, p.radius].every(Number.isFinite) ||
      p.radius <= 0
    )
      throw new Error('Invalid build bounds');
    const s = along(p);
    s0 = Math.min(s0, s - p.radius);
    s1 = Math.max(s1, s + p.radius);
    u0 = Math.min(u0, p.u - p.radius);
    u1 = Math.max(u1, p.u + p.radius);
    h0 = Math.min(h0, p.h - p.radius);
    h1 = Math.max(h1, p.h + p.radius);
  }
  const s = (s0 + s1) / 2,
    u = (u0 + u1) / 2,
    h = (h0 + h1) / 2;
  let radius = 0;
  for (const p of parts)
    radius = Math.max(radius, Math.hypot(along(p) - s, p.u - u, p.h - h) + p.radius);
  // Fit the enclosing sphere in the narrower field of view with a 10% margin.
  const fovRad = Math.PI / 3;
  const halfAngle = Math.atan(Math.min(1, aspect) * Math.tan(fovRad / 2));
  const distance = Math.max(1, (radius * 1.1) / Math.sin(halfAngle));
  if (!Number.isFinite(distance)) throw new Error('Invalid build distance');
  return (yaw: number, pitch: number) => {
    const horizontal = distance * Math.cos(pitch);
    const eyeS = anchor.s + s - horizontal * Math.cos(yaw);
    const eyeU = u - horizontal * Math.sin(yaw);
    const eyeH = h - distance * Math.sin(pitch);
    return {
      ts0: anchor.ts0,
      s: eyeS,
      u: eyeU,
      h: eyeH,
      prevTs0: anchor.ts0,
      prevS: eyeS,
      prevU: eyeU,
      prevH: eyeH,
      yaw,
      pitch,
      fovRad,
    };
  };
}

/** Override just the synchronous offscreen draw, not the GPU wait or WebP encode. */
function poseGuard(renderer: Host['renderer'], scene: Scene, pose: Partial<ViewState>) {
  const previous = { ...renderer.view };
  let restoreSnapshot: (() => void) | undefined;
  renderer.setSnapshots(
    {
      sequence: () => scene.view.sequence(),
      read(fn, out) {
        if (!scene.view.read(fn, out) || !out || typeof out !== 'object')
          throw new Error('Build capture needs a live view');
        // Renderer retains its last good snapshot if the next live read misses.
        const saved = { ...out };
        restoreSnapshot = () => Object.assign(out, saved);
        Object.assign(out, pose);
        return true;
      },
    },
    null,
  );
  return () => {
    restoreSnapshot?.();
    Object.assign(renderer.view, previous);
    renderer.setSnapshots(scene.view, scene.input);
  };
}

export function createBuildCapture(host: Host) {
  let busy = false;
  function requireSolo(view?: SnapshotSource) {
    const scene = host.scene();
    if (
      !host.flags.has('sidekick') ||
      scene.buildEnabled !== true ||
      scene.solo !== true ||
      !scene.pathname.startsWith('/') ||
      /^\/w(?:\/|$)/.test(scene.pathname) ||
      (view && scene.view !== view)
    )
      throw new Error('Build capture requires an enabled solo world');
    return scene;
  }
  return async (job: Job, parts: readonly Part[]) => {
    if (busy) throw new Error('Build capture already in progress');
    const scene = requireSolo();
    if ((job.phase !== 'checking' && job.phase !== 'done') || job.partsPlaced !== parts.length)
      throw new Error('Expected a finished build');
    const frame = frameParts(parts, scene);
    const shot = async (id: number, yaw: number, pitch: number) => {
      requireSolo(scene.view);
      const pose = frame(yaw, pitch);
      const handler = createSidekickCaptureHandler({
        ...host,
        captureOneShot: (opts) =>
          host.renderer.captureOneShot(opts, () =>
            poseGuard(host.renderer, requireSolo(scene.view), pose),
          ),
      });
      const result = await handler.handle({
        type: 'captureForSidekick',
        v: PROTOCOL_VERSION,
        id,
        maxDim: SIDEKICK_CAPTURE_MAX_DIM,
        hideAuthoredBy: 'none',
      });
      requireSolo(scene.view);
      return result;
    };
    busy = true;
    try {
      return [
        await shot(0, Math.PI / 4, -Math.PI / 8),
        await shot(1, (3 * Math.PI) / 4, -Math.PI / 3),
      ] as const;
    } finally {
      busy = false;
    }
  };
}

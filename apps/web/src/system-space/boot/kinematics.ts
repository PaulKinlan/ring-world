import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { SYSTEM_SPACE_AU_M } from '@arcward/sim';
import { hasOpenModalDialog, isEditableKeyTarget } from '../../keyboard-guards.ts';
import { normalizeSystemSpaceOptionBBandPairs } from '../jump-sequence.ts';
import { type SystemSpaceAppHandle, type SystemSpaceBootState, TWO_PI } from './types.ts';

export function starOrbitDistanceForRing(ring: RingSpec): number {
  if (ring.light.kind === 'squares') {
    return Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : SYSTEM_SPACE_AU_M;
  }
  const lum =
    Number.isFinite(ring.star.luminositySun) && ring.star.luminositySun > 0
      ? ring.star.luminositySun
      : 1;
  return Math.sqrt(lum) * SYSTEM_SPACE_AU_M;
}

function wrapRingAbsS(safeTs0: number, safeS: number, circ: number): number {
  const rawAbsS = safeTs0 * TILE_BASE_M + safeS;
  if (Number.isFinite(rawAbsS)) {
    return floorMod(rawAbsS, circ);
  }
  const tiles = circ / TILE_BASE_M;
  const candidate =
    Number.isFinite(tiles) && tiles > 0
      ? floorMod(floorMod(safeTs0, tiles) * TILE_BASE_M + floorMod(safeS, circ), circ)
      : 0;
  return Number.isFinite(candidate) ? candidate : 0;
}

export function computeStarPosInto(
  ring: RingSpec,
  pos: Readonly<RingPos>,
  clockTimeS: number,
  outPos: [number, number, number],
): number {
  const safeTimeS = Number.isFinite(clockTimeS) ? clockTimeS : 0;
  const rotS = Number.isFinite(ring.rotationS) && ring.rotationS > 0 ? ring.rotationS : 1;
  const ringPhaseRad = floorMod((floorMod(safeTimeS, rotS) / rotS) * TWO_PI, TWO_PI);
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const safeTs0 = Number.isFinite(pos?.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos?.s) ? pos.s : 0;
  const safeU = Number.isFinite(pos?.u) ? pos.u : 0;
  const safeH = Number.isFinite(pos?.h) ? pos.h : 0;
  const wrappedAbsS = wrapRingAbsS(safeTs0, safeS, circ);
  const theta = ringPhaseRad + (wrappedAbsS / circ) * TWO_PI;
  const safeRadiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const rLocal = Math.max(1, safeRadiusM - safeH);
  const c = Math.cos(theta);
  const s = Math.sin(theta);

  if (ring.light.kind === 'squares') {
    outPos[0] = rLocal * c;
    outPos[1] = safeU;
    outPos[2] = rLocal * s;
  } else {
    const orbitDist = starOrbitDistanceForRing(ring);
    const rawOrbitPhase =
      ring.light.kind === 'orbital' ? ring.light.orbit.phase : ring.light.artificial.phase;
    const orbitPhase = Number.isFinite(rawOrbitPhase) ? rawOrbitPhase : 0;
    const rawTilt = ring.light.kind === 'orbital' ? ring.light.orbit.tiltRad : 0.25;
    const tilt = Number.isFinite(rawTilt) ? rawTilt : 0.25;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    outPos[0] = orbitDist * Math.cos(orbitPhase) + rLocal * c;
    outPos[1] = safeU * ct - rLocal * s * st;
    outPos[2] = orbitDist * Math.sin(orbitPhase) + safeU * st + rLocal * s * ct;
  }

  if (ring.light.kind !== 'squares') return 0;
  const periodS =
    Number.isFinite(ring.light.plates.periodS) && ring.light.plates.periodS > 0
      ? Math.max(1, ring.light.plates.periodS)
      : 1;
  const phase = Number.isFinite(ring.light.plates.phase) ? ring.light.plates.phase : 0;
  return floorMod(phase + (floorMod(safeTimeS, periodS) / periodS) * TWO_PI, TWO_PI);
}

export function smootherstep01(t: number): number {
  const x = t <= 0 ? 0 : Math.min(t, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

function resolveOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | undefined,
): number {
  return normalizeSystemSpaceOptionBBandPairs(spec);
}

/**
 * Computes a safe arrival spawn on `spec`, projecting O'Neill Option B cylinders (`bands: 6` & `3`)
 * squarely onto Land Strip 1 center so Builders' Gate jumps never land on glass window edges.
 */
export function computeSafeInterRingSpawn(spec: RingSpec): RingPos {
  const pairs = resolveOptionBBandPairs(spec);
  if (pairs <= 0 || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    return { ts0: 0, s: 10, u: 0, h: 10 };
  }
  const absS = floorMod((0.25 / pairs) * spec.circumferenceM, spec.circumferenceM);
  const ts0 = Math.floor(absS / TILE_BASE_M);
  const s = absS - ts0 * TILE_BASE_M;
  return { ts0, s, u: 0, h: 10 };
}

export function computeRingCenterAndAxisInto(
  ring: RingSpec,
  clockTimeS: number,
  outCenter: [number, number, number],
  outAxis: [number, number, number],
): void {
  if (ring.light.kind === 'squares') {
    outCenter[0] = 0;
    outCenter[1] = 0;
    outCenter[2] = 0;
    outAxis[0] = 0;
    outAxis[1] = 1;
    outAxis[2] = 0;
    return;
  }
  const orbitDist = starOrbitDistanceForRing(ring);
  const rawOrbitPhase =
    ring.light.kind === 'orbital' ? ring.light.orbit.phase : ring.light.artificial.phase;
  const orbitPhase = Number.isFinite(rawOrbitPhase) ? rawOrbitPhase : 0;
  const rawTilt = ring.light.kind === 'orbital' ? ring.light.orbit.tiltRad : 0.25;
  const tilt = Number.isFinite(rawTilt) ? rawTilt : 0.25;
  void clockTimeS;
  outCenter[0] = orbitDist * Math.cos(orbitPhase);
  outCenter[1] = 0;
  outCenter[2] = orbitDist * Math.sin(orbitPhase);
  outAxis[0] = 0;
  outAxis[1] = Math.cos(tilt);
  outAxis[2] = Math.sin(tilt);
}

export function computeStarVelInto(
  ring: RingSpec,
  pos: Readonly<RingPos>,
  clockTimeS: number,
  outVel: [number, number, number],
): void {
  const safeTimeS = Number.isFinite(clockTimeS) ? clockTimeS : 0;
  const rotS = Number.isFinite(ring.rotationS) && ring.rotationS > 0 ? ring.rotationS : 1;
  const ringPhaseRad = floorMod((floorMod(safeTimeS, rotS) / rotS) * TWO_PI, TWO_PI);
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const safeTs0 = Number.isFinite(pos?.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos?.s) ? pos.s : 0;
  const safeH = Number.isFinite(pos?.h) ? pos.h : 0;
  const wrappedAbsS = wrapRingAbsS(safeTs0, safeS, circ);
  const theta = ringPhaseRad + (wrappedAbsS / circ) * TWO_PI;
  const safeRadiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const rLocal = Math.max(1, safeRadiusM - safeH);
  const spinMps = Number.isFinite(ring.spinMps) ? ring.spinMps : 0;
  // Launch rails impart at least full ring floor spin velocity (`ring.spinMps`) on departure.
  const speed = Math.max(spinMps, (rLocal / safeRadiusM) * spinMps);
  const c = Math.cos(theta);
  const s = Math.sin(theta);

  if (ring.light.kind === 'squares') {
    outVel[0] = -s * speed;
    outVel[1] = 0;
    outVel[2] = c * speed;
  } else {
    const rawTilt = ring.light.kind === 'orbital' ? ring.light.orbit.tiltRad : 0.25;
    const tilt = Number.isFinite(rawTilt) ? rawTilt : 0.25;
    outVel[0] = -s * speed;
    outVel[1] = -c * Math.sin(tilt) * speed;
    outVel[2] = c * Math.cos(tilt) * speed;
  }
}

export function computeOrbitalBasisInto(
  shipPos: readonly [number, number, number],
  center: readonly [number, number, number],
  axis: readonly [number, number, number],
  yawRad: number,
  pitchRad: number,
  outFwd: [number, number, number],
  outRight: [number, number, number],
  outUp: [number, number, number],
): void {
  let fx = center[0] - shipPos[0];
  let fy = center[1] - shipPos[1];
  let fz = center[2] - shipPos[2];
  const fLen = Math.hypot(fx, fy, fz);
  if (fLen > 1e-6) {
    fx /= fLen;
    fy /= fLen;
    fz /= fLen;
  } else {
    fx = -1;
    fy = 0;
    fz = 0;
  }

  let refUx = axis[0];
  let refUy = axis[1];
  let refUz = axis[2];
  if (Math.abs(fx * refUx + fy * refUy + fz * refUz) > 0.99) {
    refUx = Math.abs(fx) < 0.9 ? 1 : 0;
    refUy = 0;
    refUz = Math.abs(fx) < 0.9 ? 0 : 1;
  }

  let rx = fy * refUz - fz * refUy;
  let ry = fz * refUx - fx * refUz;
  let rz = fx * refUy - fy * refUx;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  rx /= rLen;
  ry /= rLen;
  rz /= rLen;

  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  const yaw = Number.isFinite(yawRad) ? yawRad : 0;
  const pitch = Math.max(-1.45, Math.min(1.45, Number.isFinite(pitchRad) ? pitchRad : 0));
  const cyaw = Math.cos(yaw);
  const syaw = Math.sin(yaw);
  const cpitch = Math.cos(pitch);
  const spitch = Math.sin(pitch);

  const yFx = cyaw * fx + syaw * rx;
  const yFy = cyaw * fy + syaw * ry;
  const yFz = cyaw * fz + syaw * rz;

  const yRx = -syaw * fx + cyaw * rx;
  const yRy = -syaw * fy + cyaw * ry;
  const yRz = -syaw * fz + cyaw * rz;

  let outFx = cpitch * yFx + spitch * ux;
  let outFy = cpitch * yFy + spitch * uy;
  let outFz = cpitch * yFz + spitch * uz;
  const outFLen = Math.hypot(outFx, outFy, outFz) || 1;
  outFx /= outFLen;
  outFy /= outFLen;
  outFz /= outFLen;

  const outUx = yRy * outFz - yRz * outFy;
  const outUy = yRz * outFx - yRx * outFz;
  const outUz = yRx * outFy - yRy * outFx;
  const outULen = Math.hypot(outUx, outUy, outUz) || 1;

  outFwd[0] = outFx;
  outFwd[1] = outFy;
  outFwd[2] = outFz;
  outRight[0] = yRx;
  outRight[1] = yRy;
  outRight[2] = yRz;
  outUp[0] = outUx / outULen;
  outUp[1] = outUy / outULen;
  outUp[2] = outUz / outULen;
}

/**
 * Guards `Shift+U` cleanly against non-Shift `KeyU` (reserved for sky-arch beacons),
 * other modifiers, repeat events, open modal dialogs, editable fields, and `.aw-clean`.
 */
export function shouldIgnoreSystemSpaceHotkey(
  e: Pick<
    KeyboardEvent,
    'defaultPrevented' | 'repeat' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'target'
  > & { readonly isComposing?: boolean; readonly keyCode?: number },
  doc: Pick<Document, 'activeElement' | 'documentElement' | 'querySelector'> & {
    readonly body?: Pick<HTMLElement, 'classList'> | null;
  },
): boolean {
  if (!e || typeof e !== 'object') return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc?.activeElement)) return true;
  if (hasOpenModalDialog(doc as Document)) return true;
  if (doc?.documentElement?.classList?.contains?.('aw-clean')) return true;
  if (doc?.body?.classList?.contains?.('aw-clean')) return true;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (
        doc.querySelector('.aw-ui.aw-clean') != null ||
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null
      ) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on stub documents.
    }
  }
  return false;
}

export function clearOrbitalControls(state: SystemSpaceBootState): void {
  state.orbitalControls.forward = 0;
  state.orbitalControls.strafe = 0;
  state.orbitalControls.up = 0;
  state.orbitalControls.yawRate = 0;
  state.orbitalControls.pitchRate = 0;
  state.orbitalControls.boost = false;
  state.orbitalControls.brake = false;
  state.orbitalControls.matchRingSpin = false;
  state.heldOrbitalKeys.clear();
}

export function syncKeyboardOrbitalControls(state: SystemSpaceBootState): void {
  if (state.heldOrbitalKeys.size === 0) return;
  state.orbitalControls.forward =
    (state.heldOrbitalKeys.has('KeyW') ? 1 : 0) - (state.heldOrbitalKeys.has('KeyS') ? 1 : 0);
  state.orbitalControls.strafe =
    (state.heldOrbitalKeys.has('KeyD') ? 1 : 0) - (state.heldOrbitalKeys.has('KeyA') ? 1 : 0);
  state.orbitalControls.up =
    (state.heldOrbitalKeys.has('Space') ? 1 : 0) - (state.heldOrbitalKeys.has('KeyC') ? 1 : 0);
  state.orbitalControls.yawRate =
    (state.heldOrbitalKeys.has('ArrowRight') ? 1 : 0) -
    (state.heldOrbitalKeys.has('ArrowLeft') ? 1 : 0);
  state.orbitalControls.pitchRate =
    (state.heldOrbitalKeys.has('ArrowUp') ? 1 : 0) -
    (state.heldOrbitalKeys.has('ArrowDown') ? 1 : 0);
  state.orbitalControls.boost =
    state.heldOrbitalKeys.has('ShiftLeft') || state.heldOrbitalKeys.has('ShiftRight');
  state.orbitalControls.brake = state.heldOrbitalKeys.has('KeyX');
  state.orbitalControls.matchRingSpin = state.heldOrbitalKeys.has('KeyM');
}

export function readPose(
  app: SystemSpaceAppHandle,
  state: SystemSpaceBootState,
): { pos: RingPos; timeS: number } {
  const snap = app.readCurrentView?.();
  if (snap) {
    state.currentSimTimeS = Number.isFinite(snap.timeS) ? snap.timeS : state.currentSimTimeS;
    return { pos: snap.pos, timeS: state.currentSimTimeS };
  }
  const live = app.readLiveView();
  if (live) return { pos: live.pos, timeS: state.currentSimTimeS };
  return { pos: { ts0: 0, s: 0, u: 0, h: 10 }, timeS: state.currentSimTimeS };
}

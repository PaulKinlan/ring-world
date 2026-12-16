import type { AmbientMusicController, MusicBloomKind } from '@arcward/audio';
import { absS, deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import type { App } from '../../app.ts';
import { claimDiscoveryMoment, evaluateEarnedMoment } from '../../audio/moments.ts';
import {
  clamp01,
  classifyTraversalMode,
  detectEclipseTransition,
  EXCAVATION_ACTIVITY_DECAY_MS,
  isPoseInOptionBWindow,
  resolveTraversalSurfaceForPose,
} from '../types.ts';
import { type EngineInputs, safeCall } from './context.ts';
import type { DirectorEngines } from './engine-registry.ts';
import type { DirectorSessionState } from './session-state.ts';

const ECLIPSE_SKY_MIN_FOR_PARAM = 0.08;

interface WorldPollDeps {
  readonly app: App;
  readonly inputs: EngineInputs;
  readonly session: DirectorSessionState;
  readonly music: AmbientMusicController;
  readonly engines: DirectorEngines;
  readonly nowMs: () => number;
  readonly triggerBloom: (kind: MusicBloomKind) => boolean;
}

function sampleWorldgenGroundH(
  session: DirectorSessionState,
  spec: RingSpec | undefined,
  pos: RingPos,
): number | null {
  if (!session.worldgenMod || !spec) return null;
  if (session.cachedSpec !== spec) {
    session.cachedSpec = spec;
    try {
      session.cachedWorldCtx = session.worldgenMod.ringContext(spec);
    } catch {
      session.cachedWorldCtx = null;
    }
  }
  if (!session.cachedWorldCtx) return null;
  try {
    const h = session.worldgenMod.heightAt(session.cachedWorldCtx, pos.ts0, pos.s, pos.u);
    return Number.isFinite(h) ? h : null;
  } catch {
    return null;
  }
}

/** Wires simulation `view`, `repairs`, `discovery`, `survey` listeners and returns `pollWorldState()`. */
export function attachWorldPoll(deps: WorldPollDeps): {
  pollWorldState(): void;
  detach(): void;
} {
  const { app, inputs, session, music, engines, nowMs, triggerBloom } = deps;

  const offView = app.sim?.on('view', (m) => {
    if (inputs.disposed) return;
    if (Number.isFinite(m.timeS)) {
      session.lastTimeS = m.timeS;
      session.hasSimTime = true;
    }
    if (Array.isArray(m.look) && Number.isFinite(m.look[0])) {
      inputs.listenerYawRad = m.look[0];
    }
    if (!m.pos || !Number.isFinite(m.pos.h)) return;

    const prevHeightM = inputs.lastHeightM;
    inputs.lastPos = m.pos;
    inputs.lastHeightM = m.pos.h;
    const now = nowMs();
    const simMode: 'walk' | 'fly' = m.mode === 'fly' ? 'fly' : 'walk';

    const refreshGroundH = (): void => {
      const h = sampleWorldgenGroundH(session, app.spec, m.pos);
      if (h !== null) inputs.lastGroundH = h;
    };

    // Always keep terrain elevation fresh (including during flight) so AGL stays exact
    // when crossing valleys, seas, or mountains (#5013).
    refreshGroundH();
    const computeAgl = () => Math.max(0, m.pos.h - inputs.lastGroundH);
    let nextAgl = computeAgl();
    const nextOptB = isPoseInOptionBWindow(app.spec, m.pos);
    const nextSubmerged = (app.spec?.oceanFraction ?? 0.4) > 0.02 && m.pos.h < -0.25;
    if (Math.abs(nextAgl - inputs.lastAglM) >= 2) {
      inputs.lastAglM = nextAgl;
      session.lastBiomeOptionB = nextOptB;
      session.lastBiomeSubmerged = nextSubmerged;
      engines.habitat.sync();
      engines.biome.sync();
      engines.water.sync();
      engines.cylinder.sync();
      engines.volcanic.sync();
      engines.glacier.sync();
      engines.desert.sync();
      engines.shelter.sync();
      engines.buildersGate.sync();
      engines.tidalEstuary.sync();
      engines.redwoodCanopy.sync();
      engines.obsidianSteppe.sync();
      engines.coralLagoon.sync();
      engines.salarSaltflats.sync();
    } else if (
      nextOptB !== session.lastBiomeOptionB ||
      nextSubmerged !== session.lastBiomeSubmerged
    ) {
      session.lastBiomeOptionB = nextOptB;
      session.lastBiomeSubmerged = nextSubmerged;
      engines.biome.sync();
      engines.water.sync();
      engines.cylinder.sync();
      engines.volcanic.sync();
      engines.glacier.sync();
      engines.desert.sync();
      engines.shelter.sync();
      engines.buildersGate.sync();
      engines.tidalEstuary.sync();
      engines.redwoodCanopy.sync();
      engines.obsidianSteppe.sync();
      engines.coralLagoon.sync();
      engines.salarSaltflats.sync();
    } else if (Math.abs(m.pos.h - prevHeightM) >= 1) {
      engines.water.sync();
      engines.cylinder.sync();
      engines.volcanic.sync();
      engines.glacier.sync();
      engines.desert.sync();
      engines.shelter.sync();
      engines.buildersGate.sync();
      engines.tidalEstuary.sync();
      engines.redwoodCanopy.sync();
      engines.obsidianSteppe.sync();
      engines.coralLagoon.sync();
      engines.salarSaltflats.sync();
    }

    // 120 Hz-safe (>= 15 ms window) traversal velocity, surface & stride/impact cadence sync.
    // EYE_HEIGHT_M is 1.65 m; 2.15 m allows +0.50 m of slope/step jitter while staying below jump apex.
    if (session.prevViewPos !== null && session.prevViewTimeMs !== null) {
      const dtS = (now - session.prevViewTimeMs) / 1000;
      if (dtS >= 0.015 && dtS <= 2.0) {
        refreshGroundH();
        nextAgl = computeAgl();
        const grounded = simMode !== 'fly' && nextAgl <= 2.15;
        const surface = resolveTraversalSurfaceForPose(
          app.spec,
          m.pos,
          inputs.lastGroundH,
          nextAgl,
        );
        const circ = app.spec?.circumferenceM ?? 0;
        const ds =
          circ > 0
            ? deltaPosS(session.prevViewPos, m.pos, circ)
            : (m.pos.ts0 - session.prevViewPos.ts0) * 64 + (m.pos.s - session.prevViewPos.s);
        const du = m.pos.u - session.prevViewPos.u;
        const dh = m.pos.h - session.prevViewPos.h;
        const horizDist = Math.hypot(ds, du);
        // Treat instant jumps > 500 m as teleports (never spike speed or landing thuds).
        if (horizDist <= 500 && Math.abs(dh) <= 500) {
          inputs.traversalSpeedMps = horizDist / dtS;
          inputs.traversalVerticalMps = dh / dtS;
          inputs.listenerVelS = ds / dtS;
          inputs.listenerVelU = du / dtS;
          inputs.listenerVelH = dh / dtS;
          const curYaw =
            Array.isArray(m.look) && Number.isFinite(m.look[0]) ? m.look[0] : inputs.listenerYawRad;
          if (session.prevViewYawRad !== null) {
            const dYaw = Math.atan2(
              Math.sin(curYaw - session.prevViewYawRad),
              Math.cos(curYaw - session.prevViewYawRad),
            );
            inputs.traversalBankRad = Math.max(-1.1, Math.min(1.1, (dYaw / dtS) * 0.35));
          }
          inputs.traversalGrounded = grounded;
          inputs.traversalSurface = surface;
          inputs.traversalMode = classifyTraversalMode(
            simMode,
            grounded,
            inputs.traversalSpeedMps,
            inputs.traversalVerticalMps,
          );
          engines.traversal.sync();
          engines.beacons.sync();
          if (!grounded && inputs.traversalMode !== 'walk') {
            engines.soaringWind.sync();
          }
          if (engines.traversal.handle) {
            try {
              engines.traversal.handle.advanceCadence({
                dtS,
                horizontalSpeedMps: inputs.traversalSpeedMps,
                verticalSpeedMps: inputs.traversalVerticalMps,
                grounded,
                surface,
              });
            } catch {
              // Isolate cadence/worklet port errors.
            }
          }
        } else {
          inputs.traversalSpeedMps = 0;
          inputs.traversalVerticalMps = 0;
          inputs.traversalBankRad = 0;
          inputs.listenerVelS = 0;
          inputs.listenerVelU = 0;
          inputs.listenerVelH = 0;
          engines.beacons.sync();
        }
        session.prevViewPos = m.pos;
        session.prevViewYawRad = inputs.listenerYawRad;
        session.prevViewTimeMs = now;
      } else if (dtS > 2.0) {
        inputs.traversalSpeedMps = 0;
        inputs.traversalVerticalMps = 0;
        inputs.traversalBankRad = 0;
        inputs.listenerVelS = 0;
        inputs.listenerVelU = 0;
        inputs.listenerVelH = 0;
        session.prevViewPos = m.pos;
        session.prevViewYawRad = inputs.listenerYawRad;
        session.prevViewTimeMs = now;
        engines.beacons.sync();
      }
    } else {
      refreshGroundH();
      nextAgl = computeAgl();
      const grounded = simMode !== 'fly' && nextAgl <= 2.15;
      const surface = resolveTraversalSurfaceForPose(app.spec, m.pos, inputs.lastGroundH, nextAgl);
      inputs.traversalGrounded = grounded;
      inputs.traversalSurface = surface;
      inputs.traversalMode = classifyTraversalMode(simMode, grounded, 0, 0);
      session.prevViewPos = m.pos;
      session.prevViewYawRad = inputs.listenerYawRad;
      session.prevViewTimeMs = now;
      engines.traversal.sync();
      engines.beacons.sync();
    }
  });

  const offRepairs = app.sim?.on('artificialRepairs', (m) => {
    if (inputs.disposed) return;
    session.repairedMask = m.repairedMask >>> 0;
  });

  const offDiscovery = app.sim?.on('discovery', () => {
    if (inputs.disposed) return;
    if (claimDiscoveryMoment(session.momentTracker, nowMs())) {
      triggerBloom('overlook');
    }
  });

  const offSurvey = app.sim?.on('survey', () => {
    if (inputs.disposed) return;
    if (claimDiscoveryMoment(session.momentTracker, nowMs())) {
      triggerBloom('horizon');
    }
  });

  const pollWorldState = (): void => {
    if (inputs.disposed) return;
    if (
      inputs.excavationDigIntensity > 0 &&
      nowMs() - session.excavationLastDigMs >= EXCAVATION_ACTIVITY_DECAY_MS
    ) {
      inputs.excavationDigIntensity = 0;
      engines.excavation.sync();
    }
    if (!session.lightMod || !session.lightScratch) return;
    const spec = app.spec;
    if (!spec) return;
    const live = app.readLiveView?.();
    if (
      !live ||
      !Number.isFinite(live.pos.ts0) ||
      !Number.isFinite(live.pos.s) ||
      !Number.isFinite(live.pos.u) ||
      !Number.isFinite(live.pos.h)
    ) {
      return;
    }
    if (Number.isFinite(live.look[0])) {
      inputs.listenerYawRad = live.look[0];
    }

    const curView = session.hasSimTime ? null : app.readCurrentView?.();
    const lightTimeS =
      curView && Number.isFinite(curView.timeS) ? curView.timeS : session.lastTimeS;
    session.lightMod.lightAtInto(
      spec,
      absS(live.pos),
      live.pos.u,
      lightTimeS,
      session.lightScratch,
      session.repairedMask,
    );

    const sunVis = Number.isFinite(session.lightScratch.sunVisible)
      ? clamp01(session.lightScratch.sunVisible)
      : 1;
    const skyLit = Number.isFinite(session.lightScratch.skyLight)
      ? clamp01(session.lightScratch.skyLight)
      : 1;
    inputs.daylight = clamp01(0.75 * sunVis + 0.25 * skyLit);
    inputs.eclipse = skyLit >= ECLIPSE_SKY_MIN_FOR_PARAM ? clamp01(1 - sunVis) : 0;
    music.setParams({ daylight: inputs.daylight, eclipse: inputs.eclipse });

    const sampledGround = sampleWorldgenGroundH(session, spec, live.pos);
    const groundH = sampledGround ?? 0;

    const aglM = Math.max(0, live.pos.h - groundH);
    inputs.lastPos = live.pos;
    inputs.lastGroundH = groundH;
    inputs.lastHeightM = live.pos.h;
    inputs.lastAglM = aglM;
    engines.habitat.sync();
    engines.biome.sync();
    engines.beacons.sync();
    engines.water.sync();
    engines.cylinder.sync();
    engines.volcanic.sync();
    engines.glacier.sync();
    engines.desert.sync();
    engines.shelter.sync();
    engines.buildersGate.sync();
    engines.maglev.sync();
    engines.soaringWind.sync();
    engines.excavation.sync();
    engines.caveDrip.sync();
    engines.auroraChoir.sync();
    engines.tidalEstuary.sync();
    engines.redwoodCanopy.sync();
    engines.obsidianSteppe.sync();
    engines.coralLagoon.sync();
    engines.salarSaltflats.sync();

    const now = nowMs();
    if (detectEclipseTransition(session.eclipseTracker, sunVis, skyLit, now)) {
      triggerBloom('eclipse');
      return;
    }

    const pitchRad = Number.isFinite(live.look[1]) ? live.look[1] : 0;
    const moment = evaluateEarnedMoment(session.momentTracker, {
      daylight: inputs.daylight,
      aglM,
      groundH,
      pitchRad,
      nowMs: now,
    });
    if (moment === 'dawn') {
      triggerBloom('dawn');
    } else if (moment === 'arch-reveal') {
      triggerBloom('arch-rise');
    }
  };

  return {
    pollWorldState,
    detach(): void {
      safeCall(offDiscovery);
      safeCall(offSurvey);
      safeCall(offView);
      safeCall(offRepairs);
    },
  };
}

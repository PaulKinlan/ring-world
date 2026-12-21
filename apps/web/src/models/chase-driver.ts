// Shared 60–120 Hz chase-cam driver for both `?flags=models` (`models/boot.ts`) and lazy
// craft-only 3D models (`craft/craft-models.ts`), keeping both bridges in lockstep (#7184).
import type {
  CraftTelemetry,
  CraftTier,
  ModelManifest,
  MountedCraftTier,
  RingKey,
} from '@arcward/core';
import {
  attachFreeLookTracker,
  createChaseFlightState,
  resetChaseFlightState,
  stepChaseFlightPose,
} from './chase-flight.ts';
import { createChaseReticle } from './chase-reticle.ts';
import {
  attachCraftCameraViewToggle,
  getCraftCameraViewMode,
  resetCraftCameraViewMode,
  subscribeCraftCameraViewMode,
} from './craft-camera-view.ts';
import {
  appendCraftModelInstance,
  type MountedCraftModelPose,
  resolveCraftModelIndex,
} from './packer.ts';
import type { ModelsSender } from './render-bridge.ts';

function isMountedTier(tier: CraftTier | null | undefined): tier is MountedCraftTier {
  return tier === 'flycycle' || tier === 'ship';
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

interface MountedCraftChaseDriver {
  appendAndSync(params: {
    readonly out: Float32Array;
    readonly count: number;
    readonly ringKey: RingKey;
    readonly tier: CraftTier | null | undefined;
    readonly mounted: boolean;
    readonly visible: boolean;
    readonly camYawRad: number;
    readonly camPitchRad: number;
    readonly telemetry: CraftTelemetry | null | undefined;
    readonly manifest: ModelManifest | null;
    readonly sender: ModelsSender | null;
  }): number;
  reset(yawRad?: number): void;
  stop(): void;
}

export function createMountedCraftChaseDriver(onFrame: () => void): MountedCraftChaseDriver {
  const chaseState = createChaseFlightState();
  const freeLook = attachFreeLookTracker();
  const reticle = createChaseReticle();
  let rafId = 0;
  let lastTickMs = 0;
  let attitudeActive = false;
  let isCurrentlyMounted = false;
  let activeTier: MountedCraftTier | null = null;
  let stopped = false;

  const offViewToggle = attachCraftCameraViewToggle(() => !stopped && isCurrentlyMounted);
  const offViewMode = subscribeCraftCameraViewMode(() => {
    if (!stopped && isCurrentlyMounted) onFrame();
  });

  const stopLoop = (): void => {
    if (rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = 0;
  };

  const scheduleLoop = (): void => {
    if (stopped || rafId || typeof requestAnimationFrame !== 'function') return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (!stopped) onFrame();
    });
  };

  return {
    appendAndSync(p): number {
      if (stopped || !p.manifest || !p.ringKey) return p.count;
      const active = p.mounted && p.visible && isMountedTier(p.tier);
      if (!active || !isMountedTier(p.tier)) {
        if (isCurrentlyMounted) {
          isCurrentlyMounted = false;
          activeTier = null;
          resetCraftCameraViewMode();
        }
        stopLoop();
        reticle.update(false, null, 0, 0, 0, false);
        if (attitudeActive) {
          attitudeActive = false;
          p.sender?.sendCraftAttitude?.(p.ringKey, -1, 0, 0, 0);
        }
        return p.count;
      }

      if (activeTier !== null && activeTier !== p.tier) {
        resetChaseFlightState(chaseState, p.camYawRad);
      }
      isCurrentlyMounted = true;
      activeTier = p.tier;

      const tNow = nowMs();
      const dtS =
        lastTickMs > 0 ? Math.min(0.05, Math.max(1 / 240, (tNow - lastTickMs) * 0.001)) : 1 / 60;
      lastTickMs = tNow;

      const viewMode = getCraftCameraViewMode();
      const frame = stepChaseFlightPose(
        chaseState,
        p.tier,
        p.camYawRad,
        p.camPitchRad,
        p.telemetry,
        dtS,
        freeLook.active,
        viewMode,
      );

      if (frame.hideExteriorMesh) {
        stopLoop();
        reticle.update(false, null, 0, 0, 0, false);
        if (attitudeActive) {
          attitudeActive = false;
          p.sender?.sendCraftAttitude?.(p.ringKey, -1, 0, 0, 0);
        }
        return p.count;
      }

      const pose: MountedCraftModelPose = {
        tier: p.tier,
        mounted: true,
        yawRad: frame.craftYawRad,
        localOffsetM: frame.localOffsetM,
      };
      const nextCount = appendCraftModelInstance(p.out, p.count, pose, p.manifest);
      const modelIndex = resolveCraftModelIndex(p.tier, p.manifest);
      if (modelIndex >= 0) {
        attitudeActive = true;
        p.sender?.sendCraftAttitude?.(
          p.ringKey,
          modelIndex,
          frame.craftPitchRad,
          frame.craftRollRad,
          frame.yawOffsetRad,
        );
      }
      reticle.update(
        viewMode === 'chase',
        p.tier,
        frame.aimLeadYawRad,
        frame.aimLeadPitchRad,
        frame.craftRollRad,
        freeLook.active,
      );
      scheduleLoop();
      return nextCount;
    },
    reset(yawRad = 0): void {
      stopLoop();
      lastTickMs = 0;
      attitudeActive = false;
      if (isCurrentlyMounted) {
        isCurrentlyMounted = false;
        activeTier = null;
        resetCraftCameraViewMode();
      }
      resetChaseFlightState(chaseState, yawRad);
      reticle.update(false, null, 0, 0, 0, false);
    },
    stop(): void {
      stopped = true;
      stopLoop();
      attitudeActive = false;
      offViewToggle();
      offViewMode();
      if (isCurrentlyMounted) {
        isCurrentlyMounted = false;
        activeTier = null;
        resetCraftCameraViewMode();
      }
      reticle.dispose();
      freeLook.stop();
    },
  };
}

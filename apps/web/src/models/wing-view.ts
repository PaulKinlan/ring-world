import {
  type CraftTier,
  INPUT_BUTTONS,
  MODEL_INSTANCE_STRIDE,
  type ModelEntry,
} from '@arcward/core';
import type { ModelsSender } from './render-bridge.ts';

// Mirror the negative half of stepThermalGlide's trim, not a speed/altitude guess.
export function wingTrim(forward: number, buttons: number) {
  const brake = buttons & INPUT_BUTTONS.jump ? 1 : 0;
  const dive = buttons & INPUT_BUTTONS.crouch ? 1 : 0;
  return Math.max(0, Math.min(1, brake - dive - Math.max(-1, Math.min(1, forward))));
}

export function wingPose(
  tier: CraftTier,
  glider: { active: boolean; rollRad: number } | null,
  trim: number,
  ageS: number,
  reduced: boolean,
) {
  if (tier !== 'none' && tier !== 'suit') return null;
  if (!glider?.active) return tier === 'suit' ? { open: 0, bank: 0, flare: 0 } : null;
  const t = reduced ? 1 : Math.min(1, Math.max(0, ageS / 0.3));
  return { open: t * t * (3 - 2 * t), bank: reduced ? 0 : glider.rollRad, flare: trim };
}

export interface WingFrame {
  epoch: number;
  ringKey: string;
  pose: ReturnType<typeof wingPose>;
  eyeHeight: number;
}

/** One outstanding sample at most. Drop in-flight replies on switch, including A→B→A. */
export function inspectWing(port: MessagePort, refresh: () => void, inspection: boolean) {
  let epoch = 0;
  let frame: WingFrame | null = null;
  const motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const poll = () => {
    // A stalled worker must not leave an airborne suit pinned to the camera.
    timer = setTimeout(() => {
      if (!frame?.pose) return;
      frame = null;
      refresh();
    }, 500);
    port.postMessage(epoch);
  };
  port.onmessage = ({ data }: MessageEvent<WingFrame>) => {
    clearTimeout(timer);
    if (data.epoch === epoch) {
      // With the pilot hidden the folded rig has no visible geometry.
      const next = inspection || data.pose?.open ? data : null;
      const changed = frame?.pose || next?.pose;
      frame = next;
      if (changed) refresh();
    }
    timer = setTimeout(poll, frame?.pose ? 32 : 100);
  };
  poll();
  return {
    reset() {
      frame = null;
      epoch++;
    },
    stop() {
      clearTimeout(timer);
      port.onmessage = null;
      port.close();
    },
    visible(key: string) {
      return frame?.ringKey === key && !!frame.pose;
    },
    append(
      out: Float32Array,
      count: number,
      key: string,
      yaw: number,
      manifest: { readonly models: readonly Pick<ModelEntry, 'id' | 'kind'>[] },
      sender: Pick<ModelsSender, 'sendCraftAttitude'> | null,
    ) {
      if (
        !frame?.pose ||
        frame.ringKey !== key ||
        !sender?.sendCraftAttitude ||
        (count + 1) * MODEL_INSTANCE_STRIDE > out.length
      )
        return count;
      const index = manifest.models.findIndex(
        (m) => m.id === 'craft/wing-suit' && m.kind === 'craft',
      );
      if (index < 0) return count;
      const { flare } = frame.pose;
      const bank = motion?.matches ? 0 : frame.pose.bank;
      const open = motion?.matches ? Math.ceil(frame.pose.open) : frame.pose.open;
      // Same chase convention as the two hulls. Never change the sim camera or
      // seat: boots at eye minus capsule height, wider framing as the sails open.
      // In first person only the inner leading edges flank the view. The
      // negative hinge value masks the whole pilot, never just the helmet.
      const ahead = inspection ? 3 + 4 * open : 0.75;
      out.set(
        [ahead * Math.cos(yaw), ahead * Math.sin(yaw), -frame.eyeHeight, yaw, 1, index, 0.5, 1],
        count * MODEL_INSTANCE_STRIDE,
      );
      sender.sendCraftAttitude(key, index, flare * 0.38, bank, inspection ? open : -open);
      return count + 1;
    },
  };
}

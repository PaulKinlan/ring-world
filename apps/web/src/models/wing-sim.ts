import { ringKey } from '@arcward/ringspec';
import {
  EYE_HEIGHT_M,
  getCraftReducedMotion,
  getCraftState,
  getGliderState,
  TICK_S,
  type World,
} from '@arcward/sim';
import { type WingFrame, wingPose, wingTrim } from './wing-view.ts';

// Private, pull-only inspection. The HUD's inferred `gliding` is not evidence
// that the thermal controller actually owns the player's capsule.
export function serveWing(port: MessagePort, readWorld: () => World | null, firstEpoch: number) {
  let launched = -1;
  let ring: World['ring'] | undefined;
  let key = '';
  const sample = (epoch: number) => {
    if (!Number.isSafeInteger(epoch)) return;
    const world = readWorld();
    if (ring !== world?.ring) {
      ring = world?.ring;
      key = ring ? ringKey(ring) : '';
      launched = -1;
    }
    const response: WingFrame = { epoch, ringKey: key, pose: null, eyeHeight: EYE_HEIGHT_M };
    if (world?.ring && world.view.mode === 'walk' && !world.path) {
      const glider = getGliderState(world);
      const tier = getCraftState(world)?.tier ?? 'none';
      if (!glider?.active) launched = -1;
      else if (launched < 0 || world.tick < launched) launched = world.tick;
      const input = world.input.cur;
      response.pose = wingPose(
        tier,
        glider,
        wingTrim(input.moveY, input.buttons),
        (world.tick - launched) * TICK_S,
        getCraftReducedMotion(world),
      );
    } else launched = -1;
    port.postMessage(response);
  };
  port.onmessage = ({ data }: MessageEvent<number>) => sample(data);
  sample(firstEpoch);
}

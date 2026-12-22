import { EYE_HEIGHT_M } from '@arcward/sim';
import { gestureFromEmote } from '../avatars/gesture.ts';
import type { AvatarBridgeItem } from '../avatars/render-bridge.ts';
import type { RemoteExplorerActor } from './client.ts';

export function presenceAvatar(actor: RemoteExplorerActor): AvatarBridgeItem {
  const { mode, pos } = actor;
  return {
    id: `${actor.actorKind}:${actor.entityId}`,
    actorKind: actor.actorKind,
    form: mode === 'flycycle' || mode === 'ship' ? mode : 'explorer',
    // Walkers report eye altitude; both the suit and billboard start at the feet.
    pos: mode === 'walk' ? { ...pos, h: pos.h - EYE_HEIGHT_M } : pos,
    yawRad: actor.yaw,
    pitchRad: actor.pitch,
    velS: actor.vx,
    velU: actor.vy,
    velH: actor.vz,
    ...gestureFromEmote(actor.emote),
  };
}

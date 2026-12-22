// Remote explorers from the presence client, as the avatar pass wants them.
import { gestureFromEmote } from '../avatars/gesture.ts';
import type { AvatarBridgeItem } from '../avatars/render-bridge.ts';
import type { RemoteExplorerActor } from './client.ts';

export function avatarItemsFromActors(actors: readonly RemoteExplorerActor[]): AvatarBridgeItem[] {
  return actors.map((a) => ({
    id: `${a.actorKind}:${a.entityId}`,
    actorKind: a.actorKind,
    form: a.mode === 'flycycle' || a.mode === 'ship' ? a.mode : 'explorer',
    pos: a.pos,
    yawRad: a.yaw,
    pitchRad: a.pitch,
    velS: a.vx,
    velU: a.vy,
    velH: a.vz,
    ...gestureFromEmote(a.emote),
  }));
}

import { describe, expect, it } from 'vitest';
import { avatarItemsFromActors } from '../live-presence/avatar-items.ts';
import type { RemoteExplorerActor } from '../live-presence/client.ts';
import { WebAvatarInterpolator } from './interpolator.ts';
import { packAvatarsToFloat32, unpackAvatarsFromFloat32 } from './packed.ts';
import { sanitizeAvatarBridgeItem } from './render-bridge.ts';

const actor = (entityId: number, emote: RemoteExplorerActor['emote']): RemoteExplorerActor =>
  ({
    entityId,
    actorKind: 'human',
    mode: 'walk',
    emote,
    pos: { ts0: 0, s: 5, u: 1, h: 2 },
    yaw: 0,
    pitch: 0,
    vx: 0,
    vy: 0,
    vz: 0,
  }) as RemoteExplorerActor;

describe('a gesture on its way from the packet to the render pass', () => {
  it('survives every step, and an emote with no look is no gesture', () => {
    const items = avatarItemsFromActors([
      actor(1, 'wave'),
      actor(2, 'beacon'),
      actor(3, 'none'),
      actor(4, 'survey'),
    ]);
    const interp = new WebAvatarInterpolator();
    const ring = { circumferenceM: 30_000 };
    interp.ingest(items, 10, ring);
    const packed = packAvatarsToFloat32(interp.sample(10, ring));
    const out = unpackAvatarsFromFloat32(packed.data, packed.count).map(sanitizeAvatarBridgeItem);
    expect(out.map((a) => a?.gesture)).toEqual(['wave', 'light', undefined, undefined]);
    // The other packed bits are untouched.
    expect(out.map((a) => a?.id)).toEqual(['human:1', 'human:2', 'human:3', 'human:4']);
  });

  it('ends when the next pose has none', () => {
    const interp = new WebAvatarInterpolator();
    const ring = { circumferenceM: 30_000 };
    interp.ingest(avatarItemsFromActors([actor(1, 'wave')]), 10, ring);
    interp.ingest(avatarItemsFromActors([actor(1, 'none')]), 11, ring);
    expect(interp.sample(11, ring)[0]?.gesture).toBeUndefined();
  });

  it('drops an unknown gesture', () => {
    const [item] = avatarItemsFromActors([actor(1, 'none')]);
    expect(sanitizeAvatarBridgeItem({ ...item, gesture: 'dance' })).not.toHaveProperty('gesture');
  });
});

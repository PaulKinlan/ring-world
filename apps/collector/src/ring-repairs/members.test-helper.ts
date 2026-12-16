import { resolveServerIdentity } from '../day-atlas/identity.ts';
import type { Env } from '../env.ts';
import { RingRepairsDO } from './notices.ts';
import { resolveRingFaultCatalog } from './ring.ts';
import { hashRepairIdentity } from './store.ts';

export function testCoordinator(env: Env) {
  const rooms = new Map<string, RingRepairsDO>();
  const room = (key: string) => {
    const instance = rooms.get(key) ?? new RingRepairsDO({}, env);
    rooms.set(key, instance);
    return instance;
  };
  const namespace: DurableObjectNamespace = {
    idFromName: (name) => ({ toString: () => name }),
    get: (id) => ({ fetch: (input, init) => room(id.toString()).fetch(new Request(input, init)) }),
  };
  return { room, namespace };
}

export async function repairMembers(
  env: Pick<Env, 'ENV' | 'IDENTITY_SECRET'>,
  includeWaterHouse = false,
) {
  const catalog = resolveRingFaultCatalog('amber-hollow', '?class=small');
  if (!catalog) throw new Error('missing fixture ring');
  const roles: Record<string, string> = {};
  async function issue(role?: string) {
    const player = await resolveServerIdentity(new Request('https://arcward.app/'), env as Env);
    if (!player.ok || !player.setCookie || !catalog) throw new Error('missing fixture identity');
    if (role) {
      roles[await hashRepairIdentity(catalog.ringKey, player.playerId)] = role;
      if (includeWaterHouse) {
        const water = resolveRingFaultCatalog('sill-weir', '?class=small&terrainVersion=2');
        if (!water) throw new Error('missing water house');
        roles[await hashRepairIdentity(water.ringKey, player.playerId)] = role;
      }
    }
    return player.setCookie.split(';')[0] ?? '';
  }
  const [owner, collaborator, spectator, visitor, secondCollaborator] = await Promise.all([
    issue('owner'),
    issue('collaborator'),
    issue('spectator'),
    issue(),
    issue('collaborator'),
  ]);
  return {
    owner,
    collaborator,
    spectator,
    visitor,
    secondCollaborator,
    grants: JSON.stringify(roles),
  };
}

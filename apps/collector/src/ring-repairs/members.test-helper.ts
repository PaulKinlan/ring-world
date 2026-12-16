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

export async function repairMembers(env: Pick<Env, 'ENV' | 'IDENTITY_SECRET'>) {
  const catalog = resolveRingFaultCatalog('amber-hollow', '?class=small');
  if (!catalog) throw new Error('missing fixture ring');
  const roles: Record<string, string> = {};
  async function issue(role: string) {
    const player = await resolveServerIdentity(new Request('https://arcward.app/'), env as Env);
    if (!player.ok || !player.setCookie || !catalog) throw new Error('missing fixture identity');
    roles[await hashRepairIdentity(catalog.ringKey, player.playerId)] = role;
    return player.setCookie.split(';')[0] ?? '';
  }
  const owner = await issue('owner');
  const collaborator = await issue('collaborator');
  const spectator = await issue('spectator');
  return { owner, collaborator, spectator, grants: JSON.stringify(roles) };
}

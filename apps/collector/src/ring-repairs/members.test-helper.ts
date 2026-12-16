import { resolveServerIdentity } from '../day-atlas/identity.ts';
import type { Env } from '../env.ts';
import { resolveRingFaultCatalog } from './ring.ts';
import { hashRepairIdentity } from './store.ts';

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
  return {owner, collaborator, spectator, grants: JSON.stringify(roles)};
}

import { signReportNetwork } from '../day-atlas/identity.ts';
import type { Env } from '../env.ts';
import { networkPrefix } from './client-network.ts';
import { extractClientIp } from './rate-limit.ts';

/** Per-target HMAC of the edge IPv4 /24 or IPv6 /48. No cross-item network identifier. */
export async function reportNetworkHash(
  request: Request,
  env: Env,
  kind: 'trace' | 'echo' | 'build',
  ringKey: string,
  targetId: string,
): Promise<string | null> {
  const ip = extractClientIp(request);
  const prefix = ip && networkPrefix(ip, 24);
  return prefix ? signReportNetwork(env, JSON.stringify([kind, ringKey, targetId, prefix])) : null;
}

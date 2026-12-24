import { signReportNetwork } from '../day-atlas/identity.ts';
import type { Env } from '../env.ts';
import { extractClientIp } from './rate-limit.ts';

function networkPrefix(ip: string): string | null {
  if (!ip.includes(':')) {
    const bytes = ip.split('.');
    if (bytes.length !== 4 || bytes.some((b) => !/^\d{1,3}$/.test(b) || Number(b) > 255))
      return null;
    return bytes.slice(0, 3).map(Number).join('.');
  }
  // Let the URL parser validate IPv6 and canonicalize embedded IPv4 and leading zeros.
  if (!/^[a-f\d:.]+$/i.test(ip)) return null;
  let address: string;
  try {
    address = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [left, right] = address.split('::');
  const words = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  while (words.length + tail.length < 8) words.push('0');
  words.push(...tail);
  if (words.slice(0, 6).join(':') === '0:0:0:0:0:ffff') {
    // IPv4-mapped IPv6 must share the native IPv4 bucket.
    const high = Number.parseInt(words[6] ?? '', 16);
    const low = Number.parseInt(words[7] ?? '', 16);
    return `${high >> 8}.${high & 255}.${low >> 8}`;
  }
  return words.slice(0, 3).join(':');
}

/** Per-target HMAC of the edge IPv4 /24 or IPv6 /48. No cross-item network identifier. */
export async function reportNetworkHash(
  request: Request,
  env: Env,
  kind: 'trace' | 'echo' | 'build',
  ringKey: string,
  targetId: string,
): Promise<string | null> {
  const ip = extractClientIp(request);
  const prefix = ip && networkPrefix(ip);
  return prefix ? signReportNetwork(env, JSON.stringify([kind, ringKey, targetId, prefix])) : null;
}

import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { reportNetworkHash } from './report-network.ts';

function hash(ip: string, target = 'test-target', secret = 'test-network-secret') {
  const request = new Request('https://arcward.app', {
    headers: { 'CF-Connecting-IP': ip, 'X-Forwarded-For': '192.0.2.3' },
  });
  const env = { ENV: 'prod', IDENTITY_SECRET: secret } as Env;
  return reportNetworkHash(request, env, 'echo', 'amber-hollow', target);
}

describe('network votes', () => {
  it('canonicalizes prefixes, including IPv4-mapped IPv6 and compressed leading zeros', async () => {
    const v4 = await hash('192.0.2.1');
    expect(v4).toMatch(/^[a-f0-9]{64}$/);
    expect(await hash('::ffff:192.0.2.123')).toBe(v4);
    expect(await hash('::ffff:c000:0301')).not.toBe(v4);
    expect(await hash('2001::1')).toBe(await hash('2001:0:0:1::2'));
    expect(await hash('2001::1')).not.toBe(await hash('2001:0:1::1'));
  });

  it('scopes votes to a target and secret and ignores absent or invalid edge metadata', async () => {
    const ip = '192.0.2.1';
    const vote = await hash(ip);
    expect(await hash(ip, 'other-target')).not.toBe(vote);
    expect(await hash(ip, 'test-target', 'another-network-secret')).not.toBe(vote);
    expect(await hash(ip, 'test-target', '')).toBeNull();
    for (const bad of ['', '999.1.2.3', 'bad::ip', '1::2::3']) expect(await hash(bad)).toBeNull();
  });
});

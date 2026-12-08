import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { devCert, makeDevCert } from './cert.ts';

describe('dev certificate', () => {
  it('is a valid self-signed certificate for localhost and 127.0.0.1', () => {
    const c = makeDevCert(new Date('2026-12-08T00:00:00Z'));
    const x = new X509Certificate(c.cert);
    expect(x.verify(x.publicKey)).toBe(true);
    expect(x.subjectAltName).toContain('DNS:localhost');
    expect(x.subjectAltName).toContain('IP Address:127.0.0.1');
    expect(x.checkHost('localhost')).toBe('localhost');
    expect(new Date(x.validTo).getTime()).toBeGreaterThan(new Date('2027-12-01').getTime());
  });

  it('is cached, and remade when close to expiry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arcward-cert-'));
    try {
      const a = devCert(dir, new Date('2026-12-08T00:00:00Z'));
      const b = devCert(dir, new Date('2027-06-01T00:00:00Z'));
      expect(b.cert).toBe(a.cert);
      expect(readFileSync(join(dir, 'cert.pem'), 'utf8')).toBe(a.cert);
      const c = devCert(dir, new Date('2027-12-05T00:00:00Z'));
      expect(c.cert).not.toBe(a.cert);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

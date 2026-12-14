import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearRingCircumferenceCache,
  isCanonicalRingKey,
  RING_SPEC_HEADER,
  resolveRingCircumference,
  verifyRingSpecHeader,
} from './ring-circumference.ts';

const req = (header?: string) =>
  new Request('https://arcward.test/_/w/x/edits', {
    method: 'POST',
    headers: header === undefined ? {} : { [RING_SPEC_HEADER]: header },
  });

/** Mirrors `apps/web/src/shared-world/ring-spec-header.ts` (the web tests check it re-hashes). */
function canonical(v: unknown): unknown {
  if (typeof v === 'bigint') return BigInt.asUintN(64, v).toString(16).padStart(16, '0');
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) out[k] = canonical((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}

function sharedWorldRing(spec: { name: string }): { ringKey: string; specHeader: string } {
  const { name: _n, ...built } = spec;
  return { ringKey: ringKey(spec as never), specHeader: forge(canonical(built) as object) };
}

function forge(spec: object): string {
  const json = JSON.stringify(spec);
  return btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

describe('shared-world ring key resolution (#5901)', () => {
  beforeEach(() => clearRingCircumferenceCache());

  const plain = ringSpecFromName('delvor-furraszen').spec;
  const atmo = ringSpecFromName('delvor-furraszen', {}, { classAtmosphere: true }).spec;
  const small = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;

  it('tells canonical keys from ring names', () => {
    expect(isCanonicalRingKey(ringKey(plain))).toBe(true);
    expect(isCanonicalRingKey('delvor-furraszen')).toBe(false);
  });

  it.each([
    ['plain', plain],
    ['class atmosphere option', atmo],
    ['ring class override', small],
  ])('verifies the web header for a %s spec and uses its circumference', (_label, spec) => {
    const ring = sharedWorldRing(spec);
    expect(ring?.ringKey).toBe(ringKey(spec));
    expect(verifyRingSpecHeader(ringKey(spec), ring?.specHeader ?? null)).not.toBeNull();
    expect(resolveRingCircumference(ringKey(spec), req(ring?.specHeader))).toEqual({
      ok: true,
      circumferenceM: spec.circumferenceM,
    });
  });

  it('refuses a canonical key with no header', () => {
    expect(resolveRingCircumference(ringKey(plain), req())).toEqual({
      ok: false,
      code: 'ring_spec_required',
    });
  });

  it('refuses a header for another ring, and a forged circumference', () => {
    const other = sharedWorldRing(small)?.specHeader ?? '';
    expect(resolveRingCircumference(ringKey(plain), req(other))).toMatchObject({
      code: 'ring_spec_mismatch',
    });
    const parsed = JSON.parse(
      atob((sharedWorldRing(plain)?.specHeader ?? '').replace(/-/g, '+').replace(/_/g, '/')),
    );
    const forged = forge({ ...parsed, circumferenceM: 1_000 });
    expect(resolveRingCircumference(ringKey(plain), req(forged))).toMatchObject({
      code: 'ring_spec_mismatch',
    });
  });

  it('refuses junk and oversized headers', () => {
    for (const h of ['%%%', forge({ seed: 'zz' }), 'a'.repeat(9000), forge([1, 2])]) {
      expect(resolveRingCircumference(ringKey(plain), req(h)).ok).toBe(false);
    }
  });

  it('caches a verified key so later writes need no header', () => {
    const ring = sharedWorldRing(plain);
    resolveRingCircumference(ringKey(plain), req(ring?.specHeader));
    expect(resolveRingCircumference(ringKey(plain), req())).toEqual({
      ok: true,
      circumferenceM: plain.circumferenceM,
    });
  });

  it('still resolves a legacy ring name without a header', () => {
    expect(resolveRingCircumference('delvor-furraszen', req())).toEqual({
      ok: true,
      circumferenceM: plain.circumferenceM,
    });
  });
});

import { expect, it } from 'vitest';
import { PART_PRISMS } from './models.ts';
import { DEFAULT_PART_TINTS, DEFAULT_TINTS_FLAT } from './tints.ts';

it('provides a bounded prism recipe and base tint for each catalogue slot', () => {
  expect(PART_PRISMS).toHaveLength(20);
  expect(DEFAULT_PART_TINTS).toHaveLength(PART_PRISMS.length);
  expect(DEFAULT_TINTS_FLAT).toHaveLength((PART_PRISMS.length + 2) * 3);
  for (const value of DEFAULT_TINTS_FLAT) {
    expect(value).toBeGreaterThanOrEqual(0.02);
    expect(value).toBeLessThanOrEqual(0.65);
  }
  let count = 0;
  for (const recipe of PART_PRISMS) {
    expect(recipe.length).toBeGreaterThan(0);
    count += recipe.length;
    for (const prism of recipe) {
      expect(prism.every(Number.isFinite)).toBe(true);
      expect(prism.slice(3, 8).every((v) => v > 0)).toBe(true);
      expect(prism.slice(8).every((v) => v >= 0 && v <= 1)).toBe(true);
    }
  }
  // Static mesh split in the 256 KiB scratch arena: 192 KiB vertices, 64 KiB indices.
  expect(count * 24 * 8 * 4).toBeLessThanOrEqual(192 * 1024);
  expect(count * 36 * 2).toBeLessThanOrEqual(64 * 1024);
});

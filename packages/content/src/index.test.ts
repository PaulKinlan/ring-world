import { describe, expect, it } from 'vitest';
import * as entry from './index.ts';

describe('@arcward/content', () => {
  it('has an entry point', () => {
    expect(entry).toBeTypeOf('object');
  });
});

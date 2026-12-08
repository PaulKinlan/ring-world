// Report deliveries shaped as browsers send them (Reporting API, Deprecation Reporting,
// Intervention Reporting, Crash Reporting, and the COOP/COEP reporting in HTML).
import type { ObsBatch } from '@arcward/core';

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

export const deprecation = {
  type: 'deprecation',
  age: 12,
  url: 'https://arcward.test/r/Pauls%20Ring/s3?x=1#frag',
  user_agent: UA,
  body: {
    id: 'UnloadHandler',
    anticipatedRemoval: '2026-12-31T00:00:00.000Z',
    lineNumber: 10,
    columnNumber: 5,
    sourceFile: 'https://arcward.test/assets/main-3f9a1c2b.js?v=2',
    message: 'Unload event listeners are deprecated and will be removed.',
  },
};

export const intervention = {
  type: 'intervention',
  age: 1,
  url: 'https://arcward.test/',
  user_agent: UA,
  body: {
    id: 'HeavyAdIntervention',
    message: 'Ad was removed because its CPU usage exceeded the limit.',
    sourceFile: null,
    lineNumber: null,
    columnNumber: null,
  },
};

export const crash = {
  type: 'crash',
  age: 0,
  url: 'https://arcward.test/r/kestrel',
  user_agent: UA,
  body: {
    reason: 'unresponsive',
    stack: 'Error\n    at loop (https://arcward.test/assets/sim-77aa88bb.js:1:200)',
    is_top_level: 'yes',
    page_visibility: 'visible',
  },
};

export const coepViolation = {
  type: 'coep',
  age: 0,
  url: 'https://arcward.test/',
  user_agent: UA,
  body: {
    type: 'corp',
    blockedURL: 'https://cdn.example/font.woff2?token=secret',
    destination: 'font',
    disposition: 'enforce',
  },
};

export const coopViolation = {
  type: 'coop',
  age: 0,
  url: 'https://arcward.test/',
  user_agent: UA,
  body: {
    disposition: 'reporting',
    effectivePolicy: 'same-origin',
    previousResponseURL: 'https://other.example/?q=1',
    type: 'navigation-to-response',
  },
};

export function batch(records: ObsBatch['records'], session = 'sess-1'): ObsBatch {
  return {
    v: 1,
    ctx: {
      build: 'b1',
      gen: '1-dev',
      address: '/r/~seed/s3',
      quality: 'high',
      gpu: 'Apple M3',
      session,
    },
    records,
  };
}

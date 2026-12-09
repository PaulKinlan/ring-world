// ?flags=webmcp (Lens 4 Phase 1B — In-Browser WebMCP Agent Co-Pilot):
// Lazy-loaded W3C WebMCP (`navigator.modelContext`) tool registration + Human Sovereignty
// Pause / Take Over pill (`Alt+Shift+M`). Strictly opt-in; 0 bytes / 0 GPU on bare `/`.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { WebMcpController } from '../webmcp/types.ts';

/** Canonical query flag enabling in-browser WebMCP (`?flags=webmcp`). */
export const WEBMCP_FLAG = 'webmcp';

const flag: FeatureFlag = {
  name: WEBMCP_FLAG,
  task: 'feat-web-webmcp',
  turnsOn:
    'In-browser WebMCP (navigator.modelContext) agent perception, physics autopilot & Pause / Take Over pill (Alt+Shift+M)',
  apply(app) {
    let stopped = false;
    let ctrl: WebMcpController | null = null;

    void import('../webmcp/boot.ts')
      .then(({ attachWebMcp }) => {
        if (stopped) return;
        ctrl = attachWebMcp(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'webmcp-flag' });
      });

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;

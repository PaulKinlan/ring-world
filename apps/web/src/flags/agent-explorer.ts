// ?flags=agent-explorer — Live In-World AI Agent Explorer Companion & Perception HUD.
// Cold-boot-diet safe: zero static value imports of heavy workspace packages; auto-discovered
// by `#2328` Flag Hub and loads lazily only when `?flags=agent-explorer` is enabled.
import type { AgentExplorerController } from '../agent-explorer/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const AGENT_EXPLORER_FLAG = 'agent-explorer';

const flag: FeatureFlag = {
  name: AGENT_EXPLORER_FLAG,
  task: 'agent-explorer-companion',
  hub: {
    label: 'Agent Explorer',
    milestone: 'other',
    description:
      'Autonomous AI Explorer v3 with 4 exploration personas, O’Neill Option B safe pathing, live perception readout & MCP prompt copy (Alt+Shift+G).',
  },
  turnsOn:
    'Live in-world autonomous AI Explorer companions (Scout/Surveyor/Glider), 17x17 Perception Lens & Jump-to-Agent HUD (Alt+Shift+G)',
  apply(app) {
    if (!app.spec) return undefined;

    let stopped = false;
    let controller: AgentExplorerController | undefined;

    void import('../agent-explorer/boot.ts').then(
      ({ attachAgentExplorer }) => {
        if (stopped) return;
        controller = attachAgentExplorer(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
      },
    );

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      }
    };
  },
};

export default flag;

import { describe, expect, it } from 'vitest';
import { REMOTE_MCP_TOOL_NAMES, type RemoteMcpToolName } from './index.ts';

describe('REMOTE_MCP_TOOL_NAMES (#5468)', () => {
  it('preserves the exact 20 ordered unprefixed public wire names without generated extras', () => {
    expect(REMOTE_MCP_TOOL_NAMES).toEqual([
      'observe_surroundings',
      'sample_local_grid',
      'move_to',
      'scout_for',
      'place_cairn',
      'place_echo_stone',
      'render_topo_card',
      'list_nearby_landmarks',
      'plan_route',
      'get_shared_world_activity',
      'list_world_generators',
      'submit_shared_edit',
      'preview_world_generator',
      'get_habitat_profile',
      'list_world_activity',
      'compare_world_generators',
      'plan_scenic_circuit',
      'find_landmark_vista',
      'plan_orbital_launch',
      'list_active_shared_worlds',
    ]);
    expect(REMOTE_MCP_TOOL_NAMES).toHaveLength(20);
  });

  it('contains only unique, unprefixed snake_case wire names and is frozen at runtime', () => {
    expect(new Set(REMOTE_MCP_TOOL_NAMES).size).toBe(REMOTE_MCP_TOOL_NAMES.length);
    for (const name of REMOTE_MCP_TOOL_NAMES) {
      expect(name.startsWith('arcward_')).toBe(false);
      expect(name).toMatch(/^[a-z][a-z0-9_]*$/);
    }
    expect(Object.isFrozen(REMOTE_MCP_TOOL_NAMES)).toBe(true);
  });

  it('exposes a closed literal key union suitable for exhaustive collector bindings', () => {
    const keyMap: Record<RemoteMcpToolName, true> = {
      observe_surroundings: true,
      sample_local_grid: true,
      move_to: true,
      scout_for: true,
      place_cairn: true,
      place_echo_stone: true,
      render_topo_card: true,
      list_nearby_landmarks: true,
      plan_route: true,
      get_shared_world_activity: true,
      list_world_generators: true,
      submit_shared_edit: true,
      preview_world_generator: true,
      get_habitat_profile: true,
      list_world_activity: true,
      compare_world_generators: true,
      plan_scenic_circuit: true,
      find_landmark_vista: true,
      plan_orbital_launch: true,
      list_active_shared_worlds: true,
    };
    expect(Object.keys(keyMap)).toEqual(REMOTE_MCP_TOOL_NAMES);
  });
});

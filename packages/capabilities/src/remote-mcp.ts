/**
 * Canonical ordered public wire names for the remote Streamable HTTP MCP endpoint (`/mcp`),
 * shared by the collector (`#4867`) and the connect panel (`#4866`).
 *
 * All 20 names are unprefixed wire identifiers whose order is part of the public `tools/list`
 * contract; generated `arcward_*` capability names must not leak into this tuple.
 */
export const REMOTE_MCP_TOOL_NAMES = Object.freeze([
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
] as const);

/** Union of all canonical public remote MCP wire tool names. */
export type RemoteMcpToolName = (typeof REMOTE_MCP_TOOL_NAMES)[number];

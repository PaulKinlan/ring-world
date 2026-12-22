// Physical chords, not translated legends. This module must not import feature boots.
import {
  type Action,
  type Bindings,
  classifyBindingDevice,
  defaultBindings,
  formatBindingCode,
  keyboardLookBindings,
} from '@arcward/input';
import type { ControlBindingGroupId, ControlBindingRow, ControlDeviceTag } from './bindings.ts';

export interface CommandState {
  readonly flags?: readonly string[];
  readonly mode?: 'walk' | 'fly';
  readonly building?: boolean;
  readonly bindings?: Bindings | null;
  readonly layout?: { get(code: string): string | undefined };
  readonly toggle?: boolean;
}

type Context = 'walk' | 'fly' | 'builder';
interface KeyboardCommand extends ControlBindingRow {
  readonly id: string;
  readonly group: ControlBindingGroupId;
  readonly contexts: readonly Context[];
  readonly defaults: readonly string[];
  readonly resolved: readonly string[];
  readonly available: boolean;
}

/** Compare identities before localization. Disabled commands and disjoint modes may share keys. */
export function conflicts(commands: readonly KeyboardCommand[]): [string, string, string][] {
  const seen = new Map<string, KeyboardCommand[]>();
  const result: [string, string, string][] = [];
  for (const command of commands) {
    if (!command.available) continue;
    for (const chord of command.resolved) {
      const owners = seen.get(chord) ?? [];
      for (const other of owners) {
        if (command.contexts.some((c) => other.contexts.includes(c)))
          result.push([chord, other.id, command.id]);
      }
      owners.push(command);
      seen.set(chord, owners);
    }
  }
  return result;
}

const play: Context[] = ['walk', 'fly'];
const everywhere: Context[] = [...play, 'builder'];
const builder: Context[] = ['builder'];
// The builder's capture listener consumes these before UI and input listeners.
const builderKeys = new Set([
  'KeyB',
  'KeyE',
  'KeyR',
  'BracketLeft',
  'BracketRight',
  'Escape',
  'Backspace',
  'Delete',
]);
const panel: ControlDeviceTag[] = ['keyboard', 'mouse'];
const movement: ControlDeviceTag[] = ['keyboard', 'gamepad'];

export function keyboardCatalog(state: CommandState = {}): KeyboardCommand[] {
  const commands: KeyboardCommand[] = [];
  const enabled = (flag: string) => !state.flags || state.flags.includes(flag);
  const bindings =
    state.bindings ??
    (state.flags?.includes('keyboard-look') ? keyboardLookBindings : defaultBindings);
  const codes = (source: Bindings, id: Action) =>
    source[id].filter((code) => classifyBindingDevice(code) !== 'gamepad');
  const key = (code: string) => {
    const local = state.layout?.get(code);
    return local?.trim() && local.length === 1
      ? local.toUpperCase()
      : formatBindingCode(code) || code;
  };
  const legend = (chord: string) => {
    const split = chord.lastIndexOf('+') + 1;
    return chord.slice(0, split) + key(chord.slice(split));
  };
  let group: ControlBindingGroupId = 'movement-flight';
  function add(
    id: string,
    action: string,
    owner: string,
    defaults: string[],
    note = '',
    contexts: Context[] = everywhere,
    devices = panel,
    resolved = defaults,
    display?: string,
  ) {
    const flag = owner === 'ui' ? 'ui-onboarding-and-privacy' : owner;
    const disabled = owner !== 'input' && !enabled(flag);
    const inactive = contexts.includes('builder')
      ? contexts.length === 1 && state.building === false
      : state.mode && !contexts.includes(state.mode);
    const reason = disabled
      ? `Disabled: ${flag}`
      : inactive
        ? `Requires ${contexts.join(' or ')} mode`
        : '';
    commands.push({
      id,
      action,
      owner,
      group,
      defaults,
      resolved,
      contexts,
      devices,
      available: !reason && resolved.length > 0,
      keys: display ?? (resolved.map(legend).join(' · ') || 'Unbound'),
      note: [reason, note].filter(Boolean).join(' · '),
    });
  }
  function input(
    id: Action,
    label: string,
    contexts = everywhere,
    note = '',
    prefix = '',
    commandId: string = id,
  ) {
    const resolved = codes(bindings, id).filter(
      (code) => !state.building || !builderKeys.has(code),
    );
    const keys =
      id === 'run' && resolved.join() === 'ShiftLeft,ShiftRight'
        ? 'Shift'
        : resolved.map(key).join(' · ');
    add(
      commandId,
      label,
      'input',
      codes(defaultBindings, id),
      state.building && !resolved.length && codes(bindings, id).length
        ? 'Reserved by Builder Kit'
        : note,
      contexts,
      id === 'survey' ? [...movement, 'mouse'] : movement,
      resolved,
      keys ? prefix + keys : 'Unbound',
    );
  }
  const hold = state.toggle ? 'Toggle ' : 'Hold ';
  input('moveForward', 'Walk / Strafe — Forward');
  input('moveLeft', 'Move Left');
  input('moveBack', 'Move Back');
  input('moveRight', 'Move Right');
  for (const id of ['lookUp', 'lookDown', 'lookLeft', 'lookRight'] as const) {
    if (codes(bindings, id).length) input(id, `Look ${id.slice(4)}`);
  }
  add(
    'lock',
    'Look / Turn',
    'interaction-v2',
    ['KeyL'],
    'Double-click or use L to lock',
    everywhere,
    panel,
    ['KeyL'],
    `Drag Trackpad · ${key('KeyL')} Lock`,
  );
  input('togglePointerLock', 'Release / restore pointer lock');
  input(
    'holdReleasePointer',
    'Temporarily show cursor',
    everywhere,
    'Hold Alt or Option to show shortcut hints',
  );
  input('releasePointer', 'Exit pointer lock', play);
  input('run', 'Sprint / Strider', everywhere, '', hold);
  input('jump', 'Jump / Coyote-Jump', ['walk']);
  input('flyToggle', 'Walk ↔ Fly');
  add('doubleJump', 'Double-Tap Space to switch Walk ↔ Fly', 'interaction-v2', ['DoubleTap+Space']);
  input(
    'jump',
    "Altitude — Ascend / O'Neill Zero-G Axis Flight",
    ['fly'],
    'Climb toward the spin axis',
    '',
    'ascend',
  );
  input('crouch', 'Crouch / Descend (Altitude)', everywhere, 'Descend while flying');
  input('speedUp', 'Fly Speed — Faster', ['fly'], 'Hold to repeat or scroll up');
  input('speedDown', 'Fly Speed — Slower', ['fly'], 'Hold to repeat or scroll down');
  add(
    'flightFaster',
    'Flight speed ×10',
    'ui',
    ['PageUp'],
    'On Mac use Fn + ↑',
    ['fly'],
    ['keyboard'],
  );
  add(
    'flightSlower',
    'Flight speed ÷10',
    'ui',
    ['PageDown'],
    'On Mac use Fn + ↓',
    ['fly'],
    ['keyboard'],
  );
  add('flightReset', 'Restore 10 m/s', 'ui', ['Home'], 'On Mac use Fn + ←', ['fly'], ['keyboard']);
  add('cruise', 'Auto-Walk / Cruise', 'interaction-v2', ['KeyV'], 'Press S or ↓ to brake');
  add(
    'autopilot',
    'Flight Autopilot & Heading',
    'flight-autopilot',
    ['Alt+Shift+Equal'],
    'Altitude presets, cardinal snaps & Option B strip cruise',
  );
  add('craft', 'Cycle Craft Tiers', 'craft', ['KeyG'], 'Foot, Suit, Flycycle & Ship');
  add('deck', 'Flight Deck', 'flight-deck', ['Alt+Shift+KeyF']);
  add('trials', 'Flight Trials', 'flight-trials', ['Alt+Shift+KeyT']);
  add(
    'soaring',
    'Soaring Flight HUD',
    'soaring-hud',
    ['Alt+Shift+Digit6'],
    'Variometer, thermal centering & L/D',
  );
  group = 'world-oneill';
  input('survey', 'Survey Surface / Landmark', play, '', hold);
  add(
    'lab',
    'World Lab Switcher',
    'world-lab',
    ['Alt+Shift+Digit0'],
    'Ring · O’Neill 3+3 Banded · Deep Cylinder',
  );
  add(
    'map',
    'Ring & O’Neill Mini-Map',
    'ring-minimap',
    ['Alt+Shift+Digit5'],
    'Orbital terminator & radial 3+3 cylinder cross-section',
  );
  add(
    'field',
    'Naturalist Field Guide',
    'field-guide',
    ['Alt+Shift+Digit3'],
    'Biome, atmosphere, Coriolis & O’Neill g(h) field cards',
  );
  add('topopolis', 'Topopolis Systems Lab', 'topopolis-sim', ['Alt+Shift+PageUp']);
  add('wave', 'Wave', 'shared-moments', ['Semicolon'], 'In a shared world, when someone is near');
  add('light', 'Hold Up a Light', 'shared-moments', ['Shift+Semicolon'], 'Seen from far away');
  add('explore', 'Explore Modes', 'living-explore', ['Alt+Shift+KeyL']);
  add('flags', 'Flag Hub', 'ui', ['Shift+KeyF']);
  add('edits', 'Shared World Edits', 'shared-edits', ['Alt+Shift+KeyX']);
  add('build', 'Open / Close Builder Kit', 'building', ['Shift+KeyB']);
  add('pickup', 'Pick up part', 'building', ['KeyE'], '', builder);
  add('place', 'Place part', 'building', ['KeyB'], '', builder);
  add('rotate', 'Rotate part', 'building', ['KeyR'], '', builder);
  add('part', 'Previous / next part', 'building', ['BracketLeft', 'BracketRight'], '', builder);
  add('remove', 'Remove part', 'building', ['Delete'], '', builder);
  add(
    'undo',
    'Undo building edit',
    'building',
    ['Backspace', 'Control+KeyZ', 'Meta+KeyZ'],
    '',
    builder,
  );
  add('exit', 'Exit Builder Kit', 'building', ['Escape'], '', builder);
  group = 'navigation-tools';
  add(
    'warp',
    'Fast Travel Waypoint Warp',
    'fast-travel',
    ['Alt+Shift+Digit2'],
    'Arrival altitudes, Land Strip 1–3 shortcuts & warp history',
  );
  add('journal', 'Expedition Journal', 'expedition-journal', ['Alt+Shift+Digit1']);
  add('atlas', 'Ring Atlas & Waypoints', 'ui-atlas-and-waypoints', ['KeyJ']);
  add('ringAtlas', 'Ring Atlas Map', 'ring-atlas', ['Alt+Shift+KeyZ']);
  add('pin', 'Drop Personal Waypoint Pin', 'waypoints', ['Shift+KeyM']);
  add('waypoint', 'Waypoint Manager', 'waypoints', ['Alt+Shift+Comma']);
  add(
    'picker',
    'World Picker',
    'ui',
    ['KeyM', 'KeyR'],
    '',
    play,
    panel,
    state.building ? ['KeyM'] : ['KeyM', 'KeyR'],
  );
  add('time', 'Time of Day', 'ui', ['Shift+KeyT'], 'Works even with Quick Jump');
  add('clean', 'Hide HUD (Clean View)', 'ui', ['KeyH']);
  add('perf', 'Performance HUD', 'ui', ['Backquote']);
  add('mute', 'Audio Mute', 'audio-director', ['Alt+Shift+KeyD']);
  add('peek', 'HUD Peek', 'contextual-hud', ['Alt+Shift+KeyK']);
  add(
    'guide',
    'Controls Quick Guide',
    'controls-guide',
    ['Shift+Slash'],
    '? · Esc clears filter, then closes',
  );
  group = 'photo-audio-ai';
  add(
    'share',
    'Screenshot & Share',
    'ui',
    ['KeyK'],
    'Focus Share, then Tab to Capture screenshot and share and press Enter',
  );
  add(
    'studio',
    'Photo Studio & Postcard',
    'photo-studio',
    ['Alt+Shift+Digit9'],
    'Composition guides, Option B stamp & PNG export',
  );
  add('photo', 'Photo Mode', 'photo-mode', ['Shift+KeyP'], 'Free camera & time-of-day scrub');
  add('sound', 'Soundscape Mixer', 'sound-mixer', ['Alt+Shift+Digit4']);
  add(
    'compass',
    '3D Audio Compass',
    'audio-compass',
    ['Alt+Shift+Digit8'],
    'Cardinal ear-cons, landmark ping & glide variometer',
  );
  add('invite', 'Invite AI Agent (MCP Connect)', 'mcp-connect', ['Alt+Shift+KeyN']);
  add('directory', 'Shared Worlds Directory', 'shared-directory', ['Alt+Shift+Digit7']);
  add('agents', 'AI Companions', 'agent-explorer', ['Alt+Shift+KeyG']);
  add('avatars', 'Toggle Avatars', 'explorer-avatars', ['Alt+Shift+KeyV']);
  add('privacy', 'Live Presence & Privacy', 'live-presence', ['Alt+Shift+KeyP']);
  return commands;
}

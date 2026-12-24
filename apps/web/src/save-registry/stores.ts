// Every store the game writes, in one table. Names here are written as literals so that
// loading the registry does not load the features; `stores.test.ts` compares them with the
// constants the owners export, and the completeness tests fail on anything missing.
//
// Adding a store? Add one entry here. See README.md in this folder.
import { createSaveRegistry, type SaveRegistry } from './registry.ts';
import { defineStorageSave, type StorageSaveSpec } from './storage.ts';
import type { SaveArea, SaveDefinition, SaveEnv, SaveKind, SaveLocation } from './types.ts';

const KIB = 1024;
const MIB = 1024 * KIB;

const local = (name: string): SaveLocation => ({ area: 'local', name });
const localPrefix = (name: string): SaveLocation => ({ area: 'local', name, match: 'prefix' });
const session = (name: string): SaveLocation => ({ area: 'session', name });
const opfs = (name: string): SaveLocation => ({ area: 'opfs', name });
const opfsPrefix = (name: string): SaveLocation => ({ area: 'opfs', name, match: 'prefix' });
const cache = (name: string, match?: 'prefix'): SaveLocation => ({ area: 'cache', name, match });
/** A database with one table of per-ring records, the shape most stores use. */
const ringDb = (
  name: string,
  table = 'rings',
  keyPath: string | null = 'ringKey',
): SaveLocation => ({
  area: 'idb',
  name,
  idb: { version: 1, stores: [{ name: table, keyPath }] },
});

type Extra = Partial<Omit<StorageSaveSpec, 'name' | 'kind' | 'owner' | 'holds' | 'locations'>>;

const entry = (
  kind: SaveKind,
  name: string,
  owner: string,
  holds: string,
  locations: SaveLocation[],
  extra: Extra = {},
): StorageSaveSpec => ({
  version: 1,
  // Progress merges by record ID even for global collections. If a single key
  // holds the entire collection, a collision keeps the local collection intact.
  ...(kind === 'progress' ? { canMerge: true } : {}),
  ...extra,
  name,
  kind,
  owner,
  holds,
  locations,
});

const WEB = 'apps/web/src';
const UI = 'packages/ui/src';

/** The table. Sorted by kind, then roughly by how much a player would miss it. */
export const SAVE_SPECS: readonly StorageSaveSpec[] = [
  // What the player changed in a ring.
  entry(
    'world',
    'digging',
    `${WEB}/digging`,
    'Holes and tunnels dug, per ring',
    [ringDb('arcward-digging-v1'), opfs('arcward-digging')],
    { perRing: true, maxRecordBytes: MIB },
  ),
  entry(
    'world',
    'building',
    `${WEB}/building`,
    'Structures built, per ring',
    [localPrefix('arcward:building:')],
    { perRing: true, maxRecordBytes: 256 * KIB },
  ),
  entry(
    'world',
    'cairns',
    `${WEB}/cairns`,
    'Signal cairns placed, with their notes, per ring',
    [ringDb('arcward-cairns'), opfs('arcward-cairns')],
    { perRing: true, holdsText: true, maxRecordBytes: 512 * KIB },
  ),
  entry(
    'world',
    'world-markings',
    `${WEB}/world-markings`,
    'Trail marks left on the ground, per ring',
    [ringDb('arcward-world-markings'), opfs('arcward-world-markings')],
    { perRing: true, holdsText: true, maxRecordBytes: 256 * KIB },
  ),
  entry(
    'world',
    'echo-stones',
    `${WEB}/echo-stones`,
    'Echo stones placed, per ring',
    [ringDb('arcward-echo-stones'), opfs('arcward-echo-stones')],
    { perRing: true, holdsText: true, maxRecordBytes: 64 * KIB },
  ),
  entry(
    'world',
    'artifacts',
    `${WEB}/artifacts`,
    'Artifacts found and moved, per ring',
    [ringDb('arcward-artifacts'), opfs('arcward-artifacts')],
    { perRing: true, holdsText: true, maxRecordBytes: 512 * KIB },
  ),
  entry(
    'world',
    'gear',
    `${WEB}/gear`,
    'Gear carried, beacons deployed and transit repaired, per ring',
    [localPrefix('arcward.gear.v1.'), opfsPrefix('arcward.gear.v1.')],
    { perRing: true, maxRecordBytes: 256 * KIB },
  ),
  entry(
    'world',
    'signal-fires',
    `${WEB}/signal-fires`,
    'Signal fires lit and when each burns out, per ring',
    [localPrefix('arcward.signal-fires.v1:')],
    { perRing: true, maxRecordBytes: 512 * KIB },
  ),
  entry(
    'world',
    'seed-carrying',
    `${WEB}/seed-carrying`,
    'Seeds carried and groves planted, per ring',
    [localPrefix('arcward.seed-carrying.v1:')],
    { perRing: true, maxRecordBytes: 256 * KIB },
  ),
  entry(
    'world',
    'ring-repairs',
    `${WEB}/ring-repairs`,
    'Single-player ring fault repair progress and completions, per ring',
    [localPrefix('arcward.ring-repairs.v1:')],
    { perRing: true, maxRecordBytes: 256 * KIB },
  ),
  entry(
    'world',
    'pump-basin',
    `${WEB}/pump-basin`,
    'Pump-basin landscape repair progress and water fill state, per ring',
    [localPrefix('arcward.pump-basin.v1:')],
    { perRing: true, maxRecordBytes: 4 * KIB },
  ),

  // What the player found or achieved.
  entry(
    'progress',
    'atlas',
    `${WEB}/atlas-store`,
    'The survey atlas: what has been explored, per ring',
    [ringDb('arcward-atlas')],
    { perRing: true, maxRecordBytes: 8 * MIB },
  ),
  entry(
    'progress',
    'field-journal',
    `${WEB}/journal`,
    'Field journal entries, per ring',
    [ringDb('arcward-field-journal-v1', 'journals', null), opfs('arcward-field-journal')],
    { perRing: true, holdsText: true, maxRecordBytes: 2 * MIB },
  ),
  entry(
    'progress',
    'expedition-journal',
    `${WEB}/expedition-journal`,
    'Distance walked and journey milestones',
    [local('arcward.journal.v1')],
  ),
  entry(
    'progress',
    'vista-hunts',
    `${WEB}/vista-hunts`,
    'Vista hunts solved, per ring',
    [localPrefix('arcward.vista-hunts.v1.')],
    { perRing: true },
  ),
  entry(
    'progress',
    'photo-viewpoints',
    `${WEB}/photo-mode`,
    'Saved photo viewpoints and before images for Then and Now comparison (up to 12 per ring; delete individually in Photo Mode or via clear browser data)',
    [localPrefix('arcward.photo-viewpoints.v1:')],
    { perRing: true, holdsText: true, maxRecordBytes: 2 * MIB },
  ),
  entry(
    'progress',
    'field-notes',
    `${WEB}/field-notes/template`,
    'Photos that have a field note (where and when, not the words)',
    [local('arcward.field-notes.v1')],
  ),
  entry(
    'progress',
    'world-experiences',
    `${WEB}/experiences`,
    'Discovered Signature World Experiences and shareable coordinates, per ring',
    [local('arcward.experiences.v1'), local('arcward.specimens.v1')],
    { perRing: true, maxRecordBytes: 16 * KIB },
  ),
  entry(
    'progress',
    'expedition',
    `${WEB}/expedition`,
    'Expedition goals reached, per ring',
    [localPrefix('arcward.expedition.v1:')],
    { perRing: true },
  ),
  entry('progress', 'field-guide', `${WEB}/field-guide`, 'Field guide entries discovered', [
    local('arcward.fieldguide.v1'),
    local('arcward.fieldguide.species-evidence.v1'),
  ]),
  entry('progress', 'fauna-sightings', `${WEB}/fauna`, 'Creatures sighted', [
    local('arcward.fauna.sightings.v1'),
  ]),
  entry('progress', 'ring-codex', `${WEB}/ring-codex`, 'Landmarks discovered, per ring', [
    local('arcward.ring-codex.discoveries.v1'),
  ]),
  entry(
    'progress',
    'lore-decoder',
    `${WEB}/lore-decoder`,
    'Inscriptions studied and decoded, per ring',
    [localPrefix('arcward:lore-decoder:')],
    { perRing: true, maxRecordBytes: 64 * KIB },
  ),
  entry(
    'device',
    'shared-traces',
    `${WEB}/shared-world/traces`,
    'Expedition traces on this device: publishes waiting to be retried, traces you hid, and the trace you are following',
    [
      local('arcward:shared-traces:outbox:v1'),
      local('arcward:shared-traces:hidden:v1'),
      local('arcward:shared-traces:follow:v1'),
    ],
  ),
  entry(
    'progress',
    'first-lap',
    `${WEB}/first-lap`,
    'The lap of the ring under way and the laps completed, per ring',
    [localPrefix('arcward.first-lap.v1:')],
    { perRing: true, maxRecordBytes: 64 * KIB },
  ),
  entry(
    'progress',
    'follow-migration',
    `${WEB}/follow-migration`,
    'The migration journey being followed and the journeys followed before, per ring',
    [localPrefix('arcward.follow-migration.v1:')],
    { perRing: true, maxRecordBytes: 64 * KIB },
  ),
  entry('progress', 'universe', `${WEB}/system-space`, 'Rings and star systems discovered', [
    local('arcward.universe.v1'),
  ]),
  entry(
    'progress',
    'survival-inventory',
    `${WEB}/survival`,
    'Survival pack contents, per ring',
    [localPrefix('arcward.survival.v1.')],
    { perRing: true },
  ),
  entry(
    'progress',
    'survival-progress',
    `${WEB}/survival`,
    'Survival progression, per ring',
    [localPrefix('arcward.survival.progress.v1.')],
    { perRing: true },
  ),
  entry(
    'world',
    'survival-save',
    `${WEB}/survival`,
    'Isolated survival save per ring and player (needs, pack, camps, dropped pack, ladder)',
    [localPrefix('arcward.survival.save.v1.')],
    { perRing: true },
  ),
  entry(
    'settings',
    'survival-prefs',
    `${WEB}/survival`,
    'Survival HUD preferences and one-time hints seen',
    [local('arcward.survival.prefs.v1')],
  ),
  entry(
    'progress',
    'ring-atlas-bookmarks',
    `${WEB}/ring-atlas`,
    'Places bookmarked on the ring map',
    [local('arcward.atlas.v1')],
    { holdsText: true },
  ),
  entry(
    'progress',
    'fast-travel',
    `${WEB}/fast-travel`,
    'Fast travel bookmarks, per ring',
    [local('arcward.fasttravel.v1')],
    { holdsText: true },
  ),
  entry(
    'progress',
    'waypoints',
    `${WEB}/waypoints`,
    'Pins dropped, per ring',
    [localPrefix('arcward.waypoints.v1:')],
    { perRing: true, holdsText: true },
  ),
  entry(
    'progress',
    'upcoming-watch',
    `${WEB}/upcoming`,
    'Places watched for upcoming events, per ring',
    [localPrefix('arcward.upcoming.watch.v1:')],
    { perRing: true, holdsText: true },
  ),
  entry(
    'device',
    'ring-alerts',
    `${WEB}/ring-alerts`,
    'Notification choices: kinds, quiet hours, and the ids of alerts the server holds',
    [local('arcward.ring-alerts.v1')],
  ),
  entry(
    'progress',
    'day-thread',
    `${WEB}/day-thread`,
    'The last fire lit and grove planted, where they are, and when this browser was last here',
    [local('arcward.day-thread.v1')],
  ),
  entry(
    'progress',
    'ring-pulse',
    `${WEB}/ring-pulse`,
    'That this browser has sent the ring of light (the button is offered until then)',
    [local('arcward.ring-pulse.v1')],
  ),
  entry(
    'progress',
    'arrived',
    `${WEB}/ring-real-time`,
    'That this browser has opened a ring before (only the first arrival opens on first light)',
    [local('arcward.arrived.v1')],
  ),
  entry(
    'progress',
    'vista-bookmarks',
    `${UI}/panels/share`,
    'Saved vistas',
    [local('arcward.vista-bookmarks.v1')],
    { holdsText: true },
  ),
  entry('progress', 'flight-trials', `${WEB}/flight-trials`, 'Best times on flight trial courses', [
    local('arcward.flight-trials.pb.v1'),
  ]),
  entry(
    'progress',
    'craft-ghost',
    `${WEB}/craft-ghost`,
    'Best-run ghost recordings, per ring',
    [localPrefix('arcward:craft-ghost:pb:v1:')],
    { perRing: true },
  ),
  entry(
    'progress',
    'craft-boost-gates',
    `${WEB}/craft-boost-gates`,
    'Best boost gate times, per ring',
    [localPrefix('arcward:craft-boost-gates:v1:')],
    { perRing: true },
  ),
  entry('progress', 'rim-scanner', `${WEB}/rim-scanner`, 'Rim scanner records', [
    local('arcward.rim-scanner.v1'),
  ]),
  entry('progress', 'spin-horizon', `${WEB}/spin-horizon`, 'Spin horizon records', [
    local('arcward.spin-horizon.v1'),
  ]),
  entry('progress', 'boost-router', `${WEB}/boost-router`, 'Boost router records', [
    local('arcward.boost-router.v1'),
  ]),
  entry(
    'progress',
    'day-postcards',
    `${WEB}/ring-of-the-day`,
    'Postcard thumbnails taken on daily rings, per day',
    [ringDb('arcward-day-postcards', 'days', 'date')],
    { maxRecordBytes: 512 * KIB },
  ),

  // How the player likes the game.
  entry(
    'settings',
    'options',
    `${UI}/panels/options`,
    'Options: controls, look and feature choices',
    [local('arcward.options.v1')],
  ),
  entry('settings', 'a11y', `${UI}/panels/a11y-settings`, 'Accessibility settings', [
    local('arcward.a11y.v1'),
  ]),
  entry('settings', 'hdr-sky', 'apps/web/src/hdr-sky', 'HDR sky: Auto or Off, and strength', [
    local('arcward.hdr-sky.v1'),
  ]),
  entry(
    'settings',
    'locale',
    `${WEB}/i18n`,
    'UI language preference (auto or explicit locale)',
    [local('arcward.locale.v1')],
    { text: 'text', maxRecordBytes: 64 },
  ),
  entry('settings', 'report-hidden', `${WEB}/player-reports`, 'Reported things hidden locally', [
    local('arcward.report-hidden.v1'),
  ]),
  entry(
    'settings',
    'audio-mute',
    `${UI}/panels/audio-captions`,
    'Sound muted or on',
    [local('arcward.audio.muted.v1')],
    { text: 'text', maxRecordBytes: 64 },
  ),
  entry(
    'settings',
    'audio-captions',
    `${UI}/panels/audio-captions`,
    'Sound captions on or off',
    [local('arcward.ui.audioCaptions')],
    { text: 'text', maxRecordBytes: 64 },
  ),
  entry(
    'settings',
    'flight-stick',
    `${WEB}/flight-stick`,
    'Flight stick axis choices and inverts, by stick model',
    [local('arcward.flight-stick.v1')],
  ),
  entry('settings', 'sound-mixer', `${WEB}/sound-mixer`, 'Sound mixer levels', [
    local('arcward.soundmixer.v1'),
  ]),
  entry('settings', 'ambient-mixer', `${WEB}/sound-mixer`, 'Ambient sound mixer levels (legacy)', [
    local('arcward.ambient-mixer.v1'),
  ]),
  entry(
    'settings',
    'outpost-radio',
    `${WEB}/outpost-radio`,
    'Radio frequency last tuned',
    [local('arcward.outpost-radio.freq.v1')],
    { text: 'text', maxRecordBytes: 64 },
  ),
  entry('settings', 'arch-lens', `${WEB}/arch-lens`, 'Arch lens preferences', [
    local('arcward.arch-lens.v1'),
  ]),
  entry('settings', 'live-visibility', `${WEB}/live-presence`, 'Shared world visibility', [
    local('arcward.live-visibility.v1'),
  ]),
  entry('settings', 'presence-prefs', `${WEB}/presence`, 'Sky arch beacon preferences', [
    local('arcward:sky-arch-beacons:v1'),
  ]),
  entry(
    'settings',
    'echo-stones-policy',
    `${WEB}/echo-stones`,
    'Echo stones play by themselves or when asked',
    [local('arcward.echoStones.policy')],
    { text: 'text', maxRecordBytes: 64 },
  ),
  entry(
    'settings',
    'dismissed-hints',
    `${UI}/panels/controls-hint`,
    'Control hints already dismissed',
    [local('arcward.ui.dismissedHints')],
  ),
  entry(
    'settings',
    'lock-hints',
    `${UI}`,
    'How often the click-to-look hints have been shown',
    [local('aw-lock-hint-seen'), local('aw-lock-esc-tip')],
    { text: 'text', maxRecordBytes: 64 },
  ),

  // Facts about this machine or browser profile. Never exported.
  entry(
    'device',
    'blueprints',
    `${WEB}/sidekick/library`,
    'Private building blueprints and the tags you give them',
    [local('arcward.blueprints.v1')],
    { holdsText: true },
  ),
  entry('device', 'quality-preset', `${WEB}`, 'Graphics level chosen on this machine', [
    local('arcward.quality-preset.v1'),
  ]),
  entry(
    'device',
    'quality-learned',
    `${WEB}`,
    'Automatic graphics level, output scale and time learned on this machine',
    [local('arcward.quality-learned.v1')],
  ),
  entry(
    'device',
    'lighter-graphics-offer',
    `${WEB}/perf-offer`,
    'Answer to the lighter graphics offer on this machine',
    [local('arcward.lighter-graphics.v1')],
  ),
  entry(
    'device',
    'telemetry-notice',
    `${UI}/panels/telemetry-notice`,
    'That the telemetry notice was read in this browser',
    [local('arcward.ui.telemetryNoticeDismissed')],
  ),
  entry(
    'device',
    'resume-spot',
    `${WEB}/offline-cache`,
    'Where to resume after a closed or discarded tab',
    [local('arcward.resume.v1'), session('arcward.resume.v1')],
  ),
  entry(
    'device',
    'obs-alive',
    'packages/obs/src/unclean-exit',
    'Markers that spot a tab that died without closing',
    [localPrefix('arcward.obs.alive:')],
  ),

  entry(
    'device',
    'foreign-text',
    `${WEB}/world-file/ui`,
    'Which saved records were loaded from someone else\u2019s world file',
    [local('arcward.world-file.foreign.v1')],
  ),

  // Can be rebuilt. Never exported.
  entry('cache', 'worldgen-cache', `${WEB}/integration`, 'Generated terrain tiles', [
    opfs('arcward-worldgen-cache-v1'),
  ]),
  entry('cache', 'tile-cache', `${WEB}/workers`, 'Generated tile pack files', [
    opfsPrefix('arcward-tile-cache'),
  ]),
  entry('cache', 'asset-cache', `${WEB}/sw.ts`, 'Game files kept for fast and offline starts', [
    cache('arcward-immutable-v1'),
    cache('arcward-manifests-v1'),
    cache('arcward-build-', 'prefix'),
    cache('arcward-assets-v1'),
  ]),
  entry('cache', 'offline-cache-meta', `${WEB}/offline-cache`, 'Bookkeeping for the asset cache', [
    local('arcward.offline-cache.meta.v1'),
  ]),

  // One tab, one run. Never exported.
  entry('session', 'fresh-nav', `${WEB}/flags`, 'Marks a ring change made from the ring picker', [
    session('arcward.ui.freshNav'),
  ]),
  entry('session', 'tour', `${UI}/panels/ring-picker`, 'Marks a ring tour in progress', [
    session('arcward.ui.tour'),
  ]),
];

/** A registry holding every store in `SAVE_SPECS`. */
export function createGameSaveRegistry(env: SaveEnv = {}): SaveRegistry {
  const registry = createSaveRegistry();
  for (const spec of SAVE_SPECS) registry.registerSave(defineStorageSave(spec, env));
  return registry;
}

let shared: SaveRegistry | undefined;
const sharedRegistry = (): SaveRegistry => {
  shared ??= createGameSaveRegistry();
  return shared;
};

/** Adds a store to the game's list (beside the ones in `SAVE_SPECS`). */
export function registerSave(def: SaveDefinition): void {
  sharedRegistry().registerSave(def);
}

/** Every store the game writes. `exportedOnly` leaves out caches, device and session facts. */
export function listSaves(filter?: { exportedOnly?: boolean }): SaveDefinition[] {
  return sharedRegistry().listSaves(filter);
}

/** The store that claims a name found in the browser, if any. */
export function saveOwnerOf(area: SaveArea, name: string): SaveDefinition | undefined {
  return sharedRegistry().ownerOf(area, name);
}

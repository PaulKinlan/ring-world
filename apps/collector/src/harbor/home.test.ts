import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { EYE_HEIGHT_M, TICK_HZ, WALK_SPEED_MPS } from '@arcward/sim';
import { createWater, groundFor, ringContext } from '@arcward/worldgen';
import { expect, it } from 'vitest';
import { encodePosePacket, POSE_PACKET_VERSION } from '../presence-do/codec.ts';
import { RegionShardDO } from '../presence-do/region-shard-do.ts';
import { shardUpgrade } from '../presence-do/shard-helpers.ts';
import { type DoStateLike, type DoWebSocketLike, regionShardDoId } from '../presence-do/types.ts';
import { HarborHome } from './home.ts';

const ring = ringSpecFromName(
  'umber-reach',
  { ringClass: 'orbital' },
  { classAtmosphere: true },
).spec;
const ctx = ringContext(ring);
const ground = groundFor(ctx);
const water = createWater(ctx);
const homeId = regionShardDoId(ringKey(ring), 1, 0, ring.circumferenceM);
const authorId = `p_${'a'.repeat(32)}`;
const skiff = 'umber-reach:30222';

it('requires Worker identity headers even for a syntactically valid player in the query', () => {
  const url = new URL(`https://region-shard.internal/ws?authorId=${authorId}`);
  const headers = new Headers({ 'x-arcward-shard': homeId });
  expect(shardUpgrade(new Request(url, { headers }), url)?.authenticatedShard).toBeNull();
  headers.set('x-arcward-author-id', authorId);
  headers.set('x-arcward-actor-kind', 'human');
  expect(shardUpgrade(new Request(url, { headers }), url)?.authenticatedShard).toBe(homeId);
});

function rig() {
  const sockets = new Set<DoWebSocketLike>();
  const records = new Map<string, unknown>();
  const edits = { flood: false, fail: false, dug: false };
  const state: DoStateLike = {
    getWebSockets: () => [...sockets],
    acceptWebSocket: (ws) => sockets.add(ws),
    storage: {
      async get<T>(key: string) {
        return structuredClone(records.get(key)) as T | undefined;
      },
      async put(key, value) {
        if (edits.fail && key.startsWith('harbor:')) throw new Error('storage unavailable');
        records.set(key, structuredClone(value));
      },
      async delete(key) {
        return records.delete(key);
      },
    },
  };
  function wake() {
    let home!: HarborHome;
    const shard = new RegionShardDO(state, {
      createHarbor(storage) {
        home = new HarborHome(
          storage,
          ring,
          {
            heightAt: (t, s, u) => ground.heightAt(t, s, u),
            sweepCapsule(from, to, r, h) {
              if (edits.dug && from.s > 31) return { pos: to };
              return ground.sweepCapsule(from, to, r, h);
            },
          },
          {
            waterAt(t, s, u) {
              const sample = water.waterAt(t, s, u);
              return edits.flood && s > 31 && sample.kind === 'none'
                ? { ...sample, kind: 'sea', depthM: 1 }
                : sample;
            },
          },
        );
        return home;
      },
    });
    function connect(authenticatedShard = homeId, readOnly = false, id = authorId) {
      let attachment: unknown;
      const ws: DoWebSocketLike = {
        send() {},
        close() {
          sockets.delete(ws);
        },
        serializeAttachment(value) {
          attachment = structuredClone(value);
        },
        deserializeAttachment() {
          return structuredClone(attachment);
        },
      };
      shard.attachSocket(ws, { authorId: id, actorKind: 'human', authenticatedShard, readOnly });
      return ws;
    }
    return { shard, home, connect };
  }
  return { wake, edits, ...wake() };
}

function walk(home: HarborHome, ws: DoWebSocketLike) {
  const start = home.eye(ws);
  if (!start) throw new Error('missing walker');
  expect(home.move(ws, 0, 1)).toBe(true);
  const ticks = Math.ceil(((32.5 - start.s) * TICK_HZ) / WALK_SPEED_MPS);
  for (let i = 0; i < ticks + TICK_HZ && (home.eye(ws)?.s ?? 0) < 32.49; i++) home.tick();
  home.move(ws, 0, 0);
  for (let i = 0; i < TICK_HZ; i++) home.tick();
  expect(home.eye(ws)?.s).toBeCloseTo(32.5, 1);
}

it('rejects aliases, spectators, guest IDs and a spoofed first walking pose at the skiff', async () => {
  const { home, shard, connect } = rig();
  for (const ws of [
    connect(''),
    connect(`${homeId}:alias`),
    connect(homeId, true),
    connect(homeId, false, 'guest:a'),
  ]) {
    expect(await home.enter(ws)).toBe(false);
  }
  const ws = connect();
  shard.webSocketMessage(
    ws,
    encodePosePacket({
      version: POSE_PACKET_VERSION,
      actorKind: 'human',
      mode: 'walk',
      emote: 'none',
      entityId: 5,
      simTick: 1,
      sRegionM: 352.5,
      uRegionM: 1219,
      h: ground.heightAt(37, 32.5, 1219) + EYE_HEIGHT_M,
      yawRad: 0,
      pitchRad: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      rs: 1,
      ru: 0,
    }),
  );
  expect(await home.enter(ws)).toBe(true);
  expect(await home.enter(connect())).toBe(false);
  const start = home.eye(ws);
  for (let i = 0; i < 100; i++) home.move(ws, 0, 1);
  expect(home.eye(ws)).toEqual(start);
  expect(await home.board(ws, skiff)).toBe(false);
  walk(home, ws);
  expect(await home.board(ws, skiff)).toBe(true);
  expect(home.leave(ws)).toBe(true);
  expect(home.eye(ws)?.s).toBeCloseTo(32.5, 1);
});

it('freezes shore across live resume and eviction, never reviving a hibernated socket or offshore pose', async () => {
  const { home, shard, connect, wake, edits } = rig();
  const ws = connect();
  await home.enter(ws);
  walk(home, ws);
  const shore = home.eye(ws);
  expect(await home.board(ws, skiff)).toBe(true);
  expect(home.move(ws, 0, 1)).toBe(false);
  expect(home.eye(ws)).toBeNull();
  expect(home.steer(ws, 0, 1)).toBe(true);
  for (let i = 0; i < TICK_HZ / 2; i++) home.tick();
  expect(home.leave(ws)).toBe(false);
  shard.webSocketClose(ws);
  const other = connect(homeId, false, `p_${'b'.repeat(32)}`);
  expect(await home.enter(other)).toBe(true);
  expect(home.steer(other, 0, 1)).toBe(false);
  expect(home.eye(other)?.s).toBeLessThan(31);
  const resume = connect();
  expect(await home.enter(resume)).toBe(true);
  expect(home.steer(ws, 0, 1)).toBe(false);
  expect(home.steer(resume, 0, 1)).toBe(true);
  const next = wake();
  expect(await next.home.enter(resume)).toBe(false);
  expect(next.home.steer(resume, 0, 1)).toBe(false);
  const fresh = next.connect();
  expect(await next.home.enter(fresh)).toBe(true);
  expect(next.home.eye(fresh)?.s).toBe(shore?.s);
  expect(next.home.steer(fresh, 0, 1)).toBe(false);
  expect(await next.home.board(fresh, skiff)).toBe(true);
  edits.flood = true;
  const edited = wake();
  const recovered = edited.connect();
  expect(await edited.home.enter(recovered)).toBe(true);
  expect(edited.home.eye(recovered)?.s).toBeLessThan(31);
  expect(await edited.home.board(recovered, skiff)).toBe(false);
});

it('rechecks capsule support after grace expiry even when the surface height is unchanged', async () => {
  const { home, shard, connect, edits } = rig();
  const ws = connect();
  await home.enter(ws);
  walk(home, ws);
  expect(await home.board(ws, skiff)).toBe(true);
  shard.webSocketClose(ws);
  for (let i = 0; i < 10 * TICK_HZ; i++) home.tick();
  edits.dug = true;
  const fresh = connect();
  expect(await home.enter(fresh)).toBe(true);
  expect(home.eye(fresh)?.s).toBeLessThan(31);
});

it('fences a disconnected socket while the checkpoint write is in flight', async () => {
  const { home, shard, connect } = rig();
  const ws = connect();
  await home.enter(ws);
  walk(home, ws);
  const pending = home.board(ws, skiff);
  expect(home.move(ws, 0, 1)).toBe(false);
  shard.webSocketError(ws);
  expect(await pending).toBe(false);
  const replacement = connect();
  expect(await home.enter(replacement)).toBe(true);
  expect(home.steer(replacement, 0, 1)).toBe(false);
  expect(await home.board(replacement, skiff)).toBe(true);
});

it('does not grant a seat before durable storage succeeds or leak it on failure', async () => {
  const { home, connect, edits } = rig();
  const ws = connect();
  await home.enter(ws);
  walk(home, ws);
  edits.fail = true;
  const boarding = home.board(ws, skiff);
  expect(home.steer(ws, 0, 1)).toBe(false);
  expect(await boarding).toBe(false);
  edits.fail = false;
  expect(await home.board(ws, skiff)).toBe(true);
});

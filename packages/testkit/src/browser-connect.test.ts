import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';
import { BROWSER_CONNECT_TIMEOUT_MS, patchVitestBrowserClientConnectTimeout } from './browser.ts';

// Exercise the installed client, not a copy of its reconnect logic. Only the transport,
// RPC wiring and clock are fake. A Vitest upgrade changing this patch point needs review.
function startClient() {
  vi.useFakeTimers();
  const source = readFileSync(new URL(import.meta.resolve('@vitest/browser/client')), 'utf8');
  const code = patchVitestBrowserClientConnectTimeout(source) ?? source;
  const factory = code.slice(
    code.indexOf('function createClient()'),
    code.indexOf('const client = createClient();'),
  );
  class Socket extends EventTarget {
    static current: Socket;
    OPEN = 1;
    readyState = 0;
    constructor() {
      super();
      Socket.current = this;
    }
  }
  const client = runInNewContext(`${factory}\ncreateClient()`, {
    WebSocket: Socket,
    ENTRY_URL: 'ws://localhost',
    createBirpc: () => ({}),
    setTimeout,
    clearTimeout,
  }) as { waitForConnection(): Promise<void> };
  return { client, Socket };
}

afterEach(() => {
  vi.useRealTimers();
});

it('keeps the tester waiting on the first handshake through a transient socket close (#6417)', async () => {
  const { client, Socket } = startClient();
  const waiting = client.waitForConnection();
  const first = Socket.current;
  first.dispatchEvent(new Event('close'));
  vi.advanceTimersByTime(2000);
  expect(Socket.current).not.toBe(first);
  expect(client.waitForConnection()).toBe(waiting);
  Socket.current.dispatchEvent(new Event('open'));
  await waiting;
  expect(vi.getTimerCount()).toBe(0);

  Socket.current.dispatchEvent(new Event('close'));
  vi.advanceTimersByTime(2000);
  expect(client.waitForConnection()).not.toBe(waiting);
  Socket.current.dispatchEvent(new Event('open'));
  await client.waitForConnection();
});

it('does not restart the connection deadline when a replacement socket stalls', async () => {
  const { client, Socket } = startClient();
  const failure = expect(client.waitForConnection()).rejects.toThrow(
    'Cannot connect to the server',
  );
  Socket.current.dispatchEvent(new Event('close'));
  vi.advanceTimersByTime(BROWSER_CONNECT_TIMEOUT_MS);
  await failure;
  expect(vi.getTimerCount()).toBe(0);
});

import { Channel, type PortLike, withTransfer } from '../index.ts';
import type { FromEcho, ToEcho } from './types.ts';

const ch = new Channel<ToEcho, FromEcho>(self as unknown as PortLike, {
  types: ['add', 'fail', 'never', 'ping', 'echoBuffer', 'slowAdd', 'uncloneable'],
});
ch.handle('add', (m) => m.a + m.b);
ch.handle(
  'slowAdd',
  (m) => new Promise<number>((resolve) => setTimeout(() => resolve(m.a + m.b), m.ms)),
);
ch.handle('fail', () => {
  throw new Error('nope');
});
ch.on('never', () => {});
ch.on('ping', (m) => ch.send({ v: 1, type: 'pong', n: m.n }));
ch.handle('echoBuffer', (m) => withTransfer(m.buffer, [m.buffer]));
ch.handle('uncloneable', () => () => 1);

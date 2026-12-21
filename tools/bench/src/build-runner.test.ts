import { expect, it } from 'vitest';
import { workerBuildQueue } from './build-runner.ts';

it('queues sibling worker builds until close but never blocks their nested workers', async () => {
  const plugins = workerBuildQueue();
  const [first] = plugins();
  const [second] = plugins();
  const [nested] = plugins();
  first.configResolved({ bundleChain: ['first'] });
  second.configResolved({ bundleChain: ['second'] });
  nested.configResolved({ bundleChain: ['first', 'nested'] });
  await first.buildStart();
  let started = false;
  const waiting = second.buildStart().then(() => {
    started = true;
  });
  await nested.buildStart();
  nested.closeBundle();
  expect(started).toBe(false);
  first.closeBundle();
  await waiting;
  expect(started).toBe(true);
  second.closeBundle();
});

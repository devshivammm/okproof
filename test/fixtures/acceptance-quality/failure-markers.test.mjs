import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';

test('assertion result [okproof:41.1]', () => assert.equal(1, 2));
test('unknown exception [okproof:41.2]', () => { throw new Error('neutral failure'); });
test('times out [okproof:41.3]', { timeout: 10 }, async () => { await setTimeout(500); });
describe('setup suite', () => {
  before(() => { throw new Error('neutral setup failure'); });
  test('setup-dependent behavior [okproof:41.4]', () => { assert.equal(1, 1); });
});

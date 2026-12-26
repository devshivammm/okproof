import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalize } from './implementation.mjs';

const labels = normalize([' ALPHA ', 'Beta', 'alpha']);
const style = process.env.OKPROOF_FIXTURE_ASSERTION;
if (process.env.OKPROOF_FIXTURE_OMIT_CRITERION !== '1') {
  test('normalize unique lowercase labels [okproof:41.labels]', () => {
    assert.notEqual(process.env.OKPROOF_FIXTURE_FORCE_FAILURE, '1');
    if (style === 'count') assert.equal(labels.length, 2);
    else if (style === 'order') assert.deepEqual(labels, ['alpha', 'beta']);
    else assert.deepEqual([...labels].sort(), ['alpha', 'beta']);
  });
}
test('unrelated output is available', () => assert.equal(typeof normalize, 'function'));

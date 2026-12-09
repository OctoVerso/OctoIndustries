import test from 'node:test';
import assert from 'node:assert/strict';
import { createCustomerGameRegistry, getCustomerGameAdapter } from './customer-game-adapters.mjs';

test('B-Cubed is the only initial Octo account game adapter and reports validated saved progress', () => {
  const adapter = getCustomerGameAdapter('b-cubed');
  assert.deepEqual(adapter.summarize({ progress_summary: { completedLevels: 7, totalLevels: 30 } }), {
    completedLevels: 7,
    totalLevels: 30,
  });
  assert.equal(adapter.summarize({ progress_summary: { completedLevels: 31, totalLevels: 30 } }), null);
  assert.equal(getCustomerGameAdapter('unintegrated-game'), null);
});

test('future game adapters must be valid and cannot shadow an existing integration', () => {
  const registry = createCustomerGameRegistry();
  const adapter = registry.register({
    gameId: 'future-game',
    slotId: 'default',
    saveVersion: 1,
    summarize: () => null,
  });
  assert.equal(registry.get('future-game'), adapter);
  assert.throws(() => registry.register({ ...adapter }), /already registered/);
  assert.throws(() => registry.register({ gameId: 'bad id', slotId: 'default', saveVersion: 1, summarize() {} }), /valid game ID/);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { synchronizePreviewMigrations } from './preview-migrations.mjs';

test('legacy schema markers are recorded and migrations are not replayed', async () => {
  const recorded = [];
  const applied = [];
  let finalized = false;
  const pending = await synchronizePreviewMigrations({
    migrationNames: ['001.sql', '002.sql', '003.sql'],
    readHistory: async () => null,
    createHistory: async () => {},
    findLegacyApplied: async () => ['001.sql', '002.sql'],
    markApplied: async (name) => recorded.push(name),
    finalizeHistory: async () => { finalized = true; },
    applyMigration: async (name) => applied.push(name),
  });

  assert.deepEqual(recorded, ['001.sql', '002.sql']);
  assert.equal(finalized, true);
  assert.deepEqual(applied, ['003.sql']);
  assert.deepEqual(pending, ['003.sql']);
});

test('fresh previews apply migrations in order and stop after a failure', async () => {
  const applied = [];
  await assert.rejects(synchronizePreviewMigrations({
    migrationNames: ['001.sql', '002.sql', '003.sql'],
    readHistory: async () => new Set(),
    createHistory: async () => assert.fail('history already exists'),
    findLegacyApplied: async () => assert.fail('legacy detection is unnecessary'),
    markApplied: async () => assert.fail('nothing to bootstrap'),
    finalizeHistory: async () => assert.fail('history already initialized'),
    applyMigration: async (name) => {
      applied.push(name);
      if (name === '002.sql') throw new Error('migration failed');
    },
  }), /migration failed/);

  assert.deepEqual(applied, ['001.sql', '002.sql']);
});

test('tracked previews apply only migrations absent from their ledger', async () => {
  const applied = [];
  const pending = await synchronizePreviewMigrations({
    migrationNames: ['001.sql', '002.sql', '003.sql'],
    readHistory: async () => new Set(['001.sql', '003.sql']),
    createHistory: async () => assert.fail('history already exists'),
    findLegacyApplied: async () => assert.fail('legacy detection is unnecessary'),
    markApplied: async () => assert.fail('nothing to bootstrap'),
    finalizeHistory: async () => assert.fail('history already initialized'),
    applyMigration: async (name) => applied.push(name),
  });

  assert.deepEqual(applied, ['002.sql']);
  assert.deepEqual(pending, ['002.sql']);
});

test('ambiguous legacy migration state aborts without applying migrations', async () => {
  const applied = [];
  await assert.rejects(synchronizePreviewMigrations({
    migrationNames: ['001.sql'],
    readHistory: async () => null,
    createHistory: async () => {},
    findLegacyApplied: async () => { throw new Error('partial legacy migration'); },
    markApplied: async () => assert.fail('ambiguous state must not be recorded'),
    finalizeHistory: async () => assert.fail('ambiguous state must not be finalized'),
    applyMigration: async (name) => applied.push(name),
  }), /partial legacy migration/);

  assert.deepEqual(applied, []);
});

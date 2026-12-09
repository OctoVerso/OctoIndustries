import test from 'node:test';
import assert from 'node:assert/strict';
import { getOctoAccount } from './customer-account.mjs';

test('one page reuses its Octo account client across hub and game integrations', () => {
  const host = {};
  const options = { windowRef: host, storage: null, fetchImpl: async () => ({}) };
  const first = getOctoAccount({ supabaseUrl: 'https://accounts.example.test', anonKey: 'key-a' }, options);
  const second = getOctoAccount({ supabaseUrl: 'https://different.example.test', anonKey: 'key-b' }, options);

  assert.equal(first, second);
  assert.equal(host.OctoAccount, first);
});

test('separate page contexts use separate clients while sharing the origin session storage', () => {
  const storage = {
    getItem: () => null,
    setItem() {},
    removeItem() {},
  };
  const first = getOctoAccount({}, { windowRef: {}, storage, fetchImpl: async () => ({}) });
  const second = getOctoAccount({}, { windowRef: {}, storage, fetchImpl: async () => ({}) });

  assert.notEqual(first, second);
});

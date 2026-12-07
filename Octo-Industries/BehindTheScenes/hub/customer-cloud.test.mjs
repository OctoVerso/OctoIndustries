import test from 'node:test';
import assert from 'node:assert/strict';
import { createCustomerAuth } from './customer-auth.mjs';
import { createCloudSaveService } from './cloud-saves.mjs';

function memoryStorage(seed = {}) {
  const values = new Map(Object.entries(seed));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

test('customer auth stores an isolated browser session and signs out locally', async () => {
  const storage = memoryStorage();
  let logout = false;
  const fetchImpl = async (url, options) => {
    if (String(url).includes('/token?grant_type=password')) {
      return { ok: true, status: 200, json: async () => ({
        access_token: 'customer-token',
        refresh_token: 'customer-refresh',
        user: { id: 'customer-1', email: 'customer@example.test' },
      }) };
    }
    if (String(url).endsWith('/auth/v1/logout')) {
      logout = options.headers.Authorization === 'Bearer customer-token';
      return { ok: true, status: 204, json: async () => ({}) };
    }
    throw new Error(`Unexpected auth request: ${url}`);
  };
  const auth = createCustomerAuth({
    supabaseUrl: 'https://example.supabase.co',
    anonKey: 'publishable-test-key',
  }, { storage, fetchImpl });

  const session = await auth.signIn('customer@example.test', 'password-123');
  assert.equal(session.user.id, 'customer-1');
  assert.equal(auth.getSession().accessToken, 'customer-token');
  await auth.signOut();
  assert.equal(logout, true);
  assert.equal(auth.getSession(), null);
  assert.equal(storage.getItem('octo-industries.customer-session'), null);
});

test('cloud save queues offline and retries only for the active account', async () => {
  const storage = memoryStorage();
  let mergeCalls = 0;
  const auth = {
    getSession: () => ({ accessToken: 'token-a', user: { id: 'account-a' } }),
  };
  const fetchImpl = async (url, options) => {
    if (String(url).endsWith('/rpc/merge_player_save')) {
      mergeCalls += 1;
      if (mergeCalls === 1) return { ok: false, status: 503, json: async () => ({ message: 'offline' }) };
      return { ok: true, status: 200, json: async () => ({
        idempotent: false,
        revision: 2,
        payload: JSON.parse(options.body).p_payload,
      }) };
    }
    throw new Error(`Unexpected cloud request: ${url}`);
  };
  const cloud = createCloudSaveService({
    supabaseUrl: 'https://example.supabase.co',
    anonKey: 'publishable-test-key',
  }, auth, { storage, fetchImpl, cryptoObject: crypto });

  const times = new Array(30).fill(-1);
  times[0] = 12;
  const queued = await cloud.save('b-cubed', 'default', { format: 'b-cubed-save', times });
  assert.equal(queued.status, 'queued');
  assert.equal(cloud.pendingCount(), 1);

  const result = await cloud.flush();
  assert.equal(result.pending, 0);
  assert.equal(result.flushed, 1);
  assert.equal(cloud.pendingCount(), 0);
});

test('cloud save rejects unsupported games', async () => {
  const auth = { getSession: () => ({ accessToken: 'token-a', user: { id: 'account-a' } }) };
  const cloud = createCloudSaveService({
    supabaseUrl: 'https://example.supabase.co',
    anonKey: 'publishable-test-key',
  }, auth, { storage: memoryStorage(), fetchImpl: async () => ({ ok: true, json: async () => [] }) });

  await assert.rejects(
    cloud.mergeSave('unsupported-game', 'default', { level: 1 }),
    /Cloud saves are not enabled/,
  );
});

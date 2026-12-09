import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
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

function makePayload(entries = {}) {
  const times = new Array(30).fill(-1);
  for (const [index, time] of Object.entries(entries)) times[Number(index)] = time;
  return { format: 'b-cubed-save', times };
}

function cloudConfig() {
  return { supabaseUrl: 'https://example.supabase.co', anonKey: 'publishable-test-key' };
}

test('customer auth stores a separate session and signs out locally', async () => {
  const storage = memoryStorage();
  let logout = false;
  const fetchImpl = async (url, options) => {
    if (String(url).includes('/token?grant_type=password')) {
      return { ok: true, status: 200, json: async () => ({
        access_token: 'customer-token',
        refresh_token: 'customer-refresh',
        expires_in: 3600,
        user: { id: 'customer-1', email: 'customer@example.test' },
      }) };
    }
    if (String(url).endsWith('/auth/v1/logout')) {
      logout = options.headers.Authorization === 'Bearer customer-token';
      return { ok: true, status: 204, json: async () => ({}) };
    }
    throw new Error(`Unexpected auth request: ${url}`);
  };
  const auth = createCustomerAuth(cloudConfig(), { storage, fetchImpl });

  const session = await auth.signIn('customer@example.test', 'password-123');
  assert.equal(session.user.id, 'customer-1');
  assert.equal(auth.getSession().accessToken, 'customer-token');
  await auth.signOut();
  assert.equal(logout, true);
  assert.equal(auth.getSession(), null);
  assert.equal(storage.getItem('octo-industries.customer-session'), null);
});

test('expired sessions refresh once and persist rotated refresh tokens', async () => {
  const storage = memoryStorage({
    'octo-industries.customer-session': JSON.stringify({
      accessToken: 'expired-access',
      refreshToken: 'refresh-old',
      expiresAt: Date.now() - 10,
      user: { id: 'customer-1' },
    }),
  });
  let refreshCalls = 0;
  const fetchImpl = async (url, options) => {
    assert.match(String(url), /grant_type=refresh_token/);
    assert.equal(JSON.parse(options.body).refresh_token, 'refresh-old');
    refreshCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { ok: true, status: 200, json: async () => ({
      access_token: 'access-new',
      refresh_token: 'refresh-new',
      expires_in: 3600,
      user: { id: 'customer-1' },
    }) };
  };
  const auth = createCustomerAuth(cloudConfig(), { storage, fetchImpl });
  const [first, second] = await Promise.all([auth.restore(), auth.getValidSession()]);
  assert.equal(refreshCalls, 1);
  assert.equal(first.accessToken, 'access-new');
  assert.equal(second.refreshToken, 'refresh-new');
  assert.equal(JSON.parse(storage.getItem('octo-industries.customer-session')).refreshToken, 'refresh-new');
});

test('refresh rotation is serialized across tabs without Web Locks support', async () => {
  const storage = memoryStorage({
    'octo-industries.customer-session': JSON.stringify({
      accessToken: 'expired-access',
      refreshToken: 'refresh-old',
      expiresAt: Date.now() - 10,
      user: { id: 'customer-1' },
    }),
  });
  let refreshCalls = 0;
  const fetchImpl = async () => {
    refreshCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return { ok: true, status: 200, json: async () => ({
      access_token: 'access-new',
      refresh_token: 'refresh-new',
      expires_in: 3600,
      user: { id: 'customer-1' },
    }) };
  };
  const tabA = createCustomerAuth(cloudConfig(), { storage, fetchImpl, navigatorRef: {} });
  const tabB = createCustomerAuth(cloudConfig(), { storage, fetchImpl, navigatorRef: {} });

  const [sessionA, sessionB] = await Promise.all([tabA.restore(), tabB.restore()]);
  assert.equal(refreshCalls, 1);
  assert.equal(sessionA.accessToken, 'access-new');
  assert.equal(sessionB.accessToken, 'access-new');
  assert.equal(storage.getItem('octo-industries.customer-auth.lock'), null);
});

test('a rejected unexpired access token forces refresh and retries are protected from stale sessions', async () => {
  const storage = memoryStorage({
    'octo-industries.customer-session': JSON.stringify({
      accessToken: 'rejected-access',
      refreshToken: 'refresh-old',
      expiresAt: Date.now() + 60 * 60 * 1000,
      user: { id: 'customer-1' },
    }),
  });
  let refreshCalls = 0;
  const auth = createCustomerAuth(cloudConfig(), {
    storage,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/auth/v1/user')) {
        return { ok: false, status: 401, json: async () => ({ message: 'invalid token' }) };
      }
      assert.match(String(url), /grant_type=refresh_token/);
      refreshCalls += 1;
      return { ok: true, status: 200, json: async () => ({
        access_token: 'rotated-access',
        refresh_token: 'rotated-refresh',
        expires_in: 3600,
        user: { id: 'customer-1' },
      }) };
    },
  });

  const restored = await auth.restore();
  assert.equal(refreshCalls, 1);
  assert.equal(restored.accessToken, 'rotated-access');
  assert.equal(restored.refreshToken, 'rotated-refresh');
});

test('a failed forced refresh preserves the session for offline recovery', async () => {
  const storage = memoryStorage({
    'octo-industries.customer-session': JSON.stringify({
      accessToken: 'rejected-access',
      refreshToken: 'refresh-token',
      expiresAt: Date.now() + 60 * 60 * 1000,
      user: { id: 'customer-1' },
    }),
  });
  const auth = createCustomerAuth(cloudConfig(), {
    storage,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/auth/v1/user')) {
        return { ok: false, status: 401, json: async () => ({ message: 'invalid token' }) };
      }
      throw new Error('network down');
    },
  });

  const restored = await auth.restore();
  assert.equal(restored.offline, true);
  assert.equal(auth.getSession().user.id, 'customer-1');
  assert.notEqual(storage.getItem('octo-industries.customer-session'), null);
});

test('a delayed restore cannot overwrite a newer account sign-in', async () => {
  const storage = memoryStorage({
    'octo-industries.customer-session': JSON.stringify({
      accessToken: 'account-a-access',
      refreshToken: 'account-a-refresh',
      expiresAt: Date.now() + 60 * 60 * 1000,
      user: { id: 'account-a' },
    }),
  });
  let resolveUser;
  const delayedUser = new Promise((resolve) => { resolveUser = resolve; });
  const auth = createCustomerAuth(cloudConfig(), {
    storage,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/auth/v1/user')) return delayedUser;
      return { ok: true, status: 200, json: async () => ({
        access_token: 'account-b-access',
        refresh_token: 'account-b-refresh',
        expires_in: 3600,
        user: { id: 'account-b' },
      }) };
    },
  });

  const restoring = auth.restore();
  const signedIn = await auth.signIn('b@example.test', 'password-123');
  resolveUser({ ok: true, status: 200, json: async () => ({ id: 'account-a', email: 'a@example.test' }) });
  const restored = await restoring;

  assert.equal(signedIn.user.id, 'account-b');
  assert.equal(restored.user.id, 'account-b');
  assert.equal(auth.getSession().accessToken, 'account-b-access');
  assert.equal(JSON.parse(storage.getItem('octo-industries.customer-session')).user.id, 'account-b');
});

test('cleared shared storage is not replaced by a stale in-memory session', async () => {
  const storage = memoryStorage({ 'octo-industries.customer-session': JSON.stringify({
    accessToken: 'account-a-access',
    refreshToken: 'account-a-refresh',
    expiresAt: Date.now() + 60 * 60 * 1000,
    user: { id: 'account-a' },
  }) });
  const sessionAuth = createCustomerAuth(cloudConfig(), {
    storage,
    fetchImpl: async () => { throw new Error('unexpected network request'); },
  });
  storage.removeItem('octo-industries.customer-session');

  assert.equal(await sessionAuth.getValidSession(), null);
  assert.equal(sessionAuth.getSession(), null);
});

test('temporary auth network failures retain the stored session', async () => {
  const original = {
    accessToken: 'expired-access',
    refreshToken: 'refresh-token',
    expiresAt: Date.now() - 10,
    user: { id: 'customer-1' },
  };
  const storage = memoryStorage({ 'octo-industries.customer-session': JSON.stringify(original) });
  const auth = createCustomerAuth(cloudConfig(), {
    storage,
    fetchImpl: async () => { throw new Error('network down'); },
  });
  const session = await auth.getValidSession();
  assert.equal(session.offline, true);
  assert.equal(auth.getSession().user.id, 'customer-1');
  assert.notEqual(storage.getItem('octo-industries.customer-session'), null);
});

test('cross-tab session changes reload the stored customer identity', () => {
  const storage = memoryStorage({
    'octo-industries.customer-session': JSON.stringify({
      accessToken: 'access-a',
      refreshToken: 'refresh-a',
      expiresAt: Date.now() + 60_000,
      user: { id: 'account-a' },
    }),
  });
  const listeners = new Map();
  const windowRef = { addEventListener: (name, callback) => listeners.set(name, callback) };
  const auth = createCustomerAuth(cloudConfig(), { storage, windowRef, fetchImpl: async () => ({}) });
  storage.setItem('octo-industries.customer-session', JSON.stringify({
    accessToken: 'access-b',
    refreshToken: 'refresh-b',
    expiresAt: Date.now() + 60_000,
    user: { id: 'account-b' },
  }));
  listeners.get('storage')({ key: 'octo-industries.customer-session' });
  assert.equal(auth.getSession().user.id, 'account-b');
});

test('sign-up explicitly reports email confirmation when no session is issued', async () => {
  const storage = memoryStorage({ 'octo-industries.customer-session': JSON.stringify({
    accessToken: 'existing-access',
    refreshToken: 'existing-refresh',
    expiresAt: Date.now() + 60 * 60 * 1000,
    user: { id: 'existing-account' },
  }) });
  let signupBody;
  const auth = createCustomerAuth(cloudConfig(), {
    storage,
    fetchImpl: async (url, options) => {
      assert.match(String(url), /\/auth\/v1\/signup$/);
      signupBody = JSON.parse(options.body);
      return ({
      ok: true,
      status: 200,
      json: async () => ({ user: { id: 'confirm-me', email: 'a@example.test' } }),
      });
    },
  });
  const result = await auth.signUp('a@example.test', 'password-123', { displayName: 'Octo Player' });
  assert.equal(result.confirmationRequired, true);
  assert.equal(result.accessToken, undefined);
  assert.deepEqual(signupBody, {
    email: 'a@example.test',
    password: 'password-123',
    data: { display_name: 'Octo Player' },
  });
  assert.equal(auth.getSession().user.id, 'existing-account');
});

test('password recovery uses customer Auth endpoints', async () => {
  const storage = memoryStorage();
  const calls = [];
  const auth = createCustomerAuth(cloudConfig(), {
    storage,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), body: options.body ? JSON.parse(options.body) : null, method: options.method });
      if (String(url).endsWith('/auth/v1/recover')) return { ok: true, status: 200, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ id: 'customer-1', email: 'a@example.test' }) };
    },
  });
  await auth.sendPasswordRecovery('a@example.test');
  await auth.updatePassword('new-password', 'recovery-access');
  assert.match(calls[0].url, /\/auth\/v1\/recover$/);
  assert.equal(calls[1].method, 'PUT');
  assert.deepEqual(calls[1].body, { password: 'new-password' });
});

test('profile updates use the authenticated customer and persist only that account response', async () => {
  const storage = memoryStorage({ 'octo-industries.customer-session': JSON.stringify({
    accessToken: 'account-a-access',
    refreshToken: 'account-a-refresh',
    expiresAt: Date.now() + 60 * 60 * 1000,
    user: { id: 'account-a', email: 'a@example.test' },
  }) });
  let request;
  const auth = createCustomerAuth(cloudConfig(), {
    storage,
    fetchImpl: async (url, options) => {
      request = { url: String(url), method: options.method, authorization: options.headers.Authorization, body: JSON.parse(options.body) };
      return { ok: true, status: 200, json: async () => ({
        id: 'account-a',
        email: 'a@example.test',
        user_metadata: { display_name: 'Octo Player' },
      }) };
    },
  });

  await auth.updateProfile({ displayName: '  Octo Player  ' });
  assert.equal(request.url, 'https://example.supabase.co/auth/v1/user');
  assert.equal(request.method, 'PUT');
  assert.equal(request.authorization, 'Bearer account-a-access');
  assert.deepEqual(request.body, { data: { display_name: 'Octo Player' } });
  assert.equal(auth.getSession().user.user_metadata.display_name, 'Octo Player');
  assert.equal(JSON.parse(storage.getItem('octo-industries.customer-session')).user.user_metadata.display_name, 'Octo Player');
});

test('profile updates reject invalid names and cannot overwrite a switched account', async () => {
  const storage = memoryStorage({ 'octo-industries.customer-session': JSON.stringify({
    accessToken: 'account-a-access',
    refreshToken: 'account-a-refresh',
    expiresAt: Date.now() + 60 * 60 * 1000,
    user: { id: 'account-a' },
  }) });
  let releaseResponse;
  const delayedResponse = new Promise((resolve) => { releaseResponse = resolve; });
  let calls = 0;
  const auth = createCustomerAuth(cloudConfig(), {
    storage,
    fetchImpl: async () => {
      calls += 1;
      return delayedResponse;
    },
  });

  await assert.rejects(auth.updateProfile({ displayName: ' \n ' }), /Display name/);
  assert.equal(calls, 0);
  const update = auth.updateProfile({ displayName: 'Changed name' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  storage.setItem('octo-industries.customer-session', JSON.stringify({
    accessToken: 'account-b-access',
    refreshToken: 'account-b-refresh',
    expiresAt: Date.now() + 60 * 60 * 1000,
    user: { id: 'account-b' },
  }));
  releaseResponse({ ok: true, status: 200, json: async () => ({ id: 'account-a', user_metadata: { display_name: 'Changed name' } }) });
  await assert.rejects(update, /account changed/);
  assert.equal(auth.getSession().user.id, 'account-b');
});

test('offline operations persist independently and monotonically across retries', async () => {
  const storage = memoryStorage();
  const auth = { getSession: () => ({ accessToken: 'token-a', user: { id: 'account-a' } }) };
  let fail = true;
  const sent = [];
  const fetchImpl = async (url, options) => {
    if (String(url).endsWith('/rpc/merge_player_save')) {
      const request = JSON.parse(options.body);
      sent.push(request);
      if (fail) return { ok: false, status: 503, json: async () => ({ message: 'offline' }) };
      return { ok: true, status: 200, json: async () => ({
        idempotent: false,
        revision: 1,
        payload: request.p_payload,
      }) };
    }
    throw new Error(`Unexpected cloud request: ${url}`);
  };
  const cloud = createCloudSaveService(cloudConfig(), auth, {
    storage, fetchImpl, cryptoObject: webcrypto, indexedDBRef: null,
  });

  assert.equal((await cloud.save('b-cubed', 'default', makePayload({ 0: 12 }))).status, 'queued');
  assert.equal((await cloud.save('b-cubed', 'default', makePayload({ 1: 7 }))).status, 'queued');
  assert.equal(await cloud.pendingCount(), 2);
  const queued = JSON.parse(storage.getItem('octo-industries.cloud-save-queue'));
  assert.equal(queued[0].operationId === queued[1].operationId, false);
  assert.equal(queued[0].operationId, sent[0].p_operation_id);

  fail = false;
  const result = await cloud.flush();
  assert.equal(result.flushed, 2);
  assert.equal(result.pending, 0);
  assert.equal(sent[3].p_payload.times[0], 12);
  assert.equal(sent[3].p_payload.times[1], 7);
  assert.equal(await cloud.pendingCount(), 0);
});

test('cloud saves validate payloads and deduplicate unchanged saves', async () => {
  const auth = { getSession: () => ({ accessToken: 'token-a', user: { id: 'account-a' } }) };
  let requests = 0;
  const cloud = createCloudSaveService(cloudConfig(), auth, {
    storage: memoryStorage(),
    cryptoObject: webcrypto,
    indexedDBRef: null,
    fetchImpl: async (_url, options) => {
      requests += 1;
      const payload = JSON.parse(options.body).p_payload;
      return { ok: true, status: 200, json: async () => ({ payload, revision: 1 }) };
    },
  });
  const payload = makePayload({ 0: 2 });
  assert.equal((await cloud.save('b-cubed', 'default', payload)).status, 'synced');
  assert.equal((await cloud.save('b-cubed', 'default', payload)).status, 'unchanged');
  assert.equal(requests, 1);
  await assert.rejects(cloud.save('b-cubed', 'default', { ...payload, times: [1.5, ...payload.times.slice(1)] }), /30 integer times/);
  await assert.rejects(cloud.save('b-cubed', `${'a'.repeat(65)}`, payload), /Save slot/);
  await assert.rejects(cloud.save('b-cubed', 'default', { ...payload, unexpected: true }), /30 integer times/);
});

test('account changes reject stale save responses instead of acknowledging them', async () => {
  let current = { accessToken: 'token-a', user: { id: 'account-a' } };
  const auth = { getSession: () => current };
  const cloud = createCloudSaveService(cloudConfig(), auth, {
    storage: memoryStorage(),
    cryptoObject: webcrypto,
    indexedDBRef: null,
    fetchImpl: async (_url, options) => {
      const payload = JSON.parse(options.body).p_payload;
      current = { accessToken: 'token-b', user: { id: 'account-b' } };
      return { ok: true, status: 200, json: async () => ({ payload }) };
    },
  });
  const result = await cloud.save('b-cubed', 'default', makePayload({ 0: 8 }));
  assert.equal(result.status, 'cancelled');
  assert.equal(await cloud.pendingCount(), 0);
});

test('cloud save rejects unsupported games', async () => {
  const auth = { getSession: () => ({ accessToken: 'token-a', user: { id: 'account-a' } }) };
  const cloud = createCloudSaveService(cloudConfig(), auth, {
    storage: memoryStorage(),
    fetchImpl: async () => ({ ok: true, json: async () => [] }),
    cryptoObject: webcrypto,
  });
  await assert.rejects(cloud.mergeSave('unsupported-game', 'default', { level: 1 }), /Unsupported or invalid/);
});

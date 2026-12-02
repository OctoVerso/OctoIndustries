import test from 'node:test';
import assert from 'node:assert/strict';
import { pbkdf2Sync, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  admin, catalog, feedback, jobs, proposals, roadmap,
} from './handlers.js';
import { corsHeaders } from './http.js';
import { must } from './data.js';

function createDb(seed = {}) {
  const tables = { games: [], jobs: [], activity: [], roadmap: [], feedback: [], proposals: [], admin_sessions: [], feedback_activity: [], feedback_conversations: [], ...seed };
  const limits = new Map();
  let activityId = 1;
  const builder = (name) => {
    if (!tables[name]) tables[name] = [];
    const state = { op: 'select', filters: [], lessThan: [], order: null, range: null, payload: null, count: false, head: false, ignoreDuplicates: false };
    const run = () => {
      const rows = tables[name];
      const matches = (row) => state.filters.every(([column, values]) => values.includes(row[column] ?? null))
        && state.lessThan.every(([column, value]) => row[column] < value);
      if (state.op === 'insert') {
        const added = [state.payload].flat().map((row) => (name === 'activity' ? { id: activityId++, ...row } : { ...row }));
        rows.push(...added);
        return { data: added, error: null };
      }
      if (state.op === 'upsert') {
        const added = [state.payload].flat().filter((row) => {
          const exists = rows.some((existing) => existing.id === row.id);
          if (exists && !state.ignoreDuplicates) Object.assign(rows.find((existing) => existing.id === row.id), row);
          return !exists;
        }).map((row) => ({ ...row }));
        rows.push(...added);
        return { data: added, error: null };
      }
      if (state.op === 'update') {
        const changed = rows.filter(matches);
        changed.forEach((row) => Object.assign(row, state.payload));
        return { data: changed.map((row) => ({ ...row })), error: null };
      }
      if (state.op === 'delete') {
        tables[name] = rows.filter((row) => !matches(row));
        return { data: null, error: null };
      }
      let selected = rows.filter(matches);
      if (state.order) {
        const [column, ascending] = state.order;
        selected = [...selected].sort((a, b) => (a[column] === b[column] ? 0 : a[column] > b[column] ? 1 : -1) * (ascending ? 1 : -1));
      }
      if (state.range) selected = selected.slice(state.range[0], state.range[1] + 1);
      return { data: state.head ? null : selected, count: selected.length, error: null };
    };
    const api = {
      select(_columns, options = {}) { state.count = options.count; state.head = options.head; return api; },
      insert(payload) { state.op = 'insert'; state.payload = payload; return api; },
      upsert(payload, options = {}) { state.op = 'upsert'; state.payload = payload; state.ignoreDuplicates = options.ignoreDuplicates; return api; },
      update(payload) { state.op = 'update'; state.payload = payload; return api; },
      delete() { state.op = 'delete'; return api; },
      eq(column, value) { state.filters.push([column, [value]]); return api; },
      is(column, value) { state.filters.push([column, [value]]); return api; },
      in(column, values) { state.filters.push([column, values]); return api; },
      lt(column, value) { state.lessThan.push([column, value]); return api; },
      order(column, { ascending = true } = {}) { state.order = [column, ascending]; return api; },
      limit(count) { state.range = [0, count - 1]; return api; },
      range(from, to) { state.range = [from, to]; return api; },
      maybeSingle() { const result = run(); return Promise.resolve({ ...result, data: result.data[0] ?? null }); },
      then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
    };
    return api;
  };
  return {
    tables,
    from: builder,
    rpc: async (_name, { p_key: key }) => {
      limits.set(key, (limits.get(key) || 0) + 1);
      return { data: limits.get(key), error: null };
    },
  };
}

const game = (id, status = 'published') => ({
  id, title: id.toUpperCase(), description: 'A game', version: '1.0.0', category: 'Action', tags: ['a'], featured: false,
  launch: `Octo-Industries/${id}/index.html`, thumbnail: 'thumb.svg', accent: '#fff', banner_source: 'thumb.svg',
  banner_fit: 'cover', screenshots: [], offline_ready: true, status, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
});

const password = 'correct horse battery staple';
const salt = '0123456789abcdef0123456789abcdef';
const iterations = 10000;
const derived = pbkdf2Sync(password, salt, iterations, 64, 'sha512');
const env = {
  ALLOWED_ORIGIN: 'https://octoverso.github.io',
  ADMIN_SESSION_SECRET: 'x'.repeat(40),
  OCTO_ADMIN_PASSWORD_HASH: `pbkdf2$${iterations}$${salt}$${derived.toString('hex')}`,
};
const base = 'https://project.supabase.co/functions/v1';
const catalogSource = await readFile(new URL('../../../Octo-Industries/BehindTheScenes/hub/catalog.js', import.meta.url), 'utf8');
const catalogMatch = /^window\.OCTO_GAMES = Object\.freeze\(([\s\S]*)\);\s*$/.exec(catalogSource);
assert.ok(catalogMatch, 'generated catalog has the expected format');
const generatedCatalog = JSON.parse(catalogMatch[1]);
const call = (handler, name, path, { method = 'GET', body, token, headers = {} } = {}) => handler(new Request(`${base}/${name}${path}`, {
  method,
  headers: {
    Origin: 'https://octoverso.github.io', 'x-forwarded-for': '203.0.113.7', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers,
  },
  body: body === undefined ? undefined : JSON.stringify(body),
}), env, db);

let db;
async function signIn() {
  const challenge = await (await call(admin, 'admin', '/login/challenge', { method: 'POST' })).json();
  const proof = createHmac('sha256', derived).update(`${challenge.challengeId}\n${challenge.nonce}`).digest('hex');
  const response = await call(admin, 'admin', '/login', { method: 'POST', body: { challengeId: challenge.challengeId, proof } });
  return { response, challenge, proof, body: await response.clone().json() };
}

test('catalog returns only published games without internal fields and with CORS', async () => {
  db = createDb({ games: [game('alpha'), game('beta', 'draft')] });
  const response = await call(catalog, 'catalog', '');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), 'https://octoverso.github.io');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.deepEqual(body.map((entry) => entry.id), ['alpha']);
  assert.equal('status' in body[0], false);
  assert.equal(body[0].offlineReady, true);
  assert.equal(body[0].bannerSource, 'thumb.svg');
});

test('CORS preflight is answered and unknown origins get no allow header', async () => {
  db = createDb();
  const ok = await call(catalog, 'catalog', '', { method: 'OPTIONS' });
  assert.equal(ok.status, 204);
  const vercel = await call(catalog, 'catalog', '', {
    method: 'OPTIONS',
    headers: { Origin: 'https://octo-industries.vercel.app' },
  });
  assert.equal(vercel.headers.get('access-control-allow-origin'), 'https://octo-industries.vercel.app');
  const other = await call(catalog, 'catalog', '', { headers: { Origin: 'https://evil.example' } });
  assert.equal(other.headers.get('access-control-allow-origin'), null);
});

test('default CORS origins support production and localhost previews', () => {
  for (const origin of [
    'https://octoverso.github.io', 'https://octo-industries.vercel.app',
    'http://localhost:8080', 'http://localhost:4173',
    'http://127.0.0.1:8080', 'http://127.0.0.1:4173',
    'https://9q6gx354p5-8080.app.github.dev',
  ]) {
    assert.equal(corsHeaders(new Request('https://project.supabase.co', { headers: { Origin: origin } }), {
      ALLOWED_ORIGIN: 'https://custom.example',
    })
      ['Access-Control-Allow-Origin'], origin);
  }
  assert.equal(corsHeaders(new Request('https://project.supabase.co', {
    headers: { Origin: 'https://custom.example' },
  }), { ALLOWED_ORIGIN: 'https://custom.example' })['Access-Control-Allow-Origin'], 'https://custom.example');
  assert.equal(corsHeaders(new Request('https://project.supabase.co', {
    headers: { Origin: 'https://evil.example' },
  }), { ALLOWED_ORIGIN: 'https://custom.example' })['Access-Control-Allow-Origin'], undefined);
});

test('database failures include a diagnostic reason for the admin error details', () => {
  assert.throws(
    () => must({ data: null, error: { message: 'column proposals.status does not exist' } }, 'Could not load dashboard proposals.', true),
    (error) => error.status === 502
      && error.reason === 'Could not load dashboard proposals. column proposals.status does not exist',
  );
  assert.throws(
    () => must({ data: null, error: { message: 'internal schema detail' } }),
    (error) => error.status === 502 && !Object.hasOwn(error, 'reason'),
  );
});

test('feedback is validated, stored in Supabase and rate limited', async () => {
  db = createDb({ games: [game('alpha')] });
  const bad = await call(feedback, 'feedback', '', { method: 'POST', body: { type: 'issue', message: '' } });
  assert.equal(bad.status, 400);
  const unknownGame = await call(feedback, 'feedback', '', { method: 'POST', body: { type: 'issue', gameId: 'nope', message: 'x' } });
  assert.equal(unknownGame.status, 400);
  const ok = await call(feedback, 'feedback', '', { method: 'POST', body: {
    type: 'issue', gameId: 'alpha', message: 'It crashed',
    deviceInfo: {
      deviceRelated: true, deviceName: '  My Tablet  ', deviceType: 'Tablet',
      verificationStatus: 'not-verified', evil: 1,
    },
  } });
  assert.equal(ok.status, 201);
  assert.equal(db.tables.feedback.length, 1);
  assert.deepEqual(db.tables.feedback[0].device_info, {
    deviceRelated: true,
    deviceName: 'My Tablet',
    deviceType: 'Tablet',
    verificationStatus: 'not-verified',
    sources: {
      deviceRelated: 'user-entered', deviceName: 'user-entered',
      deviceType: 'user-entered', verificationStatus: 'user-entered',
    },
  });
  assert.equal(db.tables.feedback[0].game_id, 'alpha');
  let last;
  for (let index = 0; index < 5; index += 1) last = await call(feedback, 'feedback', '', { method: 'POST', body: { type: 'suggestion', message: 'More' } });
  assert.equal(last.status, 429);
});

test('device details persist through intake and admin views but remain private from ticket holders', async () => {
  db = createDb({ games: [game('alpha')] });
  const submission = {
    type: 'issue',
    gameId: 'alpha',
    message: 'Device fails to connect',
    deviceInfo: {
      deviceRelated: true,
      deviceName: '  Élodie’s iPad 🚀 ',
      deviceType: 'Tablet',
      manufacturer: 'Acme & Sons',
      model: 'Tablet Pro 8',
      operatingSystem: 'iOS',
      osVersion: '18.2 (22C152)',
      firmwareVersion: 'FW-2.0',
      assetTag: 'WH-04/É',
      serialNumber: 'SN-42-É',
      browser: 'Safari',
      browserVersion: '18.2',
      octoVersion: '2.7.1',
      verificationStatus: 'user-confirmed',
      language: 'en-US',
      timezone: 'Asia/Bahrain',
      screenResolution: '1024 × 1366',
      sources: {
        deviceName: 'verified',
        deviceType: 'browser-detected',
        operatingSystem: 'browser-detected',
        osVersion: 'browser-detected',
      },
    },
  };
  const response = await call(feedback, 'feedback', '', { method: 'POST', body: submission });
  assert.equal(response.status, 201);
  const created = await response.json();
  const stored = db.tables.feedback[0].device_info;
  assert.equal(stored.deviceName, 'Élodie’s iPad 🚀');
  assert.equal(stored.manufacturer, 'Acme & Sons');
  assert.equal(stored.model, 'Tablet Pro 8');
  assert.equal(stored.osVersion, '18.2 (22C152)');
  assert.equal(stored.firmwareVersion, 'FW-2.0');
  assert.equal(stored.assetTag, 'WH-04/É');
  assert.equal(stored.serialNumber, 'SN-42-É');
  assert.equal(stored.browserVersion, '18.2');
  assert.equal(stored.octoVersion, '2.7.1');
  assert.equal(stored.verificationStatus, 'user-confirmed');
  assert.deepEqual(stored.sources, {
    deviceRelated: 'user-entered',
    deviceName: 'user-entered',
    deviceType: 'browser-detected',
    manufacturer: 'user-entered',
    model: 'user-entered',
    operatingSystem: 'browser-detected',
    osVersion: 'browser-detected',
    firmwareVersion: 'user-entered',
    assetTag: 'user-entered',
    serialNumber: 'user-entered',
    verificationStatus: 'user-entered',
    browser: 'browser-detected',
    browserVersion: 'browser-detected',
    octoVersion: 'browser-detected',
    language: 'browser-detected',
    timezone: 'browser-detected',
    screenResolution: 'browser-detected',
  });

  const { body: { token } } = await signIn();
  const adminList = await (await call(admin, 'admin', '/feedback', { token })).json();
  assert.deepEqual(adminList[0].deviceInfo, stored);

  const publicTicket = await (await call(feedback, 'feedback', `/tickets/${created.ticketId}`, {
    headers: { 'x-ticket-access-token': created.accessToken },
  })).json();
  assert.equal(Object.hasOwn(publicTicket, 'deviceInfo'), false);
  assert.equal(JSON.stringify(publicTicket).includes(stored.deviceName), false);
  assert.equal(JSON.stringify(publicTicket).includes(stored.serialNumber), false);
});

test('device identity validation requires a name and rejects overlong or control-character values', async () => {
  db = createDb({ games: [game('alpha')] });
  const submit = (deviceInfo) => call(feedback, 'feedback', '', {
    method: 'POST',
    body: { type: 'issue', gameId: 'alpha', message: 'Device issue', deviceInfo },
  });
  assert.equal((await submit({ deviceRelated: true, deviceType: 'Tablet' })).status, 400);
  assert.equal((await submit({ deviceRelated: true, deviceName: 'Device 04' })).status, 400);
  assert.equal((await submit({ deviceRelated: true, deviceName: `x${'a'.repeat(100)}` })).status, 400);
  assert.equal((await submit({ deviceRelated: true, deviceName: 'Scanner\n04' })).status, 400);
  assert.equal((await submit({ deviceRelated: true, deviceName: 'Device 04', serialNumber: 42 })).status, 400);
  assert.equal(db.tables.feedback.length, 0);
});

test('feedback normalization tolerates malformed device metadata and invisible characters', async () => {
  const { normalizeFeedback, validateConversationMessage, validateAdminNotes } = await import('./feedback.js');
  const row = {
    id: 'a'.repeat(32), ticket_number: null, access_token_hash: null, type: 'issue', game_id: 'alpha',
    message: 'Hello\u200b there', device_info: '{broken', status: 'new', priority: 'medium', archived_at: null,
    deleted_at: null, admin_notes: '\u200b.sensitive\ufeff', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  };
  const normalized = normalizeFeedback(row);
  assert.deepEqual(normalized.deviceInfo, {});
  assert.equal(normalized.message, 'Hello\u200b there');
  assert.equal(validateConversationMessage('  Hi\u200b there  '), 'Hi there');
  assert.equal(validateAdminNotes('  private\ufeff note  '), 'private note');
});

test('admin inbox state persists read, pin, star, folder, assignment, trash and restore actions', async () => {
  const id = 'd'.repeat(32);
  db = createDb({ feedback: [{
    id, type: 'suggestion', game_id: null, message: 'Need a follow-up', device_info: {}, status: 'new', priority: 'medium',
    archived_at: null, deleted_at: null, folder: 'inbox', is_read: false, is_pinned: false, is_starred: false,
    assigned_admin: null, admin_notes: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  }] });
  const { body: { token } } = await signIn();
  assert.equal((await call(admin, 'admin', `/feedback/${id}/read`, { method: 'POST', token })).status, 200);
  assert.equal((await call(admin, 'admin', `/feedback/${id}/pin`, { method: 'POST', token })).status, 200);
  assert.equal((await call(admin, 'admin', `/feedback/${id}/star`, { method: 'POST', token })).status, 200);
  assert.equal((await call(admin, 'admin', `/feedback/${id}/folder`, { method: 'PATCH', token, body: { folder: 'team' } })).status, 200);
  assert.equal((await call(admin, 'admin', `/feedback/${id}/assign`, { method: 'PATCH', token, body: { assignedTo: 'ops-admin' } })).status, 200);
  assert.equal(db.tables.feedback[0].is_read, true);
  assert.equal(db.tables.feedback[0].is_pinned, true);
  assert.equal(db.tables.feedback[0].is_starred, true);
  assert.equal(db.tables.feedback[0].folder, 'team');
  assert.equal(db.tables.feedback[0].assigned_admin, 'ops-admin');
  assert.equal((await call(admin, 'admin', `/feedback/${id}/trash`, { method: 'POST', token })).status, 200);
  assert.equal((await call(admin, 'admin', `/feedback/${id}/restore`, { method: 'POST', token })).status, 200);
  assert.equal(db.tables.feedback[0].deleted_at, null);
  const normalized = (await (await call(admin, 'admin', '/feedback', { token })).json())[0];
  assert.equal(normalized.read, true);
  assert.equal(normalized.pinned, true);
  assert.equal(normalized.starred, true);
  assert.equal(normalized.folder, 'team');
  assert.equal(normalized.assignedTo, 'ops-admin');
});

test('admin endpoints reject missing and forged tokens', async () => {
  db = createDb();
  assert.equal((await call(admin, 'admin', '/dashboard')).status, 401);
  assert.equal((await call(admin, 'admin', '/dashboard', { token: `1999999999.${'a'.repeat(32)}.${'b'.repeat(64)}` })).status, 401);
  for (const [handler, name] of [[jobs, 'jobs'], [proposals, 'proposals']]) assert.equal((await call(handler, name, '')).status, 401);
  assert.equal((await call(roadmap, 'roadmap', '/', { method: 'POST', body: { title: 'x' } })).status, 401);
});

test('login verifies the PBKDF2 proof, blocks replay, and issues a bearer session', async () => {
  db = createDb();
  const { response, challenge, proof, body } = await signIn();
  assert.equal(response.status, 200);
  assert.match(body.token, /^\d{10}\.[a-f\d]{32}\.[a-f\d]{64}$/);
  assert.equal(db.tables.activity.at(-1).message, 'Admin signed in');
  const replay = await call(admin, 'admin', '/login', { method: 'POST', body: { challengeId: challenge.challengeId, proof } });
  assert.equal(replay.status, 400);
  const session = await call(admin, 'admin', '/session', { token: body.token });
  assert.equal((await session.json()).authenticated, true);
  const loggedOut = await call(admin, 'admin', '/logout', { method: 'POST', token: body.token });
  assert.equal(loggedOut.status, 200);
  assert.equal((await call(admin, 'admin', '/session', { token: body.token })).status, 401);
  const bad = await (await call(admin, 'admin', '/login/challenge', { method: 'POST' })).json();
  const wrong = await call(admin, 'admin', '/login', { method: 'POST', body: { challengeId: bad.challengeId, proof: '0'.repeat(64) } });
  assert.equal(wrong.status, 401);
});

test('admin dashboard, game edits, publishing, jobs, and activity logging use Supabase rows', async () => {
  db = createDb({ games: [game('alpha'), game('beta', 'draft')], feedback: [{ id: 'f'.repeat(32), status: 'new' }] });
  const { body: { token } } = await signIn();
  const dashboard = await (await call(admin, 'admin', '/dashboard', { token })).json();
  assert.deepEqual(dashboard.counts, { total: 2, published: 1, drafts: 1, offlineReady: 2, needsAttention: 0, failedJobs: 0, newFeedback: 1 });
  assert.equal(dashboard.games[0].offlineReady, true);

  const published = await call(admin, 'admin', '/games/beta/publish', { method: 'POST', token, body: { published: true } });
  assert.equal((await published.json()).status, 'published');
  assert.equal(db.tables.games.find((row) => row.id === 'beta').status, 'published');
  const edited = await call(admin, 'admin', '/games/alpha', { method: 'PATCH', token, body: { title: 'Alpha 2', tags: ['x'], featured: true } });
  assert.equal(edited.status, 200);
  assert.equal(db.tables.games.find((row) => row.id === 'alpha').title, 'Alpha 2');
  assert.equal((await call(admin, 'admin', '/games/alpha', { method: 'PATCH', token, body: { id: 'hack' } })).status, 400);

  const health = await call(admin, 'admin', '/games/alpha/health', { method: 'POST', token });
  assert.equal(health.status, 202);
  assert.equal(db.tables.jobs[0].type, 'health');
  const build = await call(jobs, 'jobs', '/build', { method: 'POST', token });
  assert.equal(build.status, 202);
  assert.equal(db.tables.jobs[1].type, 'build');
  const listed = await (await call(jobs, 'jobs', '', { token })).json();
  assert.equal(listed.some((job) => job.type === 'standalone'), true);
  assert.ok(db.tables.activity.some((row) => row.message === 'Published BETA'));
});

test('game publication remains successful when secondary activity logging fails', async () => {
  db = createDb({ games: [game('alpha')] });
  const { body: { token } } = await signIn();
  const database = db;
  db = new Proxy(database, {
    get(target, property) {
      if (property !== 'from') return Reflect.get(target, property);
      return (table) => {
        const query = target.from(table);
        if (table !== 'activity') return query;
        return new Proxy(query, {
          get(builder, method) {
            if (method !== 'insert') return Reflect.get(builder, method);
            return () => ({
              then(resolve, reject) {
                return Promise.resolve({ data: null, error: { message: 'activity table unavailable' } })
                  .then(resolve, reject);
              },
            });
          },
        });
      };
    },
  });
  const response = await call(admin, 'admin', '/games/alpha/publish', {
    method: 'POST', token, body: { published: false },
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).warning, 'The game status was updated, but its activity log could not be updated.');
  assert.equal(database.tables.games[0].status, 'draft');
  db = database;
});

test('admin dashboard does not require the optional acquisition queue migration', async () => {
  db = createDb({ games: [game('alpha')] });
  const { body: { token } } = await signIn();
  const database = db;
  db = new Proxy(database, {
    get(target, property) {
      if (property === 'from') {
        return (table) => {
          if (table === 'game_acquisition_queue') throw new Error('relation "game_acquisition_queue" does not exist');
          return target.from(table);
        };
      }
      return Reflect.get(target, property);
    },
  });
  const response = await call(admin, 'admin', '/dashboard', { token });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).games.length, 1);
  db = database;
});

test('admin catalog sync adds new draft games once and preserves existing records', async () => {
  db = createDb({ games: [game('existing')] });
  const { body: { token } } = await signIn();
  const addition = {
    id: 'new-game', title: 'New Game', description: 'A new game', category: 'Action',
    tags: ['Action'], featured: false, launch: '/Octo-Industries/New-Game/index.html',
    thumbnail: '/Octo-Industries/New-Game/hub-banner.svg?v=0123456789abcdef',
  };
  const first = await call(admin, 'admin', '/catalog/sync', { method: 'POST', token, body: { games: [addition] } });
  assert.deepEqual(await first.json(), { synced: 1, warning: '' });
  assert.equal(db.tables.games.find((row) => row.id === 'new-game').status, 'draft');
  assert.equal(db.tables.games.find((row) => row.id === 'new-game').version, '1.0.0');
  assert.equal(db.tables.games.find((row) => row.id === 'new-game').launch, 'Octo-Industries/New-Game/index.html');
  assert.equal(db.tables.games.find((row) => row.id === 'new-game').thumbnail, 'Octo-Industries/New-Game/hub-banner.svg?v=0123456789abcdef');
  const dashboard = await (await call(admin, 'admin', '/dashboard', { token })).json();
  assert.equal(dashboard.counts.total, 2);
  assert.equal(dashboard.counts.published, 1);

  db.tables.games[0].title = 'Admin edited title';
  const second = await call(admin, 'admin', '/catalog/sync', { method: 'POST', token, body: { games: [addition] } });
  assert.deepEqual(await second.json(), { synced: 0, warning: '' });
  assert.equal(db.tables.games[0].title, 'Admin edited title');
  assert.equal((await call(admin, 'admin', '/catalog/sync', { method: 'POST', body: { games: [addition] } })).status, 401);
});

test('admin catalog sync registers the full generated catalog when 18 already exist', async () => {
  assert.ok(generatedCatalog.length > 0);
  assert.ok(generatedCatalog.every((entry) => typeof entry.version === 'string' && entry.version.trim()));
  const existingGames = generatedCatalog.slice(0, 18).map((entry) => ({
    id: entry.id,
    title: entry.title,
    description: entry.description,
    category: entry.category,
    tags: entry.tags,
    featured: entry.featured === true,
    launch: entry.launch,
    thumbnail: entry.thumbnail,
    offline_ready: false,
    status: 'published',
  }));
  db = createDb({ games: existingGames });
  const { body: { token } } = await signIn();
  const existingIds = new Set(existingGames.map((entry) => entry.id));
  const missingGames = generatedCatalog.filter((entry) => !existingIds.has(entry.id));
  const syncResponse = await call(admin, 'admin', '/catalog/sync', {
    method: 'POST',
    token,
    body: { games: missingGames },
  });
  assert.equal(syncResponse.status, 200);
  assert.deepEqual(await syncResponse.json(), { synced: missingGames.length, warning: '' });

  const dashboard = await (await call(admin, 'admin', '/dashboard', { token })).json();
  assert.equal(dashboard.counts.total, generatedCatalog.length);
  assert.deepEqual(
    new Set(dashboard.games.map((entry) => entry.id)),
    new Set(generatedCatalog.map((entry) => entry.id)),
  );
});

test('admin catalog sync rejects external asset paths and duplicate IDs', async () => {
  db = createDb();
  const { body: { token } } = await signIn();
  const addition = {
    id: 'new-game', title: 'New Game', description: 'A new game', category: 'Action',
    tags: [], featured: false, launch: 'https://example.com/game.html',
    thumbnail: '/Octo-Industries/New-Game/hub-banner.svg',
  };
  assert.equal((await call(admin, 'admin', '/catalog/sync', { method: 'POST', token, body: { games: [addition] } })).status, 400);
  addition.launch = '/Octo-Industries/New-Game/index.html';
  assert.equal((await call(admin, 'admin', '/catalog/sync', { method: 'POST', token, body: { games: [addition, addition] } })).status, 400);
});

test('catalog sync returns database errors with a useful reason', async () => {
  db = createDb();
  const { body: { token } } = await signIn();
  const database = db;
  db = new Proxy(database, {
    get(target, property) {
      if (property !== 'from') return Reflect.get(target, property);
      return (table) => {
        const query = target.from(table);
        if (table !== 'games') return query;
        return new Proxy(query, {
          get(builder, method) {
            if (method !== 'upsert') return Reflect.get(builder, method);
            return (...args) => {
              builder.upsert(...args);
              return {
                select() { return this; },
                then(resolve, reject) {
                  return Promise.resolve({ data: null, error: { message: 'permission denied for table games' } })
                    .then(resolve, reject);
                },
              };
            };
          },
        });
      };
    },
  });
  const response = await call(admin, 'admin', '/catalog/sync', {
    method: 'POST', token, body: { games: [generatedCatalog[0]] },
  });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: 'The database request failed.',
    reason: 'Could not sync catalog games: 8 Ball Pool (8-ball-pool-online) permission denied for table games',
  });
  db = database;
});

test('catalog sync succeeds when its secondary activity log is unavailable', async () => {
  db = createDb();
  const { body: { token } } = await signIn();
  const database = db;
  db = new Proxy(database, {
    get(target, property) {
      if (property !== 'from') return Reflect.get(target, property);
      return (table) => {
        const query = target.from(table);
        if (table !== 'activity') return query;
        return new Proxy(query, {
          get(builder, method) {
            if (method !== 'insert') return Reflect.get(builder, method);
            return () => ({
              then(resolve, reject) {
                return Promise.resolve({ data: null, error: { message: 'activity table unavailable' } })
                  .then(resolve, reject);
              },
            });
          },
        });
      };
    },
  });
  const response = await call(admin, 'admin', '/catalog/sync', {
    method: 'POST', token, body: { games: [generatedCatalog[0]] },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    synced: 1,
    warning: 'Games were synced, but the activity log could not be updated.',
  });
  assert.equal(database.tables.games.some((entry) => entry.id === generatedCatalog[0].id), true);
  db = database;
});

test('acquisition queue preserves evidence, approval states, and external-only restrictions', async () => {
  db = createDb();
  const { body: { token } } = await signIn();
  const created = await call(jobs, 'jobs', '/acquisitions', {
    method: 'POST',
    token,
    body: {
      gameId: 'new-game',
      title: 'New Game',
      action: 'acquire',
      acquisitionStatus: 'unverified',
      evidence: [{ kind: 'source', label: 'Source page', url: 'https://example.com/game' }],
    },
  });
  assert.equal(created.status, 202);
  const item = await created.json();
  assert.equal(item.state, 'proposed');
  assert.equal(item.approvalState, 'not-requested');

  for (const state of ['source-review', 'acquiring', 'awaiting-evidence', 'awaiting-approval']) {
    const response = await call(jobs, 'jobs', `/acquisitions/${item.id}`, { method: 'PATCH', token, body: { state } });
    assert.equal(response.status, 200);
  }
  const approved = await call(jobs, 'jobs', `/acquisitions/${item.id}`, { method: 'PATCH', token, body: { state: 'approved' } });
  assert.equal(approved.status, 200);
  assert.equal((await approved.json()).approvalState, 'approved');

  const external = await call(jobs, 'jobs', '/acquisitions', {
    method: 'POST', token,
    body: { gameId: 'external-game', title: 'External Game', acquisitionStatus: 'external-only' },
  });
  const externalItem = await external.json();
  for (const state of ['source-review', 'acquiring', 'awaiting-evidence', 'awaiting-approval']) {
    await call(jobs, 'jobs', `/acquisitions/${externalItem.id}`, { method: 'PATCH', token, body: { state } });
  }
  const externalApproval = await call(jobs, 'jobs', `/acquisitions/${externalItem.id}`, { method: 'PATCH', token, body: { state: 'approved' } });
  assert.equal(externalApproval.status, 400);
});

test('activity is trimmed to 100 rows', async () => {
  db = createDb({ games: [game('alpha')] });
  const { body: { token } } = await signIn();
  for (let index = 0; index < 105; index += 1) await call(admin, 'admin', '/games/alpha/publish', { method: 'POST', token, body: { published: true } });
  assert.equal(db.tables.activity.length, 100);
});

test('admin feedback review updates statuses and notes', async () => {
  const id = 'a'.repeat(32);
  db = createDb({ feedback: [{ id, type: 'suggestion', game_id: null, message: 'Hi', device_info: {}, status: 'new', admin_notes: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }] });
  const { body: { token } } = await signIn();
  const list = await (await call(admin, 'admin', '/feedback', { token })).json();
  assert.equal(list[0].message, 'Hi');
  assert.equal((await call(admin, 'admin', `/feedback/${id}/status`, { method: 'PATCH', token, body: { status: 'seen' } })).status, 200);
  assert.equal((await call(admin, 'admin', `/feedback/${id}/notes`, { method: 'PATCH', token, body: { adminNotes: ' note ' } })).status, 200);
  assert.equal(db.tables.feedback[0].status, 'seen');
  assert.equal(db.tables.feedback[0].admin_notes, 'note');
  assert.equal((await call(admin, 'admin', '/feedback/bulk', { method: 'POST', token, body: { ids: [id], status: 'archived' } })).status, 200);
  assert.equal(db.tables.feedback[0].status, 'archived');
  assert.equal((await call(admin, 'admin', `/feedback/${'b'.repeat(32)}/status`, { method: 'PATCH', token, body: { status: 'seen' } })).status, 404);
});

test('roadmap is public without internal notes and admin-managed', async () => {
  db = createDb({ roadmap: [{ id: 'octo-nexus', title: 'Nexus', description: 'd', status: 'planned', category: 'c', priority: 'high', internal_notes: 'secret', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }] });
  const publicList = await (await call(roadmap, 'roadmap', '')).json();
  assert.equal('internalNotes' in publicList[0], false);
  const { body: { token } } = await signIn();
  assert.equal((await (await call(roadmap, 'roadmap', '', { token })).json())[0].internalNotes, 'secret');
  const created = await call(roadmap, 'roadmap', '', { method: 'POST', token, body: { title: 'New idea', priority: 'low' } });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.equal((await call(roadmap, 'roadmap', `/${id}`, { method: 'PATCH', token, body: { status: 'in-progress' } })).status, 200);
  assert.equal((await call(roadmap, 'roadmap', `/${id}`, { method: 'PATCH', token, body: { status: 'bogus' } })).status, 400);
  assert.equal((await call(roadmap, 'roadmap', '/octo-nexus', { method: 'DELETE', token })).status, 200);
  assert.equal(db.tables.roadmap.some((row) => row.id === 'octo-nexus'), false);
});

test('proposals can be created, listed and dismissed; approval needs GitHub credentials', async () => {
  db = createDb();
  const { body: { token } } = await signIn();
  const manifest = { launch: 'Octo-Industries/New/index.html' };
  const created = await call(proposals, 'proposals', '', {
    method: 'POST', token, body: { kind: 'game', title: 'Add New game', summary: 'Registers the new game.', manifestPath: 'Octo-Industries/New/game.json', manifest },
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.equal((await call(proposals, 'proposals', '', { method: 'POST', token, body: { kind: 'code', title: 'Bad path', summary: 'Touch a secret', diff: '--- a/.env\n+++ b/.env' } })).status, 400);
  assert.equal((await call(proposals, 'proposals', `/${id}/approve`, { method: 'POST', token })).status, 503);
  assert.equal((await (await call(proposals, 'proposals', '', { token })).json()).length, 1);
  const dismissed = await call(proposals, 'proposals', `/${id}/dismiss`, { method: 'POST', token });
  assert.equal((await dismissed.json()).status, 'dismissed');
  assert.equal((await call(proposals, 'proposals', `/${id}/dismiss`, { method: 'POST', token })).status, 409);
});

test('inquiry tickets: users track replies with an access token and admins manage the thread', async () => {
  db = createDb({
    games: [game('alpha')], feedback_conversations: [], feedback_activity: [],
  });
  const created = await call(feedback, 'feedback', '', { method: 'POST', body: { type: 'suggestion', message: 'Add co-op' } });
  assert.equal(created.status, 201);
  const { ticketId, accessToken } = await created.json();
  assert.match(accessToken, /^[a-f\d]{64}$/);
  assert.notEqual(db.tables.feedback[0].access_token_hash, accessToken);
  const headers = { 'x-ticket-access-token': accessToken };
  assert.equal((await call(feedback, 'feedback', `/tickets/${ticketId}`, { headers: { 'x-ticket-access-token': 'f'.repeat(64) } })).status, 404);
  assert.equal((await call(feedback, 'feedback', `/tickets/${ticketId}`)).status, 401);
  const view = await (await call(feedback, 'feedback', `/tickets/${ticketId}`, { headers })).json();
  assert.equal(view.conversation.length, 1);
  assert.equal('adminNotes' in view, false);

  const { body: { token } } = await signIn();
  assert.equal((await call(admin, 'admin', `/feedback/${ticketId}/status`, {
    method: 'PATCH', token, body: { status: 'awaiting_user' },
  })).status, 200);
  const reply = await call(admin, 'admin', `/feedback/${ticketId}/reply`, { method: 'POST', token, body: { message: 'Thanks!' } });
  assert.equal(reply.status, 201);
  assert.equal(db.tables.feedback[0].status, 'awaiting_user_reply');
  assert.equal((await call(admin, 'admin', `/feedback/${ticketId}/priority`, { method: 'PATCH', token, body: { priority: 'high' } })).status, 200);
  assert.equal((await call(admin, 'admin', `/feedback/${ticketId}/priority`, { method: 'PATCH', token, body: { priority: 'x' } })).status, 400);
  const userReply = await call(feedback, 'feedback', `/tickets/${ticketId}/messages`, { method: 'POST', headers, body: { message: 'Great' } });
  assert.equal(userReply.status, 201);
  const thread = await (await call(admin, 'admin', `/feedback/${ticketId}/conversation`, { token })).json();
  assert.deepEqual(thread.conversation.map((entry) => entry.author), ['user', 'admin', 'user']);
  assert.equal((await call(admin, 'admin', `/feedback/${ticketId}/archive`, { method: 'POST', token })).status, 200);
  assert.equal((await call(feedback, 'feedback', `/tickets/${ticketId}/messages`, { method: 'POST', headers, body: { message: 'Hi' } })).status, 409);
  assert.equal((await call(admin, 'admin', `/feedback/${ticketId}`, { method: 'DELETE', token })).status, 200);
  assert.deepEqual(await (await call(admin, 'admin', '/feedback', { token })).json(), []);
  assert.equal((await call(feedback, 'feedback', `/tickets/${ticketId}`, { headers })).status, 404);
});

test('roadmap supports the full status set, bulk updates, and hides released items publicly', async () => {
  const row = (id, status) => ({ id, title: id, description: 'd', status, category: 'platform', priority: 'normal', internal_notes: '', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' });
  db = createDb({ roadmap: [row('a', 'planned'), row('b', 'idea'), row('c', 'released')] });
  assert.deepEqual((await (await call(roadmap, 'roadmap', '')).json()).map((item) => item.id).sort(), ['a', 'b']);
  const { body: { token } } = await signIn();
  assert.equal((await call(roadmap, 'roadmap', '/bulk', { method: 'POST', token, body: { ids: ['a', 'b'], status: 'testing' } })).status, 200);
  assert.deepEqual(db.tables.roadmap.map((item) => item.status), ['testing', 'testing', 'released']);
  assert.equal((await call(roadmap, 'roadmap', '/bulk', { method: 'POST', token, body: { ids: ['a'], status: 'nope' } })).status, 400);
  const dashboard = await (await call(admin, 'admin', '/dashboard', { token })).json();
  assert.equal(dashboard.roadmap.length, 3);
});

test('game inspector requires admin, validates URLs and never fetches private hosts', async () => {
  db = createDb();
  assert.equal((await call(admin, 'admin', '/analyze', { method: 'POST', body: { url: 'https://example.com' } })).status, 401);
  const { body: { token } } = await signIn();
  assert.equal((await call(admin, 'admin', '/analyze', { method: 'POST', token, body: { url: 42 } })).status, 400);
  assert.equal((await call(admin, 'admin', '/analyze', { method: 'POST', token, body: { url: 'http://169.254.169.254/' } })).status, 400);
});

test('password hash secret tolerates a pasted NAME=value line and quotes', async () => {
  const { parsePasswordHash } = await import('./auth.js');
  const value = env.OCTO_ADMIN_PASSWORD_HASH;
  assert.ok(parsePasswordHash(value));
  assert.ok(parsePasswordHash(`OCTO_ADMIN_PASSWORD_HASH=${value}`));
  assert.ok(parsePasswordHash(` "${value}" \n`));
  assert.ok(parsePasswordHash(value.replace('$10000$', '$500000$')));
  assert.equal(parsePasswordHash(value.replace('$10000$', '$500001$')), null);
  assert.equal(parsePasswordHash(value.replace('pbkdf2$', () => 'pbkdf2$$')), null);
  assert.equal(parsePasswordHash('pbkdf2$'), null);
});

test('password hash diagnostic names the failed check without leaking the secret', async () => {
  const { describePasswordHashProblem } = await import('./auth.js');
  const salt = 'a'.repeat(32);
  const hash = 'b'.repeat(128);
  assert.equal(describePasswordHashProblem('').code, 'value_missing');
  assert.equal(describePasswordHashProblem(`pbkdf2${'$'}120000${'$'}${salt}`).code, 'part_count_invalid');
  assert.equal(describePasswordHashProblem(`pbkdf2${'$'}12${'$'}${salt}${'$'}${hash}`).code, 'iterations_invalid');
  assert.equal(describePasswordHashProblem(`pbkdf2${'$'}120000${'$'}${salt}a${'$'}${hash}`).code, 'salt_length_invalid');
  assert.equal(describePasswordHashProblem(`pbkdf2${'$'}120000${'$'}${'A'.repeat(32)}${'$'}${hash}`).code, 'salt_characters_invalid');
  assert.equal(describePasswordHashProblem(`pbkdf2${'$'}120000${'$'}${salt}${'$'}${hash.slice(1)}`).code, 'hash_length_invalid');
  assert.equal(describePasswordHashProblem(`pbkdf2${'$'}120000${'$'}${salt}${'$'}${'G'.repeat(128)}`).code, 'hash_characters_invalid');
});

test('password hash secret tolerates line breaks and zero-width characters inside the value', async () => {
  const { parsePasswordHash } = await import('./auth.js');
  const salt = 'a'.repeat(32);
  const hash = 'b'.repeat(128);
  const value = `pbkdf2${'$'}120000${'$'}${salt}${'$'}${hash}`;
  assert.ok(parsePasswordHash(`${value.slice(0, 20)}\n${value.slice(20, 60)}\u200b${value.slice(60)}\r\n`));
  assert.equal(parsePasswordHash(`pbkdf2${'$'}120000${'$'}${salt}a${'$'}${hash}`), null);
});

test('repeated catalog sync never resets published metadata on the conflicting row', async () => {
  db = createDb(); const { body: { token } } = await signIn();
  const input = { ...generatedCatalog[0], title: 'Source title' };
  await call(admin, 'admin', '/catalog/sync', { method: 'POST', token, body: { games: [input] } });
  Object.assign(db.tables.games[0], { title: 'Curated title', status: 'published', offline_ready: true });
  await call(admin, 'admin', '/catalog/sync', { method: 'POST', token, body: { games: [input] } });
  assert.equal(db.tables.games[0].title, 'Curated title'); assert.equal(db.tables.games[0].status, 'published'); assert.equal(db.tables.games[0].offline_ready, true);
});
test('feedback bulk reports actual rows and excludes deleted records', async () => {
  const ids = ['a', 'b', 'c'].map((value) => value.repeat(32));
  db = createDb({ feedback: [{ id: ids[0], status: 'new' }, { id: ids[1], status: 'new', deleted_at: '2026-01-01' }] });
  const { body: { token } } = await signIn();
  const response = await call(admin, 'admin', '/feedback/bulk', { method: 'POST', token, body: { ids, status: 'closed' } });
  const result = await response.json(); assert.equal(result.updated, 1); assert.deepEqual(result.updatedIds, [ids[0]]); assert.deepEqual(result.failedIds, ids.slice(1));
  assert.equal(db.tables.feedback[1].status, 'new');
  assert.equal((await call(admin, 'admin', '/feedback/bulk', { method: 'POST', token, body: { ids, archived: 'false' } })).status, 400);
});
test('dashboard reads and ticket diagnostics do not change inquiry states or catalog records', async () => {
  const id = 'd'.repeat(32); db = createDb({ games: [game('safe')], feedback: [{ id, status: 'new', message: 'Issue', created_at: '2026-01-01' }] });
  const { body: { token } } = await signIn(); const before = structuredClone(db.tables.feedback);
  await call(admin, 'admin', '/dashboard', { token }); await call(admin, 'admin', `/feedback/${id}/conversation`, { token });
  assert.deepEqual(db.tables.feedback, before); assert.equal(db.tables.games.length, 1);
});
test('failed secondary ticket audit is disclosed without misreporting a committed archive', async () => {
  const id = 'e'.repeat(32); db = createDb({ feedback: [{ id, status: 'new' }] }); const { body: { token } } = await signIn();
  const from = db.from; db.from = (name) => name === 'feedback_activity' ? { insert: async () => ({ data: null, error: { code: '42P01' } }) } : from(name);
  const response = await call(admin, 'admin', `/feedback/${id}/archive`, { method: 'POST', token });
  assert.equal(response.status, 200); assert.match((await response.json()).warning, /audit/); assert.ok(db.tables.feedback[0].archived_at);
});

test('stale metadata edits fail with conflict without overwriting newer data', async () => {
  db = createDb({ games: [game('alpha')] }); const { body: { token } } = await signIn();
  const response = await call(admin, 'admin', '/games/alpha', { method: 'PATCH', token, headers: { 'x-record-version': '2025-01-01T00:00:00Z' }, body: { title: 'Stale title' } });
  assert.equal(response.status, 409); assert.equal(db.tables.games[0].title, 'ALPHA');
  const current = await call(admin, 'admin', '/games/alpha', { method: 'PATCH', token, headers: { 'x-record-version': db.tables.games[0].updated_at }, body: { title: 'New title' } });
  assert.equal(current.status, 200); assert.equal(db.tables.games[0].title, 'New title');
});

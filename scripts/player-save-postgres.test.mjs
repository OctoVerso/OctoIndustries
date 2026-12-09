import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHmac, randomUUID, webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createCloudSaveService } from '../Octo-Industries/BehindTheScenes/hub/cloud-saves.mjs';

const execFileAsync = promisify(execFile);
const databaseContainer = 'octo-preview-db';
const config = await execFileAsync('docker', [
  'ps', '--filter', `name=^/${databaseContainer}$`, '--format', '{{.Names}}',
]).catch(() => ({ stdout: '' }));
const previewDatabaseAvailable = config.stdout.trim() === databaseContainer;
const previewEnv = await readFile(new URL('../supabase/.env.preview.local', import.meta.url), 'utf8').catch(() => '');
const localJwtSecret = Object.fromEntries(previewEnv.split(/\r?\n/)
  .map((line) => line.match(/^([A-Z_]+)=(.*)$/))
  .filter(Boolean)
  .map(([, key, value]) => [key, value])).POSTGREST_JWT_SECRET;

function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function psql(sql, { expectFailure = false } = {}) {
  try {
    const { stdout } = await execFileAsync('docker', [
      'exec', '-i', databaseContainer,
      'psql', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
      '-U', 'postgres', '-d', 'postgres', '-c', sql,
    ]);
    if (expectFailure) assert.fail('Expected the database request to be rejected.');
    return stdout.trim();
  } catch (error) {
    if (expectFailure) return error;
    throw new Error(`Local PostgreSQL save test failed: ${error.stderr || error.message}`);
  }
}

function saveSql(userId, slotId, payload, operationId = randomUUID(), expectedRevision = 'null') {
  return `
    set request.jwt.claim.sub = ${sqlLiteral(userId)};
    select public.merge_player_save(
      'b-cubed', ${sqlLiteral(slotId)}, 1, ${sqlLiteral(JSON.stringify(payload))}::jsonb,
      ${sqlLiteral(`sha256-${'0'.repeat(64)}`)}, ${sqlLiteral(operationId)}::uuid, ${expectedRevision}
    );
  `;
}

function payload(entries = {}) {
  const times = Array(30).fill(-1);
  for (const [index, time] of Object.entries(entries)) times[Number(index)] = time;
  return { format: 'b-cubed-save', times };
}

function rpcResult(output) {
  return JSON.parse(output.trim().split(/\r?\n/).at(-1));
}

function syntheticJwt(userId) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    role: 'authenticated',
    sub: userId,
    iss: 'octo-local-preview',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 60,
  })}`;
  return `${unsigned}.${createHmac('sha256', localJwtSecret).update(unsigned).digest('base64url')}`;
}

test('local PostgreSQL merge is atomic, isolated, strictly validated, and idempotent', {
  skip: !previewDatabaseAvailable && 'The isolated octo-preview-db container is not running.',
}, async () => {
  const userA = randomUUID();
  const userB = randomUUID();
  const opA = randomUUID();
  const opB = randomUUID();
  await psql(`insert into auth.users(id) values ('${userA}'), ('${userB}');`);
  try {
    const firstWrites = await Promise.all([
      psql(saveSql(userA, 'default', payload({ 0: 12 }), opA)),
      psql(saveSql(userA, 'default', payload({ 1: 9 }), opB)),
    ]);
    assert.equal(firstWrites.length, 2);
    for (const result of firstWrites) assert.doesNotThrow(() => rpcResult(result));

    const concurrentSlots = await Promise.all([
      psql(saveSql(userA, 'slot_a', payload({ 2: 15 }))),
      psql(saveSql(userA, 'slot_b', payload({ 3: 14 }))),
    ]);
    assert.equal(concurrentSlots.length, 2);
    for (const result of concurrentSlots) assert.doesNotThrow(() => rpcResult(result));

    const canonical = JSON.parse(await psql(`
      select jsonb_build_object(
        'payload', payload,
        'payloadHash', payload_hash,
        'revision', revision
      )
      from public.player_game_saves
      where user_id = '${userA}' and game_id = 'b-cubed' and slot_id = 'default';
    `));
    assert.equal(canonical.payload.times[0], 12);
    assert.equal(canonical.payload.times[1], 9);
    assert.equal(canonical.revision, 2);
    const storedHash = `sha256-${await psql(`select encode(sha256(convert_to(${sqlLiteral(JSON.stringify(canonical.payload))}::jsonb::text,'UTF8')),'hex');`)}`;
    assert.equal(canonical.payloadHash, storedHash);
    for (const incoming of [payload({ 0: 12 }), payload({ 1: 9 })]) {
      const incomingHash = `sha256-${await psql(`select encode(sha256(convert_to(${sqlLiteral(JSON.stringify(incoming))}::jsonb::text,'UTF8')),'hex');`)}`;
      assert.notEqual(canonical.payloadHash, incomingHash);
    }

    const noOp = rpcResult(await psql(saveSql(userA, 'default', canonical.payload)));
    assert.equal(noOp.unchanged, true);
    assert.equal(noOp.revision, 2);
    assert.equal(await psql(`select count(*) from public.player_save_revisions where user_id='${userA}' and slot_id='default';`), '1');

    const repeatedOperation = randomUUID();
    const firstRetry = rpcResult(await psql(saveSql(userA, 'default', canonical.payload, repeatedOperation)));
    const secondRetry = rpcResult(await psql(saveSql(userA, 'default', canonical.payload, repeatedOperation)));
    assert.equal(firstRetry.revision, secondRetry.revision);
    assert.equal(secondRetry.idempotent, true);

    await psql(saveSql(userA, 'default', payload({ 0: 3 }), repeatedOperation), { expectFailure: true });
    await psql(saveSql(userA, 'default', payload({ 0: 3 }), randomUUID(), '999'), { expectFailure: true });
    await psql(saveSql(userA, 'default', payload({ 4: 1.5 })), { expectFailure: true });
    await psql(saveSql(userA, 'default', { ...payload(), extra: true }), { expectFailure: true });
    await psql(saveSql(userA, `${'x'.repeat(65)}`, payload()), { expectFailure: true });

    await psql(saveSql(userB, 'default', payload({ 0: 4 })));
    const userAVisible = await psql(`
      set role authenticated;
      set request.jwt.claim.sub = '${userA}';
      select count(*) from public.player_game_saves where game_id='b-cubed';
      reset role;
    `);
    const userBVisible = await psql(`
      set role authenticated;
      set request.jwt.claim.sub = '${userB}';
      select count(*) from public.player_game_saves where game_id='b-cubed';
      reset role;
    `);
    assert.equal(userAVisible.split(/\r?\n/).findLast((line) => /^\d+$/.test(line)), '3');
    assert.equal(userBVisible.split(/\r?\n/).findLast((line) => /^\d+$/.test(line)), '1');

    if (localJwtSecret) {
      const localCloudConfig = { supabaseUrl: 'http://127.0.0.1:54323', anonKey: 'local-preview-only' };
      for (const [userId, token] of [[userA, syntheticJwt(userA)], [userB, syntheticJwt(userB)]]) {
        const auth = { getSession: () => ({ accessToken: token, user: { id: userId } }) };
        const cloud = createCloudSaveService(localCloudConfig, auth, {
          storage: {
            getItem: () => null,
            setItem: () => {},
            removeItem: () => {},
          },
          fetchImpl: (url, options) => fetch(
            String(url).replace('http://127.0.0.1:54323/rest/v1', 'http://127.0.0.1:54323'),
            options,
          ),
          cryptoObject: webcrypto,
          indexedDBRef: null,
        });
        const save = await cloud.save('b-cubed', 'api-slot', payload({ 5: userId === userA ? 18 : 6 }));
        assert.equal(save.status, 'synced', save.error?.message);
        const loaded = await cloud.loadSave('b-cubed', 'api-slot');
        assert.equal(loaded.payload.times[5], userId === userA ? 18 : 6);
      }
    }
  } finally {
    await psql(`delete from auth.users where id in ('${userA}', '${userB}');`);
  }
});

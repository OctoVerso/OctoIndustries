import { createHmac, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { completeBcubeLevel } from './bcubed-gameplay.mjs';

const previewEnv = await readFile(new URL('../supabase/.env.preview.local', import.meta.url), 'utf8').catch(() => '');
const localJwtSecret = Object.fromEntries(previewEnv.split(/\r?\n/)
  .map((line) => line.match(/^([A-Z_]+)=(.*)$/))
  .filter(Boolean)
  .map(([, key, value]) => [key, value])).POSTGREST_JWT_SECRET;
const runLocalPostgres = process.env.OCTO_E2E_LOCAL_POSTGRES === '1' && Boolean(localJwtSecret);

function makeJwt(userId) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    role: 'authenticated',
    sub: userId,
    iss: 'octo-local-preview',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}`;
  return `${unsigned}.${createHmac('sha256', localJwtSecret).update(unsigned).digest('base64url')}`;
}

function runPsql(sql) {
  return execFileSync('docker', [
    'exec', '-i', 'octo-preview-db',
    'psql', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
    '-U', 'postgres', '-d', 'postgres', '-c', sql,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function fulfillCors(route, response) {
  const headers = response.headers();
  await route.fulfill({
    status: response.status(),
    headers: {
      ...headers,
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'apikey,authorization,content-type,accept',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    },
    body: await response.body(),
  });
}

test('real B-Cubed win syncs through local PostgREST and restores into the game runtime', {
  skip: !runLocalPostgres && 'Set OCTO_E2E_LOCAL_POSTGRES=1 with the isolated local preview running.',
}, async ({ page }) => {
  const userId = randomUUID();
  runPsql(`insert into auth.users(id) values ('${userId}');`);
  const accessToken = makeJwt(userId);
  try {
    await page.addInitScript(({ userId: id, token }) => {
      localStorage.setItem('octo-industries.customer-session', JSON.stringify({
        accessToken: token,
        refreshToken: 'synthetic-local-preview-only',
        expiresAt: Date.now() + 3_600_000,
        user: { id, email: 'synthetic-local@example.test' },
      }));
      window.OCTO_CONFIG = {
        supabaseUrl: 'http://127.0.0.1:54323',
        anonKey: 'local-preview-only',
        customerCloudSync: true,
        functionsUrl: '',
      };
    }, { userId, token: accessToken });

    await page.route('http://127.0.0.1:54323/auth/v1/user', (route) => {
      if (route.request().method() === 'OPTIONS') {
        return route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-headers': 'apikey,authorization,content-type,accept',
            'access-control-allow-methods': 'GET,POST,OPTIONS',
          },
        });
      }
      return route.fulfill({ json: { id: userId, email: 'synthetic-local@example.test' } });
    });
    await page.route('http://127.0.0.1:54323/rest/v1/**', (route) => {
      if (route.request().method() === 'OPTIONS') {
        return route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-headers': 'apikey,authorization,content-type,accept',
            'access-control-allow-methods': 'GET,POST,OPTIONS',
          },
        });
      }
      const requestUrl = new URL(route.request().url());
      const upstreamUrl = `http://127.0.0.1:54323${requestUrl.pathname.replace('/rest/v1', '')}${requestUrl.search}`;
      return route.fetch({ url: upstreamUrl }).then((response) => fulfillCors(route, response));
    });

    await page.goto('/Octo-Industries/B-Cubed/');
    await expect.poll(() => page.evaluate(() => window.__OCTO_BCUBED_STORAGE_ISOLATED__)).toBe(true);
    await completeBcubeLevel(page);
    await expect(page.locator('#octo-cloud-save-status')).toContainText('synced', { timeout: 15_000 });

    const stored = JSON.parse(runPsql(`
      select jsonb_build_object('payload', payload, 'revision', revision)
      from public.player_game_saves
      where user_id = '${userId}' and game_id = 'b-cubed' and slot_id = 'default';
    `));
    expect(stored.payload.times[0]).toBeGreaterThanOrEqual(0);
    expect(stored.revision).toBe(1);

    await page.evaluate(async (id) => {
      const frame = document.createElement('iframe');
      frame.src = '/Octo-Industries/branding/favicon.svg';
      document.body.append(frame);
      await new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
      const nativeStorage = frame.contentWindow.localStorage;
      nativeStorage.removeItem(`octo.bcubed.save:account:${id}:BCubed.times`);
      nativeStorage.removeItem(`octo.bcubed.snapshot:account:${id}`);
      frame.remove();
    }, userId);
    await page.reload();
    await expect.poll(() => page.evaluate(() => window.OctoBCubedSave?.capture()?.[0]))
      .toBe(stored.payload.times[0]);
    expect(runPsql(`
      select count(*) from public.player_game_saves
      where user_id = '${userId}' and game_id = 'b-cubed' and slot_id = 'default';
    `)).toBe('1');
  } finally {
    runPsql(`delete from auth.users where id = '${userId}';`);
  }
});

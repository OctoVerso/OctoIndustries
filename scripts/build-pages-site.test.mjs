import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const buildScript = fileURLToPath(new URL('./build-pages-site.mjs', import.meta.url));

test('requested customer cloud sync fails closed without valid Supabase configuration', () => {
  for (const configuration of [
    { SUPABASE_FUNCTIONS_URL: '', SUPABASE_URL: '', SUPABASE_ANON_KEY: '' },
    {
      SUPABASE_FUNCTIONS_URL: 'https://example.supabase.co/functions/v1',
      SUPABASE_URL: '',
      SUPABASE_ANON_KEY: 'not-a-public-key',
    },
  ]) {
    const result = spawnSync(process.execPath, [buildScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...configuration,
        OCTO_CUSTOMER_CLOUD_SYNC: 'true',
      },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Customer cloud sync requires a valid Supabase URL and anon or publishable key/);
  }
});

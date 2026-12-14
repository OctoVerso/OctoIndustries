import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { completeBcubeLevel, waitForBcubeRuntime } from './bcubed-gameplay.mjs';

const catalogSource = await readFile(new URL('../Octo-Industries/BehindTheScenes/hub/catalog.js', import.meta.url), 'utf8');
const catalogMatch = /^window\.OCTO_GAMES = Object\.freeze\(([\s\S]*)\);\s*$/.exec(catalogSource);
if (!catalogMatch) throw new Error('Generated catalog has an invalid format.');
const generatedCatalog = JSON.parse(catalogMatch[1]);

test.beforeEach(async ({ page }) => {
  await page.route('**/functions/v1/catalog', (route) => route.fulfill({ json: generatedCatalog }));
  await page.route('**/functions/v1/roadmap', (route) => route.fulfill({ json: [] }));
});

test('homepage loads with catalog content and no loading placeholders', async ({ page }) => {
  const consoleErrors = [];
  const failedRequests = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('requestfailed', (request) => failedRequests.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText}`));

  await page.goto('/');
  await expect(page.locator('#game-grid .game-card').first()).toBeVisible();
  await expect(page.locator('#featured-title')).not.toHaveText('');
  await expect(page.locator('#overview-total')).not.toHaveText('0');
  await expect(page.locator('#dashboard-recently-added-list')).not.toContainText('Loading');
  await expect(page.locator('#trending-list')).not.toContainText('Loading');

  const loadingText = await page.locator('body').innerText();
  expect(loadingText).not.toContain('Loading…');
  expect(consoleErrors.filter((message) =>
    !message.includes('third-party')
    && !message.includes('Unable to load the public roadmap')
    && !message.includes('Unknown API path')
  )).toEqual([]);
  expect(failedRequests).toEqual([]);
});

test('customer account dialog keeps cloud sync disabled by default', async ({ page }) => {
  await page.route('**/functions/v1/catalog', (route) => route.fulfill({ json: generatedCatalog }));
  await page.route('**/functions/v1/roadmap', (route) => route.fulfill({ json: [] }));
  await page.goto('/');
  if (await page.locator('#menu-toggle').isVisible()) await page.locator('#menu-toggle').click();
  await page.locator('#account-open').click();
  await expect(page.locator('#account-dialog')).toBeVisible();
  await expect(page.locator('#account-email-input')).toBeVisible();
  await expect(page.locator('#account-status')).toContainText(/not configured|disabled|Cloud/i);
});

test('B-Cubed native saves remain isolated when customer accounts change', async ({ page }) => {
  await page.addInitScript(() => {
    if (window.top !== window) return;
    const legacy = new Array(30).fill(-1);
    legacy[4] = 33;
    localStorage.setItem('BCubed.times', JSON.stringify(legacy));
  });
  await page.goto('/Octo-Industries/B-Cubed/');
  await expect.poll(() => page.evaluate(() => window.__OCTO_BCUBED_STORAGE_ISOLATED__)).toBe(true);
  await waitForBcubeRuntime(page);

  const result = await page.evaluate(async () => {
    function setAccount(id) {
      localStorage.setItem('octo-industries.customer-session', JSON.stringify({
        accessToken: `simulated-${id}`,
        refreshToken: `simulated-refresh-${id}`,
        user: { id },
      }));
    }
    function times(level, value) {
      const progress = new Array(30).fill(-1);
      progress[level] = value;
      return JSON.stringify(progress);
    }

    let saveChanges = 0;
    window.addEventListener('bcubed:local-save-change', () => { saveChanges += 1; });
    setAccount('account-a');
    localStorage.setItem('BCubed.times', times(0, 12));
    localStorage.setItem('BCubed.times', times(0, 12));
    setAccount('account-b');
    localStorage.setItem('BCubed.times', times(1, 8));
    setAccount('account-a');
    const accountA = JSON.parse(localStorage.getItem('BCubed.times'));
    setAccount('account-b');
    const accountB = JSON.parse(localStorage.getItem('BCubed.times'));
    localStorage.removeItem('octo-industries.customer-session');
    const guest = JSON.parse(localStorage.getItem('BCubed.times'));
    const rawStorageFrame = document.createElement('iframe');
    rawStorageFrame.src = '/Octo-Industries/branding/favicon.svg';
    document.body.append(rawStorageFrame);
    await new Promise((resolve) => rawStorageFrame.addEventListener('load', resolve, { once: true }));
    const nativeStorage = rawStorageFrame.contentWindow.localStorage;
    const rawKeys = Array.from({ length: nativeStorage.length }, (_, index) => nativeStorage.key(index));
    const unscopedSave = nativeStorage.getItem('BCubed.times');
    rawStorageFrame.remove();

    return {
      accountA: [accountA[0], accountA[1]],
      accountB: [accountB[0], accountB[1]],
      guest: [guest[0], guest[4]],
      unscopedSave,
      isolatedKeys: rawKeys
        .filter((key) => key?.startsWith('octo.bcubed.save:account:')),
      saveChanges,
      nativeProgressLoaded: window.OctoBCubedSave?.capture()?.[4],
    };
  });

  expect(result.accountA).toEqual([12, -1]);
  expect(result.accountB).toEqual([-1, 8]);
  expect(result.guest).toEqual([-1, 33]);
  expect(result.unscopedSave).toBeNull();
  expect(result.isolatedKeys).toEqual(expect.arrayContaining([
    expect.stringContaining('account:account-a:BCubed.times'),
    expect.stringContaining('account:account-b:BCubed.times'),
  ]));
  expect(result.saveChanges).toBe(2);
  expect(result.nativeProgressLoaded).toBe(33);
});

test('B-Cubed tabs reload the shared session without exposing the prior account save', async ({ page }) => {
  const saves = {
    'account-a': { format: 'b-cubed-save', times: [12, ...new Array(29).fill(-1)] },
    'account-b': { format: 'b-cubed-save', times: [-1, 8, ...new Array(28).fill(-1)] },
  };
  await page.context().route('https://mock-two-tab-saves.test/**', async (route) => {
    const url = new URL(route.request().url());
    const token = route.request().headers().authorization || '';
    const accountId = token.includes('account-b-token') ? 'account-b' : 'account-a';
    if (url.pathname === '/auth/v1/user') {
      return route.fulfill({ json: { id: accountId, email: `${accountId}@example.test` } });
    }
    if (url.pathname === '/rest/v1/player_game_saves') {
      return route.fulfill({ json: [{ payload: saves[accountId], revision: 1 }] });
    }
    if (url.pathname === '/rest/v1/rpc/merge_player_save') {
      const request = route.request().postDataJSON();
      saves[accountId] = request.p_payload;
      return route.fulfill({ json: { payload: request.p_payload, revision: 1 } });
    }
    return route.fulfill({ status: 404, json: { message: 'Unexpected two-tab test request.' } });
  });
  await page.addInitScript(() => {
    if (window.top !== window) return;
    localStorage.setItem('octo-industries.customer-session', JSON.stringify({
      accessToken: 'account-a-token',
      refreshToken: 'account-a-refresh',
      expiresAt: Date.now() + 600_000,
      user: { id: 'account-a' },
    }));
    window.OCTO_CONFIG = {
      supabaseUrl: 'https://mock-two-tab-saves.test',
      anonKey: 'mock-public-key',
      customerCloudSync: true,
      functionsUrl: '',
    };
  });
  await page.goto('/Octo-Industries/B-Cubed/');
  await waitForBcubeRuntime(page);
  await expect.poll(() => page.evaluate(() => window.OctoBCubedSave?.capture()?.[0])).toBe(12);

  const secondTab = await page.context().newPage();
  await secondTab.addInitScript(() => {
    if (window.top !== window) return;
    localStorage.setItem('octo-industries.customer-session', JSON.stringify({
      accessToken: 'account-b-token',
      refreshToken: 'account-b-refresh',
      expiresAt: Date.now() + 600_000,
      user: { id: 'account-b' },
    }));
    window.OCTO_CONFIG = {
      supabaseUrl: 'https://mock-two-tab-saves.test',
      anonKey: 'mock-public-key',
      customerCloudSync: true,
      functionsUrl: '',
    };
  });
  await secondTab.goto('/Octo-Industries/B-Cubed/');
  await waitForBcubeRuntime(secondTab);
  await expect.poll(() => secondTab.evaluate(() => window.OctoBCubedSave?.capture()?.[1])).toBe(8);
  await expect.poll(() => page.evaluate(() => window.OctoBCubedSave?.capture()?.[1])).toBe(8);

  const accountASave = await page.evaluate(() => JSON.parse(
    localStorage.getItem('octo.bcubed.save:account:account-a:BCubed.times'),
  ));
  expect(accountASave[0]).toBe(12);
  expect(accountASave[1]).toBe(-1);
  expect(await page.evaluate(() => window.OctoBCubedSave.capture()[0])).toBe(-1);
  await secondTab.close();
});

test('mocked B-Cubed sync requires guest import consent and suppresses restore feedback', async ({ page }) => {
  const uploaded = [];
  let cloudPayload = null;
  let guestImportPrompted = false;
  page.on('dialog', async (dialog) => {
    guestImportPrompted = dialog.type() === 'confirm';
    await dialog.dismiss();
  });
  await page.addInitScript(() => {
    localStorage.setItem('octo-industries.customer-session', JSON.stringify({
      accessToken: 'mock-access',
      refreshToken: 'mock-refresh',
      expiresAt: Date.now() + 600_000,
      user: { id: 'mock-account' },
    }));
    localStorage.setItem('octo.bcubed.snapshot:guest', JSON.stringify({
      format: 'b-cubed-save',
      times: [99, ...new Array(29).fill(-1)],
    }));
    window.OCTO_CONFIG = {
      supabaseUrl: 'https://mock-customer-auth.test',
      anonKey: 'mock-public-key',
      customerCloudSync: true,
      functionsUrl: '',
    };
  });
  await page.route('https://mock-customer-auth.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/auth/v1/user') {
      return route.fulfill({ json: { id: 'mock-account', email: 'mock@example.test' } });
    }
    if (url.pathname === '/rest/v1/player_game_saves') {
      return route.fulfill({ json: cloudPayload ? [{ payload: cloudPayload, revision: 1 }] : [] });
    }
    if (url.pathname === '/rest/v1/rpc/merge_player_save') {
      const request = route.request().postDataJSON();
      uploaded.push(request.p_payload);
      cloudPayload = request.p_payload;
      return route.fulfill({ json: { payload: request.p_payload, revision: 1 } });
    }
    return route.fulfill({ status: 404, json: { message: 'Unexpected local test request.' } });
  });

  await page.goto('/Octo-Industries/B-Cubed/');
  await expect.poll(() => guestImportPrompted).toBe(true);
  await expect(page.locator('#octo-cloud-save-status')).toContainText('Account save is isolated on this device.');
  expect(uploaded).toHaveLength(0);

  await completeBcubeLevel(page);
  await expect(page.locator('#octo-cloud-save-status')).toContainText('synced');
  await expect.poll(() => uploaded.length).toBe(1);
  expect(uploaded).toHaveLength(1);
  expect(uploaded[0].times[0]).toBeGreaterThanOrEqual(0);

  await page.evaluate(async () => {
    const frame = document.createElement('iframe');
    frame.src = '/Octo-Industries/branding/favicon.svg';
    document.body.append(frame);
    await new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
    const nativeStorage = frame.contentWindow.localStorage;
    nativeStorage.removeItem('octo.bcubed.save:account:mock-account:BCubed.times');
    nativeStorage.removeItem('octo.bcubed.snapshot:account:mock-account');
    frame.remove();
  });
  await page.reload();
  await expect.poll(() => page.evaluate(() => window.OctoBCubedSave?.capture()?.[0])).toBe(uploaded[0].times[0]);
  await expect(page.locator('#octo-cloud-save-status')).toContainText('Account save is isolated on this device.');
  expect(uploaded).toHaveLength(1);
});

test('IndexedDB save queue survives a reload and retries the same operation', async ({ page }) => {
  const attempts = [];
  let online = false;
  await page.addInitScript(() => {
    localStorage.setItem('octo-industries.customer-session', JSON.stringify({
      accessToken: 'offline-test-access',
      refreshToken: 'offline-test-refresh',
      expiresAt: Date.now() + 600_000,
      user: { id: 'offline-test-account' },
    }));
    window.OCTO_CONFIG = {
      supabaseUrl: 'https://mock-offline-save.test',
      anonKey: 'mock-public-key',
      customerCloudSync: true,
      functionsUrl: '',
    };
  });
  await page.route('https://mock-offline-save.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/auth/v1/user') {
      return route.fulfill({ json: { id: 'offline-test-account', email: 'offline@example.test' } });
    }
    if (url.pathname === '/rest/v1/player_game_saves') return route.fulfill({ json: [] });
    if (url.pathname === '/rest/v1/rpc/merge_player_save') {
      const request = route.request().postDataJSON();
      attempts.push(request);
      if (!online) return route.fulfill({ status: 503, json: { message: 'Simulated network interruption.' } });
      return route.fulfill({ json: { payload: request.p_payload, revision: 1 } });
    }
    return route.fulfill({ status: 404, json: { message: 'Unexpected offline test request.' } });
  });

  async function queuedOperations() {
    return page.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('octo-industries-cloud-queue', 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const transaction = request.result.transaction('operations', 'readonly');
        const entries = transaction.objectStore('operations').getAll();
        entries.onsuccess = () => resolve(entries.result);
        entries.onerror = () => reject(entries.error);
      };
    }));
  }

  await page.goto('/Octo-Industries/B-Cubed/');
  await completeBcubeLevel(page);
  await expect(page.locator('#octo-cloud-save-status')).toContainText('pending', { timeout: 15_000 });
  await expect.poll(() => attempts.length).toBe(1);
  const originalOperationId = attempts[0].p_operation_id;
  expect((await queuedOperations()).some((entry) => entry.operationId === originalOperationId)).toBe(true);

  await page.reload();
  await expect(page.locator('#octo-cloud-save-status')).toContainText('pending', { timeout: 15_000 });
  expect((await queuedOperations()).some((entry) => entry.operationId === originalOperationId)).toBe(true);

  online = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(async () => (await queuedOperations()).length).toBe(0);
  expect(attempts.filter((entry) => entry.p_operation_id === originalOperationId).length).toBeGreaterThanOrEqual(2);
});

test('external-only games are labeled unavailable and never load external game pages', async ({ page }) => {
  const unavailableGames = generatedCatalog.filter((game) => ['tiny-fishing', 'krillion', 'turball'].includes(game.id));
  const externalRequests = [];
  expect(unavailableGames).toHaveLength(3);
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!['127.0.0.1', 'localhost'].includes(url.hostname) && !['data:', 'blob:'].includes(url.protocol)) {
      externalRequests.push(url.href);
    }
  });
  await page.route('**/functions/v1/catalog', (route) => route.fulfill({ json: unavailableGames }));
  await page.route('**/functions/v1/roadmap', (route) => route.fulfill({ json: [] }));

  for (const game of unavailableGames) {
    await page.goto('/#games');
    const card = page.locator(`#game-grid .game-card[data-game-id="${game.id}"]`);
    await expect(card.locator('.art-live')).toContainText('UNAVAILABLE');
    await expect(card.locator('.play-link')).toHaveText(/INFO/);
    await expect(card.locator('[data-launch-id]')).toHaveCount(0);
    await card.locator('.play-link').click();
    await expect(page.locator('body')).toContainText(/GAME UNAVAILABLE|not playable yet/i);
    await expect(page.locator('iframe')).toHaveCount(0);
  }
  expect(externalRequests).toEqual([]);
});

test('public hub only renders games returned by the published catalog', async ({ page }) => {
  const publishedGames = generatedCatalog.slice(0, 2);
  await page.route('**/functions/v1/catalog', (route) => route.fulfill({ json: publishedGames }));
  await page.route('**/functions/v1/roadmap', (route) => route.fulfill({ json: [] }));

  await page.goto('/');
  await expect(page.locator('#game-grid .game-card')).toHaveCount(publishedGames.length);
  expect(await page.locator('#game-grid .game-card h3').allTextContents())
    .toEqual(publishedGames.map((game) => game.title));
});

test('an empty published catalog does not fall back to generated games', async ({ page }) => {
  await page.route('**/functions/v1/catalog', (route) => route.fulfill({ json: [] }));
  await page.route('**/functions/v1/roadmap', (route) => route.fulfill({ json: [] }));

  await page.goto('/');
  await expect(page.locator('#empty-state h3')).toHaveText('No games are currently published.');
  await expect(page.locator('#game-grid .game-card')).toHaveCount(0);
});

test('an unavailable public catalog does not expose generated games', async ({ page }) => {
  await page.route('**/functions/v1/catalog', (route) => route.abort());
  await page.route('**/functions/v1/roadmap', (route) => route.fulfill({ json: [] }));

  await page.goto('/');
  await expect(page.locator('#empty-state h3')).toHaveText('Public catalog unavailable.');
  await expect(page.locator('#game-grid .game-card')).toHaveCount(0);
});

test('navigation and direct hash routes work', async ({ page }) => {
  await page.goto('/');
  for (const route of ['/games', '/trending', '/recently-added', '/news', '/coming-soon', '/about', '/contact', '/inquiries']) {
    await page.goto(`/#${route}`);
    await expect(page.locator('body')).toBeVisible();
  }
  await page.goBack();
  await page.goForward();
});

test('game search, category filters, sorting, and clearing work', async ({ page }) => {
  await page.goto('/#games');
  await expect(page.locator('#game-grid .game-card')).toHaveCount(generatedCatalog.length);
  const search = page.locator('#game-search');
  await search.fill('zzzz-no-such-game');
  await expect(page.locator('#empty-state')).toBeVisible();
  await page.locator('#search-clear').click();
  await expect(search).toHaveValue('');

  await page.locator('#filter-games').click();
  const puzzleGames = generatedCatalog.filter((game) => game.category === 'Puzzle');
  const puzzleOption = page.locator('#filter-category-options [data-category="Puzzle"]');
  await expect(puzzleOption).toBeVisible();
  await puzzleOption.click();
  await expect(page.locator('#game-grid .game-card')).toHaveCount(puzzleGames.length);
  await page.locator('#game-sort').selectOption('title-desc');
  const titles = await page.locator('#game-grid h3').allTextContents();
  expect(titles).toEqual(puzzleGames.map((game) => game.title).sort((a, b) => b.localeCompare(a)));
  await page.locator('#filter-games').click();
  await page.locator('#filter-category-options [data-category="All"]').click();
  await expect(page.locator('#game-grid .game-card')).toHaveCount(generatedCatalog.length);
});

test('play-count ranking updates consistently', async ({ page }) => {
  const firstGame = generatedCatalog.find((entry) => entry.acquisitionStatus !== 'external-only');
  const mostPlayedGame = generatedCatalog.find((entry) =>
    entry.acquisitionStatus !== 'external-only' && entry.id !== firstGame?.id);
  expect(firstGame).toBeTruthy();
  expect(mostPlayedGame).toBeTruthy();
  const routedLaunches = new Set();

  async function launchGame(game) {
    await page.goto('/');
    await expect(page.locator('#game-grid .game-card')).toHaveCount(generatedCatalog.length);
    const play = page.locator(`#game-grid [data-launch-id="${game.id}"]`).first();
    const launchUrl = await play.getAttribute('href');
    expect(launchUrl).toBeTruthy();
    if (!routedLaunches.has(launchUrl)) {
      await page.route(launchUrl, (route) => route.fulfill({
        contentType: 'text/html',
        body: '<title>Game launch</title><h1>Game launch</h1>',
      }));
      routedLaunches.add(launchUrl);
    }
    await play.click();
    await expect(page).toHaveURL(launchUrl);
  }

  await launchGame(firstGame);
  await launchGame(mostPlayedGame);
  await launchGame(mostPlayedGame);
  await page.goto('/#trending');
  const rankedGames = page.locator('#trending-page-grid .game-card');
  await expect(rankedGames).toHaveCount(2);
  await expect(rankedGames.nth(0).locator('h3')).toHaveText(mostPlayedGame.title);
  await expect(rankedGames.nth(1).locator('h3')).toHaveText(firstGame.title);
});

test('gallery control opens eligible screenshots and supports keyboard close', async ({ page }) => {
  await page.goto('/#games');
  const galleryButton = page.locator('[data-gallery-id]').first();
  if (await galleryButton.count()) {
    await galleryButton.click();
    await expect(page.locator('#screenshot-gallery')).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Escape');
    await expect(page.locator('#screenshot-gallery')).not.toBeVisible();
  }
});

test('Shadow Fight banner ads do not refresh after initial load', async ({ page }) => {
  await page.goto('/');

  const result = await page.evaluate(async () => {
    let now = 1000;
    let displayCount = 0;
    const intervals = [];
    const refreshes = [];
    const listeners = {};
    const slot = {
      addService() { return this; },
      setTargeting() { return this; },
    };
    const pubads = {
      addEventListener(name, callback) { listeners[name] = callback; },
      refresh(adSlots) { refreshes.push(adSlots); },
    };

    Date.now = () => now;
    window.setInterval = (callback, delay) => {
      intervals.push({ callback, delay });
      return intervals.length;
    };
    window.GameInterface = { _offsetListeners: [], _triggerOffsetChange() {} };
    window.googletag = {
      cmd: { push(callback) { callback(); } },
      pubads: () => pubads,
      defineSlot: () => slot,
      enableServices() {},
      display() { displayCount += 1; },
      destroySlots() {},
    };

    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/Octo-Industries/Shadow-Fight-2/bnr-test-inject-261010.js';
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });

    listeners.slotRenderEnded?.({ slot, isEmpty: false });
    now += 60_000;
    intervals.forEach(({ callback }) => callback());

    return { displayCount, refreshCount: refreshes.length };
  });

  expect(result.displayCount).toBeGreaterThan(0);
  expect(result.refreshCount).toBe(0);
});

test('Shadow Fight does not show interstitial ads between rounds', async ({ request }) => {
  const response = await request.get('/Octo-Industries/Shadow-Fight-2/famobi.json');
  expect(response.ok()).toBe(true);

  const config = await response.json();
  expect(config.ads.interstitial.eventIds).not.toContain('break:round');
});

test('Shadow Fight loading assets include the menu music', async ({ request }) => {
  const response = await request.get('/Octo-Industries/Shadow-Fight-2/res/audio/menu_music.a8d8d29d.m4a');
  expect(response.ok()).toBe(true);
  expect(response.headers()['content-type']).toContain('audio');
});

import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const catalogSource = await readFile(new URL('../Octo-Industries/BehindTheScenes/hub/catalog.js', import.meta.url), 'utf8');
const catalogMatch = /^window\.OCTO_GAMES = Object\.freeze\(([\s\S]*)\);\s*$/.exec(catalogSource);
if (!catalogMatch) throw new Error('Generated catalog has an invalid format.');
const generatedCatalog = JSON.parse(catalogMatch[1]);

async function installAccountEnvironment(context, { initialSession = null } = {}) {
  let user = {
    id: 'octo-account-test',
    email: 'player@example.test',
    created_at: '2026-01-02T03:04:05.000Z',
    user_metadata: {},
  };
  await context.route('**/functions/v1/catalog', (route) => route.fulfill({ json: generatedCatalog }));
  await context.route('**/functions/v1/roadmap', (route) => route.fulfill({ json: [] }));
  await context.route('**/auth/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/signup')) {
      user = { ...user, user_metadata: request.postDataJSON().data || {} };
      return route.fulfill({ json: { user } });
    }
    if (url.pathname.endsWith('/token')) {
      return route.fulfill({
        json: {
          access_token: 'mock-octo-access',
          refresh_token: 'mock-octo-refresh',
          expires_in: 3600,
          user,
        },
      });
    }
    if (url.pathname.endsWith('/user') && request.method() === 'GET') {
      return route.fulfill({ json: user });
    }
    if (url.pathname.endsWith('/user') && request.method() === 'PUT') {
      const body = request.postDataJSON();
      user = { ...user, user_metadata: { ...user.user_metadata, ...(body.data || {}) } };
      return route.fulfill({ json: user });
    }
    if (url.pathname.endsWith('/logout')) return route.fulfill({ status: 204, body: '' });
    if (url.pathname.endsWith('/recover')) return route.fulfill({ json: {} });
    return route.fulfill({ status: 404, json: { message: 'Unexpected customer Auth request.' } });
  });
  await context.addInitScript((session) => {
    window.OCTO_CONFIG = {
      supabaseUrl: window.location.origin,
      anonKey: 'publishable-test-key',
      customerCloudSync: false,
    };
    if (session && !sessionStorage.getItem('octo-test-session-seeded')) {
      localStorage.setItem('octo-industries.customer-session', JSON.stringify(session));
      sessionStorage.setItem('octo-test-session-seeded', 'true');
    }
  }, initialSession);
}

test('one Octo registration/profile persists across hub and B-Cubed navigation', async ({ page, context }) => {
  await installAccountEnvironment(context);
  await page.goto('/#/account');
  await expect(page.locator('#account-page-signed-out')).toBeVisible();
  await page.locator('#account-page-signin').click();
  await expect(page.locator('#account-dialog')).toBeVisible();
  await page.locator('#account-mode-signup').click();
  await page.locator('#account-display-name-input').fill('Orbit Player');
  await page.locator('#account-email-input').fill('player@example.test');
  await page.locator('#account-password-input').fill('secure-test-password');
  await page.locator('#account-signup').click();
  await expect(page.locator('#account-status')).toContainText('Check your email');

  await page.locator('#account-mode-signin').click();
  await page.locator('#account-signin').click();
  await expect(page.locator('#account-page-session')).toBeVisible();
  await expect(page.locator('#account-session-name')).toHaveText('Orbit Player');
  await page.locator('#account-close').click();
  await expect(page.locator('[data-account-game="b-cubed"]')).toContainText('Cloud saves are disabled');
  await expect(page.locator('#account-created-at')).toContainText('2026');

  await page.locator('#account-profile-display-name').fill('Orbit Pilot');
  await page.locator('#account-profile-save').click();
  await expect(page.locator('#account-profile-status')).toContainText('updated');
  await expect(page.locator('#account-profile-name')).toHaveText('Orbit Pilot');

  await page.reload();
  await expect(page.locator('#account-profile-name')).toHaveText('Orbit Pilot');
  await page.locator('[data-account-game="b-cubed"] a').click();
  await expect(page.locator('#octo-account-entry')).toContainText('Account');
  await expect(page.locator('#octo-account-entry')).toHaveAttribute('href', /#\/account$/);
  await page.locator('#octo-account-entry').click();
  await expect(page).toHaveURL(/#\/account$/);
  await expect(page.locator('#account-profile-email')).toHaveText('player@example.test');
});

test('global sign-out updates other hub tabs and the shared game account entry', async ({ page, context }) => {
  const session = {
    accessToken: 'mock-octo-access',
    refreshToken: 'mock-octo-refresh',
    expiresAt: Date.now() + 60 * 60 * 1000,
    user: {
      id: 'octo-account-test',
      email: 'player@example.test',
      created_at: '2026-01-02T03:04:05.000Z',
      user_metadata: { display_name: 'Orbit Player' },
    },
  };
  await installAccountEnvironment(context, { initialSession: session });
  await page.goto('/#/account');
  await expect(page.locator('#account-page-session')).toBeVisible();
  const otherTab = await context.newPage();
  await otherTab.goto('/#/account');
  await expect(otherTab.locator('#account-page-session')).toBeVisible();

  const navToggle = otherTab.locator('#menu-toggle');
  if (await navToggle.isVisible()) await navToggle.click();
  await otherTab.locator('#account-open').click();
  await otherTab.locator('#account-menu-signout').click();
  await expect(otherTab.locator('#account-page-signed-out')).toBeVisible();
  await expect(page.locator('#account-page-signed-out')).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('octo-industries.customer-session'))).toBeNull();

  await page.goto('/Octo-Industries/B-Cubed/');
  await expect(page.locator('#octo-account-entry')).toContainText('Sign in');
});

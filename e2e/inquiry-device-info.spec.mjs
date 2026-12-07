import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const catalogSource = await readFile(new URL('../Octo-Industries/BehindTheScenes/hub/catalog.js', import.meta.url), 'utf8');
const catalogMatch = /^window\.OCTO_GAMES = Object\.freeze\(([\s\S]*)\);\s*$/.exec(catalogSource);
if (!catalogMatch) throw new Error('Generated catalog has an invalid format.');
const generatedCatalog = JSON.parse(catalogMatch[1]);

test('device inquiry requires a user-entered name and submits private details with provenance', async ({ page }) => {
  let submitted;
  await page.route('**/functions/v1/catalog', (route) => route.fulfill({ json: generatedCatalog }));
  await page.route('**/functions/v1/roadmap', (route) => route.fulfill({ json: [] }));
  await page.route('**/functions/v1/feedback', async (route) => {
    submitted = route.request().postDataJSON();
    await route.fulfill({
      status: 201,
      json: {
        ticketId: 'a'.repeat(32),
        ticketNumber: 1201,
        accessToken: 'b'.repeat(64),
      },
    });
  });

  await page.goto('/#/inquiries');
  await page.locator('#inquiries-open').click();
  await page.locator('#feedback-type').selectOption('issue');
  await page.locator('#feedback-device-related').check();

  const deviceName = page.locator('#feedback-device-name');
  await expect(deviceName).toHaveValue('');
  await expect(deviceName).toHaveAttribute('required', '');
  await page.locator('.feedback-device-help > summary').click();
  await expect(page.locator('#feedback-device-section')).toContainText('Settings → General → About → Name');
  await page.locator('#feedback-message').fill('The device cannot open the game.');
  await page.locator('#feedback-submit').click();
  expect(await deviceName.evaluate((input) => input.validity.valueMissing)).toBe(true);
  expect(submitted).toBeUndefined();
  await page.locator('#feedback-device-type').selectOption('Tablet');
  await page.locator('#feedback-device-manufacturer').fill('Acme & Sons');
  await page.locator('#feedback-device-model').fill('Field Tablet 3');
  await expect(page.locator('#feedback-device-asset')).toHaveCount(0);
  await expect(page.locator('#feedback-device-serial')).toHaveCount(0);
  await deviceName.fill('Warehouse-Scanner-04');
  const verificationStatus = page.locator('#feedback-device-verification');
  await page.locator('#feedback-submit').click();
  expect(await verificationStatus.evaluate((select) => select.validity.valueMissing)).toBe(true);
  expect(submitted).toBeUndefined();
  await verificationStatus.selectOption('not-verified');
  await page.locator('#feedback-submit').click();

  await expect(page.locator('#feedback-status')).toContainText('ticket #1201');
  expect(submitted).toMatchObject({ deviceInfo: { deviceRelated: true, deviceName: 'Warehouse-Scanner-04' } });
  expect(submitted.deviceInfo.deviceName).toBe('Warehouse-Scanner-04');
  expect(submitted.deviceInfo.deviceType).toBe('Tablet');
  expect(submitted.deviceInfo.manufacturer).toBe('Acme & Sons');
  expect(submitted.deviceInfo.model).toBe('Field Tablet 3');
  expect(Object.hasOwn(submitted.deviceInfo, 'assetTag')).toBe(false);
  expect(Object.hasOwn(submitted.deviceInfo, 'serialNumber')).toBe(false);
  expect(submitted.deviceInfo.sources.deviceName).toBe('user-entered');
  expect(submitted.deviceInfo.sources.deviceType).toBe('user-entered');
  expect(submitted.deviceInfo.sources.browserVersion).toBe('browser-detected');
  expect(submitted.deviceInfo.sources.octoVersion).toBe('browser-detected');
});

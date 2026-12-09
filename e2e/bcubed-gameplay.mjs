import { expect } from '@playwright/test';

export async function waitForBcubeRuntime(page) {
  await expect.poll(() => page.evaluate(
    () => window.OctoBCubedSave?.capture()?.length,
  )).toBe(30);
  await expect.poll(() => page.evaluate(
    () => document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow'),
  )).toBe('100');
}

export async function completeBcubeLevel(page) {
  await waitForBcubeRuntime(page);
  await page.locator('.bcubed-start').click();
  for (let step = 0; step < 20; step += 1) {
    if (await page.evaluate(() => window.BCubed?.level?.stopTime !== -1)) break;
    await page.waitForFunction(
      () => window.BCubed?.level?.acceptingInput === true || window.BCubed?.level?.stopTime !== -1,
      null,
      { timeout: 10_000 },
    );
    if (await page.evaluate(() => window.BCubed?.level?.stopTime !== -1)) break;
    await page.keyboard.press('ArrowRight');
  }
  await expect(page.locator('div.bcubed-level-won')).toHaveClass(/bcubed-visible/, { timeout: 10_000 });
}

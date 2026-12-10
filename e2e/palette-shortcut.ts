import type { Page } from '@playwright/test';

import { platformOf } from '../web/src/lib/keys.js';

export const pressPaletteShortcut = async (page: Page): Promise<void> => {
  const userAgent = await page.evaluate(() => navigator.userAgent);
  await page.keyboard.press(platformOf(userAgent) === 'mac' ? 'Meta+k' : 'Control+k');
};

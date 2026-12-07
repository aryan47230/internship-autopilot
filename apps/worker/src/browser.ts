import { chromium, type Browser, type BrowserContext } from 'playwright';

/** Uses CHROME_EXECUTABLE if set (e.g. an installed Chrome), else Playwright's Chromium. */
export async function launchBrowser(): Promise<Browser> {
  return chromium.launch({
    headless: process.env.HEADFUL !== '1',
    executablePath: process.env.CHROME_EXECUTABLE || undefined,
  });
}

/** Persistent profile so ATS logins survive restarts (spec 4.4). */
export async function launchPersistent(profileDir = process.env.CHROME_PROFILE_DIR ?? './.chrome-profile'): Promise<BrowserContext> {
  return chromium.launchPersistentContext(profileDir, {
    headless: process.env.HEADFUL !== '1',
    executablePath: process.env.CHROME_EXECUTABLE || undefined,
    viewport: { width: 1280, height: 1600 },
  });
}

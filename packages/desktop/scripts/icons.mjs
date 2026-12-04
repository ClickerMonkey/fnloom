/**
 * `npm run icons`: draws the app's PNG icons from the SVGs in `build/` with a headless Chromium (Playwright), and
 * writes them to `build/` (committed, so a normal build needs no browser):
 *
 *   build/icon.png            1024 px, the app and installer icon (electron-builder makes .ico and .icns from it)
 *   build/assets/icon.png     256 px, the window and notification icon
 *   build/assets/tray.png     32 px (and tray@2x.png), the tray icon on Windows and Linux
 *   build/assets/trayTemplate.png  16 px (and @2x), the macOS menu bar icon (black with alpha; macOS tints it)
 *
 * Playwright isn't a dependency: set NODE_PATH to a node_modules that has it.
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const buildDir = join(here, '..', 'build');
mkdirSync(join(buildDir, 'assets'), { recursive: true });

const mark = readFileSync(join(buildDir, 'mark.svg'), 'utf8');
const template = readFileSync(join(buildDir, 'tray-template.svg'), 'utf8');
const shots = [
  { svg: mark, size: 1024, out: 'icon.png' },
  { svg: mark, size: 256, out: 'assets/icon.png' },
  { svg: mark, size: 32, out: 'assets/tray.png' },
  { svg: mark, size: 64, out: 'assets/tray@2x.png' },
  { svg: template, size: 16, out: 'assets/trayTemplate.png' },
  { svg: template, size: 32, out: 'assets/trayTemplate@2x.png' },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const shot of shots) {
    await page.setViewportSize({ width: shot.size, height: shot.size });
    const svg = shot.svg.replace('<svg ', `<svg width="${shot.size}" height="${shot.size}" `);
    await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${svg}</body></html>`);
    await page.screenshot({ path: join(buildDir, shot.out), omitBackground: true, clip: { x: 0, y: 0, width: shot.size, height: shot.size } });
    console.info('icon', shot.out);
  }
} finally {
  await browser.close();
}

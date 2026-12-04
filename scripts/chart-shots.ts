/**
 * `npm run charts:shots`: a real-browser picture of every chart the widgets system draws, in every style, light and
 * dark, at a desktop and a phone width. It builds the web app and the widgets client, serves them with the web app's
 * mock hub (which gets a "Chart styles" chat of one widget result per family and style, made from the chart gallery's
 * sample tables and ranked as the hub would), signs in, and shoots each result view. Shots go to
 * `ui-tests/shots/chart-styles/<viewport>-<scheme>/`, with contact sheets (`sheet-<viewport>-<scheme>-<n>.png`) to look
 * through quickly. Nothing else needs to be running.
 *
 *   npm run charts:shots
 *   FNLOOM_SHOTS_NO_BUILD=true FNLOOM_SHOTS_ONLY=range,progress npm run charts:shots
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { env } from '@ayepi/env';
import { BUILT_IN_ENTRIES, Json, rankVisuals, VisualShape } from '@fnloom/core';
import { resultFacts } from '@fnloom/sdk';
import { CHART_FAMILIES, CHART_VISUALS, isChartFamily } from '@fnloom/system-widgets/charts';
import puppeteer, { type Page } from 'puppeteer';
import { build, preview } from 'vite';
import { z } from 'zod';
import { buildWidgetsClient } from '../packages/web/e2e/mockBuild6.ts';
import { MOCK_ADMIN, serveMockHub, type MockResultsChat } from '../packages/web/e2e/mockHub.ts';
import { GALLERY } from '../packages/web/src/components/tables/test/gallery.ts';

const shotsEnv = env({
  FNLOOM_SHOTS_HUB_PORT: z.number().int().default(4491),
  FNLOOM_SHOTS_WEB_PORT: z.number().int().default(4490),
  /** Serve the builds already there. */
  FNLOOM_SHOTS_NO_BUILD: z.boolean().default(false),
  /** Only these families (comma-separated); empty: every family. */
  FNLOOM_SHOTS_ONLY: z.string().default(''),
});
const settings = shotsEnv.parse();
const only = new Set(settings.FNLOOM_SHOTS_ONLY.split(',').map((name) => name.trim()).filter((name) => name !== ''));
const web = fileURLToPath(new URL('../packages/web/', import.meta.url));
const OUT = fileURLToPath(new URL('../ui-tests/shots/chart-styles/', import.meta.url));
const TITLE = 'Chart styles';
const VIEWPORTS = { desktop: { width: 1280, height: 900, isMobile: false, hasTouch: false }, phone: { width: 390, height: 844, isMobile: true, hasTouch: true } } as const;
const SCHEMES = ['light', 'dark'] as const;

/** One shot to take: its file name and the widget result that draws it. */
interface Shot { readonly name: string; readonly result: Json }

/** A widget result per chart family and style the gallery's samples offer, ranked as the hub ranks them. */
function shots(): Shot[] {
  const entries = [...BUILT_IN_ENTRIES, ...CHART_FAMILIES.map((name) => ({ name, shape: VisualShape.parse(CHART_VISUALS[name].shape) }))];
  const done = new Set<string>();
  return GALLERY.flatMap((sample): Shot[] => {
    if (!isChartFamily(sample.family) || (only.size > 0 && !only.has(sample.family))) { return []; }
    const chart = CHART_VISUALS[sample.family];
    const facts = resultFacts(sample.table);
    const rank = rankVisuals(entries, facts, sample.table).find((r) => r.visual === sample.family);
    return (rank?.styles ?? []).flatMap((style): Shot[] => {
      const key = `${sample.family}-${style}`;
      if (done.has(key)) { return []; }
      done.add(key);
      const label = chart.shape.styles?.find((s) => s.name === style)?.label ?? style;
      return [{
        name: key,
        result: Json.parse({
          title: `${chart.label}: ${label}`, table: sample.table, facts, source: { fn: 'database/shop.sample', run: 'run_shots', args: {} },
          visuals: [{ visual: sample.family, style, bind: rank?.bind ?? {} }, { visual: 'table', style: 'table', bind: {} }],
          problems: [], controls: [], presets: [], actions: [], readOnly: false, summary: `${chart.label} (${label}), ${String(sample.table.rows.length)} rows`,
        }),
      }];
    });
  });
}

/** Sign in through the sign-in page. */
async function signIn(page: Page, base: string): Promise<void> {
  await page.goto(new URL('/sign-in', base).toString(), { waitUntil: 'networkidle0' });
  await page.waitForSelector('[data-testid="sign-in-form"]');
  await page.type('input[type="email"]', MOCK_ADMIN.email);
  await page.type('input[type="password"]', MOCK_ADMIN.password);
  await page.click('button[type="submit"]');
  await page.waitForFunction(() => location.pathname !== '/sign-in', { timeout: 20_000 });
}

/** Contact sheets of a folder's shots, a few per page, shot full-page. */
async function sheets(page: Page, dir: string, tag: string): Promise<void> {
  const files = readdirSync(dir).filter((file) => file.endsWith('.png')).sort();
  const PER = 12;
  for (let at = 0; at < files.length; at += PER) {
    const items = files.slice(at, at + PER).map((file) => `<figure><img src="${pathToFileURL(join(dir, file)).href}"><figcaption>${file.replace('.png', '')}</figcaption></figure>`).join('');
    const html = `<!doctype html><html><body style="margin:0;padding:8px;background:#888;font:12px sans-serif"><div style="display:grid;grid-template-columns:repeat(${tag.startsWith('phone') ? 6 : 3},1fr);gap:8px">${items}</div><style>figure{margin:0;background:#fff;padding:4px}img{width:100%;display:block}</style></body></html>`;
    const sheet = join(OUT, `sheet-${tag}-${String(at / PER + 1)}.html`);
    writeFileSync(sheet, html);
    await page.goto(pathToFileURL(sheet).href, { waitUntil: 'load' });
    await page.screenshot({ path: sheet.replace('.html', '.png'), fullPage: true });
    rmSync(sheet);
  }
}

const list = shots();
if (!settings.FNLOOM_SHOTS_NO_BUILD) { await build({ root: web, logLevel: 'warn' }); await buildWidgetsClient(); }
const hubUrl = `http://127.0.0.1:${String(settings.FNLOOM_SHOTS_HUB_PORT)}`;
const webUrl = `http://127.0.0.1:${String(settings.FNLOOM_SHOTS_WEB_PORT)}`;
const chats: MockResultsChat[] = [{ title: TITLE, results: list.map((shot) => ({ fn: 'database/shop.sample', args: {}, result: shot.result })) }];
const hub = serveMockHub(settings.FNLOOM_SHOTS_HUB_PORT, { needsAdmin: false, notifyEvery: 0, logEvery: 0, chats });
const server = await preview({
  root: web, logLevel: 'warn',
  preview: { host: '127.0.0.1', port: settings.FNLOOM_SHOTS_WEB_PORT, strictPort: true, proxy: { '/api': { target: hubUrl, changeOrigin: true }, '/ws': { target: hubUrl.replace('http', 'ws'), ws: true } } },
});
const browser = await puppeteer.launch({ headless: true, args: ['--allow-file-access-from-files'] });
const problems: string[] = [];
try {
  rmSync(OUT, { recursive: true, force: true });
  for (const [viewport, size] of Object.entries(VIEWPORTS)) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.evaluateOnNewDocument('globalThis.__name = (fn) => fn;');
    page.on('pageerror', (error) => { problems.push(`${viewport}: ${error instanceof Error ? error.message : String(error)}`); });
    await page.setViewport({ ...size, deviceScaleFactor: 1 });
    await signIn(page, webUrl);
    await page.goto(new URL('/chat', webUrl).toString(), { waitUntil: 'networkidle0' });
    await page.waitForSelector('[data-testid="session-row"]');
    const session = await page.evaluate((title) => [...document.querySelectorAll<HTMLElement>('[data-testid="session-row"]')].find((row) => row.textContent.includes(title))?.dataset['session'], TITLE);
    if (session === undefined) {
      const rows = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-testid="session-row"]')].map((row) => row.textContent.trim().slice(0, 40)));
      throw new Error(`The mock has no "${TITLE}" chat (it lists ${JSON.stringify(rows)}).`);
    }
    for (const scheme of SCHEMES) {
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
      await page.goto(new URL(`/chat/${session}`, webUrl).toString(), { waitUntil: 'networkidle0' });
      await page.waitForSelector('[data-testid="chart-visual"]', { timeout: 30_000 });
      const dir = join(OUT, `${viewport}-${scheme}`);
      mkdirSync(dir, { recursive: true });
      const views = await page.$$('[data-testid="result-view"]');
      for (const [index, view] of views.entries()) {
        const name = list[index]?.name ?? `result-${String(index)}`;
        await view.scrollIntoView();
        await page.waitForFunction((at) => {
          const chart = document.querySelectorAll('[data-testid="result-view"]')[at]?.querySelector('[data-testid="chart-visual"] svg, [data-testid="chart-visual"] canvas, [data-testid="chart-problem"]');
          return chart !== null && chart !== undefined;
        }, { timeout: 15_000 }, index).catch(() => { problems.push(`${viewport} ${scheme} ${name}: no chart drawn`); });
        await new Promise((resolve) => { setTimeout(resolve, 150); });
        const wide = await page.evaluate((at) => {
          const box = document.querySelectorAll<HTMLElement>('[data-testid="result-view"]')[at];
          const chart = box?.querySelector('[data-testid="chart-visual"]');
          return box !== undefined && chart !== null && chart !== undefined && chart.getBoundingClientRect().right > box.getBoundingClientRect().right + 1;
        }, index);
        if (wide) { problems.push(`${viewport} ${scheme} ${name}: the chart is wider than its frame`); }
        const drawn = await page.evaluate((at) => {
          const box = document.querySelectorAll<HTMLElement>('[data-testid="result-view"]')[at];
          const chart = box?.querySelector<HTMLElement>('[data-testid="chart-visual"]');
          return `${chart?.dataset['family'] ?? box?.dataset['visual'] ?? '?'}-${chart?.dataset['style'] ?? box?.dataset['style'] ?? '?'}`;
        }, index);
        if (drawn !== name) { problems.push(`${viewport} ${scheme} ${name}: drew ${drawn}`); }
        await view.screenshot({ path: join(dir, `${name}.png`) });
      }
      if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) { problems.push(`${viewport} ${scheme}: the chat scrolls sideways`); }
      await sheets(page, dir, `${viewport}-${scheme}`);
    }
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
  await hub.stop();
}
console.info('charts.shots', { shots: list.length, out: OUT, problems });
process.exitCode = problems.length === 0 ? 0 : 1;

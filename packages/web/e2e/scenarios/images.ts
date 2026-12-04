/**
 * Pictures and their actions (images plan § 6, § 13): a picture in an answer opens large with its action bar; "Add to
 * chat" puts it in the composer as a ready file (no upload); "Mark up" from its corner menu opens the markup component,
 * a box and a pin with a note are drawn, and Done puts the marked picture in the composer, where its marked copy is
 * made; Send carries it, and the thread shows it as a thumbnail with its marks.
 */
import type { Page } from 'puppeteer';
import type { Scenario } from '../harness.ts';
import { check, settle, signedIn, tracked } from './steps.ts';

/** Open the chat with this title from the list. */
async function openChat(page: Page, title: string): Promise<void> {
  await page.waitForSelector('[data-testid="session-row"] .open');
  for (const row of await page.$$('[data-testid="session-row"] .open')) {
    if ((await row.evaluate((el) => el.textContent)).includes(title)) { await row.click(); return; }
  }
  throw new Error(`no chat "${title}" in the list`);
}

/** Drag the mouse across the markup stage from one fraction of it to another. */
async function dragOnStage(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  const box = await page.$eval('[data-testid="markup-dialog"] .stage img', (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await page.mouse.move(box.x + box.w * from[0], box.y + box.h * from[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w * ((from[0] + to[0]) / 2), box.y + box.h * ((from[1] + to[1]) / 2), { steps: 4 });
  await page.mouse.move(box.x + box.w * to[0], box.y + box.h * to[1], { steps: 4 });
  await page.mouse.up();
}

export const images: Scenario = {
  name: 'images',
  description: 'A picture in an answer: open large with its actions, Add to chat, Mark up from its menu, send it marked.',
  async run(ctx) {
    const { page } = ctx;
    await tracked(ctx, async (shot) => {
      await signedIn(ctx, '/chat');
      await openChat(page, 'Logo ideas');
      await page.waitForSelector('[data-testid="assistant-answer"] [data-testid="ui-image"] img');
      // pictures load lazily: bring it into view (an earlier run's messages may sit under it)
      await page.$eval('[data-testid="assistant-answer"] [data-testid="ui-image"]', (el) => { el.scrollIntoView({ block: 'center' }); });
      await page.waitForFunction(() => { const img = document.querySelector('[data-testid="assistant-answer"] [data-testid="ui-image"] img'); return img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0; });
      // a draft left from an earlier run is kept per chat; start from an empty composer
      await page.$$eval('[data-testid="staged-files"] button[aria-label^="Remove"]', (els) => { for (const el of els) { if (el instanceof HTMLElement) { el.click(); } } });
      await settle(page);
      await shot('answer-picture');

      // click: open large, with the action bar under it
      await page.click('[data-testid="assistant-answer"] [data-testid="ui-image"] .opener');
      await page.waitForSelector('[data-testid="image-viewer"] [data-testid="image-actions"]');
      const bar = await page.$$eval('[data-testid="image-viewer"] [data-action]', (els) => els.map((el) => el.getAttribute('data-action')));
      check(bar.includes('app:attach') && bar.includes('app:markup') && bar.includes('app:download'), `the action bar should offer Add to chat, Mark up and Download (it has ${bar.join(', ')})`);
      await settle(page);
      await shot('opened-large');

      // Add to chat: a ready chip in the composer, no upload
      await page.click('[data-testid="image-viewer"] [data-action="app:attach"]');
      await page.waitForSelector('[data-testid="staged-files"] li[data-status="ready"]', { timeout: 5_000 });
      const chip = await page.$eval('[data-testid="staged-files"] li', (el) => el.textContent);
      check(chip.includes('logo.png'), 'the composer should hold the picture');
      await settle(page);
      await shot('added-to-chat');
      await page.click('[data-testid="staged-files"] button[aria-label^="Remove"]');

      // Mark up from the corner menu: a box and a pin with a note, then Done
      await page.$eval('[data-testid="assistant-answer"] [data-testid="image-menu"]', (el) => { if (el instanceof HTMLElement) { el.click(); } });
      await page.waitForSelector('[role="menu"] [data-action="app:markup"]');
      await settle(page, 250);
      await shot('menu');
      await page.click('[role="menu"] [data-action="app:markup"]');
      await page.waitForSelector('[data-testid="markup-dialog"] .stage img');
      await page.waitForFunction(() => { const img = document.querySelector('[data-testid="markup-dialog"] .stage img'); return img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0; });
      await settle(page);
      await page.click('[data-testid="markup-dialog"] [data-tool="box"]');
      await dragOnStage(page, [0.2, 0.2], [0.6, 0.7]);
      await page.click('[data-testid="markup-dialog"] [data-tool="pin"]');
      await dragOnStage(page, [0.8, 0.3], [0.8, 0.3]);
      await page.waitForSelector('[data-testid="markup-note"]');
      await page.type('[data-testid="markup-note"]', 'Make this corner lighter');
      await settle(page);
      await shot('marking');
      const notes = await page.$eval('[data-testid="markup-notes"]', (el) => el.textContent);
      check(notes.includes('Make this corner lighter'), 'the notes list should show the pin\'s note');
      await page.click('[data-testid="markup-done"]');
      await page.waitForSelector('[data-testid="staged-files"] li[data-marks="2"][data-status="ready"]', { timeout: 10_000 });
      await settle(page);
      await shot('marked-in-composer');

      // send: the thread shows the picture as a thumbnail with its marks
      await page.type('[data-testid="composer-input"]', 'Like this, please.');
      await page.click('[data-testid="send"]');
      await page.waitForSelector('[data-testid="ui-image"][data-where="message"] .marks svg', { timeout: 10_000 });
      await settle(page, 600);
      await shot('sent-marked');
    });
  },
};

/**
 * Context as questions on the Context page, against the mock hub's
 * Review samples: the list with its status and asker filters, questions, status reasons and markers, two items
 * selected with the bulk bar; the Review tab with a possible duplicate side by side and a contradiction; and one item's
 * question, metadata and status history. The desktop shots are at 1280px wide; every shot in light and dark.
 */
import { check, feature, find, inEachScheme, open, settle, tid } from '../kit.ts';

export default feature({
  id: 'context-review', ref: 'context as questions: list, Review and item', title: 'Context statuses, Review and an item’s metadata', viewports: ['desktop', 'phone'],
  async run(ctx) {
    const { page } = ctx;
    if (ctx.viewport === 'desktop') { await page.setViewport({ width: 1280, height: 900 }); }
    const noSideways = async (where: string): Promise<void> => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      check(!wide, `${where}: the page never scrolls sideways`);
    };
    await inEachScheme(ctx, async (shot) => {
      // the list, newest change first, with two items selected
      await open(ctx, '/context?q=sort:-lastModified', tid('context-row'));
      await find(page, 'status-chip');
      check((await page.$eval(`${tid('status-chip')}[data-status="pending_approval"]`, (el) => el.textContent)).includes('2'), 'the status filter counts the items waiting for approval');
      await page.click(`${tid('context-select')}[data-context="calendar/meeting-rooms"]`);
      await page.click(`${tid('context-select')}[data-context="fs/old-sandbox"]`);
      await find(page, 'context-bulk');
      check((await page.$eval(tid('context-bulk-count'), (el) => el.textContent)).includes('2 selected'), 'the bulk bar counts the selection');
      await noSideways('the list');
      await page.$eval(tid('status-filter'), (el) => { el.scrollIntoView({ block: 'start' }); });
      await settle(page);
      await shot('list');
      // the rows further down: questions, reasons and markers
      await page.$eval(`${tid('context-row')}[data-context="memory/ui-tests-port-c3"]`, (el) => { el.scrollIntoView({ block: 'center' }); });
      await settle(page);
      await shot('list-markers');

      // Review: a duplicate side by side, then a contradiction
      await open(ctx, '/context?tab=review', tid('review-entry'));
      check((await page.$eval('[role="tab"][aria-selected="true"]', (el) => el.textContent)).includes('Review'), 'the Review tab is chosen');
      await page.$eval(`${tid('review-entry')}[data-kind="duplicate"]`, (el) => { el.scrollIntoView({ block: 'start' }); });
      await noSideways('Review');
      await settle(page);
      await shot('review-duplicate');
      await page.$eval(`${tid('review-entry')}[data-kind="contradiction"]`, (el) => { el.scrollIntoView({ block: 'start' }); });
      await settle(page);
      await shot('review-contradiction');

      // one item: its question, metadata and history
      await open(ctx, '/context/fs/release-steps', tid('context-question-card'));
      check((await page.$eval(tid('item-valid-until'), (el) => el.getAttribute('data-past'))) === 'true', 'a past valid-until date is flagged');
      await page.$eval(tid('context-question-card'), (el) => { el.scrollIntoView({ block: 'start' }); });
      await noSideways('the item');
      await settle(page);
      await shot('item-metadata');
      await page.$eval(tid('context-status-card'), (el) => { el.scrollIntoView({ block: 'center' }); });
      await settle(page);
      await shot('item-history');
    });
  },
});

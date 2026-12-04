/**
 * The Context page group by group, against the mock hub's insight samples: a group's Items with "Just this group",
 * the Search tab's tester filling the trace tree (judged hits, the crawl with its verdicts, costs and Explain's
 * reasons), saved traces and test questions, the Costs tab's charts and breakdowns, Activity, Review's answer feedback,
 * and the Contributors tab's open-edition text. The desktop shots are at 1440px wide; every shot in light and dark.
 */
import { check, feature, find, inEachScheme, open, settle, tid } from '../kit.ts';

export default feature({
  id: 'context-tabs', ref: 'context page: group tabs, search tester, costs, activity', title: 'The Context page group by group', viewports: ['desktop', 'phone'],
  async run(ctx) {
    const { page } = ctx;
    if (ctx.viewport === 'desktop') { await page.setViewport({ width: 1440, height: 950 }); }
    const noSideways = async (where: string): Promise<void> => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      check(!wide, `${where}: the page never scrolls sideways`);
    };
    await inEachScheme(ctx, async (shot) => {
      // a group's items, with the group head and its tabs
      await open(ctx, '/context?group=shared', tid('group-head'));
      const tabs = await page.$$eval('[data-testid="context-tabs"] [role="tab"]', (els) => els.map((el) => el.textContent.trim()));
      check(tabs.some((label) => label.startsWith('Costs')) && tabs.some((label) => label.startsWith('Activity')), 'a manager sees Costs and Activity');
      await noSideways('Items');
      await shot('items');

      // the tester: a question, judged, crawled, explained
      await open(ctx, '/context?group=shared&tab=search', tid('trace-form'));
      await page.type(`${tid('trace-question')} textarea`, "What's our overtime rate for holidays?");
      await page.click(tid('trace-run'));
      await find(page, 'trace-node');
      check((await page.$$(tid('trace-hit'))).length === 3, 'the search shows its three hits, kept and dropped');
      await page.$eval(tid('trace-view'), (el) => { el.scrollIntoView({ block: 'start' }); });
      await noSideways('Search');
      await settle(page);
      await shot('search-tree');
      await page.$eval(tid('trace-saved'), (el) => { el.scrollIntoView({ block: 'start' }); });
      await settle(page);
      await shot('search-saved');

      // costs
      await open(ctx, '/context?group=shared&tab=costs', tid('costs-kpis'));
      await noSideways('Costs');
      await shot('costs');
      await page.$eval(tid('costs-by-source'), (el) => { el.scrollIntoView({ block: 'start' }); });
      await settle(page);
      await shot('costs-breakdowns');
      await page.$eval(tid('costs-budgets'), (el) => { el.scrollIntoView({ block: 'start' }); });
      await settle(page);
      await shot('costs-budgets');

      // activity, review's feedback, contributors
      await open(ctx, '/context?group=shared&tab=activity', tid('activity-entry'));
      await shot('activity');
      await open(ctx, '/context?group=shared&tab=review', tid('review-feedback'));
      await page.$eval(tid('review-feedback'), (el) => { el.scrollIntoView({ block: 'start' }); });
      await settle(page);
      await shot('review-feedback');
      await open(ctx, '/context?group=shared&tab=contributors', tid('contributors-placeholder'));
      await shot('contributors');
      await open(ctx, '/context?tab=items', tid('group-head'));
      await shot('every-group');
    });
  },
});

/**
 * Plans (`hub/ctx_plan`) against the mock hub's sample plan: its card in
 * the chat (answered · open · decisions to make now), the plan modal's outline with answered and ruled-out questions,
 * its graph, and the Context page's Plans tab with New plan. The desktop shots are at 1280px wide; every shot in light
 * and dark, and no page ever scrolls sideways.
 */
import { check, feature, find, inEachScheme, open, settle, tid } from '../kit.ts';

export default feature({
  id: 'context-plans', ref: 'context as questions: plans', title: 'A plan’s card, outline and graph, and the Plans tab', viewports: ['desktop', 'phone'],
  async run(ctx) {
    const { page, api } = ctx;
    if (ctx.viewport === 'desktop') { await page.setViewport({ width: 1280, height: 900 }); }
    const noSideways = async (where: string): Promise<void> => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      check(!wide, `${where}: the page never scrolls sideways`);
    };
    const [listed] = (await api.hub.call('contextPlans', {})).items;
    check(listed !== undefined, 'the mock hub has a plan');
    const run = await api.hub.call('run', { run: listed.run });
    check(run.session !== undefined, 'the plan was made in a chat');
    await inEachScheme(ctx, async (shot) => {
      await open(ctx, `/chat/${run.session ?? ''}`, tid('plan-card'));
      check((await page.$eval(tid('plan-card-counts'), (el) => el.textContent)).includes('answered'), 'the card counts the answers');
      await page.$eval(tid('plan-card'), (el) => { el.scrollIntoView({ block: 'center' }); });
      await noSideways('the chat');
      await settle(page);
      await shot('card');

      await page.click(tid('plan-card-open'));
      await find(page, 'plan-outline');
      check(await page.$$eval(`${tid('plan-question')}.out`, (rows) => rows.length) >= 2, 'ruled-out questions show, greyed');
      await noSideways('the outline');
      await settle(page);
      await shot('outline');
      await page.$eval(`${tid('plan-question')}.out`, (el) => { el.scrollIntoView({ block: 'center' }); });
      await settle(page);
      await shot('outline-ruled-out');

      await page.click(`${tid('plan-view')} [role="radio"]:nth-child(2)`);
      await find(page, 'plan-graph');
      check(await page.$$eval(tid('plan-graph-node'), (nodes) => nodes.length) >= 5, 'the graph draws the questions');
      await noSideways('the graph');
      await settle(page);
      await shot('graph');
      await page.keyboard.press('Escape');

      await open(ctx, '/context?tab=plans', tid('plan-row'));
      await noSideways('the Plans tab');
      await settle(page);
      await shot('plans-tab');

      // the wider plan with long option labels: its graph's labels never overlap each other or a question
      const rows = await page.$$(tid('plan-row-open'));
      check(rows.length >= 2, 'the Plans tab lists the wider plan too');
      await rows[1]?.click();
      await find(page, 'plan-outline');
      await page.click(`${tid('plan-view')} [role="radio"]:nth-child(2)`);
      await find(page, 'plan-graph');
      const clashes = await page.$$eval(`${tid('plan-graph-label')} rect, ${tid('plan-graph-node')} rect`, (rects) => {
        const boxes = rects.map((rect) => rect.getBoundingClientRect());
        let count = 0;
        boxes.forEach((one, i) => {
          for (const other of boxes.slice(i + 1)) if (one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom) count += 1;
        });
        return count;
      });
      check(clashes === 0, `no edge label overlaps another label or a question (${clashes} did)`);
      await noSideways('the wide graph');
      await settle(page);
      await shot('graph-crowded');
      await page.keyboard.press('Escape');
    });
  },
});

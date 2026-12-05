/**
 * Suggestions (chat-features 10.1, 10.2): under a user message, chips count the fns and context its embedding
 * suggested (an icon and a count each, named by its label).
 */
import { check, feature, find, openSession, settle, tid } from '../kit.ts';

export default feature({
  id: 'suggestions', ref: 'chat-features 10.1, 10.2', title: 'Suggested fns and context from the embedding',
  async run(ctx) {
    const { page } = ctx;
    await openSession(ctx);
    await find(page, 'suggestion-chips');
    const labels = await page.$$eval(`${tid('suggestion-chips')} button`, (els) => els.map((el) => el.getAttribute('aria-label') ?? ''));
    check(labels.some((label) => /^Suggested (fns|context): \d+ used/.test(label)), `the chips count suggested fns or context (${labels.join(', ')})`);
    await ctx.shot('chips');
    const button = await page.$(`${tid('suggestion-chips')} button`);
    check(button !== null, 'a chip opens its list');
    await button.click();
    await settle(page);
    await ctx.shot('open');
    await page.keyboard.press('Escape');
  },
});

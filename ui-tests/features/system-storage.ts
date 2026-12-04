/**
 * System stores: the Storage tab of a system that keeps its own store (the
 * mock's notes, on the hub: where it lives, state, size, tables, migrations, snapshots and backups), moving it (a move
 * that fails, one waiting on runs still going, its copy), deleting a backup, removing it (keep its data or not),
 * and the install step that asks where a system keeps its data (with the system preselected; an external database's
 * engine, connection and schema, and what a store with vectors needs). The desktop shots are at 1280px wide.
 */
import { check, feature, find, open, settle, tid, type FeatureContext } from '../kit.ts';

export default feature({
  id: 'system-storage', ref: 'system stores, Storage panel and install step', title: 'A system’s Storage tab and where it keeps its data', viewports: ['desktop', 'phone'],
  async run(ctx) {
    const { page } = ctx;
    if (ctx.viewport === 'desktop') { await page.setViewport({ width: 1280, height: 900 }); }
    await open(ctx, '/admin/systems/notes/storage', tid('storage-panel'));
    check((await page.$eval(tid('store-where'), (el) => el.textContent)).includes('On the hub'), 'the panel says where the store lives');
    check((await page.$eval(tid('store-tables'), (el) => el.textContent)).includes('summaries'), 'the panel lists its tables');
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    check(!wide, 'the page never scrolls sideways');
    await settle(page);
    await ctx.shot('storage');
    await page.$eval(tid('store-migrations'), (el) => { el.scrollIntoView({ block: 'start' }); });
    await settle(page);
    await ctx.shot('storage-migrations');
    await page.$eval(tid('store-backups'), (el) => { el.scrollIntoView({ block: 'end' }); });
    await settle(page);
    await ctx.shot('storage-snapshots');

    // installing another instance of notes asks where it keeps its data, with the system preselected
    await open(ctx, '/admin/systems/notes/instances', tid('add-instance'));
    await page.click(tid('add-instance'));
    await find(page, 'store-placement');
    check(await page.$eval(`${tid('store-choice-system')} input`, (el) => el instanceof HTMLInputElement && el.checked), 'with the system is preselected');
    await page.$eval(tid('store-placement'), (el) => { el.scrollIntoView({ block: 'start' }); });
    await settle(page);
    await ctx.shot('install-step');
    await page.click(`${tid('store-choice-external')} input`);
    await find(page, 'store-external');
    const sqlServer = await page.$$(`${tid('store-engine')} [role=radio]`);
    await sqlServer[1]?.click();
    await page.type(`${tid('store-connection')} input`, 'sqlserver://notes:pw@db.local:1433/app?encrypt=true');
    await page.type(`${tid('store-schema')} input`, 'notes');
    check((await page.$eval(tid('store-vectors'), (el) => el.textContent)).includes('SQL Server 2025'), 'the step says what a store with vectors needs');
    check(!(await page.evaluate(() => document.body.innerText.includes('notes:pw@'))), 'the connection is never shown as text');
    await page.$eval(tid('store-external'), (el) => { el.scrollIntoView({ block: 'center' }); });
    await settle(page);
    await ctx.shot('install-external');

    // moving it (the mock scripts each move by where it goes): one that fails, one waiting on runs, then its copy
    await open(ctx, '/admin/systems/notes/storage', tid('storage-panel'));
    await page.waitForSelector(`${tid('store-move')}:not([disabled])`, { timeout: 30_000 });
    await moveTo(ctx, 'unreachable');
    await find(page, 'move-error');
    check((await page.$eval(tid('move-error'), (el) => el.textContent)).includes('still live'), 'a failed move says the old placement is still live');
    await settle(page);
    await ctx.shot('move-failed');
    await page.click(tid('move-close'));
    await settle(page);
    await moveTo(ctx, 'busy');
    await find(page, 'move-ask');
    check((await page.$eval(tid('move-ask'), (el) => el.textContent)).includes('2 runs are still going'), 'the move asks about the runs still going');
    await settle(page);
    await ctx.shot('move-runs-prompt');
    await page.click(tid('move-cancel-runs'));
    await find(page, 'move-facts');
    await settle(page);
    await ctx.shot('move-copying');
    await page.click(tid('move-close'));
    await settle(page);
    await page.$eval(tid('store-backups'), (el) => { el.scrollIntoView({ block: 'center' }); });
    await settle(page);
    await ctx.shot('backups');
    // the orphaned one in an external database: deleting it only takes it off the list, and says so
    await page.click(`[data-backup="notes-old-pg"] ${tid('backup-delete')}`);
    await find(page, 'confirm');
    await settle(page);
    await ctx.shot('backup-delete-confirm');
    await page.click(tid('confirm'));
    await find(page, 'backup-note');
    await page.$eval(tid('store-backups'), (el) => { el.scrollIntoView({ block: 'center' }); });
    await settle(page);
    await ctx.shot('backup-deleted-note');

    // removing it asks whether to keep its data, keep preselected
    await open(ctx, '/admin/systems/notes', tid('act-remove'));
    await page.click(tid('act-remove'));
    await find(page, 'remove-store');
    check(await page.$eval(`${tid('remove-keep')} input`, (el) => el instanceof HTMLInputElement && el.checked), 'keep its data is preselected');
    await settle(page);
    await ctx.shot('remove-dialog');
  },
});

/** Open the move dialog and move the store to an external Postgres database in `schema`. */
async function moveTo(ctx: FeatureContext, schema: string): Promise<void> {
  const { page } = ctx;
  await page.waitForSelector(`${tid('store-move')}:not([disabled])`, { timeout: 30_000 });
  await page.click(tid('store-move'));
  await find(page, 'move-pick');
  await page.click(`${tid('store-choice-external')} input`);
  await find(page, 'store-external');
  await page.type(`${tid('store-connection')} input`, 'postgres://notes:pw@db.local:5432/app');
  await page.type(`${tid('store-schema')} input`, schema);
  await page.click(tid('move-start'));
}

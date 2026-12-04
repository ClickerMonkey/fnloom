/**
 * Build 9's fleet pages, which only rendering can check: the mcp system's MCP servers admin page (the list with a
 * server's state, the add dialog switched to a command, a server's overview and settings), the api system's API
 * services admin page (the list, and a service's settings: how it signs in, never the secret), both drawn from their
 * systems' client builds inside the admin area, the old admin links leading there, and the MCP connect page's
 * instance cards.
 */
import type { Scenario } from '../harness.ts';
import { adminPage, check, settle, signedIn, tracked } from './steps.ts';

export const build9: Scenario = {
  name: 'build9',
  description: 'MCP servers and API services: list, add, overview, settings, old links, and connecting to one instance.',
  async run(ctx) {
    const { page } = ctx;
    await tracked(ctx, async (shot) => {
      await adminPage(ctx, '/admin/s/mcp/servers', '[data-testid="mcp-servers"] [data-testid="status"]');
      check(await page.$('[data-testid="admin-nav-mcp-servers"][aria-current="page"]') !== null, 'the admin nav should mark MCP servers');
      await shot('mcp-servers');

      await page.click('[data-testid="add-mcp-server"]');
      await page.waitForSelector('[data-testid="mcp-server-form"]');
      await page.click('[data-testid="server-transport"] button:last-child');
      await page.waitForSelector('[data-testid="server-command"]');
      await page.type('[data-testid="server-label"] input', 'Git Hub');
      check(await page.$eval('[data-testid="instance-name"] input', (el) => (el instanceof HTMLInputElement ? el.value : '')) === 'git-hub', 'the instance name should follow the label');
      await settle(page);
      await shot('mcp-add-command');
      await page.keyboard.press('Escape');

      await adminPage(ctx, '/admin/s/mcp/servers/linear', '[data-testid="server-needs-auth"]');
      await shot('mcp-server');
      await adminPage(ctx, '/admin/s/mcp/servers/linear/settings', '[data-testid="server-settings"] [data-testid="remote-auth"]');
      await shot('mcp-server-settings');
      // an old link leads to the same place
      await adminPage(ctx, '/admin/mcp-servers/linear/settings', '[data-testid="server-settings"]');
      check(new URL(page.url()).pathname === '/admin/s/mcp/servers/linear/settings', 'the old MCP server link should lead to its new page');

      await adminPage(ctx, '/admin/s/api/services', '[data-testid="api-services"] [data-testid="status"]');
      check(await page.$('[data-testid="admin-nav-api-services"][aria-current="page"]') !== null, 'the admin nav should mark API services');
      await shot('api-services');
      await adminPage(ctx, '/admin/s/api/services/github/settings', '[data-testid="service-settings"] [data-testid="remote-auth"]');
      check(await page.$('[data-testid="auth-token"]') === null, 'a service never asks for its token: it is set on the sign-ins page');
      await shot('api-service-settings');
      await adminPage(ctx, '/admin/api-services/github', '[data-testid="service-facts"]');
      check(new URL(page.url()).pathname === '/admin/s/api/services/github', 'the old API service link should lead to its new page');
      await shot('api-service');

      await signedIn(ctx, '/connect/mcp');
      await page.waitForSelector('[data-testid="instance-connect"]');
      await settle(page);
      await shot('connect-instances');
    });
  },
};

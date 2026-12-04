/**
 * `npm run desktop:smoke [-- --dev] [--shots <dir>]`: starts the desktop app for real, with Playwright's Electron
 * support, in throwaway folders (its settings, the hub's data and the folder fs serves all under a new temp folder;
 * the hub listens on this computer only), and checks that:
 *
 *   0. before the first start it asks where the fs system works, with `Documents/fnloom` filled in (Documents stands in
 *      as `<temp>/documents`, so nothing lands in the real one); "Use this" keeps it in the settings;
 *   1. the app starts its own hub on a free port outside 4300 to 4351, working in that folder;
 *   2. the window shows the hub's app, signed in (not the sign-in page), on its home screen;
 *   3. quitting stops the hub and every process it started, leaving none behind;
 *   4. started again set to ask, it shows the start page, with the folder chosen and without asking again;
 *   5. with `--background`: turning on "Keep my hub running in the background" on the start page (on a new profile,
 *      after the folder question, which turning it on asks first) registers the service (on Windows a Task Scheduler
 *      task with a name of its own for the throwaway profile) and the hub runs in it, working in the chosen folder;
 *      it keeps answering after the app quits; started again, the app shows it running in the background; turning it
 *      off stops and removes the service, and nothing of it is left: no task, no files, no process.
 *      `--skip-basic` runs this step only.
 *
 * The hub gets a free port of the smoke's own (`FNLOOM_DESKTOP_PORT`), never 4300 to 4351 or 4420 (where a real app's
 * search starts). The throwaway folder is deleted at the end (`--keep` keeps it).
 *
 * It tests the packaged app in `release/<platform>-unpacked/` (on macOS `release/mac-arm64/`, or `release/mac/` on an Intel
 * Mac) (`npm run desktop:dist -- --dir`), or the one `--executable` names
 * (an extracted AppImage, in the Linux check), or with `--dev` the
 * app from source on the repository's hub. Playwright isn't a dependency: set NODE_PATH to a node_modules that has it.
 * Screenshots go to `--shots` (default: a `-shots` folder beside the throwaway one) and their paths are printed.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  dev: { type: 'boolean', default: false }, shots: { type: 'string' }, keep: { type: 'boolean', default: false },
  executable: { type: 'string' }, 'no-sandbox': { type: 'boolean', default: false },
  background: { type: 'boolean', default: false }, 'skip-basic': { type: 'boolean', default: false },
} });

const temp = mkdtempSync(join(tmpdir(), 'fnloom-desktop-smoke-'));
const shots = values.shots ?? `${temp}-shots`;
mkdirSync(shots, { recursive: true });
/** A free port the system hands out, outside 4300 to 4351 and not 4420 (where a real app's search for one starts). */
async function freePort() {
  for (;;) {
    const port = await new Promise((done, fail) => {
      const server = createServer();
      server.once('error', fail);
      server.listen({ port: 0, host: '0.0.0.0' }, () => { const { port: chosen } = server.address(); server.close(() => { done(chosen); }); });
    });
    if (!(port >= 4300 && port <= 4351) && port !== 4420) { return port; }
  }
}
const hubPort = await freePort();

const env = {
  ...process.env,
  FNLOOM_DESKTOP_PORT: String(hubPort),
  FNLOOM_DESKTOP_PROFILE: join(temp, 'profile'),
  FNLOOM_DATA: join(temp, 'data'),
  // no FNLOOM_DESKTOP_ROOT: the first start asks, with the folder under this stand-in for Documents filled in
  FNLOOM_DESKTOP_DOCUMENTS: join(temp, 'documents'),
  FNLOOM_DESKTOP_START: 'local',
  FNLOOM_DESKTOP_NETWORK: 'off',
  FNLOOM_DESKTOP_UPDATES: 'off',
};
delete env.ELECTRON_RUN_AS_NODE;
// never one of the hub's own settings from this shell
for (const name of ['FNLOOM_DESKTOP_ROOT', 'FNLOOM_PORT', 'FNLOOM_ADMIN_EMAIL', 'FNLOOM_ADMIN_PASSWORD', 'FNLOOM_DEV_ONLY', 'FNLOOM_DEV_ROOT', 'FNLOOM_HOST']) { delete env[name]; }

// on macOS, the app built for this computer's architecture (electron-builder puts the Intel one in `mac/`)
const unpacked = { win32: 'win-unpacked', darwin: process.arch === 'arm64' ? 'mac-arm64' : 'mac', linux: 'linux-unpacked' }[process.platform];
const executable = { win32: 'fnloom.exe', darwin: 'fnloom.app/Contents/MacOS/fnloom', linux: 'fnloom' }[process.platform];
const launchOptions = values.dev
  ? { executablePath: require('electron'), args: [root], env }
  // --no-sandbox: in a container, where Chromium's sandbox can't start
  : { executablePath: values.executable ?? join(root, 'release', unpacked, executable), args: values['no-sandbox'] ? ['--no-sandbox'] : [], env };
if (!values.dev && !existsSync(launchOptions.executablePath)) { throw new Error(`${launchOptions.executablePath} is missing: npm run desktop:dist -- --dir`); }

/** Every process under `pid` (Windows: from WMI; elsewhere: ps). */
function descendants(pid) {
  const rows = process.platform === 'win32'
    ? JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,@{n=\'Created\';e={$_.CreationDate.ToFileTimeUtc()}} | ConvertTo-Json -Compress'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
      .map((row) => ({ pid: row.ProcessId, parent: row.ParentProcessId, name: row.Name, created: row.Created }))
    : execFileSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf8' }).trim().split('\n').map((line) => {
      const [p, parent, ...name] = line.trim().split(/\s+/);
      return { pid: Number(p), parent: Number(parent), name: name.join(' ') };
    });
  // Windows keeps a dead parent's id on its children, and reuses ids: a child made before its "parent" is not its own
  const created = new Map(rows.map((row) => [row.pid, row.created]));
  const madeAfter = (row) => row.created === undefined || created.get(row.parent) === undefined || row.created >= created.get(row.parent);
  const found = [];
  const queue = [pid];
  while (queue.length > 0) {
    const next = queue.shift();
    for (const row of rows) { if (row.parent === next && row.pid !== next && madeAfter(row)) { found.push(row); queue.push(row.pid); } }
  }
  return found;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

const step = (name, data = {}) => { console.info(`smoke.${name}`, data); };
const result = { temp, shots: [] };

try {
  if (!values['skip-basic']) { await basic(); }
  if (values.background) { await background(); }
} finally {
  if (!values.keep) {
    try { rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 1_000 }); step('cleanup', { removed: temp }); } catch (error) { step('cleanup', { problem: String(error) }); }
  }
}
step('passed', result);

async function basic() {
// ---- 0: the first start asks where the fs system works ----
step('launch', { dev: values.dev, temp });
const app = await electron.launch({ ...launchOptions, timeout: 120_000 });
const mainPid = app.process().pid;
const page = await app.firstWindow();
const expectedRoot = join(temp, 'documents', 'fnloom');
await page.waitForSelector('#first-run:not([hidden])', { timeout: 60_000 });
await page.waitForFunction(() => document.getElementById('first-run-folder')?.textContent !== '', undefined, { timeout: 30_000 });
const prefilled = await page.textContent('#first-run-folder');
step('first-run', { prefilled });
if (prefilled !== expectedRoot) { throw new Error(`the first start offered ${prefilled}, not ${expectedRoot}`); }
const firstRunShot = join(shots, 'desktop-first-run.png');
await page.screenshot({ path: firstRunShot });
result.shots.push(firstRunShot);
await page.click('#first-run-use');

// ---- 1 to 3: the local hub, signed in, then quit ----
await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//, { timeout: 480_000 });
const port = Number(new URL(page.url()).port);
step('hub.open', { url: page.url(), port });
if (port >= 4300 && port <= 4351) { throw new Error(`the hub took port ${port}, one of 4300-4351`); }
if (port !== hubPort) { throw new Error(`the hub took port ${port}, not the smoke's ${hubPort}`); }
if (!existsSync(expectedRoot)) { throw new Error(`the hub didn't make its folder ${expectedRoot}`); }

// signed in: the app leaves /sign-in alone and shows its shell; the session is kept as any sign-in is
await page.waitForFunction(() => !location.pathname.startsWith('/sign-in') && !location.pathname.startsWith('/setup') && localStorage.getItem('harness.session') !== null, undefined, { timeout: 120_000 });
await page.waitForSelector('nav, [role="navigation"]', { timeout: 60_000 });
await page.waitForTimeout(2_500);
const home = { url: page.url(), title: await page.title(), path: new URL(page.url()).pathname };
step('home', home);
const homeShot = join(shots, 'desktop-home.png');
await page.screenshot({ path: homeShot });
result.shots.push(homeShot);

const children = descendants(mainPid);
// the hub runs on the bundled node: the process named node (node.exe), or whose command starts with a node binary (ps args)
const hubProcesses = children.filter((row) => /(^|[\\/])node(\.exe)?(\s|$)/i.test(row.name));
step('processes', { electron: mainPid, children: children.length, node: hubProcesses.map((row) => row.pid) });
if (hubProcesses.length === 0) { throw new Error('no hub process found under the app'); }

const closed = new Promise((done) => { app.process().once('exit', done); });
await app.evaluate(({ app: electronApp }) => { electronApp.quit(); });
await Promise.race([closed, new Promise((_, fail) => { setTimeout(() => { fail(new Error('the app did not quit within 60 s')); }, 60_000); })]);
// give the operating system a moment to reap what was ended
await new Promise((done) => { setTimeout(done, 3_000); });
const left = children.filter((row) => alive(row.pid));
step('quit', { left: left.map((row) => `${row.pid} ${row.name}`) });
if (left.length > 0) { throw new Error(`processes left after quitting: ${left.map((row) => `${row.pid} ${row.name}`).join(', ')}`); }
const saved = JSON.parse(readFileSync(join(temp, 'profile', 'settings.json'), 'utf8'));
step('first-run.saved', { root: saved.local?.root, rootAsked: saved.local?.rootAsked });
if (saved.local?.root !== expectedRoot || saved.local?.rootAsked !== true) { throw new Error(`the settings didn't keep the folder: ${JSON.stringify(saved.local)}`); }

// ---- 4: the start page ----
const again = await electron.launch({ ...launchOptions, env: { ...env, FNLOOM_DESKTOP_START: 'ask' }, timeout: 120_000 });
const start = await again.firstWindow();
await start.waitForSelector('#local-status', { timeout: 60_000 });
await start.waitForFunction(() => document.getElementById('data-path')?.textContent !== '', undefined, { timeout: 30_000 });
const launcherShot = join(shots, 'desktop-start-page.png');
await start.screenshot({ path: launcherShot });
result.shots.push(launcherShot);
const startPage = { status: await start.textContent('#local-status'), data: await start.textContent('#data-path'), root: await start.textContent('#root-path'), asked: await start.isVisible('#first-run') };
step('start-page', startPage);
if (startPage.root !== expectedRoot) { throw new Error(`the start page shows ${startPage.root}, not ${expectedRoot}`); }
if (startPage.asked) { throw new Error('the start page asked for the folder again'); }
const againClosed = new Promise((done) => { again.process().once('exit', done); });
await again.evaluate(({ app: electronApp }) => { electronApp.quit(); });
await againClosed;
}

// ---- 5: the hub in the background ----

/** Whether a hub answers on a port. */
async function answers(port) {
  try { return (await fetch(`http://127.0.0.1:${port}/readyz`, { signal: AbortSignal.timeout(5_000) })).ok; } catch { return false; }
}

async function waitFor(what, check, timeout) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await check()) { return; }
    await new Promise((done) => { setTimeout(done, 1_000); });
  }
  throw new Error(`${what} within ${Math.round(timeout / 1000)} s`);
}

/** The service's name for this throwaway profile (`serviceName` in src/main/background.ts). */
function serviceName(profile) {
  return `fnloom-hub-${createHash('sha256').update(profile).digest('hex').slice(0, 8)}`;
}

/** Whether the operating system has the service registered. */
function registered(name) {
  const [command, args] = {
    win32: ['schtasks', ['/Query', '/TN', name]],
    darwin: ['launchctl', ['print', `gui/${process.getuid?.()}/com.fnloom.${name.replace(/^fnloom-/, '').replace(/-/g, '.')}`]],
    linux: ['systemctl', ['--user', 'is-enabled', `${name}.service`]],
  }[process.platform];
  try { execFileSync(command, args, { stdio: 'ignore' }); return true; } catch { return false; }
}

/** Processes whose command line names the throwaway folder (the service's program and the hub it runs). */
function processesOf(folder) {
  if (process.platform === 'win32') {
    const rows = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
    return rows.filter((row) => typeof row.CommandLine === 'string' && row.CommandLine.includes(folder) && row.ProcessId !== process.pid).map((row) => `${row.ProcessId} ${row.Name}`);
  }
  return execFileSync('ps', ['-A', '-o', 'pid=,args='], { encoding: 'utf8' }).trim().split('\n').filter((line) => line.includes(folder)).map((line) => line.trim());
}

async function quit(electronApp) {
  const gone = new Promise((done) => { electronApp.process().once('exit', done); });
  await electronApp.evaluate(({ app: a }) => { a.quit(); });
  await Promise.race([gone, new Promise((_, fail) => { setTimeout(() => { fail(new Error('the app did not quit within 60 s')); }, 60_000); })]);
}

async function background() {
  const profile = env.FNLOOM_DESKTOP_PROFILE;
  const name = serviceName(profile);
  const serviceFolder = join(profile, 'service');
  const askEnv = { ...env, FNLOOM_DESKTOP_START: 'ask' };
  step('background.launch', { name });
  if (registered(name)) { throw new Error(`a service named ${name} is registered already`); }
  let port;
  try {
    const first = await electron.launch({ ...launchOptions, env: askEnv, timeout: 120_000 });
    const page = await first.firstWindow();
    await page.waitForSelector('#background', { timeout: 60_000 });
    // a new profile asks once; "Continue" with the box ticked turns it on
    await page.waitForSelector('#first-run-background:not([hidden])', { timeout: 30_000 });
    const askShot = join(shots, 'desktop-background-ask.png');
    await page.screenshot({ path: askShot });
    result.shots.push(askShot);
    await page.click('#ask-background-continue');
    const expectedRoot = join(temp, 'documents', 'fnloom');
    if (values['skip-basic']) {
      // a new profile: turning it on asks where the fs system works first, and nothing is registered until answered
      await page.waitForSelector('#first-run:not([hidden])', { timeout: 30_000 });
      step('background.first-run', { folder: await page.textContent('#first-run-folder'), registered: registered(name) });
      if (registered(name)) { throw new Error('the service was registered before the folder question was answered'); }
      await page.click('#first-run-use');
    } else if (await page.isVisible('#first-run')) {
      throw new Error('turning the background on asked for the folder again');
    }
    await page.waitForFunction(() => /in the background/.test(document.getElementById('local-status')?.textContent ?? ''), undefined, { timeout: 480_000 });
    const status = await page.textContent('#local-status');
    port = Number(/port (\d+)/.exec(status ?? '')?.[1]);
    step('background.running', { status, port, registered: registered(name) });
    if (!(port > 0) || (port >= 4300 && port <= 4351) || port !== hubPort) { throw new Error(`the background hub took port ${port}, not the smoke's ${hubPort}`); }
    // the service works in the folder chosen at the first start, with the data in the throwaway one
    const config = JSON.parse(readFileSync(join(serviceFolder, 'config.json'), 'utf8'));
    step('background.config', { root: config.root, data: config.data });
    if (config.root !== expectedRoot || config.data !== env.FNLOOM_DATA) { throw new Error(`the service's folders are ${config.root} and ${config.data}`); }
    if (!registered(name)) { throw new Error('the service is not registered'); }
    const onShot = join(shots, 'desktop-background-on.png');
    await page.screenshot({ path: onShot });
    result.shots.push(onShot);
    await quit(first);

    // ---- the app is closed: the hub keeps answering ----
    await new Promise((done) => { setTimeout(done, 5_000); });
    if (!await answers(port)) { throw new Error('the hub stopped when the app quit'); }
    step('background.app-closed', { answers: true, processes: processesOf(temp) });

    // ---- started again: shows it running in the background; turned off, it is all gone ----
    const second = await electron.launch({ ...launchOptions, env: askEnv, timeout: 120_000 });
    const again = await second.firstWindow();
    await again.waitForFunction(() => /in the background/.test(document.getElementById('local-status')?.textContent ?? ''), undefined, { timeout: 120_000 });
    step('background.reopened', { status: await again.textContent('#local-status'), checked: await again.isChecked('#background') });
    await again.click('#background');
    await again.waitForFunction(() => {
      const status = document.getElementById('local-status')?.textContent ?? '';
      const box = document.getElementById('background');
      return box instanceof HTMLInputElement && !box.checked && !box.disabled && !/in the background|Stopping/.test(status);
    }, undefined, { timeout: 120_000 });
    step('background.off', { status: await again.textContent('#local-status') });
    await quit(second);
    await new Promise((done) => { setTimeout(done, 3_000); });
  } catch (error) {
    // whatever happened, nothing is left running: ask the service to stop, then end what is left
    if (processesOf(temp).length > 0) {
      step('background.cleanup.processes', { left: processesOf(temp) });
      mkdirSync(serviceFolder, { recursive: true });
      writeFileSync(join(serviceFolder, 'stop'), 'smoke');
      await waitFor('the service stopping', () => processesOf(temp).length === 0, 40_000).catch(() => undefined);
      for (const row of processesOf(temp)) {
        const pid = Number(row.split(' ')[0]);
        if (process.platform === 'win32') { try { execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } } else { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
      }
    }
    throw error;
  } finally {
    // whatever happened, nothing is left registered
    if (registered(name)) {
      step('background.cleanup', { name });
      if (process.platform === 'win32') { try { execFileSync('schtasks', ['/End', '/TN', name], { stdio: 'ignore' }); } catch { /* not running */ } try { execFileSync('schtasks', ['/Delete', '/TN', name, '/F'], { stdio: 'ignore' }); } catch { /* gone */ } }
    }
  }
  const left = processesOf(temp);
  const files = existsSync(serviceFolder) ? readdirSync(serviceFolder) : [];
  step('background.gone', { registered: registered(name), answers: await answers(port), left, files });
  if (registered(name)) { throw new Error('the service is still registered'); }
  if (await answers(port)) { throw new Error('the hub still answers after turning it off'); }
  if (left.length > 0) { throw new Error(`processes left: ${left.join(', ')}`); }
  if (files.length > 0) { throw new Error(`service files left: ${files.join(', ')}`); }
}

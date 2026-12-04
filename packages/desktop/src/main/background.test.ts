import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  afterRemoveCommands, autostartEntry, BackgroundService, definitionPath, desktopQuote, findOnPath, forceStopCommands, hiddenScript, launchLabel,
  programArgs, registerCommands, registeredCommand, SERVICE_NAME, serviceDefinition, serviceLayout, serviceName, startCommands, systemdQuote,
  unregisterCommands, type BackgroundDeps, type LayoutContext, type ServiceLayout,
} from './background.ts';
import { hubArgs, hubEnv } from './hub-command.ts';
import { parseServiceConfig, type ServiceConfig } from './service-config.ts';

const base: LayoutContext = {
  platform: 'win32', profile: join('C:', 'Users', 'Ann', 'AppData', 'Roaming', 'fnloom'), profileOverride: undefined,
  node: join('C:', 'Program Files', 'fnloom', 'resources', 'runtime', 'node', 'node.exe'), appImage: undefined,
  home: join('C:', 'Users', 'Ann'), env: { USERDOMAIN: 'DESK', SystemRoot: 'C:\\Windows' }, uid: undefined, username: 'Ann', systemd: false,
};

function layoutFor(change: Partial<LayoutContext>): ServiceLayout {
  const layout = serviceLayout({ ...base, ...change });
  if (layout === undefined) { throw new Error('no layout'); }
  return layout;
}

const windows = layoutFor({});
const mac = layoutFor({ platform: 'darwin', profile: '/Users/ann/Library/Application Support/fnloom', node: '/Applications/fnloom.app/Contents/Resources/runtime/node/bin/node', home: '/Users/ann', uid: 501, env: {} });
const systemd = layoutFor({ platform: 'linux', profile: '/home/ann/.config/fnloom', node: '/opt/fnloom/resources/runtime/node/bin/node', home: '/home/ann', uid: 1000, env: {}, systemd: true });
const autostart = layoutFor({ platform: 'linux', profile: '/home/ann/.config/fnloom', node: '/opt/fnloom/resources/runtime/node/bin/node', home: '/home/ann', uid: 1000, env: { XDG_CONFIG_HOME: '/home/ann/cfg' }, systemd: false });
const appImage = layoutFor({ platform: 'linux', profile: '/home/ann/.config/fnloom', node: '/tmp/.mount_x/resources/runtime/node/bin/node', appImage: '/home/ann/Apps/fnloom 0.8.AppImage', home: '/home/ann', uid: 1000, env: {}, systemd: true });

const text = (layout: ServiceLayout, index = 0): string => {
  const file = serviceDefinition(layout)[index];
  if (file === undefined) { throw new Error('no file'); }
  return file.data.toString('utf8');
};

describe('the background service on each computer', () => {
  it('names the service, with a name of its own for another app profile', () => {
    expect(serviceName(undefined)).toBe(SERVICE_NAME);
    expect(serviceName('')).toBe('fnloom-hub');
    expect(serviceName('/tmp/profile')).toMatch(/^fnloom-hub-[0-9a-f]{8}$/);
    expect(serviceName('/tmp/profile')).toBe(serviceName('/tmp/profile'));
    expect(serviceName('/tmp/profile')).not.toBe(serviceName('/tmp/other'));
    expect(launchLabel('fnloom-hub')).toBe('com.fnloom.hub');
    expect(launchLabel('fnloom-hub-1a2b3c4d')).toBe('com.fnloom.hub.1a2b3c4d');
  });

  it('picks the kind for each operating system, and none elsewhere', () => {
    expect([windows.kind, mac.kind, systemd.kind, autostart.kind]).toEqual(['task-scheduler', 'launch-agent', 'systemd', 'autostart']);
    expect(serviceLayout({ ...base, platform: 'freebsd' })).toBeUndefined();
    expect(windows.user).toBe('DESK\\Ann');
    expect(layoutFor({ env: {} }).user).toBe('Ann');
    expect(windows.folder).toBe(join(base.profile, 'service'));
    expect(autostart.configHome).toBe('/home/ann/cfg');
    expect(systemd.configHome).toBe(join('/home/ann', '.config'));
  });

  it('runs the program with the runtime\'s Node.js, or as an AppImage run as Node.js', () => {
    expect(programArgs(windows)).toEqual([base.node, join(windows.folder, 'runner.js'), join(windows.folder, 'config.json')]);
    expect(appImage.program).toEqual(['/home/ann/Apps/fnloom 0.8.AppImage']);
    expect(appImage.programEnv).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
    expect(windows.programEnv).toEqual({});
    // an AppImage is a Linux thing only
    expect(layoutFor({ appImage: 'C:\\x.AppImage' }).program).toEqual([base.node]);
  });

  it('Windows: a Task Scheduler task for this user at sign-in, through a hidden script', () => {
    const [script, task] = serviceDefinition(windows);
    expect(script?.path).toBe(join(windows.folder, 'run-hidden.vbs'));
    const vbs = script?.data.toString('utf8') ?? '';
    expect(vbs).toContain(`code = shell.Run("""${base.node}"" ""${join(windows.folder, 'runner.js')}"" ""${join(windows.folder, 'config.json')}""", 0, True)`);
    expect(vbs).toContain('WScript.Quit code');
    expect(hiddenScript(['a b', 'c'])).toContain('shell.Run("""a b"" ""c""", 0, True)');

    expect(task?.path).toBe(definitionPath(windows));
    expect(task?.path).toBe(join(windows.folder, 'task.xml'));
    // UTF-16 with its byte order mark, as Task Scheduler reads it
    expect([...(task?.data.subarray(0, 2) ?? [])]).toEqual([0xff, 0xfe]);
    const xml = task?.data.subarray(2).toString('utf16le') ?? '';
    expect(xml).toContain('<LogonTrigger>');
    expect(xml).toMatch(/<LogonTrigger>[\s\S]*<UserId>DESK\\Ann<\/UserId>/);
    expect(xml).toContain('<LogonType>InteractiveToken</LogonType>');
    expect(xml).toContain('<RunLevel>LeastPrivilege</RunLevel>');
    expect(xml).toContain('<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>');
    expect(xml).toMatch(/<RestartOnFailure>\s*<Interval>PT1M<\/Interval>\s*<Count>999<\/Count>/);
    expect(xml).toContain('<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>');
    expect(xml).toContain(`<Command>${join('C:\\Windows', 'System32', 'wscript.exe')}</Command>`);
    expect(xml).toContain(`<Arguments>//B //NoLogo "${join(windows.folder, 'run-hidden.vbs')}"</Arguments>`);
  });

  it('Windows: escapes what XML needs in a path', () => {
    const odd = layoutFor({ profile: 'C:\\Users\\A&B <x>\\fnloom' });
    const xml = serviceDefinition(odd)[1]?.data.subarray(2).toString('utf16le') ?? '';
    expect(xml).toContain('A&amp;B &lt;x&gt;');
    expect(xml).not.toContain('A&B');
  });

  it('macOS: a LaunchAgent that starts at sign-in and comes back unless it was asked to stop', () => {
    expect(definitionPath(mac)).toBe(join('/Users/ann', 'Library', 'LaunchAgents', 'com.fnloom.hub.plist'));
    const plist = text(mac);
    expect(plist).toContain('<key>Label</key>\n  <string>com.fnloom.hub</string>');
    expect(plist).toContain(`<string>${mac.program[0] ?? ''}</string>`);
    expect(plist).toContain(`<string>${join(mac.folder, 'config.json')}</string>`);
    expect(plist).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/);
    expect(plist).not.toContain('EnvironmentVariables');
    expect(plist).toContain('Application Support');
  });

  it('Linux: a systemd user unit, restarted on failure, quoted for systemd', () => {
    expect(definitionPath(systemd)).toBe(join('/home/ann', '.config', 'systemd', 'user', 'fnloom-hub.service'));
    const unit = text(systemd);
    expect(unit).toContain(`ExecStart="${systemd.program[0] ?? ''}" "${join(systemd.folder, 'runner.js')}" "${join(systemd.folder, 'config.json')}"`.replace(/\\/g, '\\\\'));
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('KillMode=mixed');
    expect(unit).toContain('WantedBy=default.target');
    expect(unit).not.toContain('Environment=');
    expect(systemdQuote('/a b/100%/$HOME/"x"')).toBe('"/a b/100%%/$$HOME/\\"x\\""');
  });

  it('Linux: an AppImage runs itself as Node.js', () => {
    const unit = text(appImage);
    expect(unit).toContain('Environment="ELECTRON_RUN_AS_NODE=1"');
    expect(unit).toContain('ExecStart="/home/ann/Apps/fnloom 0.8.AppImage" ');
  });

  it('Linux without systemd: an autostart entry', () => {
    expect(definitionPath(autostart)).toBe(join('/home/ann/cfg', 'autostart', 'fnloom-hub.desktop'));
    const entry = text(autostart);
    expect(entry).toContain('[Desktop Entry]');
    expect(entry).toContain(`Exec=${programArgs(autostart).map(desktopQuote).join(' ')}`);
    expect(entry).toContain('NoDisplay=true');
    const asAppImage = autostartEntry({ ...autostart, program: ['/x/fnloom app.AppImage'], programEnv: { ELECTRON_RUN_AS_NODE: '1' } }, ['/x/fnloom app.AppImage', '/r.js', '/c.json']);
    expect(asAppImage).toContain('Exec=env ELECTRON_RUN_AS_NODE=1 "/x/fnloom app.AppImage" /r.js /c.json');
    expect(desktopQuote('/a/b')).toBe('/a/b');
    expect(desktopQuote('/a b/$x"%')).toBe('"/a b/\\$x\\"%%"');
  });

  it('builds the commands for each operating system', () => {
    const plain = (commands: readonly { command: string; args: readonly string[]; ignoreFailure?: boolean }[]) => commands.map((c) => `${c.command} ${c.args.join(' ')}${c.ignoreFailure === true ? ' (may fail)' : ''}`);
    expect(plain(registerCommands(windows))).toEqual([`schtasks /Create /TN fnloom-hub /XML ${join(windows.folder, 'task.xml')} /F`]);
    expect(plain(startCommands(windows))).toEqual(['schtasks /Run /TN fnloom-hub']);
    expect(plain(forceStopCommands(windows))).toEqual(['schtasks /End /TN fnloom-hub (may fail)']);
    expect(plain(unregisterCommands(windows))).toEqual(['schtasks /Delete /TN fnloom-hub /F (may fail)']);
    expect(registeredCommand(windows)).toEqual({ command: 'schtasks', args: ['/Query', '/TN', 'fnloom-hub'] });

    expect(plain(registerCommands(mac))).toEqual(['launchctl bootout gui/501/com.fnloom.hub (may fail)', `launchctl bootstrap gui/501 ${definitionPath(mac)}`]);
    expect(plain(startCommands(mac))).toEqual(['launchctl kickstart gui/501/com.fnloom.hub']);
    expect(plain(forceStopCommands(mac))).toEqual(['launchctl bootout gui/501/com.fnloom.hub (may fail)']);
    expect(plain(unregisterCommands(mac))).toEqual(['launchctl bootout gui/501/com.fnloom.hub (may fail)']);
    expect(registeredCommand(mac)?.args).toEqual(['print', 'gui/501/com.fnloom.hub']);

    expect(plain(registerCommands(systemd))).toEqual(['systemctl --user daemon-reload', 'systemctl --user enable fnloom-hub.service']);
    expect(plain(startCommands(systemd))).toEqual(['systemctl --user start fnloom-hub.service']);
    expect(plain(forceStopCommands(systemd))).toEqual(['systemctl --user stop fnloom-hub.service (may fail)']);
    expect(plain(unregisterCommands(systemd))).toEqual(['systemctl --user disable --now fnloom-hub.service (may fail)']);
    expect(plain(afterRemoveCommands(systemd))).toEqual(['systemctl --user daemon-reload (may fail)']);
    expect(registeredCommand(systemd)?.args).toEqual(['--user', 'is-enabled', 'fnloom-hub.service']);

    for (const make of [registerCommands, startCommands, forceStopCommands, unregisterCommands, afterRemoveCommands]) { expect(make(autostart)).toEqual([]); }
    expect(registeredCommand(autostart)).toBeUndefined();
    expect(afterRemoveCommands(windows)).toEqual([]);
  });

  it('finds Node.js on PATH for development', () => {
    const found = new Set([join('C:\\node', 'node.exe'), join('/usr/local/bin', 'node')]);
    expect(findOnPath('node', { Path: 'C:\\nope;C:\\node', PATHEXT: '.COM;.EXE' }, 'win32', (path) => found.has(path))).toBe(join('C:\\node', 'node.exe'));
    expect(findOnPath('node', { PATH: '/usr/bin:/usr/local/bin' }, 'linux', (path) => found.has(path))).toBe(join('/usr/local/bin', 'node'));
    expect(findOnPath('/opt/node', { PATH: '' }, 'linux', () => false)).toBe('/opt/node');
    expect(findOnPath('node', { PATH: '' }, 'linux', () => false)).toBe('node');
  });
});

// ---- running it, with the operating system faked ----

const config: ServiceConfig = {
  version: '0.8.0', runtime: { node: base.node, cli: 'C:\\fnloom\\cli.mjs', path: ['C:\\fnloom\\node'] }, port: 4421,
  data: 'C:\\data', root: 'C:\\files', network: false, log: 'C:\\logs\\local-hub.log', stopFile: join(windows.folder, 'stop'), pidFile: join(windows.folder, 'runner.pid'),
};

interface Fake {
  readonly deps: BackgroundDeps;
  readonly files: Map<string, Buffer>;
  readonly ran: string[];
  readonly running: Set<number>;
  readonly killed: number[];
  readonly spawned: string[];
  /** Files written long ago (a pid file left by a run that ended without cleaning up). */
  readonly stale: Set<string>;
}

/** A fake computer: files in memory, commands recorded; the program "runs" while its pid is in `running`. */
function fake(options: { registered?: boolean; stops?: boolean; fail?: string; folder?: string } = {}): Fake {
  const pidFile = join(options.folder ?? windows.folder, 'runner.pid');
  const stopFile = join(options.folder ?? windows.folder, 'stop');
  const files = new Map<string, Buffer>();
  const ran: string[] = [];
  const running = new Set<number>();
  const killed: number[] = [];
  const spawned: string[] = [];
  const stale = new Set<string>();
  let registered = options.registered ?? false;
  const startProgram = (): void => { running.add(77); files.set(pidFile, Buffer.from('77')); };
  const deps: BackgroundDeps = {
    run: (command, args) => {
      const line = `${command} ${args.join(' ')}`;
      ran.push(line);
      if (options.fail !== undefined && line.includes(options.fail)) { return Promise.resolve({ code: 1, output: 'Access is denied.' }); }
      if (args.includes('/Create') || args.includes('enable') || args.includes('bootstrap')) { registered = true; }
      if (args.includes('/Delete') || args.includes('disable') || args.includes('bootout')) { registered = false; }
      if (args.includes('/Query') || args.includes('is-enabled') || args.includes('print')) { return Promise.resolve({ code: registered ? 0 : 1, output: '' }); }
      if (args.includes('/Run') || args.includes('start') || args.includes('kickstart')) { startProgram(); }
      if (args.includes('/End')) { running.clear(); }
      return Promise.resolve({ code: 0, output: '' });
    },
    readFile: (path) => files.get(path),
    age: (path) => (files.has(path) ? (stale.has(path) ? 60_000 : 1_000) : undefined),
    writeFile: (path, data) => {
      files.set(path, data);
      // the program sees the stop file and exits
      if (path === stopFile && options.stops !== false) { running.clear(); }
    },
    removeFile: (path) => { files.delete(path); },
    alive: (pid) => running.has(pid),
    killTree: (pid) => { killed.push(pid); running.delete(pid); },
    spawnDetached: (command, args) => { spawned.push([command, ...args].join(' ')); startProgram(); },
    sleep: () => Promise.resolve(),
  };
  return { deps, files, ran, running, killed, spawned, stale };
}

const content = { runner: Buffer.from('// runner'), config };

describe('the background service, run', () => {
  it('turned on: writes its files, registers and starts it', async () => {
    const os = fake();
    const service = new BackgroundService(windows, os.deps, 1_000);
    await service.enable(content);
    expect([...os.files.keys()]).toEqual(expect.arrayContaining([join(windows.folder, 'runner.js'), join(windows.folder, 'config.json'), join(windows.folder, 'run-hidden.vbs'), join(windows.folder, 'task.xml')]));
    expect(parseServiceConfig(JSON.parse(os.files.get(join(windows.folder, 'config.json'))?.toString('utf8') ?? '{}'))).toEqual(config);
    expect(os.ran).toEqual([`schtasks /Create /TN fnloom-hub /XML ${join(windows.folder, 'task.xml')} /F`, 'schtasks /Run /TN fnloom-hub']);
    expect(service.running).toBe(true);
    expect(service.pid()).toBe(77);
  });

  it('says why registering failed', async () => {
    const os = fake({ fail: '/Create' });
    await expect(new BackgroundService(windows, os.deps).enable(content)).rejects.toThrow(/schtasks \/Create .* failed \(exit code 1\): Access is denied\./);
  });

  it('stops by asking with the stop file, with no force when it goes', async () => {
    const os = fake();
    const service = new BackgroundService(windows, os.deps, 1_000);
    await service.enable(content);
    os.ran.length = 0;
    await service.stop();
    expect(service.running).toBe(false);
    expect(os.ran).toEqual([]);
    expect(os.killed).toEqual([]);
    expect(os.files.has(config.stopFile)).toBe(false);
    // nothing running: nothing to do
    await service.stop();
    expect(os.ran).toEqual([]);
  });

  it('makes a service stop that didn\'t when asked', async () => {
    const os = fake({ stops: false, folder: mac.folder });
    os.running.add(77);
    os.files.set(join(mac.folder, 'runner.pid'), Buffer.from('77'));
    const service = new BackgroundService(mac, os.deps, 1_000);
    await os.deps.run('launchctl', ['bootstrap', 'gui/501', definitionPath(mac)]);
    os.ran.length = 0;
    await service.stop();
    // unloaded, so launchd doesn't start it again; then ended
    expect(os.ran).toEqual(['launchctl bootout gui/501/com.fnloom.hub']);
    expect(os.killed).toEqual([77]);
    expect(os.files.has(join(mac.folder, 'runner.pid'))).toBe(false);
    // the next start loads it again
    os.ran.length = 0;
    await service.start();
    expect(os.ran).toEqual(['launchctl print gui/501/com.fnloom.hub', 'launchctl bootout gui/501/com.fnloom.hub', `launchctl bootstrap gui/501 ${definitionPath(mac)}`]);
  });

  it('takes a pid file left from a run that ended without cleaning up as not running', async () => {
    const os = fake();
    const service = new BackgroundService(windows, os.deps, 1_000);
    os.files.set(service.paths.pidFile, Buffer.from('77'));
    os.running.add(77); // by now another process's
    os.stale.add(service.paths.pidFile);
    expect(service.running).toBe(false);
    await service.stop();
    expect(os.killed).toEqual([]);
    await service.enable(content);
    expect(os.ran).toContain('schtasks /Run /TN fnloom-hub');
  });

  it('keeps its files when the operating system wouldn\'t unregister it', async () => {
    const os = fake({ fail: '/Delete' });
    const service = new BackgroundService(windows, os.deps, 1_000);
    await service.enable(content);
    await expect(service.disable()).rejects.toThrow(/still has the background service registered/);
    expect(os.files.has(join(windows.folder, 'run-hidden.vbs'))).toBe(true);
    expect(os.files.has(service.paths.runner)).toBe(true);
  });

  it('turned off: stops, unregisters and removes its files', async () => {
    const os = fake({ folder: systemd.folder });
    const service = new BackgroundService(systemd, os.deps, 1_000);
    await service.enable({ ...content, config: { ...config, stopFile: service.paths.stopFile, pidFile: service.paths.pidFile } });
    os.ran.length = 0;
    os.files.set(service.paths.pidFile, Buffer.from('77'));
    await service.disable();
    expect(os.ran).toEqual(['systemctl --user disable --now fnloom-hub.service', 'systemctl --user is-enabled fnloom-hub.service', 'systemctl --user daemon-reload']);
    expect([...os.files.keys()]).toEqual([]);
    expect(await service.registered()).toBe(false);
  });

  it('at the app\'s start: leaves an up-to-date running service alone', async () => {
    const os = fake();
    const service = new BackgroundService(windows, os.deps, 1_000);
    await service.enable(content);
    os.ran.length = 0;
    expect(await service.sync(content)).toBe('unchanged');
    expect(os.ran).toEqual(['schtasks /Query /TN fnloom-hub']);
  });

  it('at the app\'s start: restarts it after an update (its config or program changed)', async () => {
    const os = fake();
    const service = new BackgroundService(windows, os.deps, 1_000);
    await service.enable(content);
    os.ran.length = 0;
    expect(await service.sync({ ...content, config: { ...config, version: '0.8.1' } })).toBe('restarted');
    expect(os.ran).toEqual(['schtasks /Query /TN fnloom-hub', 'schtasks /Run /TN fnloom-hub']);
    expect(os.files.get(join(windows.folder, 'config.json'))?.toString('utf8')).toContain('"version": "0.8.1"');
    expect(service.running).toBe(true);
  });

  it('at the app\'s start: registers it again when the app moved, or it was unregistered', async () => {
    const os = fake();
    const service = new BackgroundService(windows, os.deps, 1_000);
    await service.enable(content);
    os.ran.length = 0;
    const moved = new BackgroundService({ ...windows, program: ['D:\\fnloom\\node.exe'] }, os.deps, 1_000);
    expect(await moved.sync(content)).toBe('registered');
    expect(os.ran).toEqual([`schtasks /Create /TN fnloom-hub /XML ${join(windows.folder, 'task.xml')} /F`, 'schtasks /Run /TN fnloom-hub']);
    expect(os.files.get(join(windows.folder, 'run-hidden.vbs'))?.toString('utf8')).toContain('D:\\fnloom\\node.exe');

    await os.deps.run('schtasks', ['/Delete', '/TN', 'fnloom-hub', '/F']);
    os.ran.length = 0;
    expect(await moved.sync(content)).toBe('registered');
    expect(os.ran[1]).toContain('/Create');
  });

  it('at the app\'s start: starts a registered service that isn\'t running', async () => {
    const os = fake();
    const service = new BackgroundService(windows, os.deps, 1_000);
    await service.enable(content);
    await service.stop();
    os.ran.length = 0;
    expect(await service.sync(content)).toBe('started');
    expect(os.ran).toEqual(['schtasks /Query /TN fnloom-hub', 'schtasks /Run /TN fnloom-hub']);
  });

  it('writes a changed config only, for the next start', async () => {
    const os = fake();
    const service = new BackgroundService(windows, os.deps, 1_000);
    await service.enable(content);
    const before = os.files.get(join(windows.folder, 'config.json'));
    service.writeConfig(config);
    expect(os.files.get(join(windows.folder, 'config.json'))).toBe(before);
    service.writeConfig({ ...config, root: 'D:\\work' });
    expect(os.files.get(join(windows.folder, 'config.json'))?.toString('utf8')).toContain('D:\\\\work');
  });

  it('without systemd: the app starts the program itself, and stops it by its process', async () => {
    const os = fake({ stops: false, folder: autostart.folder });
    const service = new BackgroundService(autostart, os.deps, 1_000);
    await service.enable({ ...content, config: { ...config, pidFile: service.paths.pidFile } });
    expect(os.ran).toEqual([]);
    expect(os.spawned).toEqual([programArgs(autostart).join(' ')]);
    expect(os.files.has(definitionPath(autostart))).toBe(true);
    expect(await service.registered()).toBe(true);
    os.files.set(service.paths.pidFile, Buffer.from('77'));
    await service.stop();
    expect(os.killed).toEqual([77]);
    await service.disable();
    expect(os.files.has(definitionPath(autostart))).toBe(false);
    expect(await service.registered()).toBe(false);
  });
});

describe('the service\'s config and the hub\'s command', () => {
  it('reads a config, and refuses one with something missing', () => {
    expect(parseServiceConfig(JSON.parse(JSON.stringify(config)))).toEqual(config);
    expect(parseServiceConfig({ ...config, runtime: 'beside-executable' }).runtime).toBe('beside-executable');
    expect(() => parseServiceConfig({ ...config, port: 0 })).toThrow(/port/);
    expect(() => parseServiceConfig({ ...config, data: '' })).toThrow(/data/);
    expect(() => parseServiceConfig({ ...config, runtime: { node: 'x' } })).toThrow(/runtime/);
  });

  it('runs fnloom start with the same port, folders and network choice', () => {
    expect(hubArgs({ cli: 'cli.mjs', port: 4421, data: 'd', root: 'r' })).toEqual(['cli.mjs', 'start', '--port', '4421', '--data', 'd', '--root', 'r']);
    const env = hubEnv({ Path: 'C:\\Windows', ELECTRON_RUN_AS_NODE: '1', FNLOOM_HOST: '0.0.0.0' }, ['C:\\node'], 'win32', false);
    expect(env['Path']).toBe('C:\\node;C:\\Windows');
    expect(env['ELECTRON_RUN_AS_NODE']).toBeUndefined();
    expect(env['FNLOOM_HOST']).toBe('127.0.0.1');
    expect(env['FORCE_COLOR']).toBe('0');
    expect(hubEnv({ PATH: '/usr/bin', FNLOOM_HOST: '127.0.0.1' }, ['/n'], 'linux', true)).toMatchObject({ PATH: '/n:/usr/bin' });
    expect(hubEnv({ FNLOOM_HOST: '127.0.0.1' }, [], 'linux', true)['FNLOOM_HOST']).toBeUndefined();
  });
});

/**
 * "Keep my hub running in the background": a per-user service that runs this computer's hub on its own, without the
 * app and without administrator rights. It starts when the person signs in, keeps running when the app quits, and is
 * restarted if it stops on its own. The operating system starts the service's program (`service/runner.ts`, copied
 * to `<profile>/service/runner.js`) with the app's own Node.js; the program runs `fnloom start` and writes the hub's
 * log where the app reads it.
 *
 *   Windows  a Task Scheduler task for this user, at sign-in, run through `wscript.exe` and a small script so no
 *            window shows; the task restarts the program if it fails (Task Scheduler needs no administrator for a
 *            task that runs as the person who made it)
 *   macOS    a LaunchAgent (`~/Library/LaunchAgents/com.fnloom.hub.plist`), RunAtLoad with KeepAlive on failure
 *   Linux    a systemd user unit (`~/.config/systemd/user/fnloom-hub.service`), enabled for default.target, restarted
 *            on failure; `loginctl enable-linger` lets it run before sign-in. Without systemd, an XDG autostart entry
 *            (`~/.config/autostart/fnloom-hub.desktop`) starts it at sign-in and the app starts it right away.
 *
 * The definition names only the program, its config file and the Node.js that runs it (the installed app's
 * resources). The app compares the definition with the one it wrote before at each start (`sync`) and registers it
 * again when it changed (the app moved, or an AppImage was replaced), and restarts the service when its config or
 * program changed (an update, so the new hub runs).
 *
 * Asking the service to stop is the same everywhere: the app writes the stop file and the program stops the hub and
 * exits 0, which none of the three restarts; if it hasn't gone within `STOP_WAIT`, the operating system's own stop
 * (and then ending the process) follows.
 *
 * Everything that touches the operating system goes through `BackgroundDeps`, so the commands are tested without it.
 */
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { PID_FRESH, type ServiceConfig } from './service-config.ts';

export type ServiceKind = 'task-scheduler' | 'launch-agent' | 'systemd' | 'autostart';

/** The default service's name; another app profile (tests, `FNLOOM_DESKTOP_PROFILE`) gets a suffix of its own. */
export const SERVICE_NAME = 'fnloom-hub';

/** How long a stop waits for the service to end the hub and exit before the operating system's own stop, in ms. */
export const STOP_WAIT = 30_000;

export interface ServiceLayout {
  readonly kind: ServiceKind;
  /** The task or unit's name (`fnloom-hub`); a LaunchAgent's label is `com.fnloom.hub`. */
  readonly name: string;
  /** The service's own folder in the app's profile: the program, its config, the stop and pid files. */
  readonly folder: string;
  /** What runs the program: the runtime's Node.js, or (an AppImage) the app run as Node.js. */
  readonly program: readonly string[];
  /** Environment the program needs (`ELECTRON_RUN_AS_NODE=1` for an AppImage). */
  readonly programEnv: Readonly<Record<string, string>>;
  /** Linux: `$XDG_CONFIG_HOME`, else `~/.config`. */
  readonly configHome: string;
  /** macOS: the home folder (for `~/Library/LaunchAgents`). */
  readonly home: string;
  /** macOS: the user id (`gui/<uid>`). */
  readonly uid?: number;
  /** Windows: `DOMAIN\user`, whom the task runs as and whose sign-in starts it. */
  readonly user?: string;
  /** Windows: `%SystemRoot%` (for `wscript.exe`). */
  readonly systemRoot?: string;
}

/** The name for an app profile: the default one for the usual profile, else one with a short hash of its folder. */
export function serviceName(profileOverride: string | undefined): string {
  if (profileOverride === undefined || profileOverride === '') { return SERVICE_NAME; }
  return `${SERVICE_NAME}-${createHash('sha256').update(profileOverride).digest('hex').slice(0, 8)}`;
}

/** A LaunchAgent's label for a service name: `fnloom-hub` → `com.fnloom.hub`, `fnloom-hub-1a2b` → `com.fnloom.hub.1a2b`. */
export function launchLabel(name: string): string {
  return `com.fnloom.${name.replace(/^fnloom-/, '').replace(/-/g, '.')}`;
}

/** The service's files in its own folder. */
export function servicePaths(folder: string): { runner: string; config: string; stopFile: string; pidFile: string } {
  return { runner: join(folder, 'runner.js'), config: join(folder, 'config.json'), stopFile: join(folder, 'stop'), pidFile: join(folder, 'runner.pid') };
}

/** A file the service is made of. */
export interface ServiceFile {
  readonly path: string;
  readonly data: Buffer;
}

/** A command to run; a failure stops the step unless `ignoreFailure`. */
export interface Command {
  readonly command: string;
  readonly args: readonly string[];
  readonly ignoreFailure?: boolean;
}

/** Where the operating system keeps the definition (Windows: the task's XML as registered, kept to compare). */
export function definitionPath(layout: ServiceLayout): string {
  switch (layout.kind) {
    case 'task-scheduler': return join(layout.folder, 'task.xml');
    case 'launch-agent': return join(layout.home, 'Library', 'LaunchAgents', `${launchLabel(layout.name)}.plist`);
    case 'systemd': return join(layout.configHome, 'systemd', 'user', `${layout.name}.service`);
    case 'autostart': return join(layout.configHome, 'autostart', `${layout.name}.desktop`);
  }
}

/** The command line that runs the program: the program, then `runner.js` and `config.json`. */
export function programArgs(layout: ServiceLayout): string[] {
  const paths = servicePaths(layout.folder);
  return [...layout.program, paths.runner, paths.config];
}

/** The files that define the service to the operating system. */
export function serviceDefinition(layout: ServiceLayout): ServiceFile[] {
  const args = programArgs(layout);
  switch (layout.kind) {
    case 'task-scheduler': {
      const script = join(layout.folder, 'run-hidden.vbs');
      return [
        { path: script, data: Buffer.from(hiddenScript(args), 'utf8') },
        // Task Scheduler reads its XML as UTF-16
        { path: definitionPath(layout), data: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(taskXml(layout, script), 'utf16le')]) },
      ];
    }
    case 'launch-agent': return [{ path: definitionPath(layout), data: Buffer.from(launchAgentPlist(layout, args), 'utf8') }];
    case 'systemd': return [{ path: definitionPath(layout), data: Buffer.from(systemdUnit(layout, args), 'utf8') }];
    case 'autostart': return [{ path: definitionPath(layout), data: Buffer.from(autostartEntry(layout, args), 'utf8') }];
  }
}

/** Windows: a VBScript that runs the program with no window and waits, passing its exit code on to Task Scheduler. */
export function hiddenScript(args: readonly string[]): string {
  // in a VBScript string a quote is two quotes; each argument is quoted for the command line (paths never hold quotes)
  const line = args.map((arg) => `""${arg}""`).join(' ');
  return [
    '\' fnloom: runs this computer\'s hub in the background with no window (made by the fnloom app)',
    'Set shell = CreateObject("WScript.Shell")',
    `code = shell.Run("${line}", 0, True)`,
    'WScript.Quit code',
    '',
  ].join('\r\n');
}

/** Windows: the Task Scheduler task, for this user only, at sign-in, restarted on failure, never stopped for time. */
export function taskXml(layout: ServiceLayout, script: string): string {
  const user = xml(layout.user ?? '');
  const wscript = join(layout.systemRoot ?? 'C:\\Windows', 'System32', 'wscript.exe');
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>fnloom</Author>
    <Description>Keeps your fnloom hub running in the background. Turn it off in the fnloom app.</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${user}</UserId>
      <Delay>PT5S</Delay>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(wscript)}</Command>
      <Arguments>//B //NoLogo "${xml(script)}"</Arguments>
      <WorkingDirectory>${xml(layout.folder)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

/** macOS: the LaunchAgent, started at sign-in and kept alive unless it exits 0 (a stop it was asked for). */
export function launchAgentPlist(layout: ServiceLayout, args: readonly string[]): string {
  const env = Object.entries(layout.programEnv);
  const log = xml(join(layout.folder, 'launchd.log'));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(launchLabel(layout.name))}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((arg) => `    <string>${xml(arg)}</string>`).join('\n')}
  </array>
${env.length === 0 ? '' : `  <key>EnvironmentVariables</key>\n  <dict>\n${env.map(([key, value]) => `    <key>${xml(key)}</key>\n    <string>${xml(value)}</string>`).join('\n')}\n  </dict>\n`}  <key>WorkingDirectory</key>
  <string>${xml(layout.folder)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>${log}</string>
  <key>StandardErrorPath</key>
  <string>${log}</string>
</dict>
</plist>
`;
}

/** Linux: the systemd user unit. */
export function systemdUnit(layout: ServiceLayout, args: readonly string[]): string {
  const env = Object.entries(layout.programEnv).map(([key, value]) => `Environment=${systemdQuote(`${key}=${value}`)}\n`).join('');
  return `[Unit]
Description=fnloom hub (in the background)
After=network-online.target

[Service]
Type=simple
${env}ExecStart=${args.map(systemdQuote).join(' ')}
Restart=on-failure
RestartSec=10
KillMode=mixed
TimeoutStopSec=40

[Install]
WantedBy=default.target
`;
}

/** Linux without systemd: an XDG autostart entry that starts the program at sign-in. */
export function autostartEntry(layout: ServiceLayout, args: readonly string[]): string {
  const env = Object.entries(layout.programEnv);
  const command = [...(env.length === 0 ? [] : ['env', ...env.map(([key, value]) => `${key}=${value}`)]), ...args].map(desktopQuote).join(' ');
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=fnloom hub',
    'Comment=Keeps your fnloom hub running in the background',
    `Exec=${command}`,
    'NoDisplay=true',
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

/** The commands that register the service (after its files are written). */
export function registerCommands(layout: ServiceLayout): Command[] {
  switch (layout.kind) {
    case 'task-scheduler': return [{ command: 'schtasks', args: ['/Create', '/TN', layout.name, '/XML', definitionPath(layout), '/F'] }];
    case 'launch-agent': return [
      // a definition loaded before is replaced
      { command: 'launchctl', args: ['bootout', launchTarget(layout)], ignoreFailure: true },
      { command: 'launchctl', args: ['bootstrap', `gui/${String(layout.uid)}`, definitionPath(layout)] },
    ];
    case 'systemd': return [
      { command: 'systemctl', args: ['--user', 'daemon-reload'] },
      { command: 'systemctl', args: ['--user', 'enable', `${layout.name}.service`] },
    ];
    case 'autostart': return [];
  }
}

/** The commands that start the registered service now (autostart has none: the app starts the program itself). */
export function startCommands(layout: ServiceLayout): Command[] {
  switch (layout.kind) {
    case 'task-scheduler': return [{ command: 'schtasks', args: ['/Run', '/TN', layout.name] }];
    case 'launch-agent': return [{ command: 'launchctl', args: ['kickstart', launchTarget(layout)] }];
    case 'systemd': return [{ command: 'systemctl', args: ['--user', 'start', `${layout.name}.service`] }];
    case 'autostart': return [];
  }
}

/** The operating system's own stop, for a service that didn't stop when asked (the process is ended after). */
export function forceStopCommands(layout: ServiceLayout): Command[] {
  switch (layout.kind) {
    case 'task-scheduler': return [{ command: 'schtasks', args: ['/End', '/TN', layout.name], ignoreFailure: true }];
    // ending it any other way counts as a failure, which launchd answers by starting it again; unloaded, it is loaded
    // again by the next start (`start`) or the app's next `sync`
    case 'launch-agent': return [{ command: 'launchctl', args: ['bootout', launchTarget(layout)], ignoreFailure: true }];
    case 'systemd': return [{ command: 'systemctl', args: ['--user', 'stop', `${layout.name}.service`], ignoreFailure: true }];
    case 'autostart': return [];
  }
}

/** The commands that unregister the service (before its files are removed). */
export function unregisterCommands(layout: ServiceLayout): Command[] {
  switch (layout.kind) {
    case 'task-scheduler': return [{ command: 'schtasks', args: ['/Delete', '/TN', layout.name, '/F'], ignoreFailure: true }];
    case 'launch-agent': return [{ command: 'launchctl', args: ['bootout', launchTarget(layout)], ignoreFailure: true }];
    case 'systemd': return [{ command: 'systemctl', args: ['--user', 'disable', '--now', `${layout.name}.service`], ignoreFailure: true }];
    case 'autostart': return [];
  }
}

/** The commands after the files are removed. */
export function afterRemoveCommands(layout: ServiceLayout): Command[] {
  return layout.kind === 'systemd' ? [{ command: 'systemctl', args: ['--user', 'daemon-reload'], ignoreFailure: true }] : [];
}

/** The command that succeeds only while the service is registered (autostart: its file exists). */
export function registeredCommand(layout: ServiceLayout): Command | undefined {
  switch (layout.kind) {
    case 'task-scheduler': return { command: 'schtasks', args: ['/Query', '/TN', layout.name] };
    case 'launch-agent': return { command: 'launchctl', args: ['print', launchTarget(layout)] };
    case 'systemd': return { command: 'systemctl', args: ['--user', 'is-enabled', `${layout.name}.service`] };
    case 'autostart': return undefined;
  }
}

function launchTarget(layout: ServiceLayout): string {
  return `gui/${String(layout.uid)}/${launchLabel(layout.name)}`;
}

function xml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A systemd unit's quoted word: `\` and `"` escaped, `%` and `$` doubled (specifiers and variables). */
export function systemdQuote(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, '$$$$')}"`;
}

/** A desktop entry's Exec word: quoted when it needs to be, `%` doubled (field codes). */
export function desktopQuote(text: string): string {
  const escaped = text.replace(/%/g, '%%');
  return /[\s"'\\$`<>~|&;*?#()]/.test(escaped) ? `"${escaped.replace(/(["`$\\])/g, '\\$1')}"` : escaped;
}

// ---- this computer's layout ----

export interface LayoutContext {
  readonly platform: NodeJS.Platform;
  /** The app's profile folder (Electron's userData). */
  readonly profile: string;
  /** `FNLOOM_DESKTOP_PROFILE`, when the profile was moved (the service then gets a name of its own). */
  readonly profileOverride: string | undefined;
  /** The Node.js the hub runs on (an absolute path). */
  readonly node: string;
  /** Linux: the AppImage the app runs from (`$APPIMAGE`), whose files move with each start. */
  readonly appImage: string | undefined;
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly uid: number | undefined;
  readonly username: string;
  /** Linux: whether a systemd user manager answers. */
  readonly systemd: boolean;
}

/** The service as this computer runs it, or undefined where there is none (another operating system). */
export function serviceLayout(context: LayoutContext): ServiceLayout | undefined {
  const kind: ServiceKind | undefined = context.platform === 'win32' ? 'task-scheduler'
    : context.platform === 'darwin' ? 'launch-agent'
      : context.platform === 'linux' ? (context.systemd ? 'systemd' : 'autostart') : undefined;
  if (kind === undefined) { return undefined; }
  const configHome = context.env['XDG_CONFIG_HOME'] !== undefined && context.env['XDG_CONFIG_HOME'] !== '' ? context.env['XDG_CONFIG_HOME'] : join(context.home, '.config');
  const appImage = context.platform === 'linux' && context.appImage !== undefined && context.appImage !== '' ? context.appImage : undefined;
  const domain = context.env['USERDOMAIN'];
  return {
    kind,
    name: serviceName(context.profileOverride),
    folder: join(context.profile, 'service'),
    program: [appImage ?? context.node],
    programEnv: appImage === undefined ? {} : { ELECTRON_RUN_AS_NODE: '1' },
    configHome,
    home: context.home,
    ...(context.uid === undefined ? {} : { uid: context.uid }),
    ...(kind === 'task-scheduler' ? { user: domain === undefined || domain === '' ? context.username : `${domain}\\${context.username}`, systemRoot: context.env['SystemRoot'] ?? context.env['SYSTEMROOT'] ?? 'C:\\Windows' } : {}),
  };
}

/** A command found on PATH (`node` in development), as an absolute path; the name itself when it isn't found. */
export function findOnPath(name: string, env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, exists: (path: string) => boolean): string {
  if (/[\\/]/.test(name)) { return name; }
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  const extensions = platform === 'win32' ? (env['PATHEXT'] ?? '.EXE;.CMD;.BAT').split(';').filter((ext) => ext !== '') : [''];
  for (const folder of (env[pathKey] ?? '').split(platform === 'win32' ? ';' : ':')) {
    if (folder === '') { continue; }
    for (const ext of platform === 'win32' && !/\.[a-z]+$/i.test(name) ? extensions : ['']) {
      const candidate = join(folder, `${name}${ext.toLowerCase()}`);
      if (exists(candidate)) { return candidate; }
    }
  }
  return name;
}

// ---- running it ----

export interface CommandResult {
  readonly code: number;
  readonly output: string;
}

/** What the service needs from the operating system (a seam for tests). */
export interface BackgroundDeps {
  run(command: string, args: readonly string[]): Promise<CommandResult>;
  readFile(path: string): Buffer | undefined;
  /** How long ago a file was last written, in ms; undefined when it is missing. */
  age(path: string): number | undefined;
  writeFile(path: string, data: Buffer): void;
  removeFile(path: string): void;
  /** Whether a process is running. */
  alive(pid: number): boolean;
  /** End a process and everything it started. */
  killTree(pid: number): void;
  /** Start a program that outlives the app (autostart only). */
  spawnDetached(command: string, args: readonly string[], env: Readonly<Record<string, string>>): void;
  sleep(ms: number): Promise<void>;
}

/** The program and config the service runs; written into its folder. */
export interface ServiceContent {
  /** The program (`dist/service-runner.js`). */
  readonly runner: Buffer;
  readonly config: ServiceConfig;
}

/** What `sync` did. */
export type SyncResult = 'unchanged' | 'started' | 'restarted' | 'registered';

export class BackgroundService {
  readonly layout: ServiceLayout;
  readonly #deps: BackgroundDeps;
  readonly #stopWait: number;

  constructor(layout: ServiceLayout, deps: BackgroundDeps, stopWait = STOP_WAIT) {
    this.layout = layout;
    this.#deps = deps;
    this.#stopWait = stopWait;
  }

  get paths(): ReturnType<typeof servicePaths> { return servicePaths(this.layout.folder); }

  /** The program's process id while it runs: its pid file names a live process and was written lately. */
  pid(): number | undefined {
    const text = this.#deps.readFile(this.paths.pidFile)?.toString('utf8').trim();
    const pid = Number(text);
    const age = this.#deps.age(this.paths.pidFile);
    return text !== undefined && Number.isInteger(pid) && pid > 0 && age !== undefined && age < PID_FRESH && this.#deps.alive(pid) ? pid : undefined;
  }

  /** Whether the program is running. */
  get running(): boolean { return this.pid() !== undefined; }

  /** Whether the operating system has the service registered. */
  async registered(): Promise<boolean> {
    const query = registeredCommand(this.layout);
    if (query === undefined) { return this.#deps.readFile(definitionPath(this.layout)) !== undefined; }
    return (await this.#deps.run(query.command, query.args)).code === 0;
  }

  /** Write the service's files, register it and start it. */
  async enable(content: ServiceContent): Promise<void> {
    this.#write(this.#files(content));
    await this.#runAll(registerCommands(this.layout));
    await this.start();
  }

  /**
   * Bring the registered service up to date: register it again when its definition changed or it isn't registered,
   * restart it when its program or config changed, and start it when it isn't running.
   */
  async sync(content: ServiceContent): Promise<SyncResult> {
    const definition = serviceDefinition(this.layout);
    const other = this.#contentFiles(content);
    const definitionChanged = this.#changed(definition) || !await this.registered();
    const otherChanged = this.#changed(other);
    if (definitionChanged) {
      await this.stop();
      this.#write([...other, ...definition]);
      await this.#runAll(registerCommands(this.layout));
      await this.start();
      return 'registered';
    }
    if (otherChanged) { this.#write(other); }
    if (this.running) {
      if (!otherChanged) { return 'unchanged'; }
      await this.restart();
      return 'restarted';
    }
    await this.start();
    return 'started';
  }

  /** Write the config only (a folder or the port changed); it applies the next time the hub starts. */
  writeConfig(config: ServiceConfig): void {
    const file = this.#configFile(config);
    if (this.#changed([file])) { this.#write([file]); }
  }

  /** Start the service now, if it isn't running. */
  async start(): Promise<void> {
    if (this.running) { return; }
    this.#deps.removeFile(this.paths.stopFile);
    if (this.layout.kind === 'autostart') {
      const [command = '', ...args] = programArgs(this.layout);
      this.#deps.spawnDetached(command, args, this.layout.programEnv);
      return;
    }
    // macOS unloads a service it had to force to stop; loading it again starts it
    if (this.layout.kind === 'launch-agent' && !await this.registered()) {
      await this.#runAll(registerCommands(this.layout));
      return;
    }
    await this.#runAll(startCommands(this.layout));
  }

  /** Stop the service now (it starts again at the next sign-in): ask it, then make it. */
  async stop(): Promise<void> {
    const pid = this.pid();
    if (pid === undefined) { return; }
    this.#deps.writeFile(this.paths.stopFile, Buffer.from(`${new Date().toISOString()}\n`));
    for (let waited = 0; waited < this.#stopWait && this.#deps.alive(pid); waited += 250) { await this.#deps.sleep(250); }
    if (this.#deps.alive(pid)) {
      await this.#runAll(forceStopCommands(this.layout));
      if (this.#deps.alive(pid)) { this.#deps.killTree(pid); }
    }
    this.#deps.removeFile(this.paths.stopFile);
    this.#deps.removeFile(this.paths.pidFile);
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  /** Stop the service, unregister it and remove its files. */
  async disable(): Promise<void> {
    await this.stop();
    await this.#runAll(unregisterCommands(this.layout));
    // still registered: its files stay, or it would keep trying to start a program that is gone
    if (this.layout.kind !== 'autostart' && await this.registered()) {
      throw new Error('the operating system still has the background service registered');
    }
    for (const file of [...serviceDefinition(this.layout), ...this.#contentFiles(undefined)]) { this.#deps.removeFile(file.path); }
    this.#deps.removeFile(join(this.layout.folder, 'launchd.log'));
    await this.#runAll(afterRemoveCommands(this.layout));
  }

  #files(content: ServiceContent): ServiceFile[] {
    return [...this.#contentFiles(content), ...serviceDefinition(this.layout)];
  }

  #contentFiles(content: ServiceContent | undefined): ServiceFile[] {
    return [
      { path: this.paths.runner, data: content?.runner ?? Buffer.alloc(0) },
      content === undefined ? { path: this.paths.config, data: Buffer.alloc(0) } : this.#configFile(content.config),
    ];
  }

  #configFile(config: ServiceConfig): ServiceFile {
    return { path: this.paths.config, data: Buffer.from(`${JSON.stringify(config, null, 2)}\n`, 'utf8') };
  }

  #changed(files: readonly ServiceFile[]): boolean {
    return files.some((file) => { const now = this.#deps.readFile(file.path); return now === undefined || !now.equals(file.data); });
  }

  #write(files: readonly ServiceFile[]): void {
    for (const file of files) { this.#deps.writeFile(file.path, file.data); }
  }

  async #runAll(commands: readonly Command[]): Promise<void> {
    for (const step of commands) {
      const result = await this.#deps.run(step.command, step.args);
      if (result.code !== 0 && step.ignoreFailure !== true) {
        throw new Error(`${basename(step.command)} ${step.args.join(' ')} failed (exit code ${String(result.code)}): ${result.output.trim()}`);
      }
    }
  }
}

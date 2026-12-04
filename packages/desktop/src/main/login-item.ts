/**
 * Launch at login. Windows and macOS keep it themselves (`app.setLoginItemSettings`); on Linux it is an autostart
 * entry (`~/.config/autostart/fnloom.desktop`, the freedesktop.org way every desktop follows). Started at login, the
 * app opens hidden (`--hidden`): just the tray icon, with the local hub started if that is the hub it opens.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const HIDDEN_ARG = '--hidden';

/** The autostart entry for Linux. */
export function autostartEntry(exec: string): string {
  const quoted = /[\s"'\\]/.test(exec) ? `"${exec.replace(/(["\\$`])/g, '\\$1')}"` : exec;
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=fnloom',
    'Comment=Your own AI workspace',
    `Exec=${quoted} ${HIDDEN_ARG}`,
    'X-GNOME-Autostart-enabled=true',
    'Terminal=false',
    '',
  ].join('\n');
}

/** The autostart file's path under a config folder (`$XDG_CONFIG_HOME`, else `~/.config`). */
export function autostartFile(configHome: string): string {
  return join(configHome, 'autostart', 'fnloom.desktop');
}

/** Turn the Linux autostart entry on or off. */
export function setLinuxAutostart(configHome: string, exec: string, on: boolean): void {
  const file = autostartFile(configHome);
  if (on) {
    mkdirSync(join(configHome, 'autostart'), { recursive: true });
    writeFileSync(file, autostartEntry(exec));
  } else if (existsSync(file)) {
    rmSync(file, { force: true });
  }
}

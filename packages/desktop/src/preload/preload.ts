/**
 * The bridge between the window's page and the desktop app. Two pages load in the window:
 *
 * - **a hub's app** (any hub): `window.fnloomDesktop` signs in on the local hub (`localSignIn`, which the app's main
 *   process answers only for the local hub's own address) and shows notifications on the desktop (`notify`);
 * - **the start page** (`launcher/index.html`, a file of the app): `window.fnloomLauncher` reads and changes what
 *   the app remembers and starts and stops the local hub. The main process accepts these calls only from that page.
 *
 * The page never reaches Node.js or Electron itself (context isolation and the sandbox stay on).
 */
import { contextBridge, ipcRenderer } from 'electron';

const version = String(ipcRenderer.sendSync('desktop:version'));

/** Click handlers of the notifications this page showed, by id. */
const opens = new Map<number, () => void>();
let nextNotice = 1;
ipcRenderer.on('hub:notice-clicked', (_event, id: number) => {
  const open = opens.get(id);
  opens.delete(id);
  open?.();
});

contextBridge.exposeInMainWorld('fnloomDesktop', {
  version,
  localSignIn: (): Promise<unknown> => ipcRenderer.invoke('hub:local-sign-in'),
  // what the page passes is checked here, not trusted
  notify: (notice: { title: unknown; body: unknown; tag?: unknown }, open: () => void): void => {
    const id = nextNotice++;
    opens.set(id, open);
    // a page open for days doesn't keep every handler
    const oldest = opens.keys().next();
    if (opens.size > 200 && oldest.done !== true) { opens.delete(oldest.value); }
    ipcRenderer.send('hub:notify', { id, title: String(notice.title), body: String(notice.body), ...(notice.tag === undefined ? {} : { tag: String(notice.tag) }) });
  },
});

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('fnloomLauncher', {
    state: (): Promise<unknown> => ipcRenderer.invoke('launcher:state'),
    onState: (listener: (state: unknown) => void): void => { ipcRenderer.on('launcher:state', (_event, state: unknown) => { listener(state); }); },
    act: (action: string, ...args: unknown[]): Promise<unknown> => ipcRenderer.invoke('launcher:act', action, ...args),
  });
}

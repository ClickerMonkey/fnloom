/**
 * The web app's entry: the design system's styles, the stores, the router, the root, and the engines the shared
 * components draw with: Shiki for code (`HIGHLIGHTER`), mermaid for diagrams (`DIAGRAMS`) and pdf.js for pdf pages
 * (`PDF_DOCUMENTS`), each loaded lazily. Errors no component caught are sent to the hub's log of the person (`ClientLogs`).
 * Before the app mounts, the hub's extensions load (`extensions/host.ts`): their pages join the router, so an address
 * of theirs opens on the first load. A hub without extensions answers at once; a slow one doesn't hold the app back
 * for long (what loads later still joins).
 */
import { createApp } from 'vue';
import { createWebHistory } from 'vue-router';
import App from './app/App.vue';
import { createAppRouter } from './app/router.ts';
import { createStores } from './app/wire.ts';
import { desktopBridge, notifyOnDesktop, signInFromDesktop } from './app/desktop.ts';
import { STORES } from './state/stores.ts';
import { HIGHLIGHTER } from './ui/code/highlighter.ts';
import { ShikiHighlighter } from './ui/code/shiki.ts';
import { DIAGRAMS } from './ui/markdown/diagram.ts';
import { MermaidRenderer } from './ui/markdown/mermaid.ts';
import { PDF_DOCUMENTS, PdfJsDocuments } from './resources/logic/pdf.ts';
import { followThemeColour, openOutsideLinksInBrowser } from './app/standalone.ts';
import { registerWorker } from './state/install.ts';
import { SERVICE_WORKERS } from './state/push.ts';
import { ExtensionsHost } from './extensions/host.ts';
import { EXTENSIONS } from './extensions/inject.ts';
import { Extensions } from './extensions/registry.ts';
import './ui/styles/tokens.css';
import './ui/styles/base.css';

/** How long the app waits for the extensions before mounting. */
const EXTENSIONS_WAIT = 4000;

const stores = createStores(window);
const router = createAppRouter(stores.session, createWebHistory());
const extensions = new Extensions();
const host = new ExtensionsHost(extensions, router, {
  origin: window.location.origin, fetch: (url, init) => window.fetch(url, init), token: () => stores.session.accessToken.value,
  importer: (url) => import(/* @vite-ignore */ url),
  prepare: async () => { (await import('./chat/shared.ts')).shareChatModules(); },
  stores, hub: stores.pages.hub,
  log: (error, where) => { stores.logs.error(error, where); console.error(error); },
});
host.followSignIn(stores.session.signedIn);
const app = createApp(App);
// an error no component caught goes to the hub's log of this person, and to the console as Vue would say it
app.config.errorHandler = (error) => {
  stores.logs.error(error, 'vue');
  console.error(error);
};
app
  .provide(STORES, stores)
  .provide(EXTENSIONS, extensions)
  .provide(HIGHLIGHTER, new ShikiHighlighter())
  .provide(DIAGRAMS, new MermaidRenderer())
  .provide(PDF_DOCUMENTS, new PdfJsDocuments());

// inside the desktop app: signed in on its own hub before the first page (the router's first navigation, when it is
// installed, checks the sign-in), then the extensions, then the first page; and notifications on the desktop
const desktop = desktopBridge(window);
const signedIn = desktop === undefined ? Promise.resolve() : signInFromDesktop(desktop, stores.session).then(() => undefined, () => undefined);
void signedIn.then(() => host.loadWithin(EXTENSIONS_WAIT)).then(() => { app.use(router).mount('#app'); });
if (desktop !== undefined) notifyOnDesktop(desktop, { inbox: stores.inbox, sessionOfRun: (run) => stores.chat.sessionOfRun(run) }, router);

// the installed app: its service worker (push, and the offline page), outside links in the browser, the window's colour
void registerWorker(window, import.meta.env.DEV ? SERVICE_WORKERS.source : SERVICE_WORKERS.built);
openOutsideLinksInBrowser(window, () => stores.install.state.value === 'installed');
followThemeColour(document, stores.theme.theme);

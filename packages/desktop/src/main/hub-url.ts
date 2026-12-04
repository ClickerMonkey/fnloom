/**
 * Hub addresses as people type them ("myhub:4300", "https://hub.example.com/chat") made into the hub's origin
 * (`https://hub.example.com`), which is what the app remembers and opens.
 */

/** The hub's origin for what was typed, or undefined when it can't be a hub address. */
export function hubOrigin(typed: string): string | undefined {
  const text = typed.trim();
  if (text === '' || /\s/.test(text)) { return undefined; }
  // no scheme: a bare host. A loopback or private address is most likely plain http, anything else https.
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `${plainHttpHost(text) ? 'http' : 'https'}://${text}`;
  let url: URL;
  try { url = new URL(withScheme); } catch { return undefined; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') { return undefined; }
  if (url.hostname === '' || url.username !== '' || url.password !== '') { return undefined; }
  return url.origin;
}

/** Whether a bare host (no scheme) is one people usually reach over plain http: this computer or a home network. */
function plainHttpHost(text: string): boolean {
  const host = text.replace(/[:/].*$/, '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^100\./.test(host) || host.endsWith('.local');
}

/** Whether `url` is on the hub `origin` (the same scheme, host and port). */
export function onHub(url: string, origin: string): boolean {
  try { return new URL(url).origin === origin; } catch { return false; }
}

/** A short name for a hub from its origin: its host, with the port when it isn't the scheme's own. */
export function hubLabel(origin: string): string {
  try { return new URL(origin).host; } catch { return origin; }
}

/**
 * Saving what a result view exports (an image a chart drew, a CSV, JSON) as a file. Charts draw their own images (the
 * widgets system's charts, through the sdk's `VISUAL_IMAGE` slot); this only saves them.
 */

/** Save a data URL as a file. */
export function saveUrl(url: string, name: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
}

/** Save bytes (an export, a CSV) as a file. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  saveUrl(url, name);
  URL.revokeObjectURL(url);
}

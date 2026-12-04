/**
 * The pictures of a scanned PDF's pages (`pdf-pages.ts`), made as a worker task (`hub/pdf-pictures`) when the hub has
 * tasks, so decoding and re-encoding the bitmaps of a long scan never holds the hub; the result is kept by the PDF's
 * hash, so asking about another page doesn't decode the file again. Without tasks (tests), made here.
 */
import type { ContentRef } from '@fnloom/core';
import type { HubTasks } from '../workers/hub-tasks.ts';
import { PicturesOutput, TASK_VERSION } from '../workers/tasks.ts';
import { pdfPictures, type PageImage, type PdfPictures } from './pdf-pages.ts';

/** The pictures of a PDF's pages. */
export async function pagePictures(raw: ContentRef, bytes: Uint8Array, tasks?: Pick<HubTasks, 'run'>, signal?: AbortSignal): Promise<PdfPictures> {
  if (tasks === undefined) return pdfPictures(bytes);
  const done = await tasks.run('hub/pdf-pictures', {}, {
    priority: 'interactive', bytes: [bytes], hashes: [raw.hash], key: `hub/pdf-pictures:${TASK_VERSION}:${raw.hash}`, ...(signal === undefined ? {} : { signal }),
  });
  const output = PicturesOutput.parse(done.output);
  return {
    pages: output.pages,
    images: output.images.map((image): PageImage | undefined => {
      const blob = image === null ? undefined : done.blobs[image.blob];
      return image === null || blob === undefined ? undefined : { page: image.page, mime: image.mime, width: image.width, height: image.height, bytes: blob.bytes };
    }),
  };
}

/**
 * Putting a picture that is already in the hub in a chat's composer (`ChatHost.attach`, the "Add to chat" image
 * action): it is staged as a ready file chip, with no upload. A hub resource is staged by its stored bytes (its `raw`
 * content ref); stored bytes with no resource are kept as a hub upload first, so the chip has a thumbnail and the
 * actions a resource to work on. Marks go with it (their marked copy is made in the browser), and a note goes in the
 * composer's text.
 */
import type { ContentRef, ResourceUri } from '@fnloom/core';
import type { AttachOptions } from '@fnloom/sdk';
import type { ComposerStore } from '../chat/state/composer.ts';
import type { ResourcesStore } from '../resources/state/resources.ts';

/** What staging a picture reads from the hub. */
export type PictureLookup = Pick<ResourcesStore, 'pictureUrl' | 'record' | 'importContent'>;

/** What `attach` takes besides the SDK's options: where the app already draws the picture from. */
export interface StageOptions extends AttachOptions {
  readonly preview?: string;
}

/** A file name for stored bytes with none (`picture.png`). */
export function pictureName(ref: ContentRef): string {
  const sub = ref.mime.split('/')[1]?.split(/[+;]/)[0] ?? '';
  return `picture.${sub === 'jpeg' ? 'jpg' : /^[a-z0-9]{2,5}$/.test(sub) ? sub : 'png'}`;
}

/**
 * Stage a picture (a hub resource's uri, or stored bytes) in a composer as a ready file, with its marks and note.
 * False when it isn't a picture the hub holds.
 */
export async function stagePicture(lookup: PictureLookup, composer: Pick<ComposerStore, 'uploads' | 'text' | 'replace'>, picture: ContentRef | ResourceUri, options: StageOptions = {}): Promise<boolean> {
  let ref: ContentRef | undefined;
  let uri: ResourceUri | undefined;
  let name = options.name;
  if (typeof picture === 'string') {
    const record = await lookup.record(picture);
    ref = record.raw;
    uri = record.uri;
    name ??= record.stat.name;
  } else {
    ref = picture;
    name ??= pictureName(picture);
    uri = (await lookup.importContent(picture, name)).uri;
  }
  if (ref === undefined) { return false; }
  const preview = options.preview ?? (ref.mime.startsWith('image/') ? await lookup.pictureUrl(uri) : undefined);
  composer.uploads.stage({ ref, name, uri, ...(preview === undefined ? {} : { preview }), ...(options.markup === undefined ? {} : { markup: options.markup }) });
  if (options.note !== undefined && options.note !== '') {
    const text = composer.text.value;
    composer.replace(text.trim() === '' ? options.note : `${text.trimEnd()}\n${options.note}`);
  }
  return true;
}

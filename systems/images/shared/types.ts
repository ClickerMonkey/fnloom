/**
 * The images system's shapes, as gin (the one source of each type): the stored record, the view fns return, a
 * version's step, saved markup layers, the marks a fn takes, and what the writes give back and how they are undone.
 * Marks follow core's `Markup` (`hub/Markup`): points are fractions of the picture, so they fit it at any size.
 */
import { MARK_KINDS } from '@fnloom/core';
import { g, type Infer } from '@fnloom/sdk';

/** How an image came to be in the library. */
export const ORIGINS = ['generated', 'edited', 'imported', 'uploaded'] as const;
export const Origin = g.enum(ORIGINS);
export type ImageOrigin = Infer<typeof Origin>;

/** What made a version. */
export const STEP_KINDS = ['generate', 'edit', 'variation', 'transform', 'background', 'upscale', 'revert', 'import', 'copy', 'mark', 'flatten', 'details'] as const;
export const StepKind = g.enum(STEP_KINDS);
export type StepKind = Infer<typeof StepKind>;

/** How an edit's marks reached the model (core's `ImageMaskUse`). */
export const MaskUse = g.enum(['real', 'described', 'dropped', 'none']);

/** The qualities a model call asks for. */
export const Quality = g.enum(['low', 'medium', 'high']);
export type ImageQualityArg = Infer<typeof Quality>;

/** One point of a mark: fractions (0 to 1) of the picture's width and height, from its top left. */
export const PointShape = g.tuple([g.num({ min: 0, max: 1 }), g.num({ min: 0, max: 1 })]);

/** One mark, as core's `MarkupShape`. */
export const ShapeShape = g.obj({
  id: g.field(g.text({ minLength: 1, maxLength: 64 }), { docs: 'A short id of your choosing, unique within the marks (s1, s2…).' }),
  kind: g.field(g.enum(MARK_KINDS), { docs: 'pen (freehand line), arrow (from the first point to the second), box or ellipse (two opposite corners), text (a label at its point), pin (a numbered spot), the kind named for painting (the area an edit may change: a wide freehand stroke), erase (takes back the painting before it), crop (two opposite corners).' }),
  points: g.field(g.list(PointShape, { minLength: 1, maxLength: 4000 }), { docs: 'Points as [x, y] fractions of the picture (0 to 1 from the top left): two for arrow, box, ellipse and crop; one for text and pin; any number for pen, painting and erase strokes.' }),
  color: g.field(g.optional(g.text({ maxLength: 40 })), { docs: 'A CSS color such as #e11d48 (the kind\'s own when left out).' }),
  width: g.field(g.optional(g.num({ min: 0.0005, max: 0.5 })), { docs: 'A stroke\'s width as a fraction of the picture\'s longer side (a painting stroke is 0.06 when left out).' }),
  text: g.field(g.optional(g.text({ maxLength: 2000 })), { docs: 'A text mark\'s words.' }),
  note: g.field(g.optional(g.text({ maxLength: 2000 })), { docs: 'What the mark means: shown beside the picture with its number, and read by an edit.' }),
  n: g.field(g.optional(g.num({ min: 1, max: 999, whole: true })), { docs: 'Its number (pins and noted marks are numbered in order when left out).' }),
});

/** Marks on a picture (core's `Markup`). */
export const MarkupShapeType = g.obj({
  id: g.optional(g.text({ minLength: 1, maxLength: 64 })),
  name: g.optional(g.text({ minLength: 1, maxLength: 120 })),
  width: g.num({ min: 1, whole: true }),
  height: g.num({ min: 1, whole: true }),
  shapes: g.list(ShapeShape, { maxLength: 500 }),
});
export type MarkupValue = Infer<typeof MarkupShapeType>;

/** A markup layer saved on an image: named, so a chat or an edit can name it. */
export const LayerShape = g.obj({
  id: g.text({ minLength: 1, maxLength: 64 }),
  name: g.text({ minLength: 1, maxLength: 120 }),
  width: g.num({ min: 1, whole: true }),
  height: g.num({ min: 1, whole: true }),
  shapes: g.list(ShapeShape, { maxLength: 500 }),
  /** Who drew it: a person, or a model (`images/mark`). */
  by: g.optional(g.enum(['person', 'model'])),
});
export type LayerValue = Infer<typeof LayerShape>;

/** The picture a version holds: its hub resource and what it is. */
export const FileShape = g.obj({
  uri: g.text({ minLength: 1 }),
  mime: g.text(),
  width: g.num({ min: 1, whole: true }),
  height: g.num({ min: 1, whole: true }),
  bytes: g.num({ min: 0, whole: true }),
});
export type FileValue = Infer<typeof FileShape>;

/** What made a version: the step, its prompt, the marks it read, the model, its cost and the model call. */
export const StepShape = g.obj({
  kind: StepKind,
  prompt: g.optional(g.text({ maxLength: 8000 })),
  /** The marks an edit read (as they were then). */
  markup: g.optional(MarkupShapeType),
  model: g.optional(g.text()),
  cost: g.optional(g.num({ min: 0 })),
  call: g.optional(g.text()),
  /** How an edit's painted area reached the model. */
  mask: g.optional(MaskUse),
  /** A word on what was done (the ops of a transform, the version brought back). */
  note: g.optional(g.text({ maxLength: 500 })),
});
export type StepValue = Infer<typeof StepShape>;

/** The record's fields. */
const imageFields = {
  title: g.text({ minLength: 1, maxLength: 200 }),
  about: g.text({ maxLength: 500 }),
  tags: g.list(g.text({ minLength: 1, maxLength: 40 })),
  /** The prompt that made it, then each edit's, for search by words (newest last, shortened). */
  prompt: g.text({ maxLength: 8000 }),
  file: FileShape,
  /** Its files' folder among the hub's resources (`images/<folder>/`), made when the image is. */
  folder: g.text({ minLength: 1, maxLength: 80 }),
  origin: Origin,
  step: StepShape,
  parent: g.optional(g.obj({ id: g.text(), version: g.num({ min: 1, whole: true }) })),
  markups: g.list(LayerShape),
  chat: g.optional(g.text()),
  madeBy: g.optional(g.text()),
};

/** A person's image, as the hub keeps it. */
export const ImageShape = g.obj(imageFields);
export type ImageValue = Infer<typeof ImageShape>;

/** A copy in the shared library: the image's fields, the image it came from and who shared it. */
export const SharedShape = g.obj({
  ...imageFields,
  sharedFrom: g.field(g.text({ minLength: 1 }), { docs: 'The sharer\'s own image it is a copy of.' }),
  sharedBy: g.field(g.text({ minLength: 1 }), { docs: 'The person who shared it.' }),
});
export type SharedValue = Infer<typeof SharedShape>;

/** An image as fns return it: never its bytes, only where its picture is. */
export const ImageView = g.obj({
  id: g.text({ minLength: 1 }),
  title: g.text(),
  about: g.text(),
  tags: g.list(g.text()),
  version: g.num({ min: 1, whole: true }),
  file: g.obj({ uri: g.text(), mime: g.text(), width: g.num({ min: 1, whole: true }), height: g.num({ min: 1, whole: true }) }),
  origin: Origin,
  step: g.obj({ kind: StepKind, model: g.optional(g.text()), cost: g.optional(g.num({ min: 0 })) }),
  parent: g.optional(g.obj({ id: g.text(), version: g.num({ min: 1, whole: true }) })),
  /** The names of its saved markup layers. */
  markups: g.list(g.text()),
  updatedAt: g.timestamp(),
  /** For a copy in the shared library: the image it came from and who shared it. */
  shared: g.optional(g.obj({ from: g.text(), by: g.text() })),
});
export type ImageViewValue = Infer<typeof ImageView>;

/** A model-spending run that waits for the person to agree to its cost first. */
export const Waiting = g.obj({
  run: g.text(),
  cost: g.num({ min: 0 }),
  says: g.text(),
});
export type WaitingValue = Infer<typeof Waiting>;

/** How an edit's marks were sent: the mask's use, whether a marked copy went with it, and why in words. */
export const How = g.obj({ mask: MaskUse, marked: g.bool(), says: g.text() });
export type HowValue = Infer<typeof How>;

/** How an images write is undone: each record as it was (null when the write made it) and its version after the write. */
export const Before = g.obj({
  items: g.list(g.obj({ id: g.text(), value: g.nullable(ImageShape), after: g.num({ min: 1, whole: true }) })),
});
export type BeforeValue = Infer<typeof Before>;

/** How a share or unshare is undone: the shared copy as it was (null when the share made it). */
export const SharedBefore = g.obj({ id: g.text(), value: g.nullable(SharedShape) });
export type SharedBeforeValue = Infer<typeof SharedBefore>;

/** An image: an id from the library, or any hub resource. */
export const PictureArg = g.field(g.text({ minLength: 1 }), { docs: 'An image\'s id from the library (rec_…), or any hub resource uri of a picture (an attached picture hub://resources/uploads/…, a rendered page, a file a system serves).' });
/** An image of the library, by id. */
export const IdArg = g.field(g.text({ minLength: 1 }), { docs: 'The image\'s id (rec_…), as images/generate, images/list or images/search gave it.' });
/** The version a change is made against. */
export const ExpectArg = g.field(g.optional(g.num({ min: 1, whole: true })), { docs: 'The version you read; the change is refused if someone changed it since.' });
/** Keep the original as it is and make a new image. */
export const AsNewArg = g.field(g.optional(g.bool()), { docs: 'true keeps the original as it is and makes a new image (default: a new version of the same image).' });
/** The model, when the person named one. */
export const ModelArg = g.field(g.optional(g.text({ minLength: 1, maxLength: 200 })), { docs: 'A model to use, only when the person names one (the admin\'s image model when left out).' });
/** The quality of a model-made picture. */
export const QualityArg = g.field(g.optional(Quality), { docs: 'low (fast drafts, cheapest), medium (default) or high (finished work, costs most).' });
/** Which library to look in. */
export const LibraryArg = g.field(g.optional(g.enum(['mine', 'shared'])), { docs: 'mine (default: the person\'s own) or shared (copies people shared with everyone).' });
/** Marks for an edit or flatten: a saved layer's name, a markup resource, or the marks themselves. */
export const MarkupInput = g.or([g.text({ minLength: 1, maxLength: 2000 }), MarkupShapeType]);
export type MarkupInputValue = Infer<typeof MarkupInput>;
/** The words every markup arg is documented with. */
export const MARKUP_DOCS = 'The marks: the name of a markup layer saved on the image, the uri of a markup the chat gave (the `uri` of a <markup> block under an attached picture), or the marks themselves ({ width, height, shapes }).';

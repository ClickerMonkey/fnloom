/**
 * Where the web API (and so the hub fns that run the same operations) takes an actor's id: every path in an endpoint's
 * body schema that is an `ActorId`. A hub for one person must gate each one (`PeopleRules`), so a test keeps this list
 * and the reviewed table of how each is gated the same (`actor-fields.test.ts`): a new endpoint that names an actor
 * fails there until someone says how it keeps to one person.
 */
import { ActorId } from '@fnloom/core';

/** The zod definition fields this walk reads. */
interface Def {
  readonly type?: string;
  readonly shape?: Readonly<Record<string, unknown>>;
  readonly innerType?: unknown;
  readonly element?: unknown;
  readonly options?: readonly unknown[];
  readonly left?: unknown;
  readonly right?: unknown;
  readonly valueType?: unknown;
  readonly in?: unknown;
  readonly getter?: () => unknown;
}

/** A schema's definition, when the value is a zod schema. */
function defOf(schema: unknown): Def | undefined {
  if (typeof schema !== 'object' || schema === null) return undefined;
  const inner: unknown = Reflect.get(schema, '_zod');
  const def: unknown = typeof inner === 'object' && inner !== null ? Reflect.get(inner, 'def') : undefined;
  return typeof def === 'object' && def !== null ? def : undefined;
}

/** The paths in `schema` that are an `ActorId` (`.target.user`, `.share.with[]`), each once, sorted. */
export function actorPaths(schema: unknown): string[] {
  const out = new Set<string>();
  const seen = new Set<unknown>();
  const walk = (at: unknown, path: string): void => {
    if (at === ActorId) { out.add(path === '' ? '.' : path); return; }
    if (seen.has(at)) return;
    const def = defOf(at);
    if (def === undefined) return;
    seen.add(at);
    switch (def.type ?? '') {
      case 'object': for (const [key, value] of Object.entries(def.shape ?? {})) walk(value, `${path}.${key}`); break;
      case 'optional': case 'nullable': case 'default': case 'prefault': case 'readonly': case 'nonoptional': case 'catch': walk(def.innerType, path); break;
      case 'array': walk(def.element, `${path}[]`); break;
      case 'union': for (const option of def.options ?? []) walk(option, path); break;
      case 'intersection': walk(def.left, path); walk(def.right, path); break;
      case 'record': walk(def.valueType, `${path}{}`); break;
      case 'pipe': walk(def.in, path); break;
      case 'lazy': walk(def.getter?.(), path); break;
      default: break;
    }
    // an object reached again by another path is walked again there
    seen.delete(at);
  };
  walk(schema, '');
  return [...out].sort();
}

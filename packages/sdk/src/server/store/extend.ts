/**
 * Giving a Kysely instance a few members of the store's own (`vectors`, the store's `transaction`). Kysely keeps its
 * state in private fields, so a copy or a prototype-linked object can't call its methods; a proxy that hands out the
 * instance's own methods bound to it can, and adds the members on top.
 */

/** `target` with `extra`'s members added (and taking the place of its own of the same name), its methods bound to it. */
export function extended<T extends object, E extends object>(target: T, extra: E): T & E {
  const proxy = new Proxy(target, {
    get(object, key) {
      if (Reflect.has(extra, key)) { return Reflect.get(extra, key); }
      const value: unknown = Reflect.get(object, key, object);
      if (typeof value !== 'function') { return value; }
      return (...args: unknown[]): unknown => {
        const out: unknown = Reflect.apply(value, object, args);
        return out;
      };
    },
    has(object, key) {
      return Reflect.has(extra, key) || Reflect.has(object, key);
    },
  });
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the proxy answers every member of `extra` from it and every other from `target`: exactly T & E
  return proxy as T & E;
}

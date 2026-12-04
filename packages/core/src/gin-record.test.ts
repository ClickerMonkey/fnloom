/**
 * The harness's `record<V>` gin type (`gin-record.ts`): parsed from its TypeDef in a harness registry, it checks each
 * value by `V` and keeps the object as sent, starts empty, joins only with a record of a compatible `V`, copies itself,
 * prints as code, and gives a `new` an expression per key.
 */
import { createRegistry } from '@aeye/gin';
import { LENIENT } from '@aeye/schema';
import { describe, expect, it } from 'vitest';
import { ginValueCheck, HarnessGrammar } from './gin-a.ts';
import { defineHarnessTypes, harnessRegistry, RecordType } from './gin-record.ts';

const registry = harnessRegistry();
const record = (def: object) => registry.parse(def);
const scores = record({ name: 'record', generic: { V: { name: 'num' } } });

describe('record<V>', () => {
  it('checks each value by V and keeps the object as it was sent', () => {
    expect(scores).toBeInstanceOf(RecordType);
    expect(scores.parse({ ann: 1, bo: 2 }).raw).toEqual({ ann: 1, bo: 2 });
    expect(() => scores.parse({ ann: 'one' })).toThrow(/record\.parse: ann:/);
    expect(() => scores.parse([1, 2])).toThrow(/expected an object of values by key/);
    expect(() => scores.parse(null)).toThrow(/expected an object/);
    expect(scores.valid({ ann: 1 })).toBe(true);
    expect(scores.valid({ ann: 'one' })).toBe(false);
    expect(scores.valid(new Map([['ann', 1]]))).toBe(false);
    expect(scores.encode({ ann: 1 })).toEqual({ ann: 1 });
  });

  it('takes any value when V is left out', () => {
    const open = record({ name: 'record' });
    expect(open.toJSON()).toEqual({ name: 'record', generic: { V: { name: 'any' } } });
    expect(open.parse({ a: [1], b: 'x' }).raw).toEqual({ a: [1], b: 'x' });
  });

  it('starts empty, joins only with a record of a compatible V, and copies itself', () => {
    expect(scores.create()).toEqual({});
    expect(scores.random(() => 0)).toEqual({});
    expect(scores.narrow({})).toEqual({});
    const more = record({ name: 'record', generic: { V: { name: 'num' } } });
    const words = record({ name: 'record', generic: { V: { name: 'text' } } });
    expect(scores.or(more)).toBe(scores);
    expect(scores.or(words)).toBe(words);
    expect(scores.compatibleType(more)).toBe(true);
    expect(scores.compatibleType(words)).toBe(false);
    expect(scores.compatibleType(registry.parse({ name: 'num' }))).toBe(false);
    const copy = scores.clone();
    expect(copy).not.toBe(scores);
    expect(copy.toJSON()).toEqual(scores.toJSON());
  });

  it('prints as code, and its value and new slots are objects by key', () => {
    expect(scores.toCode()).toBe('record<num>');
    expect(ginValueCheck(scores).render(LENIENT).jsonSchema).toMatchObject({ type: 'object', additionalProperties: { type: 'number' } });
    // a `new record` takes an expression per key, in the grammar's `Expr`
    const slot = HarnessGrammar.result(scores.toNewA()).bind(registry).render(LENIENT).jsonSchema;
    expect(slot).toMatchObject({ type: 'object', additionalProperties: { $ref: '#/$defs/Expr' } });
  });

  it('is defined once on a registry made elsewhere, which can then read it', () => {
    const elsewhere = createRegistry();
    expect(elsewhere.typeClass(RecordType.NAME)).toBeUndefined();
    expect(defineHarnessTypes(defineHarnessTypes(elsewhere))).toBe(elsewhere);
    expect(elsewhere.typeClass(RecordType.NAME)).toBe(RecordType);
    expect(elsewhere.parse({ name: 'record', generic: { V: { name: 'bool' } } }).toCode()).toBe('record<bool>');
  });
});

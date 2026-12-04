/**
 * Who the hub's own work is for, carried through the async calls it makes (a search's query embedding goes through the
 * index's embedding pool, which knows no asker): the model calls no run makes while `serving` runs are charged to
 * that person's budgets (`HubCallContext.actor`), unless their site names someone.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ActorId } from '@fnloom/core';

const served = new AsyncLocalStorage<ActorId>();

/** Run `work` for a person: the hub's own model calls it makes are charged to them. Without a person, as it is. */
export function serving<T>(actor: ActorId | undefined, work: () => T): T {
  return actor === undefined ? work() : served.run(actor, work);
}

/** The person the hub's work in progress is for, if any. */
export function servedPerson(): ActorId | undefined {
  return served.getStore();
}

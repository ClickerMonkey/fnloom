/**
 * Writing context spend (`core/context-costs.ts`): each attributed ledger line becomes its share rows
 * (`modelCallShares`, one per share, or one whole share), adds to the day's rollup (`contextSpendDaily`, one row per
 * day, group, owner, source, kind of work, model and person), and adds to its receipt when it names one. All in one
 * transaction, so a rollup never misses a line whose shares were written.
 */
import {
  splitShares, spendDay, type AttributionShare, type ContextAttribution, type ContextSpendDay, type LedgerEntry, type ModelCallShare,
} from '@fnloom/core';
import type { HubStore } from '../store/index.ts';

/** A settled line with its attribution. */
export type AttributedLine = LedgerEntry & { readonly attribution: ContextAttribution };

/** Whether a line is attributed to context work. */
export function isAttributed(line: LedgerEntry): line is AttributedLine {
  return line.attribution !== undefined;
}

/** The share rows of a line: its cost and tokens split by weight, each share's own fields winning over the line's. */
export function shareRows(line: AttributedLine, shares?: readonly AttributionShare[]): ModelCallShare[] {
  const base = line.attribution;
  return splitShares(shares).map(({ share, part }, index): ModelCallShare => {
    const sourceFile = share?.sourceFile ?? base.sourceFile;
    return {
      id: `${line.id}:${String(index)}`, ledger: line.id, ...(line.modelCall === undefined ? {} : { call: line.modelCall }), at: line.at, op: base.op,
      group: share?.group ?? base.group ?? '', owner: share?.owner ?? base.owner ?? '', source: share?.source ?? base.source ?? '',
      ...(sourceFile === undefined ? {} : { sourceFile }), item: share?.item ?? base.item ?? '', actor: base.actor ?? line.actor, model: line.model ?? '',
      ...(base.receipt === undefined ? {} : { receipt: base.receipt }), share: part, cost: line.cost * part, tokens: line.tokens * part,
      ...(line.computeMs === undefined ? {} : { computeMs: line.computeMs * part }),
    };
  });
}

/** The rollup key parts of a share row. */
function dayKey(row: ModelCallShare): Pick<ContextSpendDay, 'day' | 'group' | 'owner' | 'source' | 'op' | 'model' | 'actor'> {
  return { day: spendDay(row.at), group: row.group, owner: row.owner, source: row.source, op: row.op, model: row.model, actor: row.actor };
}

/**
 * Record an attributed line's spend: its share rows, the day's rollup and its receipt. A line counts as one call in
 * each rollup row it touches (a call spanning three groups is a call in each), and its whole cost once in all.
 */
export async function writeContextSpend(store: HubStore, line: AttributedLine, shares?: readonly AttributionShare[]): Promise<ModelCallShare[]> {
  const parts = shareRows(line, shares);
  // the rollup rows this line adds to, merged so two shares in one row add once
  const merged = new Map<string, { key: ReturnType<typeof dayKey>; cost: number; tokens: number; computeMs: number }>();
  for (const row of parts) {
    const key = dayKey(row);
    const id = Object.values(key).join('\u0000');
    const was = merged.get(id) ?? { key, cost: 0, tokens: 0, computeMs: 0 };
    merged.set(id, { key, cost: was.cost + row.cost, tokens: was.tokens + row.tokens, computeMs: was.computeMs + (row.computeMs ?? 0) });
  }
  await store.tx(async (tx) => {
    await tx.table('modelCallShares').putAll(parts);
    const daily = tx.table('contextSpendDaily');
    for (const { key, cost, tokens, computeMs } of merged.values()) {
      const was = await daily.get(key);
      await daily.put({
        ...key, cost: (was?.cost ?? 0) + cost, tokens: (was?.tokens ?? 0) + tokens, calls: (was?.calls ?? 0) + (line.modelCall === undefined ? 0 : 1),
        computeMs: (was?.computeMs ?? 0) + computeMs, updatedAt: line.at,
      });
    }
    const receipt = line.attribution.receipt;
    if (receipt !== undefined) {
      const table = tx.table('contextReceipts');
      const was = await table.get(receipt);
      if (was !== undefined) {
        const op = line.attribution.op;
        await table.update(receipt, {
          cost: was.cost + line.cost, calls: was.calls + (line.modelCall === undefined ? 0 : 1), computeMs: was.computeMs + (line.computeMs ?? 0),
          byOp: { ...was.byOp, [op]: (was.byOp[op] ?? 0) + line.cost },
        });
      }
    }
  });
  return parts;
}

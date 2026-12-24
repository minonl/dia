import type { LedgerIndex, LedgerRecord } from "./types.ts";
import { mergeRecords } from "./merge.ts";

export function buildIndex(records: LedgerRecord[]): LedgerIndex {
  const merged = mergeRecords(records);
  const byId: Record<string, LedgerRecord> = {};
  const ids: string[] = [];
  let totalCents = 0;
  for (const rec of merged) {
    ids.push(rec.id);
    byId[rec.id] = rec;
    const next = totalCents + rec.amountCents;
    if (!Number.isSafeInteger(next)) throw new Error("amount overflow");
    totalCents = next;
  }
  return { count: merged.length, totalCents, ids, byId };
}

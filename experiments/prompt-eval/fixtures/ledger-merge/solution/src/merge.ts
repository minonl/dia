import type { LedgerRecord } from "./types.ts";

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function mergeRecords(records: LedgerRecord[]): LedgerRecord[] {
  if (!Array.isArray(records)) throw new Error("records must be an array");
  const byId = new Map<string, LedgerRecord>();
  for (const rec of records) {
    const prev = byId.get(rec.id);
    if (!prev || rec.timestamp > prev.timestamp) {
      byId.set(rec.id, rec);
    }
  }
  return Array.from(byId.values()).sort((a, b) => compareIds(a.id, b.id));
}

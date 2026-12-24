export interface LedgerRecord {
  id: string;
  timestamp: string;
  amountCents: number;
  note: string;
}

export interface ParseResult {
  records: LedgerRecord[];
  invalidCount: number;
}

export interface LedgerIndex {
  count: number;
  totalCents: number;
  ids: string[];
  byId: Record<string, LedgerRecord>;
}

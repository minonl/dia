import type { LedgerRecord, ParseResult } from "./types.ts";

const ID_RE = /^[A-Za-z0-9_-]+$/;
const TIMESTAMP_RE =
  /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\dZ$/;
const AMOUNT_RE = /^-?\d+(?:\.\d{1,2})?$/;
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

export function parseAmountToCents(raw: string): number | null {
  if (!AMOUNT_RE.test(raw)) return null;
  const negative = raw.startsWith("-");
  const body = negative ? raw.slice(1) : raw;
  const [whole, frac = ""] = body.split(".");
  const fracPadded = (frac + "00").slice(0, 2);
  const digits = `${whole}${fracPadded}`.replace(/^0+(?=\d)/, "");
  let cents = BigInt(digits);
  if (negative) cents = -cents;
  if (cents > MAX_SAFE_BIG || cents < -MAX_SAFE_BIG) return null;
  const value = Number(cents);
  return value === 0 ? 0 : value;
}

export function parseLedger(text: string): ParseResult {
  if (typeof text !== "string") throw new Error("text must be a string");
  const records: LedgerRecord[] = [];
  let invalidCount = 0;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") continue;
    const parts = line.split("|");
    if (parts.length !== 4) {
      invalidCount++;
      continue;
    }
    const [id, timestamp, amountRaw, note] = parts;
    if (!ID_RE.test(id) || !TIMESTAMP_RE.test(timestamp)) {
      invalidCount++;
      continue;
    }
    const amountCents = parseAmountToCents(amountRaw);
    if (amountCents === null) {
      invalidCount++;
      continue;
    }
    records.push({ id, timestamp, amountCents, note });
  }
  return { records, invalidCount };
}

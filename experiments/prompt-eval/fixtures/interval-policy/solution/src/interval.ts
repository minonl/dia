export interface Interval {
  start: number;
  end: number;
}

function validateInterval(value: unknown, label: string): Interval {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}: interval must be an object`);
  }
  const { start, end } = value as Record<string, unknown>;
  if (typeof start !== "number" || typeof end !== "number") {
    throw new Error(`${label}: endpoints must be numbers`);
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    throw new Error(`${label}: endpoints must be safe integers`);
  }
  if (start >= end) {
    throw new Error(`${label}: start must be less than end`);
  }
  return { start, end };
}

function validateIntervals(input: unknown): Interval[] {
  if (!Array.isArray(input)) throw new Error("intervals must be an array");
  return input.map((item, index) => validateInterval(item, `intervals[${index}]`));
}

function validatePoint(point: unknown): number {
  if (typeof point !== "number" || !Number.isSafeInteger(point)) {
    throw new Error("point must be a safe integer");
  }
  return point;
}

function normalize(intervals: Interval[]): Interval[] {
  const sorted = intervals
    .slice()
    .sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));
  const out: Interval[] = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv.start <= last.end) {
      if (iv.end > last.end) last.end = iv.end;
    } else {
      out.push({ start: iv.start, end: iv.end });
    }
  }
  return out;
}

export function mergeIntervals(input: Interval[]): Interval[] {
  return normalize(validateIntervals(input));
}

export function contains(intervals: Interval[], point: number): boolean {
  const validated = validateIntervals(intervals);
  const p = validatePoint(point);
  return validated.some((iv) => iv.start <= p && p < iv.end);
}

export function clipIntervals(intervals: Interval[], range: Interval): Interval[] {
  const validated = validateIntervals(intervals);
  const r = validateInterval(range, "range");
  const clipped: Interval[] = [];
  for (const iv of validated) {
    const start = Math.max(iv.start, r.start);
    const end = Math.min(iv.end, r.end);
    if (start < end) clipped.push({ start, end });
  }
  return normalize(clipped);
}

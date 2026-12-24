export interface Interval {
  start: number;
  end: number;
}

export function mergeIntervals(_input: Interval[]): Interval[] {
  throw new Error("not implemented");
}

export function contains(_intervals: Interval[], _point: number): boolean {
  throw new Error("not implemented");
}

export function clipIntervals(_intervals: Interval[], _range: Interval): Interval[] {
  throw new Error("not implemented");
}

export interface ConfigInput {
  flag?: { timeoutSeconds?: unknown };
  env?: Record<string, string | undefined>;
  file?: { timeoutSeconds?: unknown };
}

export function defaultTimeoutSeconds(): number {
  throw new Error("not implemented");
}

export function priorityOrder(): string[] {
  throw new Error("not implemented");
}

export function resolveTimeoutSeconds(_input?: ConfigInput): number {
  throw new Error("not implemented");
}

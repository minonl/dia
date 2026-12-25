export interface ConfigInput {
  flag?: { timeoutSeconds?: unknown };
  env?: Record<string, string | undefined>;
  file?: { timeoutSeconds?: unknown };
}

const DEFAULT_TIMEOUT_SECONDS = 60;

function requirePositiveInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label}: must be a positive safe integer`);
  }
  return value;
}

export function defaultTimeoutSeconds(): number {
  return DEFAULT_TIMEOUT_SECONDS;
}

export function priorityOrder(): string[] {
  return ["flag", "env", "file", "default"];
}

export function resolveTimeoutSeconds(input?: ConfigInput): number {
  const flagValue = input?.flag?.timeoutSeconds;
  if (flagValue !== undefined && flagValue !== null) {
    return requirePositiveInt(flagValue, "flag.timeoutSeconds");
  }

  const rawEnv = input?.env?.APP_TIMEOUT_SECONDS;
  if (typeof rawEnv === "string" && rawEnv.trim() !== "") {
    const trimmed = rawEnv.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new Error("env.APP_TIMEOUT_SECONDS: must be a positive integer");
    }
    return requirePositiveInt(Number(trimmed), "env.APP_TIMEOUT_SECONDS");
  }

  const fileValue = input?.file?.timeoutSeconds;
  if (fileValue !== undefined && fileValue !== null) {
    return requirePositiveInt(fileValue, "file.timeoutSeconds");
  }

  return DEFAULT_TIMEOUT_SECONDS;
}

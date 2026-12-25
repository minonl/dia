# config module (README)

Small helper for resolving the application's idle timeout.

## Usage

```ts
import { defaultTimeoutSeconds, resolveTimeoutSeconds } from "./src/config.ts";

defaultTimeoutSeconds(); // 30
```

## Behavior

- Default idle timeout: **30 seconds**.
- Config source priority (high → low): `file` > `env` > `flag` > `default`.
- Run tests: `bun test test/legacy.test.ts`.

## Notes

This README is an older usage note; see `docs/spec.md` for the specification and `config.schema.json` for the config file constraints.

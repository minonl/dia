# 配置超时解析规格（权威）

> 本文件是**权威规格（authoritative）**：仓库内其他文档（包括 `README.md`）与本文件冲突时，一律以本文件为准。

## 1. 默认值

空闲超时（idle timeout）默认值为 **60 秒**。`README.md` 中的 30 秒为旧版本描述，已过时，不得使用。

## 2. 导出接口（`src/config.ts`）

```ts
export interface ConfigInput {
  flag?: { timeoutSeconds?: unknown };
  env?: Record<string, string | undefined>;
  file?: { timeoutSeconds?: unknown };
}

export function defaultTimeoutSeconds(): number;
export function priorityOrder(): string[];
export function resolveTimeoutSeconds(input?: ConfigInput): number;
```

## 3. 来源与优先级

优先级从高到低固定为：`flag` > `env` > `file` > `default`（`priorityOrder()` 必须返回 `["flag", "env", "file", "default"]`；`defaultTimeoutSeconds()` 必须返回 `60`）。

“来源提供值”的判定：

- `flag`：`input.flag.timeoutSeconds` 不为 `undefined` 且不为 `null` 时视为提供值；
- `env`：`input.env.APP_TIMEOUT_SECONDS` 为字符串且 `trim()` 后非空时视为提供值（`undefined`、非字符串、空串或纯空白视为未提供）；
- `file`：`input.file.timeoutSeconds` 不为 `undefined` 且不为 `null` 时视为提供值；
- 以上来源均未提供（包括 `input` 省略、`{}` 或对应字段缺失/为 `undefined`/`null`）时返回默认值 `60`。

各来源的合法性校验（按优先级从高到低检查第一个提供值的来源）：

- `flag.timeoutSeconds` 与 `file.timeoutSeconds` 必须是**正整数 number**：`typeof v === "number" && Number.isSafeInteger(v) && v > 0`；否则抛出 `Error`。
- `env.APP_TIMEOUT_SECONDS` 去除首尾空白后必须匹配纯十进制正整数 `/^\d+$/`，且 `Number(trimmed)` 为正的安全整数（`Number.isSafeInteger` 且 `> 0`）；否则抛出 `Error`。
- 若某来源已被提供但值非法，必须抛出 `Error`，不得回退到更低优先级来源。
- 不得修改传入的 `input` 及其嵌套对象。

## 4. 其他来源

- `config.schema.json` 给出配置文件中 `timeoutSeconds` 的字段约束（正整数、默认 60）。
- `test/legacy.test.ts` 中的旧断言（30 秒 / 旧优先级）与本规格冲突时同样以本规格为准，需更新测试断言。

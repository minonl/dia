# 任务：实现账本解析、合并与索引（多文件）

当前工作目录是一个 TypeScript 小项目，需要实现三个模块并保持导出的函数名与 `src/types.ts` 的类型：

- `src/parse.ts`：`export function parseLedger(text: string): ParseResult`
- `src/merge.ts`：`export function mergeRecords(records: LedgerRecord[]): LedgerRecord[]`
- `src/index.ts`：`export function buildIndex(records: LedgerRecord[]): LedgerIndex`

不得引入外部依赖；可新增内部辅助函数/文件，但不要把隐藏测试或无关产物放进工作目录。

## 账本文本格式

每行一条记录，格式固定为：

```
id|timestamp|amount|note
```

- 行以 `\n` 分隔；每行末尾最多去掉一个 `\r`（兼容 CRLF）。
- 去掉 `\r` 后为空字符串的空行忽略，不计入无效行。
- 其余每行必须恰好包含 3 个 `|`（即 4 个字段）；`note` 可为空，但不能再包含 `|`。
- `id`：非空，仅允许 ASCII 字母、数字、`_`、`-`（`^[A-Za-z0-9_-]+$`）。
- `timestamp`：固定 `YYYY-MM-DDTHH:MM:SSZ`；月 `01`-`12`、日 `01`-`31`、时 `00`-`23`、分/秒 `00`-`59`；大小写与 `Z` 必须严格匹配。
- `amount`：`^-?\d+(\.\d{1,2})?$`（允许负数与 0；不接受 `+`、科学计数法、`.5`、`1.`、超过 2 位小数或空白）。按十进制精确转为整数分 `amountCents`（避免浮点误差）；若转换后的分值不是安全整数（`Number.isSafeInteger` 为 false）则整行无效。`-0.00` 的分值为 `0`。

## `parseLedger(text)`

- 返回 `{ records, invalidCount }`：
  - `records`：按输入顺序保存合法记录 `{ id, timestamp, amountCents, note }`（重复 id 也保留）。
  - `invalidCount`：不满足上述任一行格式/字段规则的行数（不抛错，跳过该行）。
- 空输入（或只含空行）→ `{ records: [], invalidCount: 0 }`。

## `mergeRecords(records)`

- 按 `id` 去重：同一 `id` 只保留 `timestamp` 最新（固定格式可按字符串字典序比较）的一条；`timestamp` 相同时保留输入数组中先出现的那条（稳定规则）。
- 返回按 `id` ASCII 字典序（码元比较）升序排列的新数组；不修改输入数组/对象。
- 空数组 → `[]`。

## `buildIndex(records)`

- 先用与 `mergeRecords` 相同的去重规则得到合并结果。
- 返回 `{ count, totalCents, ids, byId }`：
  - `byId`：以 `id` 为键的对象映射到合并后的记录；
  - `ids`：合并后的 `id` 升序数组（与 `byId` 键顺序一致）；
  - `count`：合并后记录数；
  - `totalCents`：合并后所有 `amountCents` 的精确整数和；若求和结果超出安全整数范围（`Number.isSafeInteger` 为 false）→ 抛出 `Error`。
- 空数组 → `{ count: 0, totalCents: 0, ids: [], byId: {} }`。

## 自检示例

```sh
bun -e 'import { parseLedger } from "./src/parse.ts"; import { mergeRecords } from "./src/merge.ts"; import { buildIndex } from "./src/index.ts"; const r = parseLedger("a|2026-01-01T00:00:00Z|-0.10|x\nbad line\na|2026-01-02T00:00:00Z|0.20|y"); console.log(r.invalidCount, mergeRecords(r.records), buildIndex(r.records).totalCents)'
```

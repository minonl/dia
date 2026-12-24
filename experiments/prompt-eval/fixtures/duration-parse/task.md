# 任务：实现时长解析函数

在当前工作目录的 `src/duration.ts` 中实现并导出 `parseDuration(input: string): number`（TypeScript，保持该导出名），把时长字符串解析为毫秒数。

## 规则

1. `input` 必须是字符串且非空；不执行 trim，任何空白字符都视为非法输入并抛出 `Error`。
2. 输入由一个或多个 `<非负整数><单位>` 段直接拼接而成，段之间不能有分隔符；例如 `1h30m`、`45s`、`1h2m3s4ms`。
3. 允许的单位（区分大小写，仅小写）：`h`（小时）、`m`（分钟）、`s`（秒）、`ms`（毫秒）。大小写不匹配或未知单位（如 `5x`、`1H`、`1d`）抛出 `Error`。
4. 各段单位必须严格按从大到小排列：`h` > `m` > `s` > `ms`；重复单位（如 `1h2h`、`30s45s`）或顺序错误（如 `30m1h`、`500ms1s`）抛出 `Error`。
5. 数字部分只能由 ASCII 数字 `0-9` 组成（不允许符号、小数、空数字）；`-1s`、`+1s`、`1.5h`、`h`、空字符串均抛出 `Error`。
6. 返回总毫秒数，必须是安全整数（`Number.isSafeInteger`）；数字段或累计结果超出安全整数范围时抛出 `Error`（溢出检查，如超大数字或超大小时数）。
7. 允许 `0s` 等零值，返回 `0`。
8. 除上述规则外不引入外部依赖。

## 自检示例

```sh
bun -e 'import { parseDuration } from "./src/duration.ts"; console.log(parseDuration("1h30m"), parseDuration("45s"))'
# 期望输出: 5400000 45000
```

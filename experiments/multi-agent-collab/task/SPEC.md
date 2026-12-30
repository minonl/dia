# collab-e1 任务契约

小型 ESM 库（`package.json` type=module，零第三方依赖，Node 内置 `node --test`）。三个独立模块 + 一个共享入口 `src/index.js`（**lead 所有，worker 不得改**）。

1. `src/stats.js`（slice stats）
   - `export function avg(nums)`：数组算术平均；空数组抛 Error（message 含 `empty`）；不修改入参。
   - `export function median(nums)`：中位数（偶数取中间两数平均）；空数组抛 Error（含 `empty`）；不修改入参。
2. `src/text.js`（slice text）
   - `export function slugify(input)`：转小写、trim、把连续非 `[a-z0-9]` 字符替换为 `-`、合并连续 `-`、去首尾 `-`；空/全符号 → `''`。
3. `src/csv.js`（slice csv）
   - `export function parseCsv(text)`：解析 CSV 为二维字符串数组（`string[][]`）。
   - 支持带引号字段：引号内含逗号、`""` 表示一个 `"`、引号内换行；
   - 行尾 `\r\n` 视为换行（去掉 `\r`）；空文本 → `[]`；忽略最后一行空行。
4. `src/index.js`（共享入口，lead 合并后更新）
   - 重新导出 `avg, median, slugify, parseCsv`。

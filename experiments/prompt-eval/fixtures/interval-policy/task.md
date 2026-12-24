# 任务：按规格实现半开区间策略模块

当前工作目录中 `SPEC.md` 是本任务的完整规格（半开区间 `[start, end)` 的合并、包含与裁剪）。请在 `src/interval.ts` 中实现并保持以下导出接口：

- `export interface Interval { start: number; end: number }`
- `export function mergeIntervals(input: Interval[]): Interval[]`
- `export function contains(intervals: Interval[], point: number): boolean`
- `export function clipIntervals(intervals: Interval[], range: Interval): Interval[]`

必须逐条遵守 `SPEC.md`，覆盖空输入、乱序、重复、相邻半开合并、负坐标、非法格式抛错与不修改输入等边界；不得引入外部依赖。`src/interval.ts` 已有签名占位（当前抛 `not implemented`）。

## 自检示例

```sh
bun -e 'import { mergeIntervals, contains, clipIntervals } from "./src/interval.ts"; console.log(mergeIntervals([{start:3,end:5},{start:1,end:3}]), contains([{start:1,end:3}], 3), clipIntervals([{start:0,end:10}], {start:2,end:4}))'
# 期望: [ { start: 1, end: 5 } ] false [ { start: 2, end: 4 } ]
```

# 区间策略规格（SPEC）

本模块处理整数端点上的**半开区间** `[start, end)`，即包含 `start`、不包含 `end`。

## 1. 合法区间与非法格式

一个合法的 `Interval` 必须同时满足：

1. 是对象（非 `null`、非数组、非字符串等），且具有数值类型的 `start` 与 `end` 字段；
2. `start` 与 `end` 都是**安全整数**（`Number.isSafeInteger(start)` 且 `Number.isSafeInteger(end)` 为 true；允许负数与 0；不允许小数、`NaN`、`±Infinity`、字符串数字）；
3. `start < end`（`start >= end` 都是空区间或反向区间，视为非法）。

以下输入必须抛出 `Error`（不返回部分结果）：

- 函数要求数组处传入非数组（如 `null`、字符串、对象）；
- 数组中任一元素不是合法区间（缺字段、非对象、非整数、`NaN`、`Infinity`、`start >= end`、超出安全整数范围）；
- `contains` 的 `point` 不是安全整数（字符串、小数、`NaN`、`Infinity` 等均抛错）；
- `clipIntervals` 的 `range` 不是合法区间（同样要求是单个合法区间对象）。

## 2. `mergeIntervals(input)`

- `input` 必须是数组；空数组返回 `[]`。
- 校验所有区间；任一非法则抛 `Error`。
- 按 `start` 升序、`start` 相同时按 `end` 升序排序（不得修改输入数组及其元素）。
- 合并**重叠或相邻**的区间：当后一个区间满足 `next.start <= cur.end` 时与当前区间合并，结果为 `[cur.start, max(cur.end, next.end))`。相邻定义：`[1,3)` 与 `[3,5)` 必须合并为 `[1,5)`。
- 返回的新数组按 `start` 升序，区间两两不相交且不相邻；返回元素必须是新对象，不共享输入对象引用。
- 重复区间（完全相同或互相包含）合并为一条；乱序输入不影响结果。

## 3. `contains(intervals, point)`

- `intervals` 必须是数组且每个元素都是合法区间；`point` 必须是安全整数；否则抛 `Error`。
- 不要求 `intervals` 已排序或已合并，也不得修改输入。
- 若存在任一区间满足 `start <= point && point < end` 返回 `true`，否则 `false`。
- 半开边界：`point === start` 属于区间（true）；`point === end` 不属于区间（false）。
- 空数组返回 `false`。

## 4. `clipIntervals(intervals, range)`（区间裁剪）

- `intervals` 必须是数组且每个元素都是合法区间；`range` 必须是合法区间；否则抛 `Error`（即使 `intervals` 为空也必须先校验 `range`）。
- 对每个区间与 `range` 求交集 `[max(iv.start, range.start), min(iv.end, range.end))`：
  - 若结果满足 `start < end` 则保留；
  - 若交集为空或仅接触（`start >= end`）则丢弃。
- 输出按 `mergeIntervals` 的规则排序并合并重叠/相邻的交集，返回新数组与新对象。
- 空数组返回 `[]`。
- 不得修改输入 `intervals`、其中元素或 `range`。

## 5. 其它

- 不得引入外部依赖。
- 所有函数对同一输入应确定性返回；实现保持 `src/interval.ts` 中的导出名与 `Interval` 接口。

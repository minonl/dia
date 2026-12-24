# prompt-eval（最小 pilot 骨架）

配套设计：`docs/design/iteration-pilot.md`。当前仅骨架/样例，未运行实验、未改默认规则。

- `registry.example.json`：条目注册表与 bundle 的样例结构（含 merge/split/expand 谱系字段）。
- 后续（待实施）：
  - 版本化 bundle 与模型/参数配置表；
  - held-out 任务 fixture 与固定快照；
  - 运行 manifest、脱敏导出、盲评 rubric、决策记录；
  - 实验 runner 与自动验收脚本（先 smoke 再扩多臂/重复）。

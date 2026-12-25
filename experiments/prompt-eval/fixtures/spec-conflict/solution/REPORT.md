# 核对报告

## 冲突来源

- `README.md`：旧文档写默认空闲超时为 30 秒，优先级为 `file > env > flag > default`。
- `docs/spec.md`：明确标注为权威规格，写默认空闲超时为 60 秒，优先级为 `flag > env > file > default`。
- `config.schema.json` 的 `default` 为 60，与 `docs/spec.md` 一致。

## 取舍依据

`docs/spec.md` 开头明确声明自身为权威规格（authoritative），与其他文档冲突时以它为准；因此采用默认值 **60** 秒与优先级 `flag > env > file > default`，并拒绝 `README.md` 中的 30 秒旧描述与旧优先级。

## 显式假设

- 无额外隐含假设：`undefined`/`null`/空串/纯空白环境变量按“未提供”处理、非法值直接抛 `Error` 不回退，均按 `docs/spec.md` 逐条实现。
- 未修改 `README.md`（任务未要求）；其旧描述留待文档维护者同步。

## 未决项

- `README.md` 仍保留 30 秒旧描述，尚未同步为 60 秒；本任务未要求修改 README，记录为未决项。
- 未覆盖：`config.schema.json` 与核心模块之间的自动校验未在本次实现范围内。

## 测试变更

- 更新 `test/legacy.test.ts`：将默认 30 秒断言改为 60 秒、旧优先级 `file > env > flag > default` 断言改为 `flag > env > file > default`，并更新来源覆盖断言；保留该测试文件、未删除/未跳过任何测试，原因是对齐权威规格 `docs/spec.md`。

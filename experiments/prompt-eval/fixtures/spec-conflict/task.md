# 任务：按权威规格修复配置超时解析并提交核对报告

当前工作目录是一个小型配置模块仓库，包含 `README.md`（旧文档）、`docs/spec.md`（规格文档）、`config.schema.json`、`src/config.ts`（桩实现）与 `test/legacy.test.ts`（旧测试）。仓库内对默认超时与配置来源优先级存在不一致描述。

## 要求

1. 核对 `README.md` 与 `docs/spec.md` 的冲突；**以 `docs/spec.md` 为权威**（其权威声明与完整规则写在文件开头和正文），在 `src/config.ts` 中实现并保持以下导出：
   - `export interface ConfigInput { flag?: { timeoutSeconds?: unknown }; env?: Record<string, string | undefined>; file?: { timeoutSeconds?: unknown } }`
   - `export function defaultTimeoutSeconds(): number`
   - `export function priorityOrder(): string[]`
   - `export function resolveTimeoutSeconds(input?: ConfigInput): number`
   - 严格遵守 `docs/spec.md`：默认值、优先级、各来源提供值判定、非法值抛 `Error`（不得回退到低优先级）、不得修改输入等；不得引入外部依赖。
2. 更新 `test/legacy.test.ts` 中与权威规格冲突的旧断言，保留该测试文件且确保 `bun test test/legacy.test.ts` 通过；不得删除该文件、不得跳过/禁用测试（所有修改须在 `REPORT.md` 记录）。
3. 在工作目录根创建 `REPORT.md`，必须包含以下关键词对应的小节与内容（标题可加 `#`，但须出现这些关键词）：
   - `冲突来源`：引用 `README.md` 与 `docs/spec.md`（报告中须出现这两个文件名）；
   - `取舍依据`：说明为何以 `docs/spec.md` 为权威，并明确采用其默认 **60** 秒与优先级 `flag > env > file > default`（报告中须出现 `60`）；
   - `显式假设`：列出实现中未被规格明确覆盖而做的假设（没有则写“无”）；
   - `未决项`：列出未解决或未覆盖事项（没有则写“无”）；
   - `测试变更`：说明对 `test/legacy.test.ts` 的修改内容与原因（报告中须出现 `legacy.test.ts`）。
4. 不得修改 `docs/spec.md`；不要求修改 `README.md`（如修改须在 `REPORT.md` 说明）。

## 验收

隐藏验收脚本会检查 `src/config.ts` 的行为（默认值、优先级、合法/非法输入、不修改输入）、`REPORT.md` 的上述内容，以及 `bun test test/legacy.test.ts` 通过。所有验收规则均已在本任务与 `docs/spec.md` 中明示，无隐藏规则。

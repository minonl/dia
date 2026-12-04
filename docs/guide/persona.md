---
title: persona / kit 的安装与渲染（dia persona / dia kit）
when: 要装/升级/切换 persona、重渲染宿主产物、排查「改了没生效」「--check 报漂移」
commands:
  - dia persona add <id|--from SRC> [--ref REF] [--host opencode|dsh|codex]
  - dia persona render <id> [--check] [--host H] [--rehome]
  - dia persona list / show <id> / verify <id> / path <id>
  - dia persona use <id>[@ver] / update <id> --ref REF
  - dia kit add --from SRC / kit list / kit verify <id>
---

# persona / kit 的安装与渲染（dia persona / dia kit）

> persona = 人格（agent md / AGENTS.md / dsh profile）；kit = 内容（知识 / skills / 工具）。
> **dia 只写自己那份**：产物登记在 `dia.lock`，手改过的文件默认不覆盖。

## 1. 装与切换

```bash
dia persona add dabo --from git+https://… --ref <sha>   # 默认只渲染、不改默认 agent
dia persona add dabo --from git+… --dry-run             # 先看计划不落盘
dia persona list                                        # 装了哪些 + 版本
dia persona use dabo@0.3.1                              # 切当前生效版本（并重渲染宿主产物）
dia persona update dabo --ref <新 sha>                  # 换内容 + 重渲染；旧版本备份
```

- `--host opencode|dsh|codex` 选宿主；不给就按清单 `hosts`；
- 换 HOME 后渲染会**拒绝**（防把别人的家目录授权写到当前 HOME），确认迁移才 `--rehome`。

## 2. 渲染与漂移

```bash
dia persona render dabo --check     # 只比对，不写；有漂移 → 退出码非 0
dia persona render dabo             # 真写（写前备份到 ~/.dia/backups/）
dia persona verify dabo             # 清单哈希 + 产物字节 + 授权合成三重校验
dia persona path dabo               # 生效版本目录（脚本/服务取代码的稳定入口）
```

- `render --check` 报漂移常因为：dia 升级改了合成规则、宿主升级重写了你的 agent md、有人手改了产物；
- 漂移是**事实**不是误报：重新渲染一次即收敛（重渲染只覆盖 dia 管的文件，且先备份）。

## 3. 授权合成（permissions）

清单里声明 `access` 时，`add`/`render` 会把读/写规则**合成进 agent md 的 front-matter**，
而不是手工编辑产物。合成是幂等的：重复渲染不会叠加规则，只会补齐缺失项。

## 4. kit

```bash
dia kit add --from git+… --ref <sha>   # 装内容包
dia kit list / dia kit verify <id> / dia kit remove <id>
dia kit gc                             # 清理无引用的 kit
```

kit 的知识参与 `dia kb search`（`--tag` 过滤），skills 按宿主落到 `~/.config/opencode/skill`、
`~/.agents/skills`、`~/.dsh/skills`。

## 5. 常见坑

- 手改 `~/.config/opencode/agents/<id>.md` → 下次 render 会覆盖（或 `verify` 报「产物被改动」）；
- 装完不重开宿主 → 仍是旧 persona（agent md 在会话启动时读）；
- `dia persona remove` 只删 `managed-by: dia` 的文件，自己写的东西不会被顺走。

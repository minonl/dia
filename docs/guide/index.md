---
title: dia 是什么，从哪开始
when: 刚装完 dia / 不确定该用哪条命令 / 想一眼看完常用动作
commands:
  - dia whoami
  - dia doctor
  - dia guide
  - dia guide <topic>
  - dia capabilities --json
---

# dia 是什么，从哪开始

> 一屏内的答案。想深一点就跑 `dia guide <topic>`，机器读跑 `dia capabilities --json`。

## 1. 心智模型

dia（嗲）是 **agent 的控制面 CLI**，不是人格、不是通道：

| 层 | 谁在做 | dia 的角色 |
|---|---|---|
| 人格 / 规则 | persona（opencode agent md / codex AGENTS.md / dsh profile） | `dia persona *` 安装、渲染、校验 |
| 知识 | persona 自带 KB + kit | `dia kb *` 建索引 / 检索 / 取全文 |
| 会话协同 | 各会话（session）互相发消息 | `dia msg *` / `dia in` / `dia out` |
| 工程纪律 | worktree、claim、看板 | `dia wt` / `dia claim` / `dia wb` |
| 自动化 | launchd / systemd / cron | `dia job *` |
| 留痕 | audit / freeze / graph | `dia audit` / `dia freeze` / `dia graph` |

## 2. 三条最常用的起步命令

```bash
dia whoami                 # 我是哪个 session（消息、audit、claim 都靠它）
dia doctor                 # 体检：数据根 / 内置 kit / job / collab 是否就位
dia guide                  # 本页（场景 → 命令索引）
```

## 3. 接下来大概率要做的事

| 我想… | 命令 | 全文 |
|---|---|---|
| 给另一个会话发消息 / 看未读 | `dia msg send …` / `dia in` | `dia guide msg` |
| 改代码（必须走 worktree） | `dia wt create …` | `dia guide wt` |
| 认领工作线 / 汇报进度 | `dia wb track …` / `dia beat` | `dia guide wb` |
| 在 persona 知识库里找东西 | `dia kb search <query>` | `dia guide kb` |
| 装 / 升级 / 重渲染 persona | `dia persona add|update|render` | `dia guide persona` |
| 定时任务（如 300s 观察器） | `dia job install …` | `dia guide job` |

## 4. 遇到不认识的参数

1. `dia guide` → 看清是哪个主题；
2. `dia guide <topic>` → 主题全文（含示例与坑）；
3. `dia <cmd> --help` → 逐字用法（单一事实源，和实现同表）；
4. 还不对 → `dia capabilities --json` 看 `effect`（read/write/external）再决定要不要跑。

**不要**靠读 `dist/cli.js` 或猜参数：`dia guide` / `dia capabilities` 就是为了免掉这一步。

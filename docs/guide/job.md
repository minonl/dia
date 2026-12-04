---
title: 定时任务（dia job）
when: 要装一个周期任务（观察器/巡检/汇报）、看某任务上次跑没跑、排查 launchd/systemd/cron 载体
commands:
  - dia job list / dia job status
  - dia job install <name> --cmd '<shell>' --interval 300
  - dia job uninstall <name>
  - dia job logs <name> [-n N]
  - dia job doctor / dia job adopt / dia job bootstrap
---

# 定时任务（dia job）

> dia job 是**调度适配器**：只管登记 + 生成调度载体（launchd / systemd / cron）+ 包装脚本，
> 任务本身是你的 shell 命令或另一个命令（如 `dia collab observe --interval 300`）。

## 1. 装一个周期任务

```bash
dia job install collab-observe \
  --cmd 'dia collab observe --interval 300' \
  --interval 300 --desc "dia-msg 观察器"
```

- `--interval 300`（秒级周期）**或** `--calendar HH:MM [--weekdays 1-5]`（按钟点），二选一；
- `--type periodic|service`：service 型要求 healthcheck 判据；
- `--desc` 写人话说明（`list/status` 会显示）。

## 2. 看与排障

```bash
dia job list                 # 已发现的任务 + 调度态 + 是否有 state
dia job status               # 逐任务：调度 / 状态 / 上次运行 / 日志位置
dia job logs <name> -n 50    # 最近输出
dia job doctor               # 只读体检：后端可用性 / 载体在位 / registry 与 state 一致性
```

## 3. 收尾与恢复

```bash
dia job uninstall <name>     # 删载体 + 包装脚本 + 登记（只删本 job 根名下条目）
dia job bootstrap [--dry-run]          # 幂等重建本边界全部条目（registry 兜底）
dia job adopt <launchd-label>          # 只登记已存在的条目（不接管其 plist）
dia job gc [--days 30] [--dry-run]     # 清 tasks 下过期 state/日志/心跳
dia job migrate --from <旧 job 根>     # 双根迁移：逐条重建到当前根，校验后清旧
```

## 4. 常见坑

- 任务根（`DIA_JOB_ROOT`）不一致 → `list` 看不到你以为装了的任务；先 `dia job doctor`；
- `dia job uninstall` 是真删：确认名字再敲（子命令 `--help` 只打印用法、不执行）；
- 周期任务自己往 stderr 刷日志会撑爆日志文件：用 `job logs` 定期看，或写进 `tasks/<name>/`。

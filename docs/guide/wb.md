---
title: 工作看板与训练线（dia wb / dia beat / dia claim）
when: 认领一条工作线、汇报进度、看全局在跑什么、声明正在改的共享文件
commands:
  - dia wb
  - dia wb track open "<title>" --repo R --next N
  - dia wb track next <tr-id> --set "..."
  - dia wb track stage <tr-id> --stage X
  - dia wb track handoff <tr-id> --from S --to S --reason R
  - dia beat [--track tr-x] [--note N]
  - dia claim <path> / dia claims / dia unclaim
---

# 工作看板与训练线（dia wb / dia beat / dia claim）

## 1. 三个名词

| 名词 | 是什么 | 谁写 |
|---|---|---|
| **track**（`tr-xxxx`） | 一条工作线：目标 + repo + 当前 next | 人 / lead 会话建立，执行者推进 |
| **beat** | 会话心跳（一条进度事实，ephemeral） | 会话自己 `dia beat` |
| **claim** | 对共享文件的临时租约（谁在改、为什么、何时过期） | 动手前声明 |

## 2. 认领与推进

```bash
dia wb                                  # 一屏全局：活跃线 / 座位 / 阻塞
dia wb --summary                        # 只给摘要
dia wb track open "标题" --repo minonl/dia --next "下一步"   # 开线并自动绑 lead
dia wb track list [--status active]     # 我/全组的线
dia wb track show <tr-id>
dia wb track next <tr-id> --set "新的下一步" [--waiting-on human:min.zhao]
dia wb track stage <tr-id> --stage 实现中 [--status blocked] [--reason R]
dia wb track handoff <tr-id> --from S --to S --reason "交接说明"
dia wb track close <tr-id> --reason accepted|abandoned [--evidence E]
```

## 3. 汇报进度

```bash
dia beat --track tr-xxxx --note "跑通 xx，卡在 yy"
```

- 会话标识取 `--session` > `DIA_SESSION_ID` > `OPENCODE_SESSION_ID`；
- beat 是**事实行**，不是计划；`--help` 只打印用法、不写盘。

## 4. 共享文件声明（防并发互踩）

```bash
dia claim src/collab.ts --reason "改投递日志" --ttl 4h
dia claims                    # 谁在改什么
dia claims --mine
dia unclaim src/collab.ts     # 收工释放（--force 只能释放自己的）
```

只告警、不阻断：看到别人的活 claim 就别硬改同一个文件。

## 5. 看板 / 度量 / 编排

```bash
dia wb refresh | dia wb explain <id>       # 手工刷新 / 解释一条记录为什么这样算
dia wb metrics [--since 7d] [--json]       # 吞吐/交付度量
dia wb due [--json]                        # 到期/逾期
dia wb brief [--json]                      # 汇报稿素材
dia graph [--next [n]] [--explain <id>] [--lint]   # 只读编排建议：下一步做什么/为什么
dia graph --serve [--port N]                        # 本机只读 web 看板（会起 HTTP 服务）
dia task add "…" [--depends a,b] | dia task list | dia task plan|split   # 任务节点 = graph 的输入
```

## 6. 常见坑

- 只 `beat` 不开 track → 看板上看不到线，别人无法接手；
- 开 track 不写 `--repo`/`--next` → 后续 `graph --next` 无法编排；
- 忘了 `unclaim` → 别人看到「有人正在改」，白等一次租约过期（默认 4h）。

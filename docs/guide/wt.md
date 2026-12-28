---
title: worktree 纪律（dia wt）
when: 任何要改 git 仓库的活儿——建 worktree、看状态、收尾/清理
commands:
  - dia wt create <repo-path> <feature>
  - dia wt list / dia wt status / dia wt check / dia wt route
  - dia wt clean <repo-path> <feature>
  - dia wt prune-merged [<repo>] [--apply]
  - dia wt adopt <repo> --apply
---

# worktree 纪律（dia wt）

> 目标：把「任何 git 改动走 worktree」从**靠人记**变成**脚本可断言**（`packages/wt/bin/dia-wt`，随 npm 包分发）。

## 1. 硬纪律

- 主 checkout 上**不提交、不推送**；改代码一律在 `<repo>-worktree--<name>` 里；
- 合不合并由 MR/CI 决定，收尾用 `dia wt clean` / `prune-merged`，不手 `rm -rf`。

## 2. 常用动作

```bash
dia wt list [repo-path]                 # 所有 worktree + 分支 + 是否脏
dia wt create <repo-path> <feature>     # 建 <repo>-worktree--<feature>（默认基于默认分支）
dia wt status [repo-path]               # 清理前必查：唯一工作副本 + 改动重叠
dia wt check [<repo>...] [--all]        # 依赖体检（软链/逃逸/悬空）
dia wt route <repo-path>                # 开工前必查：合并通道（个人仓 owner 自合 / 组织仓 h5-bot review）
dia wt clean <repo-path> <feature>      # 要求工作区干净；分支未合并/未删净 → 退出码 1（不谎报）
dia wt prune-merged [<repo>] [--apply]  # 默认 dry-run，--apply 才删（用 -d，非 -D）
```

`dia wt form|scope|gate|doctor` 用于选型、作用域声明、提交前闸口和巡检。

## 3. 守卫（adopt 一次即可）

```bash
dia wt adopt <repo>            # 默认 dry-run：只打印计划
dia wt adopt <repo> --apply    # 写入三个钩子（pre-commit / pre-push / post-checkout）
dia wt adopt --all --apply     # 批量
```

- 钩子写在 `<git-common-dir>/dia/hooks/`，把**仓库本地** `core.hooksPath` 指过去（不改仓内文件、不写全局配置）；
- simple-git-hooks 仓走 `SIMPLE_GIT_HOOKS_RC`，不抢 `.git/hooks`；
- 已有 husky / 自定义 hooksPath 的仓**不抢占**，只报告。

## 4. 常见坑

- 在主 checkout 上「先改两行试试」→ pre-commit 直接拒绝，别 `--no-verify` 绕；
- worktree 里 `bun install` 各装各的（`node_modules` 不共享），别指望目录软链；
- 收尾前先 `dia wt check`，确认没有未推的 commit 被一起收掉。

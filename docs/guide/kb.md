---
title: 知识索引（dia kb）
when: 想在 persona 自带知识 / 已装 kit 里检索、取文档全文、查索引是否新鲜
commands:
  - dia kb search <query>
  - dia kb query <query> [--json] [--full]
  - dia kb get <path> [--section H]
  - dia kb index [--root DIR]
  - dia kb path <doc:...#mode>
  - dia kb lint [--strict]
  - dia --persona ID kb search <query>
---

# 知识索引（dia kb）

## 1. 检索面 = persona 自带 KB + 已装 kit

```bash
dia kb search "投递通道"              # 默认前 10 条
dia kb query "投递通道" --full        # 带正文片段（--json 机器读）
dia kb index                          # 重建索引（缺/过期时 search 也会自动重建）
```

- `dia --persona yan kb search …` 把作用域钉到某个 persona（知识根/数据根随之切换）；
- kit 的知识也会进结果，`source` 形如 `kit:dia-msg@0.1.0`；用 `--tag` 按 kit 标签过滤。

## 2. 取全文与定位

```bash
dia kb get docs/msg-collab-m0.md                 # 按相对路径取
dia kb get docs/msg-collab-m0.md --section 3     # 只取某节
dia kb path doc:docs/msg-collab-m0.md#section    # 文档/工作流/技能/工具的稳定地址
```

`dia kb path` 的地址形如 `doc:…` / `workflow:…` / `skill:…` / `tool:…#mode`，给脚本和服务引用，不写死文件路径。

## 3. 维护

```bash
dia kb review                          # 待清理/陈旧条目
dia kb lint [--stale-days 90] [--strict]   # 结构检查；--strict 有问题就非 0
```

## 4. 常见坑

- 索引库不是知识本身：`~/.dia/cache` 下的派生数据可删，删了 `dia kb index` 重建；
- 检索不到先确认作用域（`dia persona path <id>` 看生效版本目录），再 `kb index` 一次；
- 大段复制正文进对话不如 `dia kb get` + `--section`，省 token 且不漂移。

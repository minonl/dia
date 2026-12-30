# 用户入口：人在哪进，agent 叫什么

> 日期 2026-10-28（2026-12-30 更新：dia 自带默认行为，无 persona 也可用）。
> 一句话：**入口仍是 opencode/dsh（和 yan 一样）；`dia` 是控制面命令，不是人格；persona agent 名是 `dabo` / `yan`（可选）——2026-12-30 起 dia 自带默认协作行为，不装 persona 也能干活。**
>
> **2026-11-03 复核**：终端入口已落地（`~/.config/opencode/agents/dabo.md` + `~/.dsh/profiles/dabo`）；
> IM bridge 仍未写；文中出现的 `dia status` / `dia model` **不存在**，观测入口目前是 `dia doctor`。
>
> **2026-12-30 更新**：默认行为已落地——`dia postinstall` / `dia persona add|render` 自举写入
> `~/.config/opencode/AGENTS.md` 的 `dia-managed:default-behavior` 受管块 + 内置 skills（`clean-slice` / `swarm` / `integration`）
> + 通用 agents（`dia-slice-worker` / `dia-verifier`）；详见 §0.1 与 [clean-slice-kit.md](clean-slice-kit.md)。

---

## 0. 三个名字别混

| 名字 | 是什么 | 用户会怎么遇到 |
|---|---|---|
| **dabo** | 个人域 agent（人格 + 域知识 + 工具） | 在 opencode/dsh 里选 agent |
| **yan** | 工作域 agent | 同上（已有） |
| **dia** | 框架/控制面（知识、审计、基准、门禁）+ 默认协作行为（内置 skills/agents/受管 instructions 块） | 命令行 `dia ...`；不是聊天对象，但无 persona 时其默认行为挂在宿主默认 agent 上 |

所以：**不会出现「选 dia agent 聊天」**——`dia` 不是人格；用户可选 persona（`dabo` / `yan`），**也可以不装 persona**，用宿主默认 agent 直接获得 dia 默认协作行为（§0.1）。

### 0.1 dia 自带默认行为（非人格，2026-12-30）

无 persona 也能干活：宿主默认 agent 靠下面三件即可按 dia 默认协议工作——

1. **受管 instructions 块**：`~/.config/opencode/AGENTS.md` 里的 `dia-managed:default-behavior` marker 块
   （由 `dia postinstall` / `dia persona add|render` 自举写入与刷新；只写通用协作硬规则，不写领域流程；**不改 `default_agent`**）；
2. **内置 skills**：`clean-slice` / `swarm` / `integration`（软链到 `~/.config/opencode/skill`、`~/.agents/skills`、`~/.dsh/skills`）；
3. **通用 agents**：`dia-slice-worker`（fresh 切片 worker）/ `dia-verifier`（只读独立验收，edit deny）→ `~/.config/opencode/agents/`。

**persona 只提供「长期记忆 + 特化」**（领域规则、阶段动作如 yan S1–S10、人类门槛）；不装 persona 时没有记忆/领域规则，
靠 brief 里的项目路径与常识；装了 persona 的旧入口照旧（§2）。分层见 [design/multi-agent-collab.md](design/multi-agent-collab.md) D2。

---

## 1. 入口矩阵

| 入口 | 形态 | 跑什么 | 现状 |
|---|---|---|---|
| **终端（主）** | `opencode`（agent=dabo）/ `dsh`（profile=dabo） | 交互式会话 | **已渲染**（yan 同构，profile 3091；dabo 端口动态） |
| **终端（无 persona，默认行为）** | 宿主默认 agent + `~/.config/opencode/AGENTS.md` 受管块 + 内置 skills + 通用 agents（§0.1） | 交互式会话 | **已自举**（`dia postinstall`；不改 `default_agent`） |
| **IM（异步）** | 钉钉 → dws-hub → dia bridge | 建任务 → 后端执行 → 草稿回复 | bridge 未写 |
| **自动化** | launchd → `dsh headless` / `dia run` | 批处理、canary、巡检 | 部分有 |
| **控制面** | `dia doctor` / `audit` / `kb` / `price` | 观测、审计、知识、计价 | 已有（`status` / `model` 未实现） |

**没有第四种"dia 自带界面"**：dia 不拥有运行时，也不做 TUI。

---

## 2. 终端入口：和 yan 完全同构

```
opencode:  ~/.config/opencode/agents/dabo.md     （persona + 工具 + permission）
dsh:       profile bundle: dabo-preset           （dsh-agent-preset + persona + 域插件）
```

选择方式：
- opencode：切 agent 到 `dabo`（或 `opencode --agent dabo`）。
- dsh：profile 选择 / preset `dabo`。

**与 yan 的差别只在内容**：`dabo` 用个人域知识与策略；机制一样。

不装 persona 时：在 opencode / dsh 用宿主默认 agent 即可，默认行为来自 `~/.config/opencode/AGENTS.md` 的受管块 + 内置 skills/agents（§0.1）。

---

## 3. IM 入口：不是另一个 agent

```
钉钉消息 → dws-hub（通道，常驻）
        → dia bridge（消息 → 任务；不做语义）
        → 选后端（dsh/opencode/ACP）
        → 产出草稿 → 人工确认 → 发送
```

- bridge 不扮演 agent，不写人格；
- 回复默认 **draft-only**；
- 会话记录进同一套 episodes/audit。

---

## 4. 配置失败时的入口体验

| 失败 | 用户看到 | 行为 |
|---|---|---|
| dabo preset 未渲染 | `dia doctor` 报 `preset dabo missing`；opencode 里看不到 `dabo` | **不静默回退到默认 agent**；提示渲染命令 |
| ACP 不可用 | `dia run` 报错，不静默回退 | 交互可用，审计降级（degraded 状态未实现） |
| dws-hub 未运行 | bridge 未写，无入口 | IM 入口不可用，终端入口不受影响 |
| 策略未加载 | **拒绝高风险动作**（不是回退到无策略） | 只读/草稿可用 |

原则：**入口可以少，策略不能悄悄没。**

---

## 5. 落地顺序

1. 渲染 `dabo` preset（opencode md + dsh bundle），先能在终端里选到；
2. 写 `dia bridge`（IM 入口），默认 draft-only；
3. `dia doctor` 增加入口自检：preset 是否存在、ACP 是否握手、dws-hub 是否心跳。

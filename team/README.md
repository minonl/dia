# team/（dia 维护者自用的角色原型）

- `agents/dia-security.md`：公共发布安全审查角色，见 `docs/security/public-release.md`。

## 各 persona 的团队在哪里

- **dabo** → `dabo-agent` 仓的 `team/`（`team.yaml` + `roles/*.md`，两宿主渲染 + parity）
- **yan** → 暂无正式定义

## 历史

`agents/dabo-*.md` 与 `dsh/` 是 2026-10 的原型，已与 dabo 的单一事实源漂移
（`mode: primary` vs `subagent`、缺 `remote`、无人引用），2026-11-30 删除。
不要再在 dia 仓里维护 persona 的角色正文——那是各 persona 自己仓的事。

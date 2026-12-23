# 本地开发与 Verdaccio：免发布验证 dia 包

> **状态**：设计稿（2026-12-23，designed；未改动本机全局配置）。目标：改 dia 代码时不用等 npm 发布/GitHub PR 才能验证个人 `@minonl/dia` 包，
> 用**本地 Verdaccio** 发 dev 版本到隔离 prefix 实测；代码合入仍走 GitHub PR + CI（见 §4 约束）。

## 1. 现状（2026-12-23 实测）

- `verdaccio` 已安装：`v6.10.5`（`~/.local/share/fnm/aliases/default/bin/verdaccio`）；当前**未启动**（`http://localhost:4873` 无响应）。
- `npm` 11.20.0；全局 registry = `https://registry.npmjs.org/`（不要改全局）。
- dia 包：`@minonl/dia` `0.9.0`；`prepublishOnly` 自动 `bun run build`；`bun test tests` + `tests/smoke.sh` + `tests/e2e.sh`。
- `dia` 二进制当前被 yan/dabo 会话使用（`~/.local/bin/dia` 等）——**实验安装不得覆盖现役 `dia`**。
- GitHub `minonl/dia` `main` 有 branch protection：required checks `test (ubuntu-latest)` + `test (macos-latest)`，`enforce_admins: true`，force-push 禁止。
  → **不能直接 push main 合并文档/代码**；文档与代码仍需 PR + CI（CI 约 20–30s）。若要减少 PR 数量，应**批量合并文档改动到一个 PR**，而不是绕保护。

## 2. 本地 registry 配置（一次性；不改全局 npm）

```bash
mkdir -p "$HOME/.config/verdaccio" "$HOME/.local/share/dia-dev/verdaccio-storage"
cat > "$HOME/.config/verdaccio/config.yaml" <<YAML
storage: $HOME/.local/share/dia-dev/verdaccio-storage
auth:
  htpasswd:
    file: $HOME/.config/verdaccio/htpasswd
    max_users: 10             # 允许首次 npm adduser 建本地账号；建完可改 -1 并重启
uplinks:
  npmjs:
    url: https://registry.npmjs.org/
packages:
  '@minonl/*':
    access: \$all
    publish: \$authenticated
    unpublish: \$authenticated
  '**':
    access: \$all
    publish: \$authenticated
    proxy: npmjs
listen: 127.0.0.1:4873
log: { type: stdout, format: pretty, level: warn }
YAML
# 注意：Verdaccio 配置不展开 ~；上面用未加引号的 heredoc 把 $HOME 展开成绝对路径
# 启动（前台调试；需要常驻可用 dia job 托管，勿直接改全局 launchd）
verdaccio --config ~/.config/verdaccio/config.yaml --listen 127.0.0.1:4873
```

- **不设置全局 `npm config set registry`**；所有命令显式 `--registry http://127.0.0.1:4873`，并用**专用 npmrc**（`--userconfig "$HOME/.local/share/dia-dev/npmrc"`，600 权限）承载本地 registry token——不写/不读 `~/.npmrc`。
- 首次认证（二选一）：
  1) 交互：`npm adduser --userconfig "$HOME/.local/share/dia-dev/npmrc" --registry http://127.0.0.1:4873`；
  2) 无 TTY（脚本）：`curl -s -X PUT -H 'Content-Type: application/json' --data '{"_id":"org.couchdb.user:dev","name":"dev","password":"<pwd>","email":"dev@local.test","type":"user","roles":[]}' http://127.0.0.1:4873/-/user/org.couchdb.user:dev` → 返回 `token` → 写入 `~/.local/share/dia-dev/npmrc`：`//127.0.0.1:4873/:_authToken=<token>`（chmod 600；不要把 token 写进仓库/日志/文档）。
- 实测（2026-12-23）：`npm --userconfig "$HOME/.local/share/dia-dev/npmrc" publish --registry http://127.0.0.1:4873 --tag dev` 成功发布 `0.9.0-dev.*`；隔离 prefix 安装后 `~/.local/share/dia-dev/bin/dia version` = dev 版本，现役 `dia version` 仍 `0.9.0`。
- 停止：`kill $(cat ~/.local/share/dia-dev/verdaccio.pid)`（或 dia job 停）；数据目录 `~/.local/share/dia-dev/verdaccio-storage` 可删重建。

## 3. 开发验证流程（每次改 dia 代码）

```bash
# 在 dia worktree 内
bun install --frozen-lockfile                  # worktree 内真装（禁软链主仓 node_modules，R20）
bun test tests && bash tests/smoke.sh && bash tests/e2e.sh   # 本地测试基线

# 发本地 dev 版本（不污染版本管理：临时 prerelease，发完恢复 package.json）
DEV=$(node -p "require('./package.json').version + '-dev.' + Date.now()")
cp package.json /tmp/dia-package.json.bak
node -e 'const fs=require("fs");const p=require("./package.json");p.version=process.argv[1];fs.writeFileSync("package.json",JSON.stringify(p,null,2)+"\n")' "$DEV"
npm --userconfig "$HOME/.local/share/dia-dev/npmrc" publish --registry http://127.0.0.1:4873 --tag dev
cp /tmp/dia-package.json.bak package.json && git checkout -- package.json   # 回到工作区干净

# 装进隔离 prefix（不覆盖现役 dia）
npm --userconfig "$HOME/.local/share/dia-dev/npmrc" install -g --prefix "$HOME/.local/share/dia-dev" --registry http://127.0.0.1:4873 @minonl/dia@dev
DEV_DIA=~/.local/share/dia-dev/bin/dia   # npm -g --prefix 的 bin 在 <prefix>/bin（非 node_modules/.bin）
$DEV_DIA version && $DEV_DIA doctor --json | head      # 冒烟
```

- 验证通过后再走正常流程：提交 → push 分支 → PR → CI（ubuntu+macos）→ owner 合并；`release.sh` / tag / npm 正式发布不变。
- 若要对比现役版本：`~/.local/bin/dia version`（稳定） vs `$DEV_DIA version`（dev）；**不要把 dev 装到 `~/.local/bin/dia`**。
- 可选替代（无 Verdaccio 时）：`bun run build && npm pack` → `npm install -g --prefix "$HOME/.local/share/dia-dev" ./minonl-dia-*.tgz`（同样得到 `~/.local/share/dia-dev/bin/dia`）。
- 清理：`npm unpublish --registry http://127.0.0.1:4873 @minonl/dia@dev` 不需要（本地 registry 可整目录删）；确认 `~/.local/share/dia-dev` 体积定期清。

## 4. 约束与验收

- **不全局改 registry / 不写 repo `.npmrc`**（避免 `npm publish` 误发或他人拉取失败）；`--registry` 显式传参。
- **不覆盖现役 `dia`**（用独立 prefix）；`~/.local/bin/dia`、`~/.yan-agent/bin/opencode` 等不动。
- **代码/文档合入仍走 PR + CI**（GitHub branch protection enforce_admins=true）；Verdaccio 只加速本地包验证，不绕门禁。
- 验收：`$DEV_DIA version` 等于 dev 版本号；`$DEV_DIA doctor` 冒烟；`package.json` 已恢复（`git status` 干净）；现役 `dia version` 不变。
- 风险：端口冲突（4873 被占）、首次 auth/htpasswd 权限（600）、dev 包摇树残留（用独立 prefix 可删）、把本地 dev 当正式版（`--tag dev` + 版本号 `-dev.*` 区分）。

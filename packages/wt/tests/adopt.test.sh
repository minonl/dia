#!/usr/bin/env bash
# adopt / doctor / gate 回归测试（2026-11-06：每仓本地钩子 + simple-git-hooks RC）
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WT="$HERE/../bin/dia-wt"
TD="$(mktemp -d)"; trap 'rm -rf "$TD"' EXIT
PASS=0; FAIL=0
ok(){ echo "  ✓ $1"; PASS=$((PASS+1)); }; bad(){ echo "  ✗ $1"; FAIL=$((FAIL+1)); }

# 隔离 HOME / 全局 git 配置 / 数据根 / shell rc（避免污染真实机器）
export HOME="$TD/home"; mkdir -p "$HOME"
export GIT_CONFIG_GLOBAL="$TD/gitconfig"; : > "$GIT_CONFIG_GLOBAL"
export GIT_CONFIG_NOSYSTEM=1
export DIA_ROOT="$TD/dia"
export DIA_WT_SHELL_RC="$HOME/.zshenv"

mk_repo(){ local r="$1"; mkdir -p "$r"; git -C "$r" init -q -b main; git -C "$r" config user.email t@example.com; git -C "$r" config user.name t; echo a > "$r/a.txt"; git -C "$r" add -A; git -C "$r" commit -qm init; }

R="$TD/repo"; mk_repo "$R"
out="$(bash "$WT" adopt "$R" --json)"
printf '%s' "$out" | grep -q '"defaultBranch":"main"' && ok "dry-run 识别默认分支" || bad "dry-run: $out"
[ ! -f "$R/.git/dia/config.json" ] && ok "dry-run 不落盘" || bad "dry-run 落盘了"

bash "$WT" adopt "$R" --apply >/dev/null 2>&1 || bad "apply 失败"
[ -f "$R/.git/dia/config.json" ] && ok "config 已写" || bad "缺 config"
hp="$(git -C "$R" config --local --get core.hooksPath)"
case "$hp" in */repo/.git/dia/hooks) ok "仓库本地 hooksPath 指向 dia 目录" ;; *) bad "hooksPath=$hp" ;; esac
for h in pre-commit pre-push post-checkout; do [ -x "$R/.git/dia/hooks/$h" ] || bad "缺 $h"; done
ok "三个钩子可执行"
python3 -c 'import json,sys;d=json.load(open(sys.argv[1]));sys.exit(0 if d.get("hooksManager")=="local" else 1)' "$R/.git/dia/config.json" \
  && ok "config 记录 hooksManager=local" || bad "hooksManager 未记录"
[ -z "$(git config --global --get core.hooksPath 2>/dev/null || true)" ] && ok "未写全局 git 配置" || bad "仍写了全局 hooksPath"

bash "$WT" adopt "$R" --apply >/dev/null 2>&1 && ok "重复 apply 幂等" || bad "重复 apply 失败"
bash "$WT" adopt "$R" --check >/dev/null 2>&1 && ok "check 通过" || bad "check 失败"
bash "$WT" doctor "$R" >/dev/null 2>&1 && ok "doctor 通过" || bad "doctor 失败"

# D21 钩子模板漂移：dia 升级后旧钩子副本不会自动刷新
python3 - "$R/.git/dia/hooks/pre-push" <<'PY'
import sys
p=sys.argv[1]; import re; s=re.sub(r"guard-version: \d+","guard-version: 1",open(p).read())
open(p,"w").write(s)
PY
out="$(bash "$WT" doctor "$R" 2>&1)"
printf '%s' "$out" | grep -q 'D21' && ok "doctor 报钩子模板过期" || bad "doctor 未报钩子模板过期"
bash "$WT" doctor "$R" --fix >/dev/null 2>&1
cur="$(sed -n 's/^# dia-wt guard-version: //p' "$R/.git/dia/hooks/pre-push" | head -1)"
[ -n "$cur" ] && [ "$cur" = "$(sed -n 's/^DIA_WT_GUARD_VERSION=//p' "$WT" | head -1)" ] && ok "doctor --fix 刷新钩子模板" || bad "doctor --fix 未刷新钩子模板（=${cur}）"

echo b > "$R/b.txt"; git -C "$R" add b.txt
if git -C "$R" commit -qm should-block 2>/dev/null; then bad "主 checkout main 提交未被拦截"; else ok "主 checkout main 提交被拦截"; fi
git -C "$R" reset -q

# 链式：仓库自己的 .git/hooks/pre-commit 仍要执行
printf '#!/bin/sh\necho chained >> "$(git rev-parse --show-toplevel)/chain.log"\n' > "$R/.git/hooks/pre-commit"; chmod +x "$R/.git/hooks/pre-commit"
git -C "$R" worktree add -q -b feat/y "$TD/repo-worktree--y" main
echo c > "$TD/repo-worktree--y/c.txt"; git -C "$TD/repo-worktree--y" add c.txt
git -C "$TD/repo-worktree--y" commit -qm feat-y >/dev/null 2>&1
[ -f "$TD/repo-worktree--y/chain.log" ] && ok "仓库自己的钩子被链式执行" || bad "仓库钩子未执行"
rm -f "$TD/repo-worktree--y/chain.log"
rm -f "$R/.git/hooks/pre-commit"

# simple-git-hooks 仓：走 RC 注入，不碰仓内文件与 .git/hooks
RN="$TD/npmrepo"; mk_repo "$RN"
printf '{"name":"r","devDependencies":{"simple-git-hooks":"^2.11.1"},"simple-git-hooks":{"pre-commit":"npx lint-staged"}}\n' > "$RN/package.json"
git -C "$RN" add -A; git -C "$RN" commit -qm pkg
before="$(md5 -q "$RN/package.json" 2>/dev/null || md5sum "$RN/package.json" | cut -d' ' -f1)"
bash "$WT" adopt "$RN" --apply >/dev/null 2>&1 || bad "npm 仓 adopt 失败"
after="$(md5 -q "$RN/package.json" 2>/dev/null || md5sum "$RN/package.json" | cut -d' ' -f1)"
[ "$before" = "$after" ] && ok "不修改仓库 package.json" || bad "package.json 被改动"
[ -z "$(git -C "$RN" config --local --get core.hooksPath || true)" ] && ok "不占用仓库 hooksPath（交给管理器）" || bad "仍设置了 hooksPath"
[ -f "$DIA_ROOT/hooks/simple-git-hooks-rc.sh" ] && ok "写入 simple-git-hooks RC" || bad "缺 RC 文件"
grep -q "SIMPLE_GIT_HOOKS_RC" "$HOME/.zshenv" 2>/dev/null && ok "shell rc 注入 SIMPLE_GIT_HOOKS_RC" || bad "未注入环境变量"
bash "$WT" doctor "$RN" >/dev/null 2>&1 && ok "npm 仓 doctor 通过" || bad "npm 仓 doctor 失败"
(cd "$RN" && DIA_WT_GUARD_PROBE=1 bash "$WT" guard pre-commit >/dev/null 2>&1) && bad "guard 未拦截 main 提交" || ok "guard 拦截 main 提交"

# 未知钩子（commit-msg / prepare-commit-msg …）：hook manager 对每个钩子都会调用 guard
# → 必须静默放行；否则 commitlint 的 commit-msg 钩子永远失败（2026-11-11 修复）
out="$(bash "$WT" guard commit-msg 2>&1)"; rc=$?
[ "$rc" = 0 ] && ok "guard 忽略未知钩子（commit-msg → 0）" || bad "guard commit-msg 退出码 $rc: $out"
[ -z "$out" ] && ok "guard 忽略未知钩子时无输出" || bad "guard commit-msg 有输出: $out"
bash "$WT" guard >/dev/null 2>&1; [ $? = 2 ] && ok "guard 无参数仍报用法（退出 2）" || bad "guard 无参数退出码异常"

# RC 注入不得自递归：模拟管理器钩子（source RC 后应直接结束，不再链回自己）
RC="$( wt_hooks_rc_dir 2>/dev/null || true )"; true
printf '#!/usr/bin/env bash\nset -e\nname=pre-commit\nsource "$SIMPLE_GIT_HOOKS_RC"\n' > "$TD/pre-commit"
chmod +x "$TD/pre-commit"
(cd "$RN" && timeout 10 env SIMPLE_GIT_HOOKS_RC="$DIA_ROOT/hooks/simple-git-hooks-rc.sh" "$TD/pre-commit" >/tmp/rc.log 2>&1)
rc=$?; [ "$rc" != 124 ] && ok "RC 注入不自递归（main 上被守卫拦截，退出码 ${rc}）" || bad "RC 注入自递归/超时"
cd - >/dev/null

# 全局配置残留检查：旧版全局钩子目录 → doctor FAIL
LEGACY="$TD/legacy-hooks"; mkdir -p "$LEGACY"
printf '#!/usr/bin/env bash\n# dia-wt guard（旧）\nexit 0\n' > "$LEGACY/pre-commit"; chmod +x "$LEGACY/pre-commit"
git config --global core.hooksPath "$LEGACY"
bash "$WT" doctor "$R" >/tmp/d20.log 2>&1; grep -q "D20" /tmp/d20.log && ok "doctor 报全局钩子残留" || bad "doctor 未报全局残留: $(head -3 /tmp/d20.log | tr "\n" " ")"
git config --global --unset core.hooksPath

# 未 adopt 的仓不受影响
R3="$TD/repo3"; mk_repo "$R3"; echo z > "$R3/z.txt"; git -C "$R3" add -A
git -C "$R3" commit -qm ok >/dev/null 2>&1 && ok "未 adopt 仓不受守卫影响" || bad "未 adopt 仓被误拦"

# 敏感扫描（worktree push）
BR="$TD/remote.git"; git init -q --bare "$BR"
git -C "$R" remote add origin "$BR" 2>/dev/null || true
git --git-dir="$BR" fetch -q "$R" main:main 2>/dev/null || true
git -C "$R" fetch -q origin 2>/dev/null || true
BAD="$(printf '/%s/alice/secret' Users)"; echo "$BAD" > "$TD/repo-worktree--y/bad.txt"
git -C "$TD/repo-worktree--y" add bad.txt; git -C "$TD/repo-worktree--y" commit -qm bad >/dev/null 2>&1
if git -C "$TD/repo-worktree--y" push -q origin feat/y 2>/dev/null; then bad "敏感推送未被拦截"; else ok "敏感推送被拦截"; fi
git -C "$TD/repo-worktree--y" reset -q --hard HEAD~1
printf 'path=$TD/home/kits/dia.json\n' > "$TD/repo-worktree--y/vars.txt"
git -C "$TD/repo-worktree--y" add vars.txt && git -C "$TD/repo-worktree--y" commit -qm vars >/dev/null 2>&1
git -C "$TD/repo-worktree--y" push -q origin feat/y 2>/dev/null && ok "相对片段 home/ 不误报" || bad "相对片段被误判"

# 文档（.md）里的绝对 home 路径：降级为告警，不阻断（2026-11-11）
ABS="/""home/developer/repos/x"   # 拆开写：避免本仓守卫把测试样本当真实泄漏
printf 'abs=%s\n' "$ABS" > "$TD/repo-worktree--y/doc.md"
git -C "$TD/repo-worktree--y" add doc.md && git -C "$TD/repo-worktree--y" commit -qm doc-path >/dev/null 2>&1
git -C "$TD/repo-worktree--y" push -q origin feat/y 2>/dev/null && ok "文档里的绝对 home 路径 放行（仅告警）" || bad "文档里的绝对 home 路径被误拦"
git -C "$TD/repo-worktree--y" reset -q --hard HEAD~1

# 非文档（.txt）里的绝对 home 路径：仍然阻断
printf 'abs=%s\n' "$ABS" > "$TD/repo-worktree--y/conf.txt"
git -C "$TD/repo-worktree--y" add conf.txt && git -C "$TD/repo-worktree--y" commit -qm txt-path >/dev/null 2>&1
if git -C "$TD/repo-worktree--y" push -q origin feat/y 2>/dev/null; then bad "非文档绝对 home 路径未被拦截"; else ok "非文档绝对 home 路径仍拦截"; fi
git -C "$TD/repo-worktree--y" reset -q --hard HEAD~1

# 扫描规则优先级 / 路径归一化（2026-11-11 两遍法）
# 夹具注意：敏感样本一律用拼接构造（printf/引号拼接），否则本仓 pre-push 会把测试文件自己拦下。
SCAN_W="$TD/repo-worktree--y"
try_push(){ git -C "$SCAN_W" push -q origin feat/y >"$TD/push.out" 2>"$TD/push.err"; }
commit_scan(){ git -C "$SCAN_W" add -A . >/dev/null 2>&1; git -C "$SCAN_W" commit -qm "scan $1" >/dev/null 2>&1; }
# 回退本地提交，并把远端 ref 同步回本地 HEAD：否则前面的 reset 会让后续 push 变成
# non-fast-forward，失败原因不是守卫 → 用例失真（判定要看 stderr 有没有 [dia-wt]）。
undo_scan(){ git -C "$SCAN_W" reset -q --hard HEAD~1; git --git-dir="$BR" update-ref refs/heads/feat/y "$(git -C "$SCAN_W" rev-parse HEAD)"; }
git --git-dir="$BR" update-ref refs/heads/feat/y "$(git -C "$SCAN_W" rev-parse HEAD)"

# ② 敏感目录：文档不豁免
SSH_ABS="$(printf '/%s/alice/.ssh/id_rsa' Users)"
printf 'ssh=%s\n' "$SSH_ABS" > "$SCAN_W/doc-ssh.md"; commit_scan doc-ssh
try_push; if [ $? -ne 0 ] && grep -q '已阻断' "$TD/push.err"; then ok ".md 里的 ~/.ssh 仍拦截"; else bad ".md 里的 ~/.ssh 未拦截"; fi
undo_scan
ENV_ABS="$(printf '/%s/bob/.env' home)"
printf 'env=%s\n' "$ENV_ABS" > "$SCAN_W/doc-env.md"; commit_scan doc-env
try_push; if [ $? -ne 0 ] && grep -q '已阻断' "$TD/push.err"; then ok ".md 里的 ~/.env 仍拦截（home 前缀）"; else bad ".md 里的 ~/.env 未拦截"; fi
undo_scan

# ① 凭证：文档降级不豁免
PK="-----BEGIN ""RSA PRIVATE KEY-----"
printf 'key=%s\n' "$PK" > "$SCAN_W/leak.txt"; commit_scan pk-txt
try_push; if [ $? -ne 0 ] && grep -q '已阻断' "$TD/push.err"; then ok ".txt 里的私钥块拦截"; else bad ".txt 里的私钥块未拦截"; fi
undo_scan
printf '%s\n' "$PK" > "$SCAN_W/key.md"; commit_scan pk-md
try_push; if [ $? -ne 0 ]; then ok ".md 里的私钥仍拦截（凭证不降级）"; else bad ".md 里的私钥被放行"; fi
undo_scan
AK="AKIA""ABCDEFGHIJKLMNOP"; GH="ghp_""0123456789abcdefghijABCD"
printf 'a=%s\nb=%s\n' "$AK" "$GH" > "$SCAN_W/tok.txt"; commit_scan tok
try_push; if [ $? -ne 0 ] && grep -q '已阻断' "$TD/push.err"; then ok ".txt 里的 AKIA / ghp_ 拦截"; else bad ".txt 里的 AKIA / ghp_ 未拦截"; fi
undo_scan

# ③ 路径与扩展名归一化：带空格 / 中文名的 .md 必须仍认作文档
printf 'abs=%s\n' "$ABS" > "$SCAN_W/doc 中文 笔记.md"; commit_scan spaced
if try_push; then grep -q '仅告警' "$TD/push.err" && ok "带空格/中文名 .md 放行且出告警" || bad "带空格/中文名 .md 放行但无告警"; else bad "带空格/中文名 .md 被误拦（quotepath/引号回归）"; fi
[ ! -s "$TD/push.out" ] && ok "告警不出现在 stdout" || bad "告警泄漏到 stdout: $(head -2 "$TD/push.out" | tr '\n' ' ')"
undo_scan
printf 'abs=%s\r\n' "$ABS" > "$SCAN_W/crlf.md"; commit_scan crlf
if try_push; then ok "CRLF 行尾的 .md 放行"; else bad "CRLF 行尾的 .md 被误拦"; fi
undo_scan

# 多文件混合命中：一条 .md 告警 + 一条 .txt 阻断 → 必须阻断
printf 'abs=%s\n' "$ABS" > "$SCAN_W/multi-doc.md"
printf 'abs=%s\n' "$ABS" > "$SCAN_W/multi-conf.txt"; commit_scan multi
try_push; if [ $? -ne 0 ] && grep -q '已阻断' "$TD/push.err" && grep -q '仅告警' "$TD/push.err"; then ok "混合命中阻断且告警并存"; else bad "混合命中未正确阻断"; fi
[ ! -s "$TD/push.out" ] && ok "阻断文本只走 stderr" || bad "阻断文本泄漏到 stdout"
undo_scan

# 伪文件头：内容行以 `++ ` 开头（diff 里渲染成 `+++ x`）不得把非文档降级为文档（红队 high，2026-11-11）
{ printf '++ doc.md\n'; printf 'abs=%s\n' "$ABS"; } > "$SCAN_W/fake-hdr.txt"; commit_scan fake-hdr
try_push; if [ $? -ne 0 ] && grep -q '已阻断' "$TD/push.err"; then ok "伪文件头（++ 开头）不降级"; else bad "伪文件头把非文档降级了"; fi
undo_scan

# 告警上限：最多 5 条 + 省略提示
{ i=1; while [ "$i" -le 7 ]; do printf 'p%d=%s/developer/d%d\n' "$i" "/""home" "$i"; i=$((i+1)); done; } > "$SCAN_W/many.md"; commit_scan many
if try_push && grep -q '另有 2 条已省略' "$TD/push.err"; then ok "告警上限 5 条并提示省略数"; else bad "告警未按上限省略"; fi
undo_scan

# 私有词表：基线不存在的新 token 命中即阻断（文档也不豁免）；词表缺失时不误拦（2026-11-27）
WL="$HOME/.config/dia/sensitive.txt"; mkdir -p "$(dirname "$WL")"
TOKEN="$(printf 'in''tranet-marker-9f3a')"
TOKEN2="$(printf 'in''tranet-marker-7b2c')"
# ① 词表缺失：同样内容应放行（避免「没配词表就全拦」）
printf 'x=%s\n' "$TOKEN" > "$SCAN_W/word-allow.md"; commit_scan word-allow
try_push && ok "未配置词表时不误拦" || bad "未配置词表时误拦"
# ② 词表命中：.md 也阻断；大小写不敏感
printf '# comment\n\n%s\n' "$TOKEN" > "$WL"
printf 'x=%s\n' "$(printf '%s' "$TOKEN" | tr 'a-z' 'A-Z')" > "$SCAN_W/word-block.md"; commit_scan word-block
try_push; if [ $? -ne 0 ] && grep -q 'private-wordlist' "$TD/push.err"; then ok "私有词表命中（.md，大小写不敏感）阻断"; else bad "私有词表未阻断"; fi
undo_scan
rm -f "$WL"

# ── #282 回归：rebase 后 force-push 不得把 main 历史当新增扫（2026-12-01）─────────
# 场景：main 上**已有**词表 token（历史），feature 分支 rebase 到最新 main 后 force-push。
# 原实现以 remote sha 为基线（`$wt_rs..$wt_ls`）→ range 退化成「远端旧提交 → 最新 main + 我方提交」，
# 把 main 上已有历史当本次新增扫 → 必然误报，逼用户 `DIA_SENSITIVE_FILE=/dev/null` 降级（反而拆防护）。
# 判据：merge-base 口径下，main 已有 token 不阻断；本分支**新增**的 token 仍必须阻断。
# 归位：前面的用例会在 feat/y 上留下含词表 token 的提交（word-allow 那条是在**未配词表**时提交的），
# 不归位的话「本分支自有提交」本身就命中 → 用例会假红（与本 #282 无关）。
git -C "$SCAN_W" reset -q --hard "$(git -C "$R" rev-parse main)"
echo c > "$SCAN_W/c.txt"   # 保留 c.txt：后面 gate 用例还依赖它
git -C "$SCAN_W" add -A && git -C "$SCAN_W" commit -qm "feat clean" >/dev/null 2>&1
# 归位后是「回退」，远端 feat/y 仍有旧提交 → 必须 -f（夹具专用）
git -C "$SCAN_W" push -q -f origin feat/y 2>/dev/null || bad "夹具：干净基线推送失败"

printf '# 词表\n%s\n' "$TOKEN" > "$WL"
printf 'main=%s\n' "$TOKEN" > "$R/main-token.txt"
git -C "$R" add main-token.txt && git -C "$R" commit -qm "main token" --no-verify >/dev/null 2>&1
git -C "$R" push --no-verify -q origin main 2>/dev/null || bad "夹具：main 推送失败"
git -C "$SCAN_W" fetch -q origin main 2>/dev/null || true
git -C "$SCAN_W" rebase -q origin/main >/dev/null 2>&1 || bad "夹具：rebase 失败"
# force-with-lease 依赖本地 remote-tracking：夹具直接 update-ref 远端，需先 fetch 对齐（否则报 stale info，
# 不是守卫拦的，会把上一条用例的 stderr 误读成本次结论）
git -C "$SCAN_W" fetch -q origin feat/y 2>/dev/null || true
: > "$TD/push.err"
git -C "$SCAN_W" push -q --force-with-lease origin feat/y >"$TD/push.out" 2>"$TD/push.err"; rc=$?
if [ "$rc" = 0 ] && ! grep -q '\[dia-wt\]' "$TD/push.err"; then ok "rebase 后 force-push 不误报 main 历史（#282）"; else bad "rebase 后 force-push 被误拦或出守卫提示（#282 未修）"; sed -n '1,4p' "$TD/push.err" | sed 's/^/     | /'; fi
# 反例：本分支新增的 token（基线树不存在）仍必须阻断（修 #282 不能顺带削弱扫描面）
printf '# 词表\n%s\n%s\n' "$TOKEN" "$TOKEN2" > "$WL"
printf 'mine=%s\n' "$TOKEN2" > "$SCAN_W/branch-token.txt"; commit_scan branch-token
: > "$TD/push.err"
git -C "$SCAN_W" push -q --force-with-lease origin feat/y >"$TD/push.out" 2>"$TD/push.err"; rc=$?
if [ "$rc" -ne 0 ] && grep -q 'private-wordlist' "$TD/push.err"; then ok "本分支新增 token 仍阻断（#282 未削弱扫描）"; else bad "修 #282 后本分支 token 未被阻断"; fi
git -C "$SCAN_W" reset -q --hard HEAD~1
# 基线已存在的 token（内部仓名/内部域名）：编辑既有行 / 新增引用 → 仅告警，不阻断（2026-12-28）
printf 'edit=%s\n' "$TOKEN" > "$SCAN_W/main-token.txt"; commit_scan preexisting-warn
: > "$TD/push.err"
git -C "$SCAN_W" push -q --force-with-lease origin feat/y >"$TD/push.out" 2>"$TD/push.err"; rc=$?
if [ "$rc" = 0 ] && grep -q '私有词表命中' "$TD/push.err" && ! grep -q '已阻断' "$TD/push.err" && [ ! -s "$TD/push.out" ]; then ok "基线已存在 token：仅告警不阻断（编辑既有行不再被拦）"; else bad "基线已存在 token 未降级为告警（rc=${rc}）"; sed -n '1,6p' "$TD/push.err" | sed 's/^/     | /'; fi
git -C "$SCAN_W" reset -q --hard HEAD~1
# P1 回归（2026-12-28）：同行既有 token（在前）+ 新 token（在后）→ 必须阻断（不得被首个命中掩蔽）
printf '# 词表\n%s\n%s\n' "$TOKEN" "$TOKEN2" > "$WL"
printf 'both=%s %s\n' "$TOKEN" "$TOKEN2" > "$SCAN_W/both-tokens.txt"; commit_scan both-tokens
: > "$TD/push.err"
git -C "$SCAN_W" push -q --force-with-lease origin feat/y >"$TD/push.out" 2>"$TD/push.err"; rc=$?
if [ "$rc" -ne 0 ] && grep -q 'private-wordlist' "$TD/push.err"; then ok "同行既有+新 token：仍阻断（不被首个命中掩蔽）"; else bad "同行既有+新 token 被掩蔽放行"; fi
git -C "$SCAN_W" reset -q --hard HEAD~1
# P0 回归（2026-12-28）：token 首尾含 t + 基线含剥离后子串 → 不得被误降级（BSD sed 的 [ \t] 坑）
TOKEN_T="$(printf 't''marker-t')"
printf 'base=%s\n' "$(printf 'mar''ker-')" > "$R/marker-base.txt"
git -C "$R" add marker-base.txt && git -C "$R" commit -qm marker-base --no-verify >/dev/null 2>&1
git -C "$R" push --no-verify -q origin main 2>/dev/null || bad "夹具：main 推送失败"
git -C "$SCAN_W" fetch -q origin main 2>/dev/null || true
git -C "$SCAN_W" rebase -q origin/main >/dev/null 2>&1 || bad "夹具：rebase 失败"
printf '# 词表\n%s\n' "$TOKEN_T" > "$WL"
printf 'leak=%s\n' "$TOKEN_T" > "$SCAN_W/token-t.txt"; commit_scan token-t
: > "$TD/push.err"
git -C "$SCAN_W" push -q --force-with-lease origin feat/y >"$TD/push.out" 2>"$TD/push.err"; rc=$?
if [ "$rc" -ne 0 ] && grep -q 'private-wordlist' "$TD/push.err"; then ok "token 首尾含 t 不被 BSD sed 截断（P0 回归）"; else bad "token 首尾含 t 被误降级（BSD sed \\t 坑）"; sed -n '1,6p' "$TD/push.err" | sed 's/^/     | /'; fi
git -C "$SCAN_W" reset -q --hard HEAD~1
rm -f "$WL"

# ── 基线退化守卫（红队 P0）：默认分支不是 main、远端不叫 origin、token 在**非 tip** 提交 ─────
# 老口径靠 remote sha 能扫到；若 merge-base 解析失败退化成「只扫 tip」，这里会漏扫并假绿。
# 夹具刻意造：默认分支 = master、remote 名 = upstream（无 origin/HEAD、无 origin/*）。
R2="$TD/r-master"; mkdir -p "$R2"
git -C "$R2" init -q -b master; git -C "$R2" config user.email t@example.com; git -C "$R2" config user.name t
echo a > "$R2/a.txt"; git -C "$R2" add -A; git -C "$R2" commit -qm init
BR2="$TD/remote2.git"; git init -q --bare "$BR2"
git -C "$R2" remote add upstream "$BR2"
git --git-dir="$BR2" fetch -q "$R2" master:master
git -C "$R2" fetch -q upstream 2>/dev/null || true   # 注意：不会创建 origin/HEAD
bash "$WT" adopt "$R2" --apply >/dev/null 2>&1 || bad "夹具：adopt r-master 失败"
git -C "$R2" worktree add -q -b feat/x "$TD/r-master-wt" master
W2="$TD/r-master-wt"
git -C "$W2" config user.email t@example.com; git -C "$W2" config user.name t
echo b > "$W2/b.txt"; git -C "$W2" add -A; git -C "$W2" commit -qm base >/dev/null 2>&1
git -C "$W2" push -q -u upstream feat/x >/dev/null 2>&1 || bad "夹具：feat/x 首推失败"
# 让「默认分支」彻底不可解析：config.defaultBranch=master，但本地 master 改名 → 候选 A 必失败，
# 逼出「基线不可解析」分支（红队 P0 的漏扫形态只会在这里暴露）
git -C "$R2" branch -m master trunk
printf 'tok=%s\n' "$TOKEN" > "$W2/tok.txt"; git -C "$W2" add -A; git -C "$W2" commit -qm tok >/dev/null 2>&1
echo c > "$W2/c.txt"; git -C "$W2" add -A; git -C "$W2" commit -qm clean >/dev/null 2>&1
printf '# 词表\n%s\n' "$TOKEN" > "$WL"
: > "$TD/push2.err"
git -C "$W2" push -q upstream feat/x >"$TD/push2.out" 2>"$TD/push2.err"; rc=$?
if [ "$rc" -ne 0 ] && grep -q 'private-wordlist' "$TD/push2.err"; then ok "无 origin/HEAD + 非 main 默认分支：非 tip 提交的 token 仍被扫到"; else bad "基线退化导致漏扫（非 tip 提交的 token 被放行）"; sed -n '1,4p' "$TD/push2.err" | sed 's/^/     | /'; fi

# ── P1-1：增量 ff 推送不得重扫「分支已推送历史」（基线取更近者）────────────────────
rm -f "$WL"   # 首推时词表不存在 → token 允许进历史
git -C "$W2" checkout -q -b feat/y2 trunk
printf 'tok=%s\n' "$TOKEN" > "$W2/old-tok.txt"; git -C "$W2" add -A; git -C "$W2" commit -qm old-tok >/dev/null 2>&1
git -C "$W2" push -q -u upstream feat/y2 >/dev/null 2>&1 || bad "夹具：feat/y2 首推失败"
printf '# 词表\n%s\n' "$TOKEN" > "$WL"   # 事后加词
echo d > "$W2/d.txt"; git -C "$W2" add -A; git -C "$W2" commit -qm clean2 >/dev/null 2>&1
: > "$TD/push3.err"
git -C "$W2" push -q upstream feat/y2 >"$TD/push3.out" 2>"$TD/push3.err"; rc=$?
if [ "$rc" = 0 ]; then ok "增量 ff 推送不重扫分支已推送历史（P1-1）"; else bad "增量 ff 推送重扫了已推送历史（词表事后加词即推不上去）"; sed -n '1,4p' "$TD/push3.err" | sed 's/^/     | /'; fi
rm -f "$WL"

# ── #316：主 checkout 的推送按「目标 ref」判定，不再一律拦 ──────────────────────
# 判据：删远端已合并分支 / 推 feature 分支 → 放行；protected 分支 / tag → 仍拦；
#       guard.mainCheckoutPush=block-all 恢复 0.8.x 行为（且含 --delete），off 只关推送闸。
# ⚠️ 用例一律用**唯一的远端分支名**：重复 push 同一 ref 会因「Everything up-to-date」不触发
#    pre-push（假绿/假红都出现过），这也是红队点出的测试盲区。
set_policy() { python3 - "$R/.git/dia/config.json" "$1" <<'PYPOL'
import json,sys
p=sys.argv[1]; d=json.load(open(p)); d.setdefault("guard",{})["mainCheckoutPush"]=sys.argv[2]
json.dump(d,open(p,"w"),ensure_ascii=False,indent=1)
PYPOL
}
git -C "$R" checkout -q main 2>/dev/null || true
set_policy refs
git -C "$R" checkout -q -b feat/mainpush
echo mp > "$R/mainpush.txt"; git -C "$R" add mainpush.txt; git -C "$R" commit -qm mainpush --no-verify >/dev/null 2>&1

: > "$TD/p316.err"
git -C "$R" push -q origin feat/mainpush:refs/heads/feat/mp-a >"$TD/p316.out" 2>"$TD/p316.err"; rc=$?
if [ "$rc" = 0 ]; then ok "主 checkout 推 feature 分支放行（#316）"; else bad "主 checkout 推 feature 分支被拦（${rc}）"; head -3 "$TD/p316.err" | sed 's/^/     | /'; fi

: > "$TD/p316.err"
git -C "$R" push -q origin --delete feat/mp-a >"$TD/p316.out" 2>"$TD/p316.err"; rc=$?
if [ "$rc" = 0 ]; then ok "主 checkout 删远端分支放行（#316）"; else bad "主 checkout 删远端分支被拦"; head -3 "$TD/p316.err" | sed 's/^/     | /'; fi

git -C "$R" tag t316 2>/dev/null
: > "$TD/p316.err"
git -C "$R" push -q origin t316 >"$TD/p316.out" 2>"$TD/p316.err"; rc=$?
if [ "$rc" -ne 0 ] && grep -q '禁止直接 push tag' "$TD/p316.err"; then ok "主 checkout 推 tag 仍拦（#316）"; else bad "主 checkout 推 tag 未拦"; fi
: > "$TD/p316.err"
git -C "$R" push -q origin --delete refs/tags/t316 >"$TD/p316.out" 2>"$TD/p316.err"; rc=$?
if [ "$rc" = 0 ]; then ok "主 checkout 删远端 tag 放行（无内容、不触发发布）"; else bad "主 checkout 删远端 tag 被拦"; head -3 "$TD/p316.err" | sed 's/^/     | /'; fi

: > "$TD/p316.err"
git -C "$R" push -q origin feat/mainpush:refs/heads/main >"$TD/p316.out" 2>"$TD/p316.err"; rc=$?
if [ "$rc" -ne 0 ] && grep -q 'protected' "$TD/p316.err"; then ok "主 checkout 推 protected 分支仍拦（#316）"; else bad "protected 分支未拦（${rc}）"; fi

# block-all：主检出只读（含 --delete，红队 high#2）
set_policy refs
git -C "$R" push -q origin feat/mainpush:refs/heads/feat/mp-b >/dev/null 2>&1 || true
set_policy block-all
: > "$TD/p316.err"
git -C "$R" push -q origin feat/mainpush:refs/heads/feat/mp-c >"$TD/p316.out" 2>"$TD/p316.err"; rc=$?
if [ "$rc" -ne 0 ] && grep -q 'block-all' "$TD/p316.err"; then ok "config=block-all 恢复 0.8.x 行为（#316 兼容开关）"; else bad "block-all 开关未生效（${rc}）"; fi
: > "$TD/p316.err"
git -C "$R" push -q origin --delete feat/mp-b >"$TD/p316.out" 2>"$TD/p316.err"; rc=$?
if [ "$rc" -ne 0 ]; then ok "block-all 下 --delete 也被拦（主检出只读无洞）"; else bad "block-all 下 --delete 仍放行（与文档矛盾）"; fi

# 自定义默认分支（trunk）同样受保护（红队 high#3）
RT="$TD/r-trunk"; mkdir -p "$RT"
git -C "$RT" init -q -b trunk; git -C "$RT" config user.email t@example.com; git -C "$RT" config user.name t
echo a > "$RT/a.txt"; git -C "$RT" add -A; git -C "$RT" commit -qm init
BRT="$TD/remote-trunk.git"; git init -q --bare "$BRT"
git -C "$RT" remote add origin "$BRT"
git --git-dir="$BRT" fetch -q "$RT" trunk:trunk
bash "$WT" adopt "$RT" --apply --default-branch trunk >/dev/null 2>&1 || bad "夹具：adopt trunk 仓失败"
git -C "$RT" checkout -q -b feat/tpush
echo t > "$RT/t.txt"; git -C "$RT" add t.txt; git -C "$RT" commit -qm t --no-verify >/dev/null 2>&1
: > "$TD/p316b.err"
git -C "$RT" push -q origin feat/tpush:refs/heads/trunk >"$TD/p316b.out" 2>"$TD/p316b.err"; rc=$?
if [ "$rc" -ne 0 ] && grep -q 'protected' "$TD/p316b.err"; then ok "自定义默认分支 trunk 仍受保护（#316 红队 high#3）"; else bad "自定义默认分支可被直推（${rc}）"; head -3 "$TD/p316b.err" | sed 's/^/     | /'; fi

# 非法策略值 → fail-closed 到 block-all 并告警（红队 high#4，不许静默降级）
git -C "$R" checkout -q main 2>/dev/null || true
set_policy Block-All
: > "$TD/p316.err"
git -C "$R" push -q origin feat/mainpush:refs/heads/feat/mp-d >"$TD/p316.out" 2>"$TD/p316.err"; rc=$?
if [ "$rc" -ne 0 ] && grep -q '按 block-all 处理' "$TD/p316.err"; then ok "非法策略值 fail-closed（不静默降级）"; else bad "非法策略值被静默当作 refs（${rc}）"; head -3 "$TD/p316.err" | sed 's/^/     | /'; fi
set_policy refs

# 重复 adopt 不得抹掉 guard.*（红队 high#5）
bash "$WT" adopt "$R" --apply >/dev/null 2>&1
if python3 -c 'import json,sys;d=json.load(open(sys.argv[1]));sys.exit(0 if (d.get("guard") or {}).get("mainCheckoutPush")=="refs" else 1)' "$R/.git/dia/config.json"; then
  ok "重复 adopt 保留 guard.mainCheckoutPush（#316 红队 high#5）"
else bad "adopt 覆写丢掉了 guard.mainCheckoutPush"; fi

# 空 stdin（Everything up-to-date）+ 系统 bash 3.2 不得 unbound variable 硬失败（红队 high#1）
: > "$TD/p316.empty"
( cd "$R" && PATH=/usr/bin:/bin DIA_WT_HOOK_NAME=pre-push bash "$R/.git/dia/hooks/pre-push" < /dev/null >/dev/null 2>"$TD/p316.empty" ); rc=$?
if [ "$rc" = 0 ] && ! grep -q 'unbound variable' "$TD/p316.empty"; then ok "空 stdin + 系统 bash：不崩（bash 3.2 空数组）"; else bad "空 stdin 触发 unbound variable（rc=${rc}）"; head -3 "$TD/p316.empty" | sed 's/^/     | /'; fi

# off 只关推送闸，敏感扫描仍生效（红队 medium）
rm -f "$WL"
printf '# 词表\n%s\n' "$TOKEN2" > "$WL"
set_policy off
git -C "$R" checkout -q -b feat/scantest
printf 'tok=%s\n' "$TOKEN2" > "$R/scan-tok.txt"; git -C "$R" add scan-tok.txt; git -C "$R" commit -qm st --no-verify >/dev/null 2>&1
: > "$TD/p316.err"
git -C "$R" push -q origin feat/scantest:refs/heads/feat/mp-e >"$TD/p316.out" 2>"$TD/p316.err"; rc=$?
if [ "$rc" -ne 0 ] && grep -q 'private-wordlist' "$TD/p316.err"; then ok "policy=off 时敏感扫描仍拦（只关推送闸）"; else bad "policy=off 把敏感扫描也短路了（${rc}）"; fi
rm -f "$WL"
set_policy refs
git -C "$R" checkout -q main 2>/dev/null || true

# 坏 JSON / guard 非对象 → fail-closed（红队 high#4 扩展；含 stdout 必须为空）
for bad in '{broken' '{"guard":"block-all"}' '{"guard":["block-all"]}'; do
  printf '%s' "$bad" > "$R/.git/dia/config.json"
  : > "$TD/p316.err"; : > "$TD/p316.out"
  git -C "$R" push -q origin feat/mainpush:refs/heads/feat/mp-g >"$TD/p316.out" 2>"$TD/p316.err"; rc=$?
  if [ "$rc" -ne 0 ] && grep -q '按 block-all 处理' "$TD/p316.err" && [ ! -s "$TD/p316.out" ]; then
    ok "坏配置 fail-closed 且 stdout 为空：$bad"
  else bad "坏配置未 fail-closed / 污染 stdout：$bad（rc=$rc）"; fi
done
printf '{"schema":2,"guard":{"mainCheckoutPush":"refs"}}' > "$R/.git/dia/config.json"

# 未知键必须保留（红队 high#5 扩展）
python3 -c 'import json,sys;p=sys.argv[1];d=json.load(open(p));d["myField"]={"keep":1};json.dump(d,open(p,"w"))' "$R/.git/dia/config.json"
bash "$WT" adopt "$R" --apply >/dev/null 2>&1
python3 -c 'import json,sys;d=json.load(open(sys.argv[1]));sys.exit(0 if d.get("myField")=={"keep":1} and (d.get("guard") or {}).get("mainCheckoutPush")=="refs" else 1)' "$R/.git/dia/config.json" \
  && ok "adopt 保留未知键 myField" || bad "adopt 抹掉了未知键 myField"

# config 缺 defaultBranch → 仍要告警（不能静默失去自定义默认分支的保护）
python3 -c 'import json,sys;p=sys.argv[1];d=json.load(open(p));d.pop("defaultBranch",None);json.dump(d,open(p,"w"))' "$RT/.git/dia/config.json"
: > "$TD/p316b.err"
git -C "$RT" push -q origin feat/tpush:refs/heads/trunk >"$TD/p316b.out" 2>"$TD/p316b.err"; rc=$?
grep -q '解析不出默认分支' "$TD/p316b.err" && ok "config 缺 defaultBranch → 告警（不静默）" || bad "缺 defaultBranch 时无任何提示"
git -C "$RT" config --local --unset core.hooksPath 2>/dev/null || true
bash "$WT" adopt "$RT" --apply --default-branch trunk >/dev/null 2>&1

# stock macOS bash 3.2 + UTF-8：adopt / doctor 不得因「变量名后紧跟全角括号」崩溃（红队 P1）
SYSR="$TD/r-sysbash"; mk_repo "$SYSR"
SB="env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=$HOME GIT_CONFIG_GLOBAL=$GIT_CONFIG_GLOBAL GIT_CONFIG_NOSYSTEM=1 DIA_ROOT=$DIA_ROOT DIA_WT_SHELL_RC=$DIA_WT_SHELL_RC LC_CTYPE=UTF-8 LANG=en_US.UTF-8"
out="$($SB bash "$WT" adopt "$SYSR" --apply 2>&1)"; rc=$?
if [ "$rc" = 0 ] && [ -f "$SYSR/.git/dia/config.json" ]; then ok "系统 bash 3.2 + UTF-8：adopt 正常"; else bad "系统 bash 3.2 + UTF-8：adopt 崩（rc=$rc）"; printf '%s\n' "$out" | head -3 | sed 's/^/     | /'; fi
python3 - "$SYSR/.git/dia/hooks/pre-push" <<'PYH'
import re,sys
p=sys.argv[1]; s=open(p).read(); open(p,"w").write(re.sub(r"guard-version: \d+","guard-version: 0",s,count=1))
PYH
out="$($SB bash "$WT" doctor "$SYSR" 2>&1)"; rc=$?
if [ "$rc" = 0 ] && printf '%s' "$out" | grep -q 'D21'; then ok "系统 bash 3.2 + UTF-8：doctor 正常且报 D21"; else bad "系统 bash 3.2 + UTF-8：doctor 崩或未报 D21（rc=$rc）"; printf '%s\n' "$out" | head -3 | sed 's/^/     | /'; fi

# adopt --all
AR="$TD/allroot"; mkdir -p "$AR/a" "$AR/b"
for r in a b; do mk_repo "$AR/$r"; done
git -C "$AR/a" worktree add -q -b feat/w "$AR/a-worktree--w" main
out="$(DIA_WT_REPOS_ROOT="$AR" bash "$WT" adopt --all --apply --json 2>&1)"
printf '%s' "$out" | grep -q '"repos":2,"ok":2,"fail":0' && ok "adopt --all 覆盖 2 个主 checkout" || bad "adopt --all: $out"
[ ! -d "$AR/a-worktree--w/.git/dia" ] && ok "adopt --all 跳过 worktree 目录" || bad "adopt --all 误改 worktree"
out="$(DIA_WT_REPOS_ROOT="$AR" bash "$WT" doctor --all --json 2>/dev/null)"
printf '%s' "$out" | grep -q "$AR/a" && ok "doctor --all 覆盖自定义仓根" || bad "doctor --all 未覆盖"
DIA_WT_REPOS_ROOT="$TD/empty-root" bash "$WT" adopt --all >/dev/null 2>&1
[ $? = 2 ] && ok "adopt --all 空结果 exit 2" || bad "adopt --all 空结果未 exit 2"

# gate
rm -f "$TD/repo-worktree--y/chain.log"
if bash "$WT" gate "$R" y >/tmp/gate.log 2>&1; then ok "gate 成功"; else bad "gate 失败: $(tail -2 /tmp/gate.log | tr '\n' ' ')"; fi
if bash "$WT" gate "$R" yb >/dev/null 2>&1; then bad "gate 子串误匹配"; else ok "gate 精确匹配 feature"; fi
echo dirty >> "$TD/repo-worktree--y/c.txt"
if bash "$WT" gate "$R" y >/dev/null 2>&1; then bad "worktree 脏时 gate 通过"; else ok "worktree 脏时 gate 失败"; fi
git -C "$TD/repo-worktree--y" checkout -q -- c.txt

# revert
bash "$WT" adopt "$R" --revert >/dev/null 2>&1 || bad "revert 失败"
[ ! -f "$R/.git/dia/config.json" ] && ok "revert 删除本仓配置" || bad "配置残留"
[ -z "$(git -C "$R" config --local --get core.hooksPath || true)" ] && ok "revert 还原本地 hooksPath" || bad "hooksPath 未还原"
git -C "$R" worktree remove --force "$TD/repo-worktree--y" >/dev/null 2>&1 || true

echo; echo "── PASS $PASS · FAIL $FAIL ──"
[ "$FAIL" = 0 ]

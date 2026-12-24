#!/bin/sh
# 用法: accept.sh <workspace-dir>
# 在 workspace 的临时副本中运行隐藏边界用例；不修改原 workspace，也不把 hidden 放进 agent 工作目录。
set -eu
ws=${1:?usage: accept.sh <workspace-dir>}
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
base=${TMPDIR:-/tmp}
base=${base%/}
tmp=$(mktemp -d "$base/pe-accept-XXXXXX")
trap 'rm -rf "$tmp"' EXIT
cp -R "$ws/." "$tmp/"
mkdir -p "$tmp/hidden"
cp -R "$here/hidden/." "$tmp/hidden/"
cd "$tmp"
bun hidden/accept.ts

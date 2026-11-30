#!/bin/bash
# git-panel 宿主服务的端到端测试：重新构建一个临时仓库
# （本地裸远程仓库 + 分叉分支）并运行 scripts/test-host.ts。
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# 允许外部指定临时目录：Windows 上 bash 的 /tmp 与 Node 的 /tmp 解析不一致。
BASE="${GITPANEL_TEST_BASE:-/tmp/gitpanel-test}"

rm -rf "$BASE" && mkdir -p "$BASE/remote.git"
git init --bare -q "$BASE/remote.git"
cd "$BASE"
git clone -q "$BASE/remote.git" work
cd work
git config user.email test@test.com
git config user.name Tester
git config pull.rebase true
git checkout -q -b main
echo a > a.txt; git add .; git commit -qm "feat: init"
echo b >> a.txt; git add .; git commit -qm "feat: second commit"
git checkout -qb feature/alpha
echo x > x.txt; git add .; git commit -qm "feat: alpha work"
git checkout -q main
git push -q -u origin main feature/alpha
git -C "$BASE/remote.git" symbolic-ref HEAD refs/heads/main
echo c >> a.txt; git add .; git commit -qm "feat: local ahead commit"
git clone -q "$BASE/remote.git" "$BASE/pusher"
cd "$BASE/pusher"
git config user.email push@test.com
git config user.name Pusher
echo d > d.txt && git add . && git commit -qm "feat: remote ahead commit"
git push -q origin main

cd "$ROOT"
# Node >= 22.18 自带 TypeScript 类型剥离，可直接跑 .ts；不再依赖 esbuild/npx。
# --experimental-transform-types 用于 parameter properties（strip-only 不支持）。
GITPANEL_TEST_REPO="$BASE/work" GITPANEL_TEST_NON_REPO="$BASE" \
  node --experimental-transform-types scripts/test-host.ts

# 发布脚本（release.mjs）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `pnpm release <x.y.z>` 从 `main` 创建 `release/vX.Y.Z` 分支，同步四处版本号、跑检查、提交并打 tag；`--push` 才推送，`--dry-run` 只打印计划。

**Architecture:** 单个 Node CLI `scripts/release.mjs`：纯函数负责参数解析、版本比较、命名与计划文本；`main()` 负责 git/命令编排与前置检查。纯函数用 `node:test` 覆盖，CLI 用 dry-run、非法参数和临时克隆做端到端验证。

**Tech Stack:** Node 20+（`node:child_process`、`node:readline/promises`、`node:test`）、Git、pnpm；复用 `scripts/bump-version.mjs`。

**Spec:** `docs/superpowers/specs/2026-11-29-release-script-design.md`

## Global Constraints

- 默认不推送；只有 `--push` 才推分支与 tag，推送前必须 `git ls-remote` 确认远端无同名 tag，绝不 force。
- 工作区必须干净、当前必须在 `main`、本地 main 不得落后远端。
- 目标版本必须 `x.y.z` 且大于 package.json 当前版本；`vX.Y.Z` 本地不存在。
- 脚本失败即停；不自动回滚、不删分支、不建 GitHub Release。
- 失败提示里的回滚命令必须准确：`git switch main`、`git branch -D release/vX.Y.Z`、`git tag -d vX.Y.Z`（已推送时额外给远端删除命令）。

## Review Focus

1. 版本号带 `v`、前导零、`1.2` 等输入是否被正确接受/拒绝，且错误信息说清原因。
2. 本地 main 领先远端时不得误判为“未同步”（只要求不落后）。
3. `--dry-run` 绝不能产生任何文件、分支或 tag 改动。
4. 远端已有 tag 时必须拒绝推送（`ls-remote` 退出码 2 表不存在，0 表存在）。
5. 失败时残留 release 分支/本地 tag 的回滚提示是否与当前状态一致。

---

### Task 1: 纯函数与参数解析

**Files:**
- Create: `scripts/release.mjs`（先只含纯函数与导出）
- Test: `scripts/release.test.mjs`

**Interfaces:**
- Produces:
  - `parseArgs(argv: string[]): { version: string; push: boolean; mergeBack: boolean; skipChecks: boolean; dryRun: boolean; remote: string | null; yes: boolean }`（无 version 或未知参数时抛 `Error`，消息含“用法”或“未知参数”）
  - `validateVersion(v: string): boolean`（仅 `x.y.z`）
  - `compareVersions(a: string, b: string): -1 | 0 | 1`
  - `branchName(version: string): string` → `release/v${version}`
  - `tagName(version: string): string` → `v${version}`
  - `rollbackHints({ version: string; pushed: boolean }): string[]`
  - `printPlan(options): string[]`（每个元素一行，如 `$ git switch -c release/v1.2.0`）

- [ ] **Step 1: 写失败测试**

`scripts/release.test.mjs`：

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  branchName, compareVersions, parseArgs, printPlan, rollbackHints, tagName, validateVersion,
} from './release.mjs'

test('compareVersions 按数字比较', () => {
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1)
  assert.equal(compareVersions('1.2.0', '1.2.0'), 0)
  assert.equal(compareVersions('2.0.0', '10.0.0'), -1)
})

test('validateVersion 只接受 x.y.z', () => {
  assert.equal(validateVersion('1.2.3'), true)
  assert.equal(validateVersion('1.2'), false)
  assert.equal(validateVersion('v1.2.3'), false)
  assert.equal(validateVersion('1.2.3-beta'), false)
})

test('parseArgs 解析版本与开关，v 前缀被去掉', () => {
  assert.deepEqual(parseArgs(['v1.2.0', '--push', '--yes']), {
    version: '1.2.0', push: true, mergeBack: false, skipChecks: false, dryRun: false, remote: null, yes: true,
  })
  assert.equal(parseArgs(['1.2.0', '--remote', 'upstream']).remote, 'upstream')
  assert.throws(() => parseArgs([]), /版本号/)
  assert.throws(() => parseArgs(['1.2.0', '--wat']), /未知参数/)
  assert.throws(() => parseArgs(['1.2.0', '--remote']), /--remote/)
})

test('分支与 tag 命名', () => {
  assert.equal(branchName('1.2.0'), 'release/v1.2.0')
  assert.equal(tagName('1.2.0'), 'v1.2.0')
})

test('回滚提示区分是否已推送', () => {
  assert.deepEqual(rollbackHints({ version: '1.2.0', pushed: false }), [
    'git switch main',
    'git branch -D release/v1.2.0',
    'git tag -d v1.2.0',
  ])
  assert.ok(rollbackHints({ version: '1.2.0', pushed: true }).some((l) => l.includes('push origin :refs/tags/v1.2.0')))
})

test('printPlan 输出完整步骤且不含 push 默认', () => {
  const lines = printPlan({ version: '1.2.0', remote: 'origin', push: false, mergeBack: false, skipChecks: false })
  assert.ok(lines.some((l) => l.includes('git switch -c release/v1.2.0')))
  assert.ok(lines.some((l) => l.includes('node scripts/bump-version.mjs 1.2.0')))
  assert.ok(lines.some((l) => l.includes('cargo test')))
  assert.ok(lines.some((l) => l.includes('git tag -a v1.2.0')))
  assert.ok(!lines.some((l) => l.includes('git push')))
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test scripts/release.test.mjs`
Expected: FAIL，`Cannot find module` 或导出不存在。

- [ ] **Step 3: 实现纯函数**

在 `scripts/release.mjs` 写导出函数；`parseArgs` 用 while 循环消费参数，`--remote` 缺值抛 `--remote 需要值`；未知以 `--` 开头的参数抛 `未知参数`；无位置参数抛 `用法：pnpm release <x.y.z> [--push] ...`。`printPlan` 返回字符串数组（命令带 `$ ` 前缀），顺序：switch → bump → check → checks（`pnpm test:version`、`cargo test`（cwd 标 `[src-tauri]`）、`pnpm build`）→ `git add -A` → commit → tag；`push` 为真时追加两条 `git push`；`mergeBack` 为真时追加 switch main / merge --ff-only / push main。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test scripts/release.test.mjs`
Expected: 6 tests, 6 pass。

- [ ] **Step 5: 提交**

```bash
git add scripts/release.mjs scripts/release.test.mjs
git commit -m "新增发布脚本的纯函数与参数解析"
```

---

### Task 2: CLI 编排、检查与文档

**Files:**
- Modify: `scripts/release.mjs`（加 `main()` 与 `process.argv` 入口）
- Modify: `package.json`（`"release": "node scripts/release.mjs"`）
- Modify: `SETUP.md`（发版章节改为脚本优先）

**Interfaces:**
- Consumes: Task 1 的全部导出；`scripts/bump-version.mjs`（`node scripts/bump-version.mjs <x.y.z>` 与 `--check <x.y.z>`）。
- Produces: `pnpm release <x.y.z> [--push] [--merge-back] [--skip-checks] [--dry-run] [--remote <name>] [--yes]`；成功时退出码 0，任何失败退出码 1 并打印原因与回滚命令。

- [ ] **Step 1: 实现编排**

`main()` 顺序：
1. `parseArgs`；`--merge-back` 与 `--push` 同时存在才允许（否则报错“--merge-back 需要 --push”）。
2. `--dry-run`：读 package.json 版本做“必须更大”校验后打印 `printPlan(...)` 并退出 0，不执行任何 git 命令（只允许只读检查可省略）。
3. 前置检查：`git rev-parse --is-inside-work-tree`；`git status --porcelain` 为空；`git branch --show-current` 为 `main`；`git remote get-url <remote>` 存在（默认：有 `github-star-manage` 用它，否则 `origin`）；`git fetch --tags <remote>`（失败：`--push` 时报错，否则警告继续）；`git rev-list --count HEAD..<remote>/main` 必须为 0；目标版本大于 package.json 版本；`git rev-parse -q --verify refs/tags/vX` 必须失败。
4. 建分支：`git switch -c release/vX`。
5. `node scripts/bump-version.mjs X`，再 `--check X`。
6. 未 `--skip-checks` 时依次跑检查（cwd 分别为根与 `src-tauri`）。
7. `git add -A`；`git commit -m "chore(release): vX"`；`git tag -a vX -m "chore(release): vX"`。
8. `--push`：`git ls-remote --exit-code --tags <remote> refs/tags/vX`（退出码 0 → 已存在，终止；2 → 可推）；未 `--yes` 时用 `node:readline/promises` 询问 `确认推送 release/vX 与 vX 到 <remote>? (y/N)`，非 `y` 则退出 0 并提示本地已完成；然后 `git push <remote> refs/heads/release/vX`、`git push <remote> refs/tags/vX`。
9. `--merge-back`：`git switch main`、`git merge --ff-only release/vX`、`git push <remote> main`。
10. 打印成功摘要与下一步：去 Actions 等 draft Release、手动 Publish；以及 `git push` 兜底命令（未推送时）。

实现约束：`run(cmd, args, opts)` 用 `spawnSync`（`stdio: 'inherit'`），非 0 退出时抛错并打印命令；所有 git 操作用参数数组，不拼 shell；失败时 catch 后打印 `rollbackHints({version, pushed})` 并以 1 退出。

- [ ] **Step 2: 加 pnpm 脚本**

`package.json` scripts 加 `"release": "node scripts/release.mjs"`。

- [ ] **Step 3: dry-run 验证**

```bash
pnpm release 9.9.9 --dry-run
git status --porcelain; git branch --list 'release/*'; git tag --list 'v9.9.9'
```
Expected：打印包含 switch/bump/cargo test/tag 的计划；后三条命令无输出（工作区、分支、tag 均无变化）。

- [ ] **Step 4: 非法输入验证**

```bash
pnpm release 1.2        # exit 1，提示版本格式
pnpm release 1.0.0      # exit 1，提示必须大于当前 1.0.0
pnpm release 1.1.0      # exit 1，提示 tag v1.1.0 已存在
```
Expected：三条都非 0，且错误信息对应。

- [ ] **Step 5: 临时克隆端到端**

```bash
rm -rf /tmp/gsm-release-test
git clone --quiet . /tmp/gsm-release-test
cd /tmp/gsm-release-test && node scripts/release.mjs 1.2.0 --skip-checks
git branch --show-current            # release/v1.2.0
git tag --list 'v1.2.0'              # v1.2.0
node scripts/bump-version.mjs --check 1.2.0   # exit 0
git log --oneline -1
```
Expected：分支、tag、四处版本一致；提交信息 `chore(release): v1.2.0`。验证后 `rm -rf /tmp/gsm-release-test`。

- [ ] **Step 6: 文档**

`SETUP.md` 发版章节改为：Secrets 要求 → `pnpm release <x.y.z>`（本地检查）→ `git push` 或 `pnpm release <x.y.z> --push` → CI draft → 手动 Publish；保留手动 `bump-version.mjs` 兜底；写明禁止 force、已推送 tag 的删除命令。

- [ ] **Step 7: 提交**

```bash
git add scripts/release.mjs package.json SETUP.md
git commit -m "新增 pnpm release：一键建分支、同步版本、打 tag 并可推送"
```

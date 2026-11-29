# 发布脚本（release.mjs）设计

日期：2026-11-29

## 意图与原因

当前发版需要手工切分支、跑 `bump-version.mjs`、提交、打 tag、推送，步骤多且容易漏（例如 tag 与版本号不一致会让 CI 直接失败）。目标是一条命令完成“版本分支 + 版本同步 + 检查 + 提交 + tag”，把有风险的推送与发布留成显式动作。

## 目标

- `pnpm release <x.y.z>` 生成 `release/vX.Y.Z` 分支、同步四处版本号、跑检查、提交、打 annotated tag。
- 默认不推送；`--push` 才推送分支与 tag，推送前再次确认远端没有同名 tag。
- `--dry-run` 只打印将执行的命令，不产生任何改动。
- `--merge-back` 可选地把 release 分支快进合并回 `main`（默认关闭）。
- 失败立即停止，打印回滚命令；绝不对 main 或远端做强制操作。

## 非目标

- 不创建 GitHub Release、不 Publish、不配置 Secrets。
- 不自动删除 release 分支或回滚已推送内容。
- 不替代 `bump-version.mjs` 的四处同步逻辑（复用它）。

## 约束

- 仓库当前只有 `main`；CI 只在 `v*` tag 上触发，tag 必须与四处版本号一致（CI 已有校验）。
- 本地 main 可能领先远端（发版前通常有未推送提交），因此前置条件要求“不落后远端”，而不是“完全一致”。
- 不引入新依赖；Node ≥ 20，使用 `node:child_process`、`node:fs`、`node:test`。

## 方案（已选 B）

发版走独立分支：`main` 保持可继续开发，release 分支承载版本提交与 tag，必要时合回 main。

流程：
1. 前置检查：在 git 仓库；工作区干净；当前分支 `main`；`git fetch --tags`（失败则警告并继续，但 `--push` 时要求成功）；本地 main 不落后 `remote/main`；版本号合法（`x.y.z`）且大于四处当前版本；`vX.Y.Z` 本地和远端均不存在。
2. `git switch -c release/vX.Y.Z`（从 main）。
3. `node scripts/bump-version.mjs X.Y.Z`，再 `--check X.Y.Z` 复核。
4. 检查：`pnpm test:version`、`cargo test`（cwd `src-tauri`）、`pnpm build`；`--skip-checks` 跳过。
5. 暂存全部改动并提交 `chore(release): vX.Y.Z`；打 annotated tag `vX.Y.Z`（tag message 同提交信息）。
6. `--push`：`git push <remote> refs/heads/release/vX.Y.Z` 与 `git push <remote> refs/tags/vX.Y.Z`；推送前用 `git ls-remote --tags <remote> refs/tags/vX.Y.Z` 确认不存在；绝不用 `--force`。
7. `--merge-back`（可选）：`git switch main`、`git merge --ff-only release/vX.Y.Z`、`git push <remote> main`。
8. 输出下一步：去 GitHub Actions 等待 draft Release、手动 Publish；以及清理/回滚命令。

## 命令与参数

```
pnpm release <x.y.z> [--push] [--merge-back] [--skip-checks] [--dry-run] [--remote <name>] [--yes]
```

- `--dry-run`：打印完整命令序列与将改动的文件，不执行。
- `--yes`：推送前不再交互确认（CI/自动化用）。
- 版本号可写 `1.2.0` 或 `v1.2.0`，统一去掉前缀。

## 文件与接口

- 新增 `scripts/release.mjs`：CLI 入口；导出纯函数 `parseArgs`、`compareVersions`、`validateVersion`、`branchName`、`tagName`、`rollbackHints` 供测试。
- 新增 `scripts/release.test.mjs`：`node:test` 覆盖版本比较、非法参数、分支/tag 命名、回滚提示。
- 修改 `package.json`：`"release": "node scripts/release.mjs"`。
- 修改 `SETUP.md`：发版流程改为以脚本为主，保留手工兜底与 Secrets 要求。

## 风险与回退

- 误推错误 tag：禁止 force；推送前 `ls-remote` 检查；已推送则需人工删除远端 tag 并重新发版（文档写明）。
- 检查过慢（`cargo test` + `pnpm build` 约 20 秒）：`--skip-checks` 兜底，但默认执行。
- 中途失败可能留下 release 分支/本地 tag：脚本打印精确的回滚命令，不自动删除。
- merge-back 与 CI 并发：只有 `--merge-back` 才改 main，默认关闭。

## 验收

1. `pnpm test:version` 与新增 `node --test scripts/release.test.mjs` 全绿。
2. `pnpm release 9.9.9 --dry-run` 输出完整步骤且 `git status` 无变化。
3. 非法版本（`1.2`、当前版本、已存在 tag）分别被拒绝，退出码非 0。
4. 在临时克隆或一次真实小版本上跑完整流程（可 `--skip-checks` 加速），确认分支名、提交、tag、四处版本一致；用户可在推送前本地检查。
5. `SETUP.md` 的命令可直接照抄执行。

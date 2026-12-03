# 本地部署启动指南

## 前置要求

1. **Node.js** 18+ 和 npm/pnpm
   ```bash
   推荐用 nvm 装，方便切版本。
   node --version  # 应显示 v18 或更高
   ```

2. **Rust** 1.70+ 和 Cargo
   ```bash
   rustc --version  # 应显示 rustc 1.70 或更高
   cargo --version
   ```
   
   如果未安装，访问 https://rustup.rs/

3. **系统依赖**
   - **Windows**: 需要 Visual Studio Build Tools（安装 Rust 时会提示）
   - **macOS**: `xcode-select --install`
   - **Linux**: `sudo apt-get install libwebkit2gtk-4.0-dev build-essential curl wget libssl-dev libayatana-appindicator3-dev librsvg2-dev`

4. **验证**
   ```bash
   node -v && pnpm -v && rustc --version && cargo -V
   ```
   Win 用户再在 PowerShell 跑：
   ```powershell
   Get-Command cl.exe | Select-Object -ExpandProperty Source
   ```

## 快速开始

### 1. 安装依赖

```bash
# 使用 npm
npm install
# 或使用 pnpm（推荐）
pnpm install
```

### 2. 开发模式

```bash
npm run tauri:dev
# 或
pnpm tauri:dev
```

首次运行会：
- 下载 Rust 依赖（可能需要几分钟，下载过慢可以尝试使用镜像源或者代理）
- 编译 Rust 代码
- 启动开发服务器和 Tauri 窗口

### 3. 构建生产版本

```bash
npm run tauri:build
# 或
pnpm tauri:build
```

构建产物位于 src-tauri/target/release/bundle/

更新签名说明：`tauri.conf.json` 已开启 `createUpdaterArtifacts`，本地构建 updater 产物（`.sig`）需要私钥环境变量 `TAURI_SIGNING_PRIVATE_KEY` 与密码 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`；未配置时请加 `--no-sign`，否则会报 `A public key has been found, but no private key`。`pnpm tauri:build:portable` 已内置 `--no-sign`。

### 4. 构建便携版

```bash
npm run tauri:build:portable
# 或
pnpm tauri:build:portable
```

便携版产物位于 dist/portable/，可直接分发使用。便携版不支持应用内安装；升级时替换 exe，保留同目录的 `data/` 文件夹即可保留数据。

### 5. 多语言构建

```bash
npm run build:multilang
# 或
pnpm build:multilang
```

用于构建多语言安装程序。

### 6. 应用内更新与发版

Windows 安装版（NSIS）通过 `https://github.com/yThirteen/github-star-manager/releases/latest/download/latest.json` 检查更新；draft / prerelease 不会被 `releases/latest` 命中，必须发布正式版。更新包为 NSIS 安装包，下载后以 passive 模式安装（`/P /R`，带进度条）并自动重启；CI 发布产物不再产出 MSI（本地 `pnpm tauri build` 仍按 `targets: all` 可能生成）。

仓库 Settings → Secrets and variables → Actions 需要配置：

- `TAURI_SIGNING_PRIVATE_KEY`：私钥文件全文（必需）
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`：私钥密码（必需）。tauri-cli 2.9.6 对空密码私钥会报 `incorrect updater private key password: Wrong password for that key`，所以私钥必须设置非空密码。

发版流程（推荐用脚本，自动完成版本分支、版本同步、检查、提交与 tag）：

1. 确认在 `main`、工作区干净、开发改动已提交。
2. 预览：`pnpm release 1.2.0 --dry-run`（只打印步骤，不做任何改动）。
3. 生成版本分支与 tag：`pnpm release 1.2.0`
   - 从 `main` 创建 `release/v1.2.0`
   - 同步 package.json / tauri.conf.json / Cargo.toml / Cargo.lock
   - 跑 `pnpm test:version`、`cargo test`、`pnpm build`（`--skip-checks` 可跳过）
   - 提交 `chore(release): v1.2.0`，打 annotated tag `v1.2.0`
4. 检查无误后推送：脚本会打印两条 `git push`；也可直接 `pnpm release 1.2.0 --push`（默认交互确认，`--yes` 免确认）。
5. CI 校验 tag 与版本号一致后构建，生成 draft Release（NSIS 安装包、`.sig`、`latest.json`、便携 zip）。
6. 在 GitHub 上手动 Publish 该 Release。

手工兜底（脚本不可用时）：`node scripts/bump-version.mjs 1.2.3` → 提交 → `git tag v1.2.3` → push tag。

脚本约束：默认不推送；推送前用 `git ls-remote` 确认远端无同名 tag，绝不 force；失败时打印回滚命令（`git switch main`、`git branch -D release/vX.Y.Z`、`git tag -d vX.Y.Z`，已推送时附远端删除命令）。`--merge-back` 会在推送后把 release 分支快进合并回 `main` 并推送，默认关闭。

注意事项：

- 私钥丢失后，已发布客户端将无法再自动更新，请离线备份 `~/.tauri/github-star-manager.key` 与对应密码。
- 历史 Release 中的 `.msi` 建议删除，避免用户下载到无法写入 `<exe>/data` 的安装版。
- NSIS passive 更新可能重置界面语言（已知风险，待真实升级复验）。


## 常见问题

### Rust 编译错误

如果遇到 `octocrab` API 相关的编译错误，可能是版本不兼容。检查：
1. `Cargo.toml` 中的 `octocrab = "0.37"`
2. 如果 API 已变更，可能需要更新代码或使用不同版本

### 端口被占用

开发服务器默认使用端口 `1420`，如果被占用：
- 修改 `vite.config.ts` 中的 `server.port`
- 或停止占用端口的进程

### GitHub Token 获取

1. 访问 https://github.com/settings/tokens
2. 点击 "Generate new token (classic)"
3. 至少勾选 `public_repo` 权限
4. 复制生成的 Token（格式：`ghp_xxxxxxxxxxxx`）
5. 首次同步时在应用中输入



# 应用内自动更新（安装版，方案 A）设计

- 日期：2026-11-29
- 状态：待评审（批准后才进入实现）
- 关联需求：用户选择“集成 tauri-plugin-updater 做应用内自动更新”（方案 A：官方更新器只服务安装版，便携版引导手动下载）

## 0. 决策摘要

1. 引入 `tauri-plugin-updater` **2.9.0**（Rust crate 与 npm 包同版本），不升级现有的 tauri 2.9.5。
   理由：updater 2.10+ 要求 tauri ^2.10、2.13+ 要求 ^2.12，升级 tauri 会牵动 `@tauri-apps/api` 等一整套版本；2.9.0 只要求 tauri ^2.6。
2. 自动更新**只对 Windows 安装版启用，安装包只认 NSIS**；Windows 便携版检测后只显示“打开发布页下载”，绝不执行安装；**MSI 从后续 Windows 产物中移除**（原因见 2.1）；macOS/Linux 本期不显示更新入口。
3. 先解决版本号：新增 `scripts/bump-version.mjs`，CI 增加“tag 与版本号一致”校验，About 页版本改为动态读取。**没有这一步，任何更新方案都不会触发。**
4. 更新包签名不可关闭：本地生成密钥对，公钥写进 `tauri.conf.json`，私钥与密码写入 GitHub Secrets（需用户在仓库设置里添加，我无权限代做）。
5. 更新源：`https://github.com/yThirteen/github-star-manage/releases/latest/download/latest.json`。

## 1. 背景

- 便携版的数据（SQLite）在 `<exe目录>/data/`（`src-tauri/src/commands/db.rs:116-137`）。用户当前主要使用便携版。
- 官方 updater 在 Windows 上更新的是 **安装包**：下载 NSIS/MSI → 安装 → 应用退出 → 安装器重启新版本。对便携版，安装器会当成一次全新安装，装到 `%LOCALAPPDATA%\GitHub Star Manager`，并产生第二个 `data/` 目录——这正是用户担心的“数据看起来丢了”。因此**必须做运行模式检测**。
- 当前版本号三处都是 `1.0.0`（`package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`），而 Release tag 已到 `v1.1.0`；`latest.json` 也从未生成过。updater 比较的是 `tauri.conf.json` 版本，不解决版本号同步，更新永远不会弹出。
- `tauri-action` 在 `createUpdaterArtifacts: true` 且提供签名私钥时，才会为每个平台生成 updater 资产（`.sig` / `*.tar.gz`）并上传 `latest.json`。现有 v1.1.0 Release 没有任何 updater 资产，可佐证。

## 2. 事实依据（影响设计的关键点）

### 2.1 NSIS 更新器的实际行为（读源码确认）

- `tauri-plugin-updater 2.9.0` 的 `src/updater.rs::install_inner`：Windows 下用 `ShellExecuteW` 启动安装包，参数为 `installMode.nsis_args()` + `/UPDATE` + `/ARGS <原启动参数>`，随后 `std::process::exit(0)`。
- `src/config.rs`：`WindowsUpdateInstallMode` 默认 `Passive` → NSIS 参数 `["/P", "/R"]`。`/R` 表示安装完成后由安装器重启应用。
- `tauri-bundler 2.8.1` 的 `installer.nsi`：`/UPDATE` 时从注册表 `Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}` 读 `UninstallString`/`InstallLocation` 恢复安装目录（194-195、332-333、873-877 行）；没有注册表项时按默认目录全新安装（`currentUser` 默认 `$LOCALAPPDATA\${PRODUCTNAME}`）；`onInstSuccess` 在 passive/silent 下用 `/R` 执行 `$INSTDIR\<mainbinary>.exe` 重启（697-731 行）。
- 结论：安装版路径可自动“更新 → 退出 → 安装 → 重启”；便携版必须先拦截。

### 2.2 为什么 Windows 只发 NSIS、不发 MSI

- **MSI 装完应用起不来**：`tauri-bundler 2.8.1` 的 WiX 模板写死 `InstallScope="perMachine"`（`src/bundle/windows/msi/main.wxs:28`），装进 `C:\Program Files\...`；而应用启动时 `main.rs:18` 会 `init_database(&app.handle())?`，后者对 `<exe目录>/data` 执行 `create_dir_all`（`db.rs:131-132`），普通用户对 Program Files 无写权限 → 初始化失败，应用启动报错退出。
- **同时产出 MSI 与 NSIS 会把更新流量导向 MSI**：tauri-action `upload-version-json.ts` 在 `updaterJsonPreferNsis: false`（默认）时按 `.msi.sig` 优先排序，`latest.json` 的主键 `windows-x86_64` 指向 **MSI**；而 updater 2.9.0 只按 `{target}-{arch}` 查 `windows-x86_64`，没有 `-msi` 回退。NSIS 用户点“立即更新”会下载 MSI，被 `msiexec /passive` 另装一份到 Program Files（UAC、两个卸载项、两份数据目录）。
- 结论：Windows 构建传 `--bundles nsis`，并显式 `updaterJsonPreferNsis: true`；MSI 不再产出。v1.1.0 已发布的 MSI 属于历史资产，本身不可正常启动，建议在 Release 中删除或标注“请改用 setup.exe”。

### 2.3 版本兼容矩阵（crates.io 依赖声明）

| tauri-plugin-updater | 要求的 tauri |
| --- | --- |
| 2.9.0 | ^2.6 |
| 2.10.0 / 2.11.0 / 2.12.0 | ^2.10 |
| 2.13.0 / 2.14.1 | ^2.12 |

本项目 `Cargo.toml` 声明 tauri 2.9.2、`Cargo.lock` 实际 2.9.5，因此选 **2.9.0**（crate 与 npm 均存在 2.9.0，一一对应）。

### 2.4 现有工程约束

- `src-tauri/capabilities/default.json` 目前没有 updater 权限；`updater:default` 已包含 check/download/install 四个权限，加这一条即可。
- 前端 CSP 不需要改：更新检查/下载都在 Rust 侧完成，不经 WebView。
- 已有 `open_url` 命令（`src-tauri/src/commands/github.rs:6`）可用于打开 Releases 页面。
- 已有 `useDialog`（`src/composables/useDialog.ts`）提供 `confirm`/`alert`，可复用作“发现新版本，是否更新”的询问。
- 注册表读取新增 `winreg`（最新稳定 0.56.0），放 `[target.'cfg(windows)'.dependencies]`，不影响其他平台编译。
- `latest.json` 的 `notes` 来自 tauri-action 的 `releaseBody`（当前是固定英文），不值得在对话框里展示，见 4.4。

## 3. 用户可感知的行为

| 场景 | 行为 |
| --- | --- |
| 安装版启动后（自动检查开） | 静默检查；有新版本 → 确认框“发现新版本 vX.Y.Z，是否立即更新？” |
| 安装版点“立即更新” | 对话框显示下载进度 → 自动退出并安装（passive 进度条）→ 安装器重启新版本 |
| 安装版已是最新 / 检查失败 | About 页显示“已是最新版本”/错误原因；不弹窗打扰 |
| 便携版启动后（自动检查开） | 同样静默检查；发现新版本 → 确认框“发现新版本 vX.Y.Z（便携版），是否打开发布页下载？”确认后打开发布页，**不下载安装包** |
| 便携版点“检查更新” | About 页显示版本信息 + “打开发布页”按钮 |
| 便携版不会发生的事 | 不会下载安装包、不会写注册表、不会另装到 AppData |
| 历史 MSI 安装 | 检测为 `unsupported`/`portable`，只提示手动下载 |
| macOS / Linux | 本期不显示更新入口 |
| 浏览器里跑 `pnpm dev` | 更新入口隐藏（非 Tauri 环境） |

## 4. 技术设计

### 4.1 依赖与配置

- `src-tauri/Cargo.toml`
  ```toml
  tauri-plugin-updater = "~2.9.0"

  [target.'cfg(windows)'.dependencies]
  winreg = "0.56"
  ```
- `package.json`：`"@tauri-apps/plugin-updater": "~2.9.0"`（新增 dependencies）。
- `src-tauri/src/main.rs`：注册插件
  ```rust
  .plugin(tauri_plugin_updater::Builder::new().build())
  ```
  并把新命令 `get_update_channel` 加进 `invoke_handler!`。
- `src-tauri/capabilities/default.json`：permissions 增加 `"updater:default"`。
- `src-tauri/tauri.conf.json`
  ```json
  "bundle": { "createUpdaterArtifacts": true },
  "plugins": {
    "updater": {
      "pubkey": "<生成后填入>",
      "endpoints": ["https://github.com/yThirteen/github-star-manage/releases/latest/download/latest.json"]
    }
  }
  ```
  Windows `installMode` 采用默认 `passive`（有进度条、装完自动重启），不额外配置。
- Windows 构建参数：`tauri-action` step 增加
  ```yaml
  args: ${{ matrix.platform == 'windows-latest' && '--bundles nsis' || '' }}
  updaterJsonPreferNsis: true
  ```
  这样 Windows Release 只有 `setup.exe`（+ portable zip），`latest.json` 的 `windows-x86_64` 指向 NSIS。
- 新增本地生成并保管的密钥（实现阶段生成，不进仓库）：
  ```bash
  pnpm tauri signer generate -w "%USERPROFILE%\.tauri\github-star-manager.key"
  ```
  产出私钥文件与公钥；公钥填入 `pubkey`。GitHub 仓库需添加两个 Secret（用户手动操作）：
  - `TAURI_SIGNING_PRIVATE_KEY`：私钥文件内容
  - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`：生成时设置的密码

### 4.2 版本管理

- 新增 `scripts/bump-version.mjs <x.y.z>`，同步更新：
  - `package.json` → `version`
  - `src-tauri/tauri.conf.json` → `version`
  - `src-tauri/Cargo.toml` → `[package] version`
  - `src-tauri/Cargo.lock` → `github-star-manager` 包的 version
- `.github/workflows/build.yml` 增加校验步骤（只对 tag 生效）：
  ```bash
  V=$(node -p "require('./src-tauri/tauri.conf.json').version")
  [ "v$V" = "$GITHUB_REF_NAME" ] || { echo "版本号 $V 与 tag $GITHUB_REF_NAME 不一致，先跑 scripts/bump-version.mjs"; exit 1; }
  ```
  YAML 上配 `if: startsWith(github.ref, 'refs/tags/v')`，避免 `workflow_dispatch`（`GITHUB_REF_NAME` 是分支名）误报。
- `AboutSettings.vue` 版本号改为 `getVersion()`（`@tauri-apps/api/app`），i18n 文案改成 `Version {version}` 占位（zh/en 同步）。
- 本轮实现**不预先 bump**；发版前执行 `node scripts/bump-version.mjs 1.2.0`（或你指定的版本）并提交，tag 用同名 `v1.2.0`。

### 4.3 运行模式检测（Windows）

- 新 Rust 命令：`get_update_channel() -> Result<String, String>`，返回 `"installed"` / `"portable"` / `"unsupported"`。
- Windows 实现：
  1. 取 `std::env::current_exe()` 的父目录，规范化为小写、去掉末尾 `\`。
  2. 枚举 `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\*` 与 `HKLM\...\Uninstall\*`（含 32/64 位视图）。
  3. 某子键的 `DisplayName` 等于 `"GitHub Star Manager"`（或以其开头）且 `InstallLocation`（去掉包裹引号）与当前 exe 目录相同 → `installed`。
  4. 找不到 → `portable`；读取注册表出错 → 也按 `portable` 处理（宁可少更新，不可误装）。
- 非 Windows 直接返回 `unsupported`。
- 前端在 About 页展示渠道（安装版/便携版），并据此决定按钮行为。

### 4.4 前端

- 新增 `src/stores/updaterStore.ts`（Pinia）：
  - state：`phase`（`idle|checking|latest|available|downloading|installing|error`）、`update`（`{version, date}`）、`progress`（`{downloaded, total}`）、`error`、`channel`。
  - `init()`：调用 `get_update_channel`，缓存渠道；非 Windows 或非 Tauri → `unsupported`。
  - `check({ silent })`：`check()`（`@tauri-apps/plugin-updater`）→ 无更新置 `latest`；有更新置 `available`。
  - `install()`：`update.downloadAndInstall(onEvent)`；`Started` 记总大小，`Progress` 累加；Windows 安装阶段进程会被 updater 直接退出，前端只需显示“正在安装，应用即将关闭”。
  - `openReleasePage()`：调用现有 `open_url` 打开发布页。
  - 所有错误映射为可读文案（网络失败/暂无更新源/签名校验失败）。
- 新增 `src/components/UpdateDialog.vue`：全局挂载在 `App.vue`；显示版本与发布日期、进度条、`立即更新`/`稍后`/`打开发布页`。**不渲染 `latest.json` 的 `notes`**（内容固定且无意义），只给“查看 Release 页面”链接。便携版只显示“打开发布页”。
- `AboutSettings.vue`：动态版本 + 渠道标签 + “检查更新”按钮 + 状态文案 + “启动时自动检查更新”开关（默认开）。
- 启动自动检查：`App.vue` `onMounted` 延迟 3 秒调用 `check({silent:true})`，`installed`/`portable` 都生效（受同一开关控制）；`installed` 用 `confirm()` 询问后打开 `UpdateDialog`，`portable` 用 `confirm()` 询问后 `open_url` 打开发布页；`unsupported` 不检查。
- i18n：`zh-CN.json` / `en.json` 新增 `settings.about.version`（改为占位符）、`settings.about.checkUpdate`、`settings.about.channel.*`、`settings.about.autoCheck`、`update.*`（标题/按钮/状态/错误）。
- 非 Tauri 环境（浏览器 `pnpm dev`）：用 `isTauri()` 隐藏更新 UI，避免报错。

### 4.5 CI / 发布流程

- `.github/workflows/build.yml` 的 tauri-action step 增加：
  ```yaml
  args: ${{ matrix.platform == 'windows-latest' && '--bundles nsis' || '' }}
  updaterJsonPreferNsis: true
  includeUpdaterJson: true
  env:
    GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
    TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}
  ```
- `workflow_dispatch` 保留为“只构建、不发布”：`tagName` 改为 `${{ startsWith(github.ref, 'refs/tags/') && github.ref_name || '' }}`；便携版上传步骤加 `if` 只在 tag 时执行。手动触发的产物不进 Release，避免拿分支名当 tag。
- 发布流程：`bump-version.mjs` → 提交 → `git tag vX.Y.Z` → push tag → CI 建 draft Release（含 `latest.json` 与 `setup.exe.sig`）→ 在 GitHub 点“Publish release”。
- 注意：draft 和 prerelease 不会被 `releases/latest` 命中；必须发布正式版，已安装客户端才能看到更新。

### 4.6 触及文件

- 配置/构建：`package.json`、`pnpm-lock.yaml`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`、`src-tauri/capabilities/default.json`、`.github/workflows/build.yml`、新增 `scripts/bump-version.mjs`
- Rust：`src-tauri/src/main.rs`、新增 `src-tauri/src/commands/updater.rs`（检测），`commands/` 的导出按现有方式处理
- 前端：新增 `src/stores/updaterStore.ts`、`src/components/UpdateDialog.vue`；修改 `src/App.vue`、`src/components/settings/AboutSettings.vue`、`src/stores/settingsStore.ts`、`src/locales/zh-CN.json`、`src/locales/en.json`
- 文档：`README.md` / `SETUP.md` 补“安装版自动更新 / 便携版手动更新”说明

## 5. 验收（实现后逐条贴证据）

1. `pnpm install --frozen-lockfile` 成功；`pnpm list @tauri-apps/plugin-updater --depth 0` 显示 2.9.0。
2. `cargo metadata` 或构建日志确认 tauri 2.9.5 + updater 2.9.0；`pnpm tauri build --debug --no-bundle` 通过，版本检查无 mismatch。
3. 设置签名环境变量后 `pnpm tauri build --bundles nsis` 成功，产物目录出现 `GitHub.Star.Manager_<ver>_x64-setup.exe` 与对应 `.sig`，**没有 msi**。
4. 便携版目录启动真实窗口：About 显示“便携版”，点检查更新后只出现“打开发布页”，点击能打开 GitHub Releases（截图/交互验证）。
5. 安装版（NSIS 装到临时目录）启动：About 显示“安装版”，检查更新能走通网络请求；由于线上暂无 `latest.json`，应显示可读的错误/暂无更新，而不是崩溃。
6. 关闭“启动时自动检查更新”后重启，不再发起检查（devtools 控制台/日志确认）。
7. `node scripts/bump-version.mjs 1.2.0` 后四处版本一致；本地模拟 tag 不一致时校验脚本返回非 0；`workflow_dispatch` 场景（无 tag）跳过校验。
8. `pnpm build`（tsc + vite）通过，现有功能不回归。
9. 端到端升级（安装旧版 → 发布新版 → 应用内更新到新版并自动重启）需要一次真实发版，由用户在推送/发布环节完成；实现阶段先把 1-8 做扎实。发布后检查 Release 资产：有 `setup.exe.sig` 和 `latest.json`，没有 msi。

## 6. 风险与回退

| 风险 | 处理 |
| --- | --- |
| 私钥丢失 → 已安装用户永久无法自动更新 | 密钥文件备份；只在 Secrets 中使用；文档写明 |
| 便携版被误判为安装版 | 注册表匹配“DisplayName + InstallLocation 等于当前目录”，读失败按便携版兜底 |
| 历史 MSI 安装（v1.1.0） | 该包因 Program Files 写权限问题本就无法正常启动；建议从 Release 删除 msi 或在说明中改为 setup.exe；后续不再产出 MSI |
| 未加 Secrets 时 CI 构建失败 | 构建前文档提示；失败信息明确指向 `createUpdaterArtifacts` 与签名 |
| 用户从便携版改为安装版时数据不迁移 | README 说明：把旧 `data/` 复制到安装目录；本期不做自动迁移 |
| 更新后界面语言被安装器改写 | updater 的 NSIS `customInstall` 在 passive 更新时会用 `$LANGUAGE` 重写 `install-language.txt`；实现时验证，若复现就在 `installer.nsh` 里保留原值 |
| 回退 | 移除 plugin/配置/revert 提交即可；已升级客户端的后续版本仍可用旧 key 签名（只要私钥不丢） |

## 7. 实施顺序（供 writing-plans 细化）

1. 依赖 + 插件注册 + capability + tauri.conf（含生成密钥、填 pubkey）。
2. 版本工具：bump 脚本、CI 校验、About 动态版本。
3. Rust 渠道检测命令。
4. 前端 store / 对话框 / About / 启动检查 / i18n。
5. 本地构建、签名产物、便携版与安装版真实窗口验证。
6. 文档更新（README/SETUP 的更新说明）。
7. 提交前跑完整验收 1-8。

## 8. 评审问题与决定（2026-11-29）

1. **NSIS 还是 MSI？** → 只发 NSIS。MSI 的 perMachine 与 `<exe>/data` 写权限冲突，且 latest.json 默认优先 MSI 会把 NSIS 用户的更新导向 MSI。改为 `--bundles nsis` + `updaterJsonPreferNsis: true`。
2. **便携版启动要不要弹提示？** → 要。与安装版共用同一个“启动时自动检查”开关；便携版确认框只提供“打开发布页”，不下载安装包。文档第 3 节与 4.4 已统一。
3. **`workflow_dispatch` 怎么处理？** → 保留但只构建不发布：版本校验加 `if: startsWith(github.ref, 'refs/tags/v')`；`tagName` 仅在 tag 时传值；便携版上传仅 tag 执行。
4. **更新说明展示什么？** → 不展示 `notes`（固定文案），对话框只给版本、日期、进度和“查看 Release 页面”链接；workflow 的 `releaseBody` 不改。

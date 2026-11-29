# 应用内自动更新（Windows NSIS）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Windows 的 NSIS 安装版支持应用内自动更新（检查 → 下载 → 静默安装 → 自动重启）；便携版只提示并打开发布页，绝不执行安装；版本号四处统一、About 动态显示；CI 只产 NSIS + 签名 + `latest.json`，且 tag 与版本号一致。

**Architecture:** Rust 侧注册 `tauri-plugin-updater` 并提供 `get_update_channel`（读注册表判断安装版/便携版）；Vue 侧新增 Pinia `updaterStore`、全局 `UpdateDialog.vue`、About 更新区与启动静默检查；构建侧新增 `scripts/bump-version.mjs` 与 CI 校验；签名密钥本地生成，公钥进配置，私钥只进 GitHub Secrets。

**Tech Stack:** Vue 3 / Pinia / TypeScript / Tailwind、Rust / Tauri 2.9.5、`tauri-plugin-updater` 2.9.0、`winreg` 0.56、Node 20（`node:test`、`node --test`）、GitHub Actions。

**Spec:** `docs/superpowers/specs/2026-11-29-in-app-updater-design.md`（已获用户批准）

**Global Constraints:**
- 自动更新只对 Windows + NSIS 安装版生效；Windows 不再产出 MSI；macOS/Linux 不显示更新入口。
- 固定 `tauri-plugin-updater` / `@tauri-apps/plugin-updater` 为 `~2.9.0`，**不升级 tauri**（Cargo.lock 保持 2.9.5）。
- `bundle.createUpdaterArtifacts: true` 会让任何本地打包都要求 `TAURI_SIGNING_PRIVATE_KEY`。本地打包约定：`pnpm tauri:build:portable` 追加 `--no-sign`；直接 `pnpm tauri build` 时要么设私钥环境变量，要么加 `--no-sign`，写进 SETUP.md。
- 私钥文件不落仓库、不打印全文；仓库只出现公钥。签名密钥一旦丢失，已发布客户端将永久无法自动更新。
- 前端没有测试框架，也不为此引入 vitest。前端验证 = `pnpm build`（tsc + vite）+ 真实窗口手测；`scripts/bump-version.mjs` 用 `node:test` 纯函数测试；Rust 用 `cargo test` 测纯函数。不要伪造“测试通过”。
- 所有用户可见文案走 i18n，`zh-CN.json` 与 `en.json` 的键必须同时存在。
- 不改数据库 schema、不动 `<exe>/data/` 的存储位置与既有业务逻辑。
- 一个任务一个提交，提交信息中文说明“为什么”；不要 `git push`（推送/tag/Secrets 由用户完成）。
- CI 无法在本地完整执行；本地验证 YAML 可解析 + 用脚本模拟 tag 校验逻辑。

**Review Focus（reviewer 重点看）:**
1. 注册表检测的**假阳性**（便携版被误判成安装版 → 错误执行安装）与假阴性兜底；路径比较是否规范化（大小写、尾斜杠、引号）。
2. `latest.json` 是否一定指向 NSIS（`updaterJsonPreferNsis: true` + `--bundles nsis`），确保没有 MSI 路径。
3. 便携版流程绝不能调用 `downloadAndInstall`；只允许 `open_url`。
4. 版本脚本是否真的同步四处（含 Cargo.lock），`--check` 在 tag 不一致时返回非 0；`workflow_dispatch` 不误报。
5. 启动检查不打扰：静默失败/已最新不弹窗；手动检查才显示状态；关闭开关后重启不再检查。
6. 本地打包不会被签名密钥卡死（`--no-sign` 路径有效）。
7. i18n 键完整、无硬编码中文/英文；浏览器（非 Tauri）不报错、不显示入口。

---

## Task 1: 更新器依赖、签名密钥与运行时配置

**Files:**
- Modify: `package.json`、`pnpm-lock.yaml`（`pnpm add` 自动改）
- Modify: `src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`
- Modify: `src-tauri/capabilities/default.json`
- Modify: `src-tauri/tauri.conf.json`
- Modify: `src-tauri/src/main.rs`（只注册插件，命令在 Task 3 加）
- Modify: `.gitignore`（忽略 `*.key`）
- Modify: `package.json` 的 `tauri:build:portable` 脚本（追加 `--no-sign`）
- 新增（仓库外）：`%USERPROFILE%\.tauri\github-star-manager.key` 与 `.key.pub`

**Interfaces:**
- Consumes: 现有 tauri 2.9.5、`open_url` 命令、`shell.open` 插件配置。
- Produces: updater 插件已注册；`plugins.updater.endpoints/pubkey` 可被运行时读取；`updater:default` capability；本地可执行的 `tauri:build:portable --no-sign`。

- [ ] **Step 1: 安装前端依赖并确认版本**

```bash
pnpm add "@tauri-apps/plugin-updater@~2.9.0"
pnpm list @tauri-apps/plugin-updater --depth 0
```

期望：输出 `@tauri-apps/plugin-updater 2.9.0`（或 2.9.x），`package.json` 里写死为 `~2.9.0`。

- [ ] **Step 2: Rust 依赖**

在 `src-tauri/Cargo.toml` 的 `[dependencies]` 加：

```toml
tauri-plugin-updater = "~2.9.0"
```

在文件末尾加：

```toml
[target.'cfg(windows)'.dependencies]
winreg = "0.56"
```

- [ ] **Step 3: 生成签名密钥（不进仓库）**

```bash
pnpm tauri signer generate -w "$USERPROFILE/.tauri/github-star-manager.key" --ci
```

- `--ci` 表示不交互、空密码（代价：私钥文件本身未加密；若用户希望设密码，改成 `-p "<密码>"` 并在 Secrets 里同时配置密码）。
- 产出两个文件：`github-star-manager.key`（私钥，**不要**提交/贴出）与 `github-star-manager.key.pub`（公钥）。
- 记录公钥完整内容（下一步填入配置）。
- 把私钥文件内容交给用户，让其在 GitHub 仓库 Settings → Secrets and variables → Actions 添加 `TAURI_SIGNING_PRIVATE_KEY`（内容 = 私钥文件全文）。若用了密码，再加 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。

- [ ] **Step 4: 更新 `src-tauri/tauri.conf.json`**

在 `bundle` 对象里加 `"createUpdaterArtifacts": true`（放在 `"targets": "all"` 同级）：

```json
"bundle": {
  "active": true,
  "targets": "all",
  "createUpdaterArtifacts": true,
  ...
}
```

在 `plugins` 里加：

```json
"plugins": {
  "shell": {
    "open": true
  },
  "updater": {
    "pubkey": "<Step 3 的公钥内容>",
    "endpoints": [
      "https://github.com/yThirteen/github-star-manage/releases/latest/download/latest.json"
    ]
  }
}
```

- Windows `installMode` 用默认 `passive`，不写。
- JSON 必须能被 `pnpm tauri build` 解析（Task 1 Step 7 会验证）。

- [ ] **Step 5: capability 与私钥忽略**

`src-tauri/capabilities/default.json` 的 `permissions` 数组加 `"updater:default"`。

`.gitignore` 末尾加：

```gitignore
# 更新签名私钥：只放 %USERPROFILE%\.tauri，绝不提交
*.key
```

- [ ] **Step 6: 注册插件 + 本地打包免签名**

`src-tauri/src/main.rs` 在 `.plugin(tauri_plugin_fs::init())` 后加：

```rust
.plugin(tauri_plugin_updater::Builder::new().build())
```

`package.json` 的脚本改为：

```json
"tauri:build:portable": "tauri build --bundles nsis --no-sign && node scripts/prepare-portable.mjs"
```

（`--no-sign` 只跳过 updater 签名，CI 构建不受影响；不加它本地打包会因缺私钥失败。）

- [ ] **Step 7: 编译验证**

```bash
pnpm tauri build --debug --no-bundle
```

期望：exit 0；日志中 `Info Looking up installed tauri packages to check mismatched versions...` 之后没有版本 mismatch 错误；Rust 编译包含 `tauri-plugin-updater`。

- [ ] **Step 8: 提交**

```bash
git add package.json pnpm-lock.yaml src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tauri.conf.json src-tauri/capabilities/default.json src-tauri/src/main.rs .gitignore
git commit -m "接入 tauri-plugin-updater 依赖、签名公钥与更新源配置"
```

---

## Task 2: 版本工具与 About 动态版本

**Files:**
- Create: `scripts/bump-version.mjs`、`scripts/bump-version.test.mjs`
- Modify: `package.json`（加 `test:version` 脚本）
- Modify: `vite.config.ts`（`define: { __APP_VERSION__ }`）
- Modify: `src/env.d.ts`（声明 `__APP_VERSION__`）
- Modify: `src/components/settings/AboutSettings.vue`（版本行动态化）
- Modify: `src/locales/en.json`、`src/locales/zh-CN.json`（`settings.about.version` 改成 `{version}` 占位）

**Interfaces:**
- Produces: `node scripts/bump-version.mjs <x.y.z>` 写入四处版本；`node scripts/bump-version.mjs --check [x.y.z]` 校验并返回退出码；构建期常量 `__APP_VERSION__: string`（Vite 注入，来自 package.json）。

- [ ] **Step 1: 先写失败测试**

新建 `scripts/bump-version.test.mjs`，用 `node:test` + `node:assert/strict` 覆盖纯函数（从 `./bump-version.mjs` 具名导入）：

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { replaceVersion, readVersion } from './bump-version.mjs'

test('package.json / tauri.conf.json 保持 2 空格与换行', () => {
  const src = JSON.stringify({ version: '1.0.0', name: 'x' }, null, 2) + '\n'
  const out = replaceVersion('package.json', src, '1.2.3')
  assert.equal(readVersion('package.json', out), '1.2.3')
  assert.ok(out.endsWith('\n'))
  assert.equal(JSON.stringify(JSON.parse(out), null, 2) + '\n', out)
})

test('Cargo.toml 只改 [package] 的 version', () => {
  const src = '[package]\nname = "github-star-manager"\nversion = "1.0.0"\n\n[dependencies]\ntauri = { version = "2.9.2" }\n'
  const out = replaceVersion('Cargo.toml', src, '1.2.3')
  assert.match(out, /version = "1.2.3"/)
  assert.match(out, /tauri = \{ version = "2\.9\.2" \}/)
})

test('Cargo.lock 只改本包版本', () => {
  const src = '[[package]]\nname = "dep"\nversion = "9.9.9"\n\n[[package]]\nname = "github-star-manager"\nversion = "1.0.0"\n'
  const out = replaceVersion('Cargo.lock', src, '1.2.3')
  assert.match(out, /name = "dep"\nversion = "9\.9\.9"/)
  assert.match(out, /name = "github-star-manager"\nversion = "1\.2\.3"/)
})

test('readVersion 能从四种文件读出当前版本', () => {
  assert.equal(readVersion('Cargo.toml', '[package]\nversion = "0.4.1"\n'), '0.4.1')
})
```

- [ ] **Step 2: 跑测试，确认失败**

```bash
node --test scripts/bump-version.test.mjs
```

期望：失败（`Cannot find module './bump-version.mjs'` 或导出不存在）。

- [ ] **Step 3: 实现脚本**

`scripts/bump-version.mjs` 要点：

```js
#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FILES = {
  'package.json': 'package.json',
  'tauri.conf.json': 'src-tauri/tauri.conf.json',
  'Cargo.toml': 'src-tauri/Cargo.toml',
  'Cargo.lock': 'src-tauri/Cargo.lock',
}

export function readVersion(kind, content) { /* json -> .version；toml/lock 用正则 */ }
export function replaceVersion(kind, content, version) { /* 纯函数，见测试 */ }

function main(argv) {
  const check = argv[0] === '--check'
  const expected = (check ? argv[1] : argv[0])?.replace(/^v/, '')
  if (!expected || !/^\d+\.\d+\.\d+$/.test(expected)) {
    console.error('用法：node scripts/bump-version.mjs <x.y.z> | --check [x.y.z]')
    process.exit(1)
  }
  const results = Object.entries(FILES).map(([kind, rel]) => {
    const file = path.join(ROOT, rel)
    const before = readVersion(kind, readFileSync(file, 'utf8'))
    if (check) return [rel, before]
    const after = replaceVersion(kind, readFileSync(file, 'utf8'), expected)
    writeFileSync(file, after)
    return [rel, before]
  })
  if (check) {
    const bad = results.filter(([, v]) => v !== expected).map(([f, v]) => `${f}=${v}`)
    if (bad.length) { console.error(`版本不一致（期望 ${expected}）：${bad.join(', ')}`); process.exit(1) }
    console.log(`版本一致：${expected}`)
    return
  }
  for (const [rel, before] of results) console.log(`${rel}: ${before} -> ${expected}`)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main(process.argv.slice(2))
```

正则细节：
- `Cargo.toml`：`/(\[package\][\s\S]*?\nversion = ")[^"]*(")/`
- `Cargo.lock`：`/(name = "github-star-manager"\nversion = ")[^"]*(")/`
- JSON：`{ ...JSON.parse(content), version }` 后 `JSON.stringify(obj, null, 2) + '\n'`（保留键序）。

`package.json` 增加：

```json
"test:version": "node --test scripts/bump-version.test.mjs"
```

- [ ] **Step 4: 测试通过 + 真实文件回归**

```bash
node --test scripts/bump-version.test.mjs
node scripts/bump-version.mjs 1.2.3
node scripts/bump-version.mjs --check 1.2.3
git diff --stat          # 期望正好 4 个文件被改
node scripts/bump-version.mjs --check 1.0.0; echo "exit=$?"   # 期望非 0
git checkout -- package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock
node scripts/bump-version.mjs --check 1.0.0   # 期望通过
```

- [ ] **Step 5: 构建期版本常量**

`vite.config.ts` 顶部：

```ts
import { readFileSync } from 'node:fs'
const pkg = JSON.parse(readFileSync(path.resolve(__dirname, './package.json'), 'utf-8')) as { version: string }
```

`defineConfig({ ... })` 里加：

```ts
define: {
  __APP_VERSION__: JSON.stringify(pkg.version),
},
```

`src/env.d.ts` 加：

```ts
declare const __APP_VERSION__: string
```

- [ ] **Step 6: About 版本行动态化**

`src/components/settings/AboutSettings.vue`：

```ts
const appVersion = __APP_VERSION__
```

模板版本行改为：

```html
<span>{{ t('settings.about.version', { version: appVersion }) }}</span>
```

（Task 4 再把 `appVersion` 换成 `updater.currentVersion || __APP_VERSION__`。）

本地化：`src/locales/en.json:449` 的 `"version": "Version 1.0.0"` 改为 `"version": "Version {version}"`；`src/locales/zh-CN.json:449` 改为 `"version": "版本 {version}"`。

- [ ] **Step 7: 类型检查 + 构建**

```bash
pnpm build
```

期望：tsc 无错误，vite 构建成功。

- [ ] **Step 8: 提交**

```bash
git add scripts/bump-version.mjs scripts/bump-version.test.mjs package.json vite.config.ts src/env.d.ts src/components/settings/AboutSettings.vue src/locales/en.json src/locales/zh-CN.json
git commit -m "新增版本同步脚本与构建期版本号，About 不再硬编码 1.0.0"
```

---

## Task 3: Windows 渠道检测命令

**Files:**
- Create: `src-tauri/src/commands/updater.rs`
- Modify: `src-tauri/src/commands/mod.rs`（`pub mod updater;`）
- Modify: `src-tauri/src/main.rs`（`use commands::updater::*;` + `invoke_handler!` 列表加 `get_update_channel`）

**Interfaces:**
- Consumes: `winreg` 0.56；`std::env::current_exe()`。
- Produces: 命令 `get_update_channel() -> Result<String, String>`，返回 `"installed" | "portable" | "unsupported"`。

- [ ] **Step 1: 先写纯函数失败测试**

新建 `src-tauri/src/commands/updater.rs`，先只放测试与 `todo!()`：

```rust
#[cfg(test)]
mod tests {
    #[test]
    fn display_name_matches_product() {
        assert!(super::display_name_matches("GitHub Star Manager"));
        assert!(super::display_name_matches("GitHub Star Manager 1.0.0"));
        assert!(!super::display_name_matches("GitHub Star Manager Beta"));
        assert!(!super::display_name_matches(""));
    }

    #[test]
    fn quote_and_slash_normalization() {
        assert_eq!(super::normalize_location("  \"C:\\Apps\\GSM\\\"  "), "c:\\apps\\gsm");
    }
}
```

- [ ] **Step 2: 跑测试，确认失败**

```bash
cd src-tauri && cargo test updater
```

期望：编译失败（函数不存在）。

- [ ] **Step 3: 实现**

要点（Windows 分支；非 Windows 直接 `unsupported`）：

```rust
#[tauri::command]
pub fn get_update_channel() -> Result<String, String> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let dir = exe.parent().ok_or_else(|| "无法获取程序目录".to_string())?;
        Ok(if is_installed_dir(dir) { "installed" } else { "portable" }.to_string())
    }
    #[cfg(not(windows))]
    {
        Ok("unsupported".to_string())
    }
}

fn display_name_matches(name: &str) -> bool {
    name == "GitHub Star Manager" || name.starts_with("GitHub Star Manager ")
}

/// 去引号/空白，统一小写与正斜杠，去掉尾部分隔符；用于目录比较
fn normalize_location(raw: &str) -> String { ... }

#[cfg(windows)]
fn is_installed_dir(exe_dir: &std::path::Path) -> bool {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY};
    use winreg::RegKey;
    let current = normalize_location(&exe_dir.to_string_lossy());
    let roots = [RegKey::predef(HKEY_CURRENT_USER), RegKey::predef(HKEY_LOCAL_MACHINE)];
    for root in roots {
        for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
            let Ok(uninstall) = root.open_subkey_with_flags(
                r"Software\Microsoft\Windows\CurrentVersion\Uninstall",
                KEY_READ | view,
            ) else { continue };
            for name in uninstall.enum_keys().flatten() {
                let Ok(key) = uninstall.open_subkey_with_flags(&name, KEY_READ | view) else { continue };
                let display: String = key.get_value("DisplayName").unwrap_or_default();
                if !display_name_matches(&display) { continue; }
                let Ok(location) = key.get_value::<String, _>("InstallLocation") else { continue };
                if !location.trim().is_empty() && normalize_location(&location) == current {
                    return true;
                }
            }
        }
    }
    false
}
```

规范化规则：`trim()` → 去包裹的双引号 → `\` 与 `/` 统一为 `\` → 去尾部分隔符 → `to_lowercase()`。任一注册表读取失败都跳过（宁可判 portable）。

- [ ] **Step 4: 测试通过**

```bash
cd src-tauri && cargo test updater
```

- [ ] **Step 5: 注册命令**

`src-tauri/src/commands/mod.rs` 加 `pub mod updater;`；`main.rs` 加 `use commands::updater::*;`，并在 `invoke_handler!` 的系统命令组后加 `get_update_channel,`。

- [ ] **Step 6: 整体编译**

```bash
pnpm tauri build --debug --no-bundle
```

- [ ] **Step 7: 提交**

```bash
git add src-tauri/src/commands/updater.rs src-tauri/src/commands/mod.rs src-tauri/src/main.rs
git commit -m "新增 Windows 渠道检测：按卸载注册表区分安装版与便携版"
```

---

## Task 4: 前端更新状态、对话框、About 与启动检查

**Files:**
- Create: `src/stores/updaterStore.ts`、`src/components/UpdateDialog.vue`
- Modify: `src/App.vue`、`src/components/settings/AboutSettings.vue`
- Modify: `src/stores/settingsStore.ts`（`autoCheckUpdates`）
- Modify: `src/locales/en.json`、`src/locales/zh-CN.json`

**Interfaces:**
- Consumes: `get_update_channel`、`open_url`、`useDialog().confirm`、`isTauri()`、`getVersion()`、`@tauri-apps/plugin-updater` 的 `check/Update/DownloadEvent`、`settingsStore.autoCheckUpdates`。
- Produces:
  - `useUpdaterStore()`：`channel/phase/currentVersion/availableVersion/releaseDate/downloaded/total/errorCode/errorDetail/dialogVisible/progressPercent` + `init/check/install/openReleasePage/openDialog/closeDialog`。
  - 全局 `UpdateDialog.vue`（挂在 `App.vue`）。
  - `settingsStore.autoCheckUpdates` + `setAutoCheckUpdates(boolean)`。

- [ ] **Step 1: settingsStore 增加开关**

`SETTING_KEYS` 加 `autoCheckUpdates: 'updater.autoCheckUpdates'`；store 内加：

```ts
const autoCheckUpdates = ref<boolean>(true)
```

`init()` 里：

```ts
const autoCheckRaw = localStorage.getItem(SETTING_KEYS.autoCheckUpdates)
autoCheckUpdates.value = autoCheckRaw === null ? true : autoCheckRaw === 'true'
```

setter 与导出：

```ts
function setAutoCheckUpdates(value: boolean) {
  autoCheckUpdates.value = value
  localStorage.setItem(SETTING_KEYS.autoCheckUpdates, value ? 'true' : 'false')
}
```

- [ ] **Step 2: updaterStore**

```ts
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { isTauri } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { check, type Update, type DownloadEvent } from '@tauri-apps/plugin-updater'

export type UpdateChannel = 'installed' | 'portable' | 'unsupported' | 'web'
export type UpdatePhase = 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'installing' | 'error'

const RELEASES_URL = 'https://github.com/yThirteen/github-star-manage/releases/latest'

export const useUpdaterStore = defineStore('updater', () => {
  const channel = ref<UpdateChannel>('web')
  const phase = ref<UpdatePhase>('idle')
  const currentVersion = ref('')
  const availableVersion = ref('')
  const releaseDate = ref('')
  const downloaded = ref(0)
  const total = ref(0)
  const errorCode = ref<'network' | 'generic' | ''>('')
  const errorDetail = ref('')
  const dialogVisible = ref(false)
  let pending: Update | null = null

  const progressPercent = computed(() =>
    total.value > 0 ? Math.min(100, Math.round((downloaded.value / total.value) * 100)) : 0
  )

  function setError(error: unknown) {
    const message = String(error)
    errorCode.value = /network|connect|timed out|timeout|dns/i.test(message) ? 'network' : 'generic'
    errorDetail.value = message
  }

  async function init() {
    if (!isTauri()) { channel.value = 'web'; currentVersion.value = __APP_VERSION__; return }
    currentVersion.value = await getVersion().catch(() => __APP_VERSION__)
    try {
      channel.value = await invoke<string>('get_update_channel') as UpdateChannel
    } catch { channel.value = 'unsupported' }
  }

  async function check({ silent = false }: { silent?: boolean } = {}) {
    if (channel.value !== 'installed' && channel.value !== 'portable') return false
    phase.value = 'checking'
    errorCode.value = ''
    errorDetail.value = ''
    try {
      errorCode.value = ''
      errorDetail.value = ''
      pending = await check({ timeout: 15 })
      if (!pending) { phase.value = 'latest'; if (!silent) dialogVisible.value = true; return false }
      availableVersion.value = pending.version
      releaseDate.value = pending.date ?? ''
      phase.value = 'available'
      if (!silent) dialogVisible.value = true
      return true
    } catch (error) {
      phase.value = 'error'
      setError(error)
      if (!silent) dialogVisible.value = true
      return false
    }
  }

  async function install() {
    if (!pending) return
    phase.value = 'downloading'
    downloaded.value = 0
    total.value = 0
    try {
      await pending.downloadAndInstall((event: DownloadEvent) => {
        if (event.event === 'Started') total.value = event.data.contentLength ?? 0
        else if (event.event === 'Progress') downloaded.value += event.data.chunkLength
        else if (event.event === 'Finished') phase.value = 'installing'
      })
    } catch (error) {
      phase.value = 'error'
      setError(error)
    }
  }

  async function openReleasePage() {
    if (!isTauri()) { window.open(RELEASES_URL, '_blank'); return }
    try { await invoke('open_url', { url: RELEASES_URL }) } catch { window.open(RELEASES_URL, '_blank') }
  }

  function openDialog() { dialogVisible.value = true }
  function closeDialog() { if (phase.value !== 'downloading' && phase.value !== 'installing') dialogVisible.value = false }

  return { channel, phase, currentVersion, availableVersion, releaseDate, downloaded, total, errorCode, errorDetail, dialogVisible, progressPercent, init, check, install, openReleasePage, openDialog, closeDialog }
})
```

**错误处理约定：** `setError()` 只把原始文本与错误类别写进 store（`String(error)` 命中 `/network|connect|timed out|timeout|dns/i` 记为 `network`，否则 `generic`），**不在 store 内调用 `t()`**（Pinia store 外没有 i18n 组件上下文），翻译交给 `UpdateDialog` 用 `t('update.error.' + errorCode, { message: errorDetail })` 完成。

- [ ] **Step 3: UpdateDialog.vue**

仿 `ConfirmDialog.vue` 的结构（`Teleport to="body"` + `fade`/`scale` Transition + Tailwind + `z-[70]`）：

- `phase === 'available'`：显示 `t('update.available', { version: availableVersion })`、\`t('update.released', { date })\`（日期用 `new Date(releaseDate).toLocaleDateString()`）；若 `channel === 'portable'` 显示 `t('update.portableHint')`；按钮：便携版 = 稍后 + 打开发布页；安装版 = 稍后 + 立即更新。
- `phase === 'downloading'`：进度条（宽度 `progressPercent`）+ `t('update.downloading', { percent: progressPercent })`，无按钮。
- `phase === 'installing'`：`t('update.installing')`，无按钮。
- `phase === 'latest'`：`t('update.upToDate')` + 关闭按钮。
- `phase === 'error'`：`t('update.error.' + errorCode, { message: errorDetail })` + 重试 / 关闭。
- 关闭按钮调 `updater.closeDialog()`；下载/安装阶段禁止关闭。
- 不渲染 `body/notes`。

- [ ] **Step 4: App.vue 挂载与启动检查**

模板里在全局 `AlertDialog` 后加 `<UpdateDialog />`；script 增加：

```ts
import { onMounted } from 'vue'
import { useUpdaterStore } from './stores/updaterStore'
import { useSettingsStore } from './stores/settingsStore'
const updater = useUpdaterStore()
const settings = useSettingsStore()

onMounted(async () => {
  await updater.init()
  if (!settings.autoCheckUpdates) return
  if (updater.channel !== 'installed' && updater.channel !== 'portable') return
  window.setTimeout(async () => {
    const found = await updater.check({ silent: true })
    if (!found) return
    if (updater.channel === 'portable') {
      const ok = await confirm({
        title: t('update.title'),
        message: t('update.portablePrompt', { version: updater.availableVersion }),
        confirmText: t('update.openRelease'),
        cancelText: t('update.later'),
      })
      if (ok) await updater.openReleasePage()
    } else {
      const ok = await confirm({
        title: t('update.title'),
        message: t('update.foundPrompt', { version: updater.availableVersion }),
        confirmText: t('update.install'),
        cancelText: t('update.later'),
      })
      if (ok) updater.openDialog()
    }
  }, 3000)
})
```

（`confirm` 来自 `provideDialog()` 已解构的返回值。）

- [ ] **Step 5: About 更新区**

`AboutSettings.vue`：

- `const updater = useUpdaterStore()`；版本行 `t('settings.about.version', { version: updater.currentVersion || __APP_VERSION__ })`。
- 版本行下加一块：渠道徽标（`t('settings.about.channel.' + channel)`）、`检查更新` 按钮（`@click="updater.check({ silent: false })"`，`phase === 'checking'` 时禁用并显示 `t('settings.about.checking')`）、状态文案（`latest` → `t('settings.about.upToDate')`；`error` → `t('settings.about.checkFailed')`）。
- `启动时自动检查更新` 复选框：`:checked="settings.autoCheckUpdates"`，`@change="settings.setAutoCheckUpdates(($event.target as HTMLInputElement).checked)"`；`channel` 为 `unsupported`/`web` 时整块隐藏。

- [ ] **Step 6: i18n（两个文件同键）**

`settings.about` 增加：

```json
"checkUpdate": "检查更新",
"checking": "正在检查…",
"upToDate": "已是最新版本",
"checkFailed": "检查更新失败",
"autoCheck": "启动时自动检查更新",
"channel": {
  "installed": "安装版",
  "portable": "便携版",
  "unsupported": "当前平台不支持自动更新"
}
```

新增顶层：

```json
"update": {
  "title": "应用更新",
  "available": "发现新版本 v{version}",
  "released": "发布日期：{date}",
  "foundPrompt": "发现新版本 v{version}，是否立即更新？",
  "portablePrompt": "发现新版本 v{version}。便携版需手动下载新包并覆盖 exe（保留 data 目录），是否打开发布页？",
  "portableHint": "便携版不支持应用内安装：请下载新包后替换 exe，保留 data 目录即可保留数据。",
  "install": "立即更新",
  "later": "稍后",
  "openRelease": "打开发布页",
  "downloading": "正在下载… {percent}%",
  "installing": "正在安装，应用即将关闭…",
  "upToDate": "已是最新版本",
  "retry": "重试",
  "error": {
    "network": "检查更新失败，请检查网络后重试",
    "generic": "更新失败：{message}"
  }
}
```

英文对应实现（`checkUpdate: "Check for updates"` 等），键结构完全一致。

- [ ] **Step 7: 构建**

```bash
pnpm build
```

- [ ] **Step 8: 真实窗口验证（便携版路径）**

```bash
pnpm tauri:dev
```

手动检查清单（截图或用例记录）：
1. About 显示“版本 1.0.0（或当前版本）+ 便携版”。
2. 点“检查更新”：由于线上暂无 `latest.json`，出现可读错误提示，应用不崩。
3. 关闭“启动时自动检查更新”，重启后 3 秒内无检查请求（devtools Network/console 无 `check` 调用）。
4. 把开关打开后重启，3 秒后有一次检查；失败不弹窗（静默）。
5. 浏览器 `pnpm dev` 打开设置页：不显示更新区，无 console 报错。

- [ ] **Step 9: 提交**

```bash
git add src/stores/updaterStore.ts src/components/UpdateDialog.vue src/App.vue src/components/settings/AboutSettings.vue src/stores/settingsStore.ts src/locales/en.json src/locales/zh-CN.json
git commit -m "前端接入更新检查：About 状态、更新对话框与启动自动检查"
```

---

## Task 5: CI 版本校验、NSIS-only 与签名

**Files:**
- Modify: `.github/workflows/build.yml`

**Interfaces:**
- Consumes: `scripts/bump-version.mjs --check`；Secrets `TAURI_SIGNING_PRIVATE_KEY`（必需）、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（仅设密码时需要）。
- Produces: tag 构建产出 NSIS 安装包 + `.sig` + `latest.json`；手动触发只构建、不建 Release。

- [ ] **Step 1: 版本校验步骤**

紧跟 `Install frontend dependencies` 之后加：

```yaml
      - name: Verify version consistency
        shell: bash
        run: node scripts/bump-version.mjs --check

      - name: Verify tag matches version
        if: startsWith(github.ref, 'refs/tags/v')
        shell: bash
        run: node scripts/bump-version.mjs --check "${GITHUB_REF_NAME#v}"
```

- [ ] **Step 2: tauri-action 输入**

`Build the app` step 的 `with` 改为：

```yaml
        with:
          tagName: ${{ startsWith(github.ref, 'refs/tags/v') && github.ref_name || '' }}
          releaseName: ${{ startsWith(github.ref, 'refs/tags/v') && format('GitHub Star Manager {0}', github.ref_name) || '' }}
          releaseBody: 'See the assets to download and install this version.'
          releaseDraft: true
          prerelease: false
          includeDebug: false
          includeRelease: true
          includeUpdaterJson: true
          updaterJsonPreferNsis: true
          args: ${{ matrix.platform == 'windows-latest' && '--bundles nsis' || '' }}
```

`env` 增加：

```yaml
          TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}
```

- [ ] **Step 3: 便携版上传只在 tag 时执行**

`Package portable build (Windows only)` 的 `if` 改为：

```yaml
        if: matrix.platform == 'windows-latest' && startsWith(github.ref, 'refs/tags/v')
```

- [ ] **Step 4: YAML 校验与逻辑模拟**

```bash
python -c "import yaml,sys; yaml.safe_load(open('.github/workflows/build.yml',encoding='utf-8')); print('yaml ok')"
# 模拟 tag 校验分支（不动仓库文件）
TAG=v1.0.0 GITHUB_REF_NAME=v1.0.0 bash -c 'node scripts/bump-version.mjs --check "${GITHUB_REF_NAME#v}"'
GITHUB_REF_NAME=v9.9.9 bash -c 'node scripts/bump-version.mjs --check "${GITHUB_REF_NAME#v}"; echo "expected-nonzero"' || true
```

- [ ] **Step 5: 提交**

```bash
git add .github/workflows/build.yml
git commit -m "CI 只产 NSIS 并签名，新增 tag 与版本号一致性校验"
```

---

## Task 6: 文档

**Files:**
- Modify: `README.md`（新增“更新与数据”简表）
- Modify: `SETUP.md`（本地构建签名说明 + 发版流程）

**Interfaces:**
- 无代码接口；文档必须与实际行为一致（便携版手动、安装版自动、draft 需手动发布、私钥备份）。

- [ ] **Step 1: SETUP.md 增补**

在“构建生产版本”后加：

- 本地打包需要 updater 私钥，否则用 `--no-sign`（便携脚本已内置）；签名产物只有 CI 需要。
- 发版流程：`node scripts/bump-version.mjs <x.y.z>` → 提交 → `git tag vX.Y.Z` → push tag → CI 出 draft Release（含 `latest.json`、`setup.exe.sig`）→ 手动 Publish。
- 仓库 Secrets：`TAURI_SIGNING_PRIVATE_KEY`（必需），`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（仅当密钥带密码）。
- draft / prerelease 不会被 `releases/latest` 命中，必须发布正式版客户端才能收到更新。
- 建议删除历史 Release（v1.1.0 及更早）里的 MSI 资产：MSI 装到 Program Files，而应用数据目录是 `<exe>/data`，普通用户无写权限会启动失败，避免用户误装。
- 已知限制：NSIS passive 更新时 `customInstall` 会用 `$LANGUAGE` 重写 `install-language.txt`，可能把界面语言重置为英文；若真实升级后复现，在 `installer.nsh` 中保留原语言（不阻塞本次交付，需端到端验证）。

- [ ] **Step 2: README.md 增补**

“更新”小节：安装版应用内更新；便携版只打开发布页，替换 exe 保留 `data/`；版本号与 tag 规则；私钥丢失的后果。

- [ ] **Step 3: 提交**

```bash
git add README.md SETUP.md
git commit -m "文档补充自动更新、本地签名与发版流程"
```

---

## Task 7: 全量验收与真实窗口

- [ ] **Step 1: 静态与构建验收（逐条贴输出）**

```bash
pnpm install --frozen-lockfile
pnpm list @tauri-apps/plugin-updater --depth 0
cd src-tauri && cargo test && cargo metadata --format-version 1 > /dev/null && cd ..
pnpm build
pnpm tauri build --debug --no-bundle
```

期望：updater 2.9.0；`cargo test` 全绿；`pnpm build` 通过；debug 构建无版本 mismatch。

- [ ] **Step 2: 本地签名打包（可选，需要私钥环境变量）**

```bash
TAURI_SIGNING_PRIVATE_KEY="$USERPROFILE/.tauri/github-star-manager.key" pnpm tauri build --bundles nsis
ls src-tauri/target/release/bundle/nsis/
```

期望：`GitHub.Star.Manager_<ver>_x64-setup.exe` 与 `GitHub.Star.Manager_<ver>_x64-setup.exe.sig` 同时存在，**没有 msi**。若本机没有私钥，记录为“未执行（CI 覆盖）”，不要伪造。

- [ ] **Step 3: 安装版真实窗口验证（可回退）**

静默安装到临时目录并验证渠道检测：

```bash
./src-tauri/target/release/bundle/nsis/GitHub.Star.Manager_1.0.0_x64-setup.exe /S /D=C:\temp\gsm-test
```

- 启动 `C:\temp\gsm-test\github-star-manager.exe`；About 应显示“安装版”。
- 检查更新应可发出网络请求；线上无 `latest.json` 时显示可读错误而非崩溃。
- 验证后运行 `C:\temp\gsm-test\uninstall.exe /S` 卸载，确认 HKCU 卸载项已删除（`reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall"`）。
- 该步骤会写注册表，属可回退操作；若不执行，必须说明“未验证安装版渠道”。

- [ ] **Step 4: 便携版真实窗口验证**

用 `--no-sign` 构建 release 并运行 `src-tauri/target/release/github-star-manager.exe`：About 显示“便携版”，检查更新只出现“打开发布页”，点击能打开发布页。

- [ ] **Step 5: 独立评审**

派一个新的 subagent 按 Review Focus 逐条审查整条分支；把结论贴回对话。发现 blocker 先修再继续。

- [ ] **Step 6: 汇总证据**

在对话里贴出：命令、退出码、关键输出、截图路径；明确列出未执行项（如端到端真实升级需用户发版后完成）。

- [ ] **Step 7: 用户后续（不属本次实现）**

记录在交付说明里：① 把私钥全文加入 GitHub Secrets `TAURI_SIGNING_PRIVATE_KEY`（若带密码再加密码）；② `node scripts/bump-version.mjs 1.1.1` → 提交 → `git tag v1.1.1` → push → 等 CI 出 draft → 手动 Publish；③ 用安装版从旧版本实际升级到 v1.1.1，验证静默安装/自动重启/版本号/数据与界面语言保留；④ 便携版用户手动替换 exe 验证。

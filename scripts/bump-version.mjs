#!/usr/bin/env node
/**
 * 同步版本号到四处配置。
 *
 * 用法：
 *   node scripts/bump-version.mjs 1.2.3        # 写入四处
 *   node scripts/bump-version.mjs --check      # 校验四处版本一致
 *   node scripts/bump-version.mjs --check 1.2.3 # 校验四处都等于 1.2.3
 *
 * 设计约束：只改版本字段，不重排 JSON、不动 Cargo.lock 其它 package。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const FILES = {
  'package.json': 'package.json',
  'tauri.conf.json': 'src-tauri/tauri.conf.json',
  'Cargo.toml': 'src-tauri/Cargo.toml',
  'Cargo.lock': 'src-tauri/Cargo.lock',
}

const PACKAGE_NAME = 'github-star-manager'
const VERSION_RE = /^\d+\.\d+\.\d+$/

/** 取出 Cargo.toml 里 [package] 段，避免误改依赖版本 */
function packageSection(content) {
  const start = content.indexOf('[package]')
  if (start === -1) throw new Error('Cargo.toml 缺少 [package] 段')
  const rest = content.slice(start)
  const end = rest.indexOf('\n[', 1)
  return end === -1 ? rest : rest.slice(0, end)
}

/** 纯函数：从文件文本里读出当前版本 */
export function readVersion(kind, content) {
  if (kind === 'package.json' || kind === 'tauri.conf.json') {
    return JSON.parse(content).version
  }
  if (kind === 'Cargo.toml') {
    const match = packageSection(content).match(/\r?\nversion = "([^"]*)"/)
    if (!match) throw new Error('Cargo.toml 的 [package] 段缺少 version')
    return match[1]
  }
  if (kind === 'Cargo.lock') {
    // CI 在 Windows 上以 CRLF 检出（core.autocrlf=true），这里必须容忍 \r\n
    const match = content.match(/name = "github-star-manager"\r?\nversion = "([^"]*)"/)
    if (!match) throw new Error(`Cargo.lock 中找不到 ${PACKAGE_NAME} 的版本`)
    return match[1]
  }
  throw new Error(`未知文件类型：${kind}`)
}

/** 纯函数：返回把版本替换为 next 后的完整文本 */
export function replaceVersion(kind, content, next) {
  if (!VERSION_RE.test(next)) throw new Error(`版本号格式非法：${next}`)
  if (kind === 'package.json' || kind === 'tauri.conf.json') {
    const replaced = content.replace(/("version"\s*:\s*")[^"]*(")/, `$1${next}$2`)
    if (replaced === content) throw new Error(`${kind} 中没有找到 version 字段`)
    return replaced
  }
  if (kind === 'Cargo.toml') {
    const section = packageSection(content)
    const replacedSection = section.replace(/(\r?\nversion = ")[^"]*(")/, `$1${next}$2`)
    if (replacedSection === section) throw new Error('Cargo.toml 的 [package] 段没有 version 字段')
    return content.replace(section, replacedSection)
  }
  if (kind === 'Cargo.lock') {
    const replaced = content.replace(
      /(name = "github-star-manager"\r?\nversion = ")[^"]*(")/,
      `$1${next}$2`,
    )
    if (replaced === content) throw new Error(`Cargo.lock 中找不到 ${PACKAGE_NAME} 的版本`)
    return replaced
  }
  throw new Error(`未知文件类型：${kind}`)
}

function main(argv) {
  const check = argv[0] === '--check'
  const expected = (check ? argv[1] : argv[0])?.replace(/^v/, '')

  if (!expected) {
    const versions = Object.entries(FILES).map(([kind, rel]) => [
      rel,
      readVersion(kind, readFileSync(path.join(ROOT, rel), 'utf8')),
    ])
    for (const [rel, version] of versions) console.log(`${rel}: ${version}`)

    if (!check) {
      console.error('缺少目标版本号：node scripts/bump-version.mjs <x.y.z>')
      process.exit(1)
    }

    const [firstRel, firstVersion] = versions[0]
    const mismatched = versions.filter(([, version]) => version !== firstVersion)
    if (mismatched.length) {
      console.error(
        `四处版本不一致（${firstRel}=${firstVersion}）：` +
          mismatched.map(([rel, version]) => `${rel}=${version}`).join(', '),
      )
      process.exit(1)
    }
    console.log(`版本一致：${firstVersion}`)
    return
  }

  if (!VERSION_RE.test(expected)) {
    console.error('用法：node scripts/bump-version.mjs <x.y.z> | --check [x.y.z]')
    process.exit(1)
  }

  const versions = Object.entries(FILES).map(([kind, rel]) => {
    const file = path.join(ROOT, rel)
    const before = readVersion(kind, readFileSync(file, 'utf8'))
    if (!check) {
      writeFileSync(file, replaceVersion(kind, readFileSync(file, 'utf8'), expected))
    }
    return [rel, before]
  })

  if (check) {
    const mismatched = versions.filter(([, version]) => version !== expected)
    if (mismatched.length) {
      console.error(
        `版本不一致（期望 ${expected}）：` +
          mismatched.map(([rel, version]) => `${rel}=${version}`).join(', '),
      )
      process.exit(1)
    }
    console.log(`版本一致：${expected}`)
    return
  }

  for (const [rel, before] of versions) console.log(`${rel}: ${before} -> ${expected}`)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2))
}

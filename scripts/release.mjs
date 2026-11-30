#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const IS_WINDOWS = process.platform === 'win32'

const USAGE =
  '用法：pnpm release <x.y.z> [--push] [--merge-back] [--skip-checks] [--dry-run] [--remote <name>] [--yes]'

export function parseArgs(argv) {
  const parsed = {
    version: '',
    push: false,
    mergeBack: false,
    skipChecks: false,
    dryRun: false,
    remote: null,
    yes: false,
  }
  const positional = []

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--push') parsed.push = true
    else if (arg === '--merge-back') parsed.mergeBack = true
    else if (arg === '--skip-checks') parsed.skipChecks = true
    else if (arg === '--dry-run') parsed.dryRun = true
    else if (arg === '--yes') parsed.yes = true
    else if (arg === '--remote') {
      const value = argv[i + 1]
      if (!value || value.startsWith('--')) throw new Error('--remote 需要值')
      parsed.remote = value
      i += 1
    } else if (arg.startsWith('--')) {
      throw new Error(`未知参数：${arg}\n${USAGE}`)
    } else {
      positional.push(arg)
    }
  }

  if (positional.length !== 1) throw new Error(`缺少版本号。${USAGE}`)
  parsed.version = positional[0].replace(/^v/, '')
  return parsed
}

export function validateVersion(version) {
  return /^\d+\.\d+\.\d+$/.test(version)
}

export function compareVersions(a, b) {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let i = 0; i < 3; i += 1) {
    if (left[i] > right[i]) return 1
    if (left[i] < right[i]) return -1
  }
  return 0
}

export function branchName(version) {
  return `release/v${version}`
}

export function tagName(version) {
  return `v${version}`
}

export function rollbackHints({ version, pushed }) {
  const hints = [
    'git switch main',
    `git branch -D ${branchName(version)}`,
    `git tag -d ${tagName(version)}`,
  ]
  if (pushed) {
    hints.push(`git push origin :refs/tags/${tagName(version)}`)
    hints.push(`git push origin :refs/heads/${branchName(version)}`)
  }
  return hints
}

export function printPlan({ version, remote, push, mergeBack, skipChecks }) {
  const branch = branchName(version)
  const tag = tagName(version)
  const lines = [
    `$ git fetch --tags ${remote}`,
    `$ git switch -c ${branch}`,
    `$ node scripts/bump-version.mjs ${version}`,
    `$ node scripts/bump-version.mjs --check ${version}`,
  ]
  if (!skipChecks) {
    lines.push('$ pnpm test:version')
    lines.push('$ (cd src-tauri && cargo test)')
    lines.push('$ pnpm build')
  }
  lines.push('$ git add -A')
  lines.push(`$ git commit -m "chore(release): ${tag}"`)
  lines.push(`$ git tag -a ${tag} -m "chore(release): ${tag}"`)
  if (push) {
    lines.push(`$ git push ${remote} refs/heads/${branch}`)
    lines.push(`$ git push ${remote} refs/tags/${tag}`)
  }
  if (mergeBack) {
    lines.push('$ git switch main')
    lines.push(`$ git merge --ff-only ${branch}`)
    lines.push(`$ git push ${remote} main`)
  }
  return lines
}

export function readCurrentVersion(root = ROOT) {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  return String(pkg.version)
}

// Windows 上 pnpm 是 .cmd 包装脚本，Node 18+ 直接 spawn 会报 EINVAL，
// 必须经 cmd.exe /c 调用；POSIX 上直接执行 pnpm 即可。
export function quoteCmdArg(arg) {
  return /[\s"&|<>^()]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg
}

export function pnpmInvocation(args, platform = process.platform, comspec = process.env.ComSpec) {
  if (platform === 'win32') {
    return {
      cmd: comspec || 'cmd.exe',
      args: ['/d', '/s', '/c', ['pnpm', ...args.map(quoteCmdArg)].join(' ')],
    }
  }
  return { cmd: 'pnpm', args }
}

function runPnpm(args, options) {
  const invocation = pnpmInvocation(args)
  return run(invocation.cmd, invocation.args, options)
}

function run(cmd, args, { cwd = ROOT, capture = false, allowFail = false } = {}) {
  const result = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    stdio: capture ? 'pipe' : 'inherit',
  })
  if (result.error) {
    throw new Error(`无法执行 ${cmd}：${result.error.message}`)
  }
  if (!allowFail && result.status !== 0) {
    throw new Error(`命令失败（退出码 ${result.status}）：${cmd} ${args.join(' ')}`)
  }
  return { status: result.status, stdout: (result.stdout ?? '').trim(), stderr: (result.stderr ?? '').trim() }
}

function git(args, options) {
  return run('git', args, options)
}

function gitOutput(args) {
  return git(args, { capture: true }).stdout
}

function detectRemote() {
  const remotes = gitOutput(['remote']).split('\n').filter(Boolean)
  if (remotes.includes('github-star-manage')) return 'github-star-manage'
  if (remotes.includes('origin')) return 'origin'
  throw new Error(`没有可用的 git remote（现有：${remotes.join(', ') || '无'}），请用 --remote 指定`)
}

function assertCleanAndOnMain() {
  const inside = git(['rev-parse', '--is-inside-work-tree'], { capture: true, allowFail: true })
  if (inside.status !== 0) throw new Error('当前目录不是 git 仓库')
  const dirty = gitOutput(['status', '--porcelain'])
  if (dirty) throw new Error('工作区不干净，请先提交或丢弃改动：\n' + dirty)
  const current = gitOutput(['branch', '--show-current'])
  if (current !== 'main') throw new Error(`当前分支是 ${current || '(detached)'}，发布必须从 main 开始`)
}

function assertNotBehind(remote) {
  const count = Number(gitOutput(['rev-list', '--count', `HEAD..${remote}/main`]))
  if (count > 0) {
    throw new Error(`本地 main 落后 ${remote}/main ${count} 个提交，请先 \`git pull --ff-only\``)
  }
}

async function confirm(question) {
  if (!stdin.isTTY) throw new Error('非交互环境无法确认推送，请加 --yes')
  const rl = createInterface({ input: stdin, output: stdout })
  const answer = await rl.question(`${question} (y/N) `)
  rl.close()
  return /^y(es)?$/i.test(answer.trim())
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const { version, push, mergeBack, skipChecks, dryRun, yes } = options

  if (!validateVersion(version)) throw new Error(`版本号必须为 x.y.z（收到 ${version}）\n${USAGE}`)

  const current = readCurrentVersion()
  if (compareVersions(version, current) <= 0) {
    throw new Error(`目标版本 ${version} 必须大于当前版本 ${current}`)
  }
  if (mergeBack && !push) throw new Error('--merge-back 需要同时加 --push')

  const remote = options.remote ?? detectRemote()
  git(['remote', 'get-url', remote], { capture: true })

  if (dryRun) {
    console.log(`发布计划（dry-run，不做任何改动）：${branchName(version)} / ${tagName(version)} @ ${remote}`)
    for (const line of printPlan({ version, remote, push, mergeBack, skipChecks })) console.log(line)
    return
  }

  assertCleanAndOnMain()
  const tag = tagName(version)
  const branch = branchName(version)

  const localTag = git(['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { capture: true, allowFail: true })
  if (localTag.status === 0) throw new Error(`本地已存在 tag ${tag}`)
  const localBranch = git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`], { capture: true, allowFail: true })
  if (localBranch.status === 0) throw new Error(`本地已存在分支 ${branch}`)

  const fetched = git(['fetch', '--tags', remote], { allowFail: true })
  if (fetched.status !== 0) {
    if (push) throw new Error(`git fetch --tags ${remote} 失败，推送前需要先同步远端`)
    console.warn(`警告：git fetch --tags ${remote} 失败，跳过“是否落后远端”的精确检查`)
  } else {
    assertNotBehind(remote)
  }

  if (push) {
    const remoteTag = git(['ls-remote', '--exit-code', '--tags', remote, `refs/tags/${tag}`], { capture: true, allowFail: true })
    if (remoteTag.status === 0) throw new Error(`远端 ${remote} 已存在 tag ${tag}，不能覆盖`)
    if (remoteTag.status !== 2) throw new Error(`无法确认远端 tag 状态（退出码 ${remoteTag.status}）：${remoteTag.stderr}`)
  }

  let pushed = false
  try {
    console.log(`\n▶ 创建分支 ${branch}`)
    git(['switch', '-c', branch])

    console.log(`\n▶ 同步版本号到 ${version}`)
    run(process.execPath, ['scripts/bump-version.mjs', version])
    run(process.execPath, ['scripts/bump-version.mjs', '--check', version])

    if (!skipChecks) {
      console.log('\n▶ 运行检查（--skip-checks 可跳过）')
      runPnpm(['test:version'])
      run('cargo', ['test'], { cwd: path.join(ROOT, 'src-tauri') })
      runPnpm(['build'])
    }

    console.log('\n▶ 提交并打 tag')
    git(['add', '-A'])
    git(['commit', '-m', `chore(release): ${tag}`])
    git(['tag', '-a', tag, '-m', `chore(release): ${tag}`])

    if (push) {
      if (!yes) {
        const ok = await confirm(`确认推送 ${branch} 与 ${tag} 到 ${remote}？`)
        if (!ok) {
          console.log('已取消推送。本地分支与 tag 已保留，可稍后手动 push。')
          return
        }
      }
      console.log(`\n▶ 推送分支与 tag 到 ${remote}`)
      git(['push', remote, `refs/heads/${branch}`])
      git(['push', remote, `refs/tags/${tag}`])
      pushed = true
    }

    if (mergeBack) {
      console.log('\n▶ 合回 main')
      git(['switch', 'main'])
      git(['merge', '--ff-only', branch])
      git(['push', remote, 'main'])
    }

    console.log(`\n✓ 发布准备完成：${branch} / ${tag}`)
    if (!push) {
      console.log('下一步：检查无误后推送：')
      console.log(`  git push ${remote} refs/heads/${branch}`)
      console.log(`  git push ${remote} refs/tags/${tag}`)
    }
    console.log('然后到 GitHub Actions 等待 draft Release，确认资产（setup.exe/.sig/latest.json/便携 zip）后手动 Publish。')
  } catch (error) {
    console.error(`\n✗ 发布失败：${error.message}`)
    console.error('可用以下命令回滚本地状态：')
    for (const hint of rollbackHints({ version, pushed })) console.error(`  ${hint}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(`\n✗ ${error.message}`)
    process.exitCode = 1
  })
}

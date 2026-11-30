import test from 'node:test'
import assert from 'node:assert/strict'
import {
  branchName, compareVersions, parseArgs, pnpmInvocation, printPlan, quoteCmdArg, rollbackHints, tagName, validateVersion,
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

test('pnpmInvocation 在 Windows 经 cmd.exe 调用', () => {
  const invocation = pnpmInvocation(['test:version'], 'win32', 'C:\\Windows\\System32\\cmd.exe')
  assert.equal(invocation.cmd, 'C:\\Windows\\System32\\cmd.exe')
  assert.deepEqual(invocation.args, ['/d', '/s', '/c', 'pnpm test:version'])
})

test('pnpmInvocation 在 POSIX 直接调用 pnpm', () => {
  assert.deepEqual(pnpmInvocation(['build'], 'linux'), { cmd: 'pnpm', args: ['build'] })
})

test('quoteCmdArg 只给需要转义的参数加引号', () => {
  assert.equal(quoteCmdArg('test:version'), 'test:version')
  assert.equal(quoteCmdArg('a b'), '"a b"')
  assert.equal(quoteCmdArg('a&b'), '"a&b"')
})

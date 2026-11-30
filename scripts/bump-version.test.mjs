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
  const src =
    '[package]\nname = "github-star-manager"\nversion = "1.0.0"\n\n[dependencies]\ntauri = { version = "2.9.2" }\n'
  const out = replaceVersion('Cargo.toml', src, '1.2.3')
  assert.match(out, /version = "1.2.3"/)
  assert.match(out, /tauri = \{ version = "2\.9\.2" \}/)
  assert.equal(readVersion('Cargo.toml', out), '1.2.3')
})

test('Cargo.lock 只改本包版本', () => {
  const src =
    '[[package]]\nname = "dep"\nversion = "9.9.9"\n\n[[package]]\nname = "github-star-manager"\nversion = "1.0.0"\n'
  const out = replaceVersion('Cargo.lock', src, '1.2.3')
  assert.match(out, /name = "dep"\nversion = "9\.9\.9"/)
  assert.match(out, /name = "github-star-manager"\nversion = "1\.2\.3"/)
})

test('readVersion 能从四种文件读出当前版本', () => {
  assert.equal(readVersion('Cargo.toml', '[package]\nversion = "0.4.1"\n'), '0.4.1')
  assert.equal(
    readVersion('Cargo.lock', '[[package]]\nname = "github-star-manager"\nversion = "0.4.1"\n'),
    '0.4.1',
  )
  assert.equal(readVersion('package.json', '{"version":"0.4.1"}'), '0.4.1')
  assert.equal(readVersion('tauri.conf.json', '{"version":"0.4.1"}'), '0.4.1')
})

test('非法版本号被拒绝', () => {
  assert.throws(() => replaceVersion('package.json', '{"version":"1.0.0"}', '1.2'), /格式非法/)
})

test('CRLF 检出（Windows CI）也能读写版本', () => {
  const toml = '[package]\r\nname = "github-star-manager"\r\nversion = "1.0.0"\r\n\r\n[dependencies]\r\ntauri = "2.9.2"\r\n'
  assert.equal(readVersion('Cargo.toml', toml), '1.0.0')
  assert.match(replaceVersion('Cargo.toml', toml, '1.2.3'), /version = "1\.2\.3"\r\n/)

  const lock = '[[package]]\r\nname = "dep"\r\nversion = "9.9.9"\r\n\r\n[[package]]\r\nname = "github-star-manager"\r\nversion = "1.0.0"\r\n'
  assert.equal(readVersion('Cargo.lock', lock), '1.0.0')
  const replaced = replaceVersion('Cargo.lock', lock, '1.2.3')
  assert.match(replaced, /name = "github-star-manager"\r\nversion = "1\.2\.3"\r\n/)
  assert.match(replaced, /name = "dep"\r\nversion = "9\.9\.9"/)
})

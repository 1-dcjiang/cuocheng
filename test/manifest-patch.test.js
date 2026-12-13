import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * patch-android-manifest.mjs 是出包前唯一的手动步骤，它坏了没人会立刻发现，
 * 所以直接跑 CLI（而不是抽函数），连参数解析一起测。
 */

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'patch-android-manifest.mjs')

const MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="com.cuocheng.app">

    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name">
    </application>

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.DUMP" />
</manifest>
`

function makeProject() {
  const root = mkdtempSync(join(tmpdir(), 'cuocheng-manifest-'))
  const mainDir = join(root, 'app', 'src', 'main')
  mkdirSync(mainDir, { recursive: true })
  writeFileSync(join(mainDir, 'AndroidManifest.xml'), MANIFEST)
  return { root, manifest: join(mainDir, 'AndroidManifest.xml'), mainDir }
}

function run(args) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return { code: 0, stdout }
  } catch (e) {
    return { code: e.status ?? 1, stdout: `${e.stdout || ''}${e.stderr || ''}` }
  }
}

test('--check 不合规退出码 1，且提示具体缺什么', () => {
  const { root } = makeProject()
  try {
    const r = run(['--check', '--root', root])
    assert.equal(r.code, 1)
    assert.match(r.stdout, /DUMP/)
    assert.match(r.stdout, /allowBackup/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('加固后：DUMP 删掉、备份关掉、CAMERA 补上、备份文件不进 src/main', () => {
  const { root, manifest, mainDir } = makeProject()
  try {
    const r = run(['--root', root])
    assert.equal(r.code, 0, r.stdout)

    const text = readFileSync(manifest, 'utf8')
    assert.ok(!/android\.permission\.DUMP/.test(text))
    assert.match(text, /android:allowBackup="false"/)
    assert.match(text, /android:fullBackupContent="false"/)
    assert.match(text, /android:dataExtractionRules="@xml\/data_extraction_rules"/)
    assert.match(text, /android\.permission\.CAMERA/)
    assert.match(text, /android\.hardware\.camera/)
    assert.ok(existsSync(join(root, 'app', 'src', 'main', 'res', 'xml', 'data_extraction_rules.xml')))

    assert.ok(!existsSync(join(mainDir, 'AndroidManifest.xml.bak')), '.bak 不该落在 src/main')
    const backup = join(root, '.manifest-backup', 'AndroidManifest.xml')
    assert.ok(existsSync(backup))
    assert.match(readFileSync(backup, 'utf8'), /android:allowBackup="true"/, '备份应是原始版本')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('幂等：第二次运行不改文件，也不覆盖最早那份备份', () => {
  const { root, manifest } = makeProject()
  try {
    assert.equal(run(['--root', root]).code, 0)
    const first = readFileSync(manifest, 'utf8')
    const backupPath = join(root, '.manifest-backup', 'AndroidManifest.xml')
    const firstBackup = readFileSync(backupPath, 'utf8')

    const second = run(['--root', root])
    assert.equal(second.code, 0, second.stdout)
    assert.match(second.stdout, /无需改动/)
    assert.equal(readFileSync(manifest, 'utf8'), first)
    assert.equal(readFileSync(backupPath, 'utf8'), firstBackup)

    assert.equal(run(['--check', '--root', root]).code, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('--root 缺值时报人话，不是 TypeError 栈', () => {
  const r = run(['--root'])
  assert.equal(r.code, 1)
  assert.match(r.stdout, /--root 后面缺少目录/)
  assert.ok(!/TypeError/.test(r.stdout))
})

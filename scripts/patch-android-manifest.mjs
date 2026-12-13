#!/usr/bin/env node
/**
 * 给 `npx cap add android` 生成的工程套"manifest 加固"补丁。
 *
 * 为什么要脚本：这些改动落在 <application> 的属性上，不是"往 </manifest> 前追加两行"能做的；
 * 手改容易漏、也容易在下次重新 cap add 之后被覆盖。跑一次脚本即可，幂等。
 *
 *   node scripts/patch-android-manifest.mjs               # 改 android/app/src/main/AndroidManifest.xml
 *   node scripts/patch-android-manifest.mjs --check       # 只检查，不改；不合规退出码 1
 *   node scripts/patch-android-manifest.mjs --root <dir>  # 指定其它 android 工程目录
 *
 * 做三件事：
 *   1) 删掉 android.permission.DUMP（系统级权限，拿不到也用不上，留着只会被审核追问）
 *   2) <application> 上写死 allowBackup="false" + fullBackupContent="false" + dataExtractionRules
 *      —— 本库里存着学生的错题和 BYOK 的 Key，允许备份等于允许 adb backup 拉走
 *   3) 补 data_extraction_rules.xml（Android 12+ 的"设备间直传"不受 allowBackup 控制）
 * 另外顺手保证 CAMERA 与 uses-feature 存在（录题页 getUserMedia 需要）。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'

const args = process.argv.slice(2)
const checkOnly = args.includes('--check')
const rootArg = args.indexOf('--root')
// 缺值时必须自己报错：resolve(undefined) 会抛 TypeError 的裸栈，脚本使用者看不出哪儿错了
if (rootArg >= 0 && (args[rootArg + 1] === undefined || args[rootArg + 1].startsWith('--'))) {
  console.error('✗ --root 后面缺少目录，例如 --root ./android')
  process.exit(1)
}
const androidRoot = resolve(rootArg >= 0 ? args[rootArg + 1] : 'android')

const manifestPath = join(androidRoot, 'app', 'src', 'main', 'AndroidManifest.xml')
const rulesPath = join(androidRoot, 'app', 'src', 'main', 'res', 'xml', 'data_extraction_rules.xml')

const DUMP_RE = /^[ \t]*<uses-permission[^>]*android\.permission\.DUMP[^>]*\/>[ \t]*\r?\n?/gim
const CAMERA_RE = /android\.permission\.CAMERA/
const FEATURE_RE = /android\.hardware\.camera/

const RULES_XML = `<?xml version="1.0" encoding="utf-8"?>
<!-- 由 scripts/patch-android-manifest.mjs 生成：本应用不参与云备份与设备间直传 -->
<data-extraction-rules>
    <cloud-backup>
        <exclude domain="root" path="." />
        <exclude domain="file" path="." />
        <exclude domain="database" path="." />
        <exclude domain="sharedpref" path="." />
        <exclude domain="external" path="." />
    </cloud-backup>
    <device-transfer>
        <exclude domain="root" path="." />
        <exclude domain="file" path="." />
        <exclude domain="database" path="." />
        <exclude domain="sharedpref" path="." />
        <exclude domain="external" path="." />
    </device-transfer>
</data-extraction-rules>
`

function fail(msg) {
  console.error('✗ ' + msg)
  process.exit(1)
}

if (!existsSync(manifestPath)) {
  fail(`没找到 ${manifestPath}\n  先在仓库根跑 npx cap add android（或 npx cap sync android）`)
}

let text = readFileSync(manifestPath, 'utf8')
const changes = []

// 1) DUMP
if (DUMP_RE.test(text)) {
  text = text.replace(DUMP_RE, '')
  changes.push('删除 android.permission.DUMP')
}
DUMP_RE.lastIndex = 0

// 2) <application> 属性
const appOpen = text.match(/<application\b[^>]*>/)
if (!appOpen) fail('manifest 里没找到 <application> 节点，无法改备份属性')

let appTag = appOpen[0]
const multiline = /\n/.test(appTag)
const ensureAttr = (name, value) => {
  const re = new RegExp(`\\s${name}="[^"]*"`)
  if (re.test(appTag)) {
    const next = appTag.replace(re, ` ${name}="${value}"`)
    if (next !== appTag) changes.push(`${name} → ${value}`)
    appTag = next
  } else {
    // 多行的 <application ...> 保持一行一个属性，别把新属性挤到上一行末尾
    appTag = appTag.replace(/\s*>$/, multiline ? `\n        ${name}="${value}">` : ` ${name}="${value}">`)
    changes.push(`新增 ${name}="${value}"`)
  }
}
ensureAttr('android:allowBackup', 'false')
ensureAttr('android:fullBackupContent', 'false')
ensureAttr('android:dataExtractionRules', '@xml/data_extraction_rules')
text = text.replace(appOpen[0], appTag)

// 3) CAMERA / uses-feature（缺则补在 </manifest> 前）
if (!CAMERA_RE.test(text)) {
  text = text.replace(
    /<\/manifest>/,
    `    <!-- 录题拍照：WebView getUserMedia 需要相机权限；无相机设备仍可手动/粘贴录题 -->
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />
</manifest>`
  )
  changes.push('补 CAMERA 权限')
} else if (!FEATURE_RE.test(text)) {
  text = text.replace(
    /<\/manifest>/,
    `    <uses-feature android:name="android.hardware.camera" android:required="false" />
</manifest>`
  )
  changes.push('补 uses-feature camera required=false')
}

const rulesMissing = !existsSync(rulesPath)
if (rulesMissing) changes.push('写 res/xml/data_extraction_rules.xml')

if (!changes.length) {
  console.log('✓ manifest 已合规，无需改动')
  process.exit(0)
}

if (checkOnly) {
  fail('manifest 不合规：\n  - ' + changes.join('\n  - '))
}

if (text !== readFileSync(manifestPath, 'utf8')) {
  // 备份放在 android/ 根下的点目录：落在 src/main/ 会进 git 状态，
  // 而且重复跑会被"加固后"的版本覆盖，等于把原始 backup 弄丢
  const backupDir = join(androidRoot, '.manifest-backup')
  const backupPath = join(backupDir, 'AndroidManifest.xml')
  if (!existsSync(backupPath)) {
    mkdirSync(backupDir, { recursive: true })
    copyFileSync(manifestPath, backupPath)
  }
  writeFileSync(manifestPath, text)
}
if (rulesMissing) {
  mkdirSync(dirname(rulesPath), { recursive: true })
  writeFileSync(rulesPath, RULES_XML)
}

console.log('✓ 已加固：\n  - ' + changes.join('\n  - '))
console.log(`  manifest: ${manifestPath}（原始版本备份在 android/.manifest-backup/，已有备份则不覆盖）`)
console.log('  下一步：./gradlew app:processDebugMainManifest 之后用 aapt2 dump 复核')

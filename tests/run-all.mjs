/**
 * 单进程测试入口：依次导入全部 *.test.mjs（node:test 在同进程内注册并运行）。
 * 用法：node tests/run-all.mjs
 * 说明：不用 `node --test`（其默认按文件派生子进程，某些受限环境禁止 spawn）。
 */
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const files = readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).sort()
for (const f of files) {
  await import(pathToFileURL(join(dir, f)).href)
}

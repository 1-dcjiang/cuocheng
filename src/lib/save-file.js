/**
 * 把 Blob 存成用户拿得到的文件。
 *
 * 浏览器的 `<a download>` 在 Android WebView 里不生效（WebView 默认不处理 blob 下载），
 * 以前导出档案/周报 PDF 会"提示成功但文件不存在"——对备份来说是致命的。
 * App 内改走 Capacitor 的 Filesystem + Share：先写进缓存目录，再交给系统分享面板
 * （存到文件、发到微信/QQ 都行）。
 *
 * 两个插件都是可选依赖：浏览器里永不加载；App 里若原生侧没 sync 进来，
 * 调用会抛错，由调用方提示失败——绝不返回"成功"。
 */
import { Capacitor } from '@capacitor/core'

export function isNativeApp() {
  return Capacitor.isNativePlatform()
}

/** Blob → base64（不带 data: 前缀）。分块拼，避免大文件一次性撑爆调用栈 */
export async function blobToBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode.apply(null, buf.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function downloadViaAnchor(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  // 立刻 revoke 会让部分浏览器取消下载，延后一拍
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

/**
 * 缓存的寿命：分享面板关闭后接收方还要读文件，立刻删会让对方拿到空文件，
 * 所以延后两分钟。App 若中途被杀，下次导出时再按前缀清扫。
 */
const CACHE_TTL_MS = 2 * 60 * 1000

/** 只清理本模块自己写的导出文件，别碰缓存目录里别人的东西 */
const CACHE_PREFIX = 'cuocheng-'

async function sweepCache(Filesystem, Directory, keep) {
  try {
    const { files } = await Filesystem.readdir({ path: '', directory: Directory.Cache })
    for (const f of files || []) {
      const name = f.name || f
      if (name !== keep && name.startsWith(CACHE_PREFIX)) {
        await Filesystem.deleteFile({ path: name, directory: Directory.Cache })
      }
    }
  } catch {
    // 清理失败不影响导出本身
  }
}

/**
 * 启动时清一次导出缓存。
 * 延迟删除靠 setTimeout，App 被切后台杀掉或系统休眠时定时器不会执行，
 * 于是那份含全部错题记录的档案就一直躺在缓存目录里。
 * 冷启动时扫一遍最稳：此时没有任何正在进行的分享，删了不会误伤。
 */
export async function cleanupExportCache() {
  if (!isNativeApp()) return
  try {
    const { Filesystem, Directory } = await import('@capacitor/filesystem')
    await sweepCache(Filesystem, Directory, '')
  } catch {
    // 插件没 sync 进来或目录还不存在，忽略
  }
}

/**
 * @param {Blob} blob
 * @param {string} filename
 * @returns {Promise<'downloaded'|'shared'|'canceled'>}
 */
export async function saveBlob(blob, filename) {
  if (!isNativeApp()) {
    downloadViaAnchor(blob, filename)
    return 'downloaded'
  }

  const [{ Filesystem, Directory }, { Share }] = await Promise.all([
    import('@capacitor/filesystem'),
    import('@capacitor/share')
  ])
  const data = await blobToBase64(blob)
  const written = await Filesystem.writeFile({
    path: filename,
    data,
    directory: Directory.Cache,
    recursive: true
  })

  // 缓存目录里留着一份完整档案（含全部错题与作答）本身就是隐私残留，共享设备上尤甚
  await sweepCache(Filesystem, Directory, filename)
  const removeLater = () => {
    setTimeout(() => {
      Filesystem.deleteFile({ path: filename, directory: Directory.Cache }).catch(() => {})
    }, CACHE_TTL_MS)
  }

  try {
    // 用 files 而不是 url：url 在某些接收方只当"链接文本"，文件根本不会带过去
    await Share.share({
      title: filename,
      files: [written.uri],
      dialogTitle: '保存文件'
    })
  } catch (e) {
    // 用户在分享面板点了取消，不算导出失败；文件同样不该留在缓存里
    if (/cancel/i.test(String(e?.message || ''))) {
      removeLater()
      return 'canceled'
    }
    throw e
  }
  removeLater()
  return 'shared'
}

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
  try {
    // 用 files 而不是 url：url 在某些接收方只当"链接文本"，文件根本不会带过去
    await Share.share({
      title: filename,
      files: [written.uri],
      dialogTitle: '保存文件'
    })
  } catch (e) {
    // 用户在分享面板点了取消，不算导出失败
    if (/cancel/i.test(String(e?.message || ''))) return 'canceled'
    throw e
  }
  return 'shared'
}

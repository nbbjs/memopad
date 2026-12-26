/**
 * 图片压缩（v0.12，开关 imageShrink）
 * ------------------------------------------------------------------
 * 为什么放在浏览器端做：服务端要装 sharp（libsqlite3 已经是 musl 原生模块了，
 * 再加一个大的原生依赖，镜像会从 47MB 涨到 80MB+）。而"用户自己的浏览器"本来就有 canvas，
 * 压缩一次只花几十毫秒，还省上传流量。这是几乎没有代价的优化。
 *
 * 规则：
 *   - GIF 不动（动了就丢帧）
 *   - 小于 300KB 不动（压了也省不了多少，反而多一次重编码损失）
 *   - 最长边超过 1600px 才缩
 *   - 输出 JPEG 质量 0.82；PNG 截图里的文字在这个质量下仍然清楚
 * 万一浏览器不支持 canvas.toBlob（极老的环境），直接返回原文件，不让功能变成故障。
 */
export async function shrinkImage(file: File, maxEdge = 1600, quality = 0.82): Promise<File> {
  try {
    if (!file.type.startsWith('image/') || file.type === 'image/gif') return file
    if (file.size < 300 * 1024) return file

    const bitmap = await createImageBitmap(file)
    const longest = Math.max(bitmap.width, bitmap.height)
    if (longest <= maxEdge) {
      bitmap.close?.()
      return file
    }
    const scale = maxEdge / longest
    const w = Math.round(bitmap.width * scale)
    const h = Math.round(bitmap.height * scale)

    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const g = canvas.getContext('2d')
    if (!g) return file
    g.imageSmoothingQuality = 'high'
    g.drawImage(bitmap, 0, 0, w, h)
    bitmap.close?.()

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (!blob || blob.size >= file.size) return file // 压完更大就别换了
    const name = file.name.replace(/\.[^.]+$/, '') + '.jpg'
    return new File([blob], name, { type: 'image/jpeg' })
  } catch (err) {
    console.warn('[image] 压缩失败，用原图', err)
    return file
  }
}

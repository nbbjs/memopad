/**
 * 测试用的最小 tar.gz 解包（只为断言导出包/备份包里的内容）
 * 服务端自己有 tar 打包（lib/tar.ts）和 untar（restore.ts），但一个是"打"、
 * 一个被 restore 模块的业务依赖缠着；测试里不想 import 半个服务端进来，
 * 就照 tar 规范写这 40 行：512 字节头 + 八进制 size + 全零块结束。
 */
import zlib from 'node:zlib'

export type Entry = { name: string; data: Buffer }

export function untarGz(buf: Buffer): Entry[] {
  const tar = zlib.gunzipSync(buf)
  const out: Entry[] = []
  let p = 0
  while (p + 512 <= tar.length) {
    const header = tar.subarray(p, p + 512)
    // 全零块 = 归档结束
    if (header.every((b) => b === 0)) break
    const name = header.toString('utf8', 0, 100).replace(/\0.*$/, '')
    const sizeStr = header.toString('utf8', 124, 136).replace(/\0.*$/, '').trim()
    const size = sizeStr ? parseInt(sizeStr, 8) : 0
    const type = String.fromCharCode(header[156] || 48)
    const dataStart = p + 512
    const data = tar.subarray(dataStart, dataStart + size)
    if (type === '0' || type === '\0' || type === '') out.push({ name, data: Buffer.from(data) })
    p = dataStart + Math.ceil(size / 512) * 512
  }
  return out
}

/** 别名：导出包/备份包都是 .tar.gz */
export const untar = untarGz

export function namesOf(entries: Entry[]): string[] {
  return entries.map((e) => e.name).sort()
}

export function readText(entries: Entry[], name: string): string {
  const e = entries.find((x) => x.name === name || x.name === './' + name)
  if (!e) throw new Error(`包里的 ${name} 不存在，实际有：${namesOf(entries).join(', ')}`)
  return e.data.toString('utf8')
}

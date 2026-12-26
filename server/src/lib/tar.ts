/**
 * 最小 tar.gz 打包器（v0.21）
 * ------------------------------------------------------------------
 * 为什么自己写：Alpine 运行镜像里不一定有 tar（也刻意不装），
 * 而 ustar 格式只有「512 字节头 + 数据 + 补零」这一种结构，八十行就能写完，
 * 比引一个 npm 依赖多一个供应链风险更划算。
 *
 * 只支持普通文件，不支持目录项——解包端（tar 命令、restore.ts 的 untar）
 * 都能凭路径里的 / 自动建目录。
 */
import zlib from 'node:zlib'

export type TarFile = { name: string; data: Buffer; mtime?: number }

function octal(n: number, len: number): string {
  return n.toString(8).padStart(len - 1, '0') + '\0'
}

function header(name: string, size: number, mtime: number): Buffer {
  const buf = Buffer.alloc(512)
  buf.write(name.slice(0, 99), 0, 'utf-8')
  buf.write(octal(0o644, 8), 100, 'ascii') // mode
  buf.write(octal(0, 8), 108, 'ascii') // uid
  buf.write(octal(0, 8), 116, 'ascii') // gid
  buf.write(octal(size, 12), 124, 'ascii')
  buf.write(octal(mtime, 12), 136, 'ascii')
  buf.write('        ', 148, 'ascii') // checksum 先占 8 个空格
  buf.write('0', 156, 'ascii') // typeflag 普通文件
  buf.write('ustar\0', 257, 'ascii')
  buf.write('00', 263, 'ascii')
  let sum = 0
  for (let i = 0; i < 512; i++) sum += buf[i]
  buf.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii')
  return buf
}

export function tarGz(files: TarFile[], level = 6): Buffer {
  const chunks: Buffer[] = []
  const seen = new Set<string>()
  for (const f of files) {
    // 同名文件只收一份，避免解包端互相覆盖
    const name = f.name.replace(/^\/+/, '')
    if (seen.has(name)) continue
    seen.add(name)
    const mtime = Math.floor((f.mtime ?? Date.now()) / 1000)
    chunks.push(header(name, f.data.length, mtime))
    chunks.push(f.data)
    const pad = (512 - (f.data.length % 512)) % 512
    if (pad) chunks.push(Buffer.alloc(pad))
  }
  chunks.push(Buffer.alloc(1024)) // 两个空块表示结束
  return zlib.gzipSync(Buffer.concat(chunks), { level })
}

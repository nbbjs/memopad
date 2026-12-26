/**
 * 测试用的极小 zip 构造器（store 方式，不压缩）
 * ------------------------------------------------------------------
 * 为什么自己写：要构造**恶意包**（zip slip、符号链接、声明大小撒谎），
 * 用现成压缩库反而挡在前面（它们会自动拒绝非法条目名）。自己拼字节，
 * 想造什么就造什么，测的才是服务端那道闸门本身。
 *
 * 只实现服务端解析器用到的那部分 zip 结构：
 *   local header → 数据 → central directory → EOCD
 */
import zlib from 'node:zlib'

export type ZipInput = {
  name: string
  data?: Buffer | string
  /** 声明的大小。不给 = data.length；给一个更大的值就是"炸弹"（central dir 撒谎） */
  declaredSize?: number
  /** unix 权限位，用来造符号链接：0o120777 */
  mode?: number
  /** 8 = deflate（数据会被真压缩） */
  method?: 0 | 8
}

const table = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[i] = c >>> 0
  }
  return t
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export function makeZip(inputs: ZipInput[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0

  for (const item of inputs) {
    const raw = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data ?? '', 'utf8')
    const method = item.method ?? 0
    const body = method === 8 ? zlib.deflateRawSync(raw) : raw
    const size = item.declaredSize ?? raw.length
    const nameBuf = Buffer.from(item.name, 'utf8')
    const crc = crc32(raw)

    // ---- local file header ----
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)          // version needed
    lh.writeUInt16LE(0x800, 6)       // flags: utf8 名
    lh.writeUInt16LE(method, 8)
    lh.writeUInt16LE(0, 10)          // time
    lh.writeUInt16LE(0, 12)          // date
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(body.length, 18) // compSize
    lh.writeUInt32LE(size, 22)        // uncompressed size（可以撒谎）
    lh.writeUInt16LE(nameBuf.length, 26)
    lh.writeUInt16LE(0, 28)
    locals.push(lh, nameBuf, body)

    // ---- central directory ----
    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE((3 << 8) | 20, 4) // made by unix → extAttr 高位才是 unix mode
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0x800, 8)
    cd.writeUInt16LE(method, 10)
    cd.writeUInt16LE(0, 12)
    cd.writeUInt16LE(0, 14)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(body.length, 20)
    cd.writeUInt32LE(size, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt16LE(0, 30) // extra
    cd.writeUInt16LE(0, 32) // comment
    cd.writeUInt16LE(0, 34) // disk
    cd.writeUInt16LE(0, 36) // internal attr
    cd.writeUInt32LE(((item.mode ?? 0o100644) << 16) >>> 0, 38)
    cd.writeUInt32LE(offset, 42)
    centrals.push(cd, nameBuf)

    offset += lh.length + nameBuf.length + body.length
  }

  const cdBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(inputs.length, 8)
  eocd.writeUInt16LE(inputs.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...locals, cdBuf, eocd])
}

/** 一个最小可用的合法插件包 */
export function goodPluginZip(opts: {
  id?: string
  version?: string
  permissions?: string[]
  extra?: ZipInput[]
  server?: string
  prefix?: string
} = {}): Buffer {
  const id = opts.id ?? 'test-plug'
  const p = opts.prefix ?? ''
  const manifest = {
    id,
    name: `测试插件 ${id}`,
    version: opts.version ?? '1.0.0',
    main: 'ui.js',
    server: 'server.js',
    permissions: opts.permissions ?? ['notes', 'time'],
  }
  const entries: ZipInput[] = [
    { name: `${p}manifest.json`, data: JSON.stringify(manifest, null, 2) },
    { name: `${p}ui.js`, data: 'export default { mount() {} }\n' },
    { name: `${p}server.js`, data: opts.server ?? 'module.exports = { onCall() { return { ok: true } } }\n' },
    ...(opts.extra ?? []).map((e) => ({ ...e, name: p + e.name })),
  ]
  return makeZip(entries)
}

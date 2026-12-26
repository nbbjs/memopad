#!/usr/bin/env node
/**
 * 安全回归（2.3.9 起）
 * ------------------------------------------------------------------
 * 为什么单独一个脚本：这些都是"响应头 / 跨源 / 鉴权状态码"级别的断言，
 * 跑一次 3 秒，不需要拉浏览器。放进 e2e 会拖慢 10 分钟的主流程。
 *
 * 用法：
 *   BASE=http://127.0.0.1:3000/ node tools/check-security.mjs
 *   （服务必须先起来）
 *
 * 覆盖的回归点：
 *   1) 三个基础安全头还在（nosniff / X-Frame-Options / Referrer-Policy）
 *   2) 外部 Origin 不被 CORS 回显（2.3.9 前是 cors() 全反射）
 *   3) 同源 Origin 仍放行（别把前端自己的请求也挡了）
 *   4) 非 public 插件：无 token / 错 token 都 401
 *   5) /files/p/<不存在>：404，且不能是 "public" 缓存语义
 */
const BASE = (process.env.BASE || 'http://127.0.0.1:3000/').replace(/\/?$/, '/')

let pass = 0
let fail = 0

function ok(name, detail = '') {
  pass += 1
  console.log(`✓ ${name}${detail ? `  —— ${detail}` : ''}`)
}

function bad(name, detail = '') {
  fail += 1
  console.log(`✗ ${name}${detail ? `  —— ${detail}` : ''}`)
}

async function head(path, headers = {}) {
  const res = await fetch(BASE + path.replace(/^\//, ''), { headers, redirect: 'manual' })
  // 不读 body，但要让连接释放
  try { await res.arrayBuffer() } catch { /* 忽略 */ }
  return res
}

// 1) 安全头
{
  const res = await head('api/health')
  const need = ['x-content-type-options', 'x-frame-options', 'referrer-policy']
  const missing = need.filter((h) => !res.headers.get(h))
  if (missing.length === 0) ok('基础安全头齐全', need.join(' / '))
  else bad('基础安全头缺失', missing.join(', '))
}

// 2) 外部 Origin 不回显
{
  const res = await head('api/health', { Origin: 'https://evil.example' })
  const acao = res.headers.get('access-control-allow-origin')
  if (!acao) ok('外部 Origin 未被 CORS 放行')
  else bad('外部 Origin 被回显了', acao)
}

// 3) 同源 Origin 仍放行
{
  const origin = new URL(BASE).origin
  const res = await head('api/health', { Origin: origin })
  const acao = res.headers.get('access-control-allow-origin')
  if (acao === origin) ok('同源 Origin 正常放行')
  else bad('同源 Origin 被挡了', String(acao))
}

// 4) 插件路由鉴权
// 直接打 note-vault（带 server.js 且非 public）：未登录时拿不到插件列表，
// 所以不用 /api/plugins 反查，固定探这一个；404 = 这台上没装它，跳过即可。
{
  const probe = 'x/note-vault/anything'
  const noToken = await head(probe)
  if (noToken.status === 404) {
    console.log('· 跳过插件鉴权：note-vault 未安装')
  } else {
    if (noToken.status === 401) ok('插件路由：无 token 拒绝')
    else bad('插件路由：无 token 没被拒', String(noToken.status))

    const wrong = await head(`${probe}?token=deadbeefdeadbeefdeadbeefdeadbeef`)
    if (wrong.status === 401) ok('插件路由：错 token 拒绝')
    else bad('插件路由：错 token 没被拒', String(wrong.status))
  }
}

// 5) /files/p 的缓存语义
{
  const res = await head('files/p/00000000-0000-0000-0000-000000000000')
  if (res.status === 404) ok('/files/p 不存在的 id 返回 404')
  else bad('/files/p 不存在的 id 不是 404', String(res.status))

  const cc = res.headers.get('cache-control') || ''
  if (!/\bpublic\b/.test(cc)) ok('/files/p 响应不是 public 缓存', cc || '(无 Cache-Control)')
  else bad('/files/p 仍标注 public 缓存', cc)
}

console.log(`\n=== 汇总 ===\n${pass + fail} 项，失败 ${fail} 项`)
process.exit(fail ? 1 : 0)

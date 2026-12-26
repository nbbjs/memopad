/**
 * token 三处一致性自检（v1.1.0）
 * ------------------------------------------------------------------
 * 同一套默认配色现在写在三个地方，任何一处改字都可能悄悄漂移：
 *   1. server/themes/default.json      —— 运行时真正下发的主题包
 *   2. web/src/styles/app.css :root    —— 首屏脚本没跑成时的 CSS 兜底
 *   3. web/src/theme.ts FALLBACK_TOKENS —— 接口挂了、缓存空时的 JS 兜底
 *
 * 这个脚本把三份的 light/dark 逐 token 比一遍，不一致就报出来并 exit 1。
 * 打包前跑一次，就不会再出现"改了一处忘另一处"。
 *
 * 跑法：node tools/check-tokens.mjs
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const md = readFileSync(join(ROOT, 'tools/make-themes.mjs'), 'utf8')
const keys = [...md.matchAll(/^\s*'([a-z0-9-]+)',?$/gm)].map((m) => m[1])
const TOKEN_KEYS = md.match(/const TOKEN_KEYS = \[([\s\S]*?)\]/)[1]
  .match(/'[a-z0-9-]+'/g).map((x) => x.slice(1, -1))

const pack = JSON.parse(readFileSync(join(ROOT, 'server/themes/default.json'), 'utf8'))

// CSS :root
const css = readFileSync(join(ROOT, 'web/src/styles/app.css'), 'utf8')
const rootBlock = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')))
const cssVars = {}
for (const m of rootBlock.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) cssVars[m[1]] = m[2].trim()

// theme.ts FALLBACK_TOKENS
const ts = readFileSync(join(ROOT, 'web/src/theme.ts'), 'utf8')
const fb = {}
const fbStart = ts.indexOf('export const FALLBACK_TOKENS')
const fbSrc = ts.slice(fbStart, ts.indexOf('\n}\n', fbStart))
let which = null
for (const line of fbSrc.split('\n')) {
  if (/^\s*light:\s*\{/.test(line)) { which = 'light'; continue }
  if (/^\s*dark:\s*\{/.test(line)) { which = 'dark'; continue }
  for (const m of line.matchAll(/'([a-z0-9-]+)':\s*'([^']*)'/g)) {
    if (which) fb[`${which}.${m[1]}`] = m[2]
  }
}

let bad = 0
const norm = (v) => String(v).trim().toLowerCase().replace(/\s+/g, ' ')

for (const mode of ['light', 'dark']) {
  for (const k of TOKEN_KEYS) {
    const fromPack = pack.tokens[mode]?.[k]
    if (fromPack === undefined) { console.log(`✗ default.json 缺 ${mode}.${k}`); bad++; continue }
    // CSS 只有一份，和 light 比
    if (mode === 'light') {
      const v = cssVars[k]
      if (v === undefined) { console.log(`✗ app.css :root 缺 --${k}`); bad++ }
      else if (norm(v) !== norm(fromPack)) { console.log(`✗ --${k}: css=${v}  json=${fromPack}`); bad++ }
    }
    const f = fb[`${mode}.${k}`]
    if (f === undefined) { console.log(`✗ theme.ts FALLBACK 缺 ${mode}.${k}`); bad++ }
    else if (norm(f) !== norm(fromPack)) { console.log(`✗ FALLBACK ${mode}.${k}: ts=${f}  json=${fromPack}`); bad++ }
  }
}

console.log(`\n检查 ${TOKEN_KEYS.length} 个 token × 2 组，${bad ? bad + ' 处不一致' : '三处完全一致 ✓'}`)
if (bad) process.exitCode = 1

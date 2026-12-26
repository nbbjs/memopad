/* 极简 Service Worker（v0.19.0 改）
   - 数据请求（/api）永远走网络，绝不缓存，避免看到旧数据
   - **HTML 导航请求改成 network-first**：这一条是 v0.19 修的坑。
     以前 HTML 走缓存优先（stale-while-revalidate），升级后会出现：
       旧 index.html（缓存）→ 引用已删除的旧 hash JS → 404 → SPA 回落到 index.html
       → 浏览器拿到 text/html 的 JS → 整页白屏。
     现在先取网络，拿不到（真离线）才回退缓存，升级即时生效。
   - 带 hash 的静态资源仍然缓存优先：文件名带内容指纹，内容变了名字就变，不会读错
*/
const CACHE = 'memopad-v2311' // 每次发版升一版：让旧 SW 的壳缓存整体作废，避免离线时拿到过期 HTML

/**
 * v2.2.0 统一网关：应用可能挂在 /app/memopad/ 下，也可能直连根路径。
 * SW 以前把 '/'、'/api/' 全写死了，挂到前缀下就全指错地方
 * （典型症状：离线壳永远拉不到、接口被当成静态资源缓存起来）。
 * 这里统一从 SW 自己的地址推出根：/app/memopad/sw.js → ROOT = /app/memopad/
 */
const ROOT = new URL('./', self.location.href).pathname
const API = ROOT + 'api/'
/** 只有这些扩展名的响应才进离线缓存（2.3.9）：插件整页 HTML、博客页含隐私，不该留在离线缓存里 */
const CACHEABLE = /\.(?:js|css|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|json|webmanifest)$/i

const SHELL = [ROOT, ROOT + 'manifest.webmanifest', ROOT + 'favicon.ico', ROOT + 'icon.svg', ROOT + 'icon-32.png', ROOT + 'icon-192.png', ROOT + 'icon-512.png', ROOT + 'icon-192-maskable.png', ROOT + 'icon-512-maskable.png', ROOT + 'apple-touch-icon-180.png']

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}))
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  )
  self.clients.claim()
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== location.origin) return
  if (url.pathname.startsWith(API)) return // 数据永远走网络（不能缓存，否则看到的是旧数据）

  // 页面导航 / HTML：网络优先，离线才用缓存
  const isDoc = request.mode === 'navigate'
    || url.pathname === ROOT
    || url.pathname === ROOT.slice(0, -1)
    || url.pathname.endsWith('.html')
  if (isDoc) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone()
            caches.open(CACHE).then((c) => c.put(request, copy)).catch(() => {})
          }
          return res
        })
        .catch(() => caches.match(request).then((c) => c || caches.match(ROOT))),
    )
    return
  }

  // 带指纹的静态资源：缓存优先 + 后台更新
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((res) => {
          if (res.ok && CACHEABLE.test(url.pathname)) caches.open(CACHE).then((c) => c.put(request, res.clone()))
          return res
        })
        .catch(() => cached)
      return cached || network
    }),
  )
})

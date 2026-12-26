import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  /**
   * v2.2.0 统一网关：飞牛把应用挂在 /app/memopad/ 下，本应用也要能用
   * NAS-IP:3080 直连，同一份产物要两边都对。
   * 用 './' 让产物里全部是相对地址（./assets/xx.js、./icon-192.png），
   * 浏览器按当前文档地址解析，挂在哪一层都对。
   * 注意：千万不能写成 '/app/memopad/' —— 那样直连部署会整页白屏。
   */
  base: './',
  plugins: [react()],
  server: {
    port: 5180,
    // 开发时把接口代理到后端，避免跨域
    proxy: { '/api': 'http://127.0.0.1:3000' },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    // v0.9：原来是单个 1.2MB 的 chunk，首屏要把编辑器一起下载完。
    // 按"会不会马上用到"切开：react 常驻，编辑器/多语言独立成块，首屏只拉壳。
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          if (id.includes('@tiptap') || id.includes('prosemirror')) return 'editor'
          if (id.includes('i18next') || id.includes('react-i18next')) return 'i18n'
          if (id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) return 'react'
          return 'vendor'
        },
      },
    },
    chunkSizeWarningLimit: 700,
  },
})

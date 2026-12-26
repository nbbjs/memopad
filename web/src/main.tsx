import React from 'react'
import { createRoot } from 'react-dom/client'
import './i18n'
import './styles/app.css'
import App from './App'
import { here, PREFIX } from './lib/base'

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

// PWA：离线打开时用缓存的壳，联网后自动更新
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(here('/sw.js'), { scope: PREFIX + '/' }).catch(() => {})
  })
}

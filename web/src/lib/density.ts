/**
 * 卡片密度（v2.0）
 * ------------------------------------------------------------------
 * 为什么做成"用户可选三档"而不是自动判断：
 *   - 便签墙上有长文、有图，有人要"一屏看 12 条"，有人要"一屏看 3 条大图"；
 *   - 屏幕尺寸换不出这个答案（同一个手机，整理时和浏览时想要的不一样）。
 * 存 localStorage、写到 <html data-density>，样式全在 v2.css 里按属性选择器覆盖，
 * 不碰 React 状态：改完立刻生效，也不用为它加一层 context。
 */
export type Density = 'compact' | 'comfortable' | 'large'

const KEY = 'memopad.density'

export const DENSITY_LABEL: Record<Density, string> = {
  compact: '紧凑',
  comfortable: '舒适',
  large: '大图',
}

export function getDensity(): Density {
  try {
    const v = localStorage.getItem(KEY)
    if (v === 'compact' || v === 'comfortable' || v === 'large') return v
  } catch {}
  return 'comfortable'
}

export function applyDensity(d: Density) {
  document.documentElement.dataset.density = d
  try { localStorage.setItem(KEY, d) } catch {}
}

/** 启动时调一次：首屏渲染前就把属性挂上，避免加载完才"缩一下" */
export function initDensity() {
  applyDensity(getDensity())
}

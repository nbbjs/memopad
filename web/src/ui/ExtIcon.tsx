/**
 * 扩展面板图标（v2.2.7）
 * ------------------------------------------------------------------
 * 插件在 manifest / ui.js 里只给一个 emoji（🗂 🔒 🎯 …），内核直接渲染有两个毛病：
 *   1. emoji 是彩色位图，和界面里全套线条 SVG 不是一种语言，放一起像贴纸；
 *   2. emoji 只有 1em，比旁边 13px 的字还小，远看是一团彩点。
 * 这里把用到的 emoji 映射成 20px 的内联线条图标（stroke 用 currentColor，
 * 自动跟随主题色）。没覆盖到的（用户自装插件给的任意字符）原样放大显示，
 * 不因为"没登记"就丢图标。
 */
const PATHS: Record<string, string[]> = {
  folder: ['M3 7.5A2 2 0 0 1 5 5.5h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  trash: ['M4 7h16', 'M9.5 7V5h5v2', 'M6.5 7l1 12h9l1-12', 'M10 11v5', 'M14 11v5'],
  lock: ['M6 11h12v9H6z', 'M9 11V8a3 3 0 0 1 6 0v3'],
  file: ['M7 3h7l5 5v13H7z', 'M14 3v5h5', 'M10 13h6', 'M10 17h4'],
  down: ['M12 4v11', 'M7 11l5 5 5-5', 'M5 20h14'],
  target: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z'],
  clock: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 7.5V12l3 2'],
  message: ['M4 5h16v11H9l-5 4z'],
  book: ['M4 19.5A2.5 2.5 0 0 1 6.5 17H20', 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z'],
  puzzle: ['M4 4h7v7H4z', 'M13 4h7v7h-7z', 'M4 13h7v7H4z', 'M13 13h7v7h-7z'],
  compass: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M15.5 8.5l-2.2 5.2-5.3 1.8 2.2-5.2z'],
  zap: ['M13 3 5 14h6l-1 7 8-11h-6z'],
  newspaper: ['M5 4h14v16H5z', 'M9 8h6', 'M9 12h6', 'M9 16h4'],
  calendar: ['M4 6h16v14H4z', 'M8 3v4', 'M16 3v4', 'M4 10h16'],
}

/** 插件给的那个字符 → 上面某张图 */
const ALIAS: Record<string, string> = {
  '🗂': 'folder', '📁': 'folder', '🗃': 'folder',
  '🗑': 'trash', '🚮': 'trash',
  '🔒': 'lock', '🔐': 'lock', '🔑': 'lock',
  '📄': 'file', '📝': 'file', '📃': 'file',
  '📰': 'newspaper',
  '⬇': 'down', '📥': 'down', '⬇️': 'down',
  '🎯': 'target',
  '🕒': 'clock', '⏰': 'clock', '🕐': 'clock',
  '💬': 'message', '💭': 'message',
  '📚': 'book', '📖': 'book',
  '🧩': 'puzzle',
  '👋': 'zap', '⚡': 'zap',
  '📅': 'calendar', '🗓': 'calendar',
  '🧭': 'compass', '🌐': 'compass',
}

type Props = {
  /** 插件给的 icon 字段，可能是 emoji，也可能直接是上面的图名 */
  name?: string
  size?: number
}

export default function ExtIcon({ name, size = 20 }: Props) {
  const key = name ? (ALIAS[name.trim()] || (PATHS[name.trim()] ? name.trim() : '')) : ''
  const d = key ? PATHS[key] : null
  if (!d) {
    // 没登记的字符：保留原样，但统一按"图"的尺寸撑起来，别比字还小
    return <span className="ext-emoji" aria-hidden>{name || '•'}</span>
  }
  return (
    <svg
      className="ext-svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {d.map((p) => <path key={p} d={p} />)}
    </svg>
  )
}

/**
 * 登录 / 注册 / 首次建号（v2.3.0 重做）
 * ------------------------------------------------------------------
 * 只在"多用户"开关打开时出现，单人模式下这个组件根本不会挂载。
 *
 * 四个状态：
 *   needsBootstrap  库里还没有任何账号 → 先建管理员（不显示页签）
 *   login           正常登录
 *   register        自助注册（服务端 allowRegister 关着时这个页签不出现）
 *   bootstrap       首次建号成功即进入
 *
 * 设计口径跟主界面一致：冷白底、18px 圆角卡、44px 控件、描边 1px；
 * 手机竖屏优先（整屏居中，卡片最大 360），桌面端同款只是两侧留白更多。
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api'
import i18n, { LANGS } from '../i18n'
import { here } from '../lib/base'

type Props = {
  needsBootstrap: boolean
  /** 服务端 /api/auth/me 里的 allowRegister；老版本没有这个字段时按 false */
  allowRegister?: boolean
  onDone: () => void
}

type Mode = 'login' | 'register'

export default function AuthGate({ needsBootstrap, allowRegister = false, onDone }: Props) {
  const { t } = useTranslation()
  const [mode, setMode] = useState<Mode>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [showPw, setShowPw] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const registering = !needsBootstrap && mode === 'register'

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setError('')
    if (registering && password !== confirm) {
      setError(t("两次输入的口令不一样"))
      return
    }
    setBusy(true)
    try {
      if (needsBootstrap) await api.bootstrap(username.trim(), password)
      else if (registering) await api.register(username.trim(), password)
      else await api.login(username.trim(), password)
      onDone()
    } catch (err) {
      // 服务端把"口令不对""太频繁"这些原因都写在正文里，这里原样透出来
      const msg = (err as Error).message.replace(/^\d{3}\s*/, '') || t("登录失败")
      setError(msg)
    } finally {
      setBusy(false)
    }
  }

  function switchMode(next: Mode) {
    setMode(next)
    setError('')
    setConfirm('')
    setPassword('')
  }

  const title = needsBootstrap ? t("第一次使用") : registering ? t('注册 MemoPad') : t('登录 MemoPad')
  const sub = needsBootstrap
    ? t("先建一个管理员账号。这台机器上原有的便签会自动搬进这个账号。")
    : registering
      ? t("注册后就是一个独立的便签库，别人看不到你的内容。")
      : t("每个人只能看到自己的便签。")

  return (
    <div className="auth-page">
      <div className="auth-wrap">
        {/* 品牌区：图标就是桌面那个，用户一眼能认出来 */}
        <div className="auth-brand">
          <img className="auth-logo" src={here('/icon-192.png')} alt="" />
          <div className="auth-brand-text">
            <strong>MemoPad</strong>
            <span>{t("便签 · 只在这台机器上")}</span>
          </div>
        </div>

        <form className="auth-card" onSubmit={submit}>
          {!needsBootstrap && allowRegister && (
            <div className="auth-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'login'}
                className={mode === 'login' ? 'on' : ''}
                onClick={() => switchMode('login')}
              >{t("登录")}</button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'register'}
                className={mode === 'register' ? 'on' : ''}
                onClick={() => switchMode('register')}
              >{t("注册")}</button>
            </div>
          )}

          <div className="auth-head">
            <h1>{title}</h1>
            <p>{sub}</p>
          </div>

          <label className="auth-field">
            <span>{t("用户名")}</span>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
              autoComplete="username"
              spellCheck={false}
              placeholder={needsBootstrap || registering ? t("给自己起个名字") : ''}
            />
          </label>

          <label className="auth-field">
            <span>{t("口令")}</span>
            <div className="auth-pw">
              <input
                type={showPw ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={needsBootstrap || registering ? 'new-password' : 'current-password'}
                placeholder={needsBootstrap || registering ? t("至少 6 位，别用纯数字") : ''}
              />
              <button
                type="button"
                className="auth-eye"
                onClick={() => setShowPw((v) => !v)}
                aria-label={showPw ? t("隐藏口令") : t("显示口令")}
                title={showPw ? t("隐藏口令") : t("显示口令")}
              >{showPw ? '🙈' : '👁'}</button>
            </div>
          </label>

          {registering && (
            <label className="auth-field">
              <span>{t("再输一次口令")}</span>
              <input
                type={showPw ? 'text' : 'password'}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                autoComplete="new-password"
              />
            </label>
          )}

          {error && <p className="auth-error" role="alert">{error}</p>}

          <button className="primary-btn auth-submit" type="submit" disabled={busy}>
            {busy ? '…' : needsBootstrap ? t("创建并进入") : registering ? t("注册并进入") : t("登录")}
          </button>

          <p className="auth-foot">
            便签存在这台 NAS 上，不上传任何地方。
            {!needsBootstrap && !allowRegister && t(" 新账号请找管理员开。")}
          </p>
        </form>

        {/* 语言切换：登录页也得能切，否则英文用户连按钮都看不懂 */}
        <div className="auth-lang">
          {/* v2.3.1：语言表来自 locales/，新增语言自动出现在这里 */}
          {LANGS.map(({ code, label }, i) => (
            <span key={code}>
              {i > 0 && <span>·</span>}
              <button
                type="button"
                className={i18n.language === code ? 'on' : ''}
                onClick={() => { void i18n.changeLanguage(code); localStorage.setItem('memopad.lang', code) }}
              >{label}</button>
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

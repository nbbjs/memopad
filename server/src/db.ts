/**
 * 数据库层
 * ------------------------------------------------------------------
 * - 单文件 SQLite，整个库可以随目录一起备份/迁移
 * - 全文检索用 FTS5 + trigram 分词器：对中文按三字符切片，比默认分词更适合中文子串搜索
 * - 所有时间统一存 ISO 字符串（UTC），展示时前端本地化
 *
 * 迁移机制（v0.2 新增）
 *   用 PRAGMA user_version 记录版本号，按顺序执行 MIGRATIONS 里未执行的步骤。
 *   每一步必须幂等可重入：判断列/索引是否已存在再加，不要假设从空库开始。
 *   旧库升级时不删不改已有数据，只做加法。
 */
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'

// 数据目录：容器里挂 /data，本地开发落在 ./data
export const DATA_DIR = process.env.MEMOPAD_DATA || path.resolve(process.cwd(), 'data')
export const ATTACH_DIR = path.join(DATA_DIR, 'attachments')

/**
 * 多用户的数据隔离方式（v0.8）：**每人一个库文件**，不是给每张表加 owner_id。
 *
 * 为什么这么选：
 *   1) 加 owner_id 要改掉每一条 SQL，漏一处就是数据串号；一人一库漏不掉——没有别人的数据可漏。
 *   2) 备份/导出/迁移天然按用户切开，用户想搬走自己的数据就是拷一个文件。
 *   3) 单人模式完全不变：owner 为 null 时还是原来那个 data/memopad.db。
 * 代价：
 *   - 跨用户统计做不了（现在也不需要，将来真需要再写脚本汇总）；
 *   - 每个人一份 schema，迁移会在各自的库上各跑一遍（迁移本来就是幂等的）。
 */
const ownerStorage = new AsyncLocalStorage<string | null>()

/** 在"某个用户"的身份下执行一段代码；请求进来时由中间件设置 */
export function runAsOwner<T>(owner: string | null, fn: () => T): T {
  return ownerStorage.run(owner, fn)
}

/** 当前上下文里的用户；null = 单人模式 / 系统任务（cron、启动自检） */
export function currentOwner(): string | null {
  return ownerStorage.getStore() ?? null
}

const dbCache = new Map<string, Database.Database>()

function dbPathFor(owner: string | null): string {
  if (!owner) return path.join(DATA_DIR, 'memopad.db')
  const dir = path.join(DATA_DIR, 'users', owner)
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, 'memopad.db')
}

function openDb(file: string): Database.Database {
  const d = new Database(file)
  d.pragma('journal_mode = WAL') // 读写并发更稳，断电后恢复能力更好
  d.pragma('foreign_keys = ON')
  initSchema(d)
  migrate(d)
  return d
}

/** 当前身份对应的库（单人模式 = data/memopad.db，多用户 = data/users/<id>/memopad.db） */
export function getDb(): Database.Database {
  const owner = currentOwner()
  const key = owner || '__main__'
  const hit = dbCache.get(key)
  if (hit) return hit
  fs.mkdirSync(ATTACH_DIR, { recursive: true })
  const d = openDb(dbPathFor(owner))
  dbCache.set(key, d)
  return d
}

/** 系统库：只放账号与会话。永远指向主库，不受当前身份影响。 */
export function getMainDb(): Database.Database {
  fs.mkdirSync(ATTACH_DIR, { recursive: true })
  const hit = dbCache.get('__main__')
  if (hit) return hit
  const d = openDb(path.join(DATA_DIR, 'memopad.db'))
  dbCache.set('__main__', d)
  return d
}

/** 基础表：只有 v0 的形态，之后所有变化都走 MIGRATIONS */
function initSchema(d: Database.Database) {
  d.exec(`
    CREATE TABLE IF NOT EXISTS notes (
      id           TEXT PRIMARY KEY,
      title        TEXT NOT NULL DEFAULT '',
      content      TEXT NOT NULL DEFAULT '',   -- HTML
      content_text TEXT NOT NULL DEFAULT '',   -- 纯文本，供检索与摘要
      color        TEXT NOT NULL DEFAULT 'default',
      pinned       INTEGER NOT NULL DEFAULT 0,
      archived     INTEGER NOT NULL DEFAULT 0,
      deleted_at   TEXT,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notes_list ON notes(archived, deleted_at, pinned, updated_at);

    CREATE TABLE IF NOT EXISTS attachments (
      id         TEXT PRIMARY KEY,
      note_id    TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      filename   TEXT NOT NULL,
      mime       TEXT NOT NULL,
      size       INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS plugin_state (
      id         TEXT PRIMARY KEY,
      enabled    INTEGER NOT NULL DEFAULT 0,
      settings   TEXT NOT NULL DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS plugin_kv (
      plugin_id TEXT NOT NULL,
      key       TEXT NOT NULL,
      value     TEXT NOT NULL,
      PRIMARY KEY (plugin_id, key)
    );
  `)

  // 外部内容表：FTS 不重复存正文，靠触发器与 notes 同步
  // trigram 要求 SQLite >= 3.34，better-sqlite3 内置版本满足
  try {
    d.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
        title, content_text,
        content='notes', content_rowid='rowid',
        tokenize='trigram'
      );

      CREATE TRIGGER IF NOT EXISTS notes_ai AFTER INSERT ON notes BEGIN
        INSERT INTO notes_fts(rowid, title, content_text)
        VALUES (new.rowid, new.title, new.content_text);
      END;

      CREATE TRIGGER IF NOT EXISTS notes_ad AFTER DELETE ON notes BEGIN
        INSERT INTO notes_fts(notes_fts, rowid, title, content_text)
        VALUES ('delete', old.rowid, old.title, old.content_text);
      END;

      CREATE TRIGGER IF NOT EXISTS notes_au AFTER UPDATE ON notes BEGIN
        INSERT INTO notes_fts(notes_fts, rowid, title, content_text)
        VALUES ('delete', old.rowid, old.title, old.content_text);
        INSERT INTO notes_fts(rowid, title, content_text)
        VALUES (new.rowid, new.title, new.content_text);
      END;
    `)
  } catch (err) {
    // 某些编译版本可能不带 trigram，退化为 LIKE 搜索，不影响主流程
    console.warn('[db] FTS5 trigram 不可用，搜索将退化为 LIKE:', (err as Error).message)
  }
}

/** 列是否已存在（迁移里判断用） */
function hasColumn(d: Database.Database, table: string, column: string): boolean {
  return (d.pragma(`table_info(${table})`) as Array<{ name: string }>).some((c) => c.name === column)
}

/**
 * 迁移列表：只增不改。
 * 新加一步就 push 到数组末尾，不要修改已发布的步骤（用户库里可能已经执行过）。
 */
const MIGRATIONS: Array<{ name: string; up: (d: Database.Database) => void }> = [
  {
    // 1: 给便签加上"类型"和"插件自定义元数据"
    name: 'notes.meta + notes.type',
    up: (d) => {
      if (!hasColumn(d, 'notes', 'type')) {
        d.exec(`ALTER TABLE notes ADD COLUMN type TEXT NOT NULL DEFAULT 'note'`)
      }
      if (!hasColumn(d, 'notes', 'meta')) {
        d.exec(`ALTER TABLE notes ADD COLUMN meta TEXT NOT NULL DEFAULT '{}'`)
      }
      d.exec(`CREATE INDEX IF NOT EXISTS idx_notes_type ON notes(type, updated_at)`)
    },
  },
  {
    // 2: 插件对外路由的访问令牌（默认不开公开，必须带 token）
    name: 'plugin_state.token',
    up: (d) => {
      if (!hasColumn(d, 'plugin_state', 'token')) {
        d.exec(`ALTER TABLE plugin_state ADD COLUMN token TEXT`)
      }
    },
  },
  {
    // 3: 插件事件日志（调试与"最近活动"面板用，由代码裁剪保留最近 1000 条）
    name: 'plugin_event_log',
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS plugin_event_log (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          plugin_id  TEXT NOT NULL,
          event      TEXT NOT NULL,
          payload    TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_plugin_event_created ON plugin_event_log(created_at);
      `)
      if (!hasColumn(d, 'plugin_state', 'on_install_done')) {
        d.exec(`ALTER TABLE plugin_state ADD COLUMN on_install_done INTEGER NOT NULL DEFAULT 0`)
      }
    },
  },
  {
    // 4: 插件私有文件（附件表只管便签图片，插件要存自己的文件得有自己的表）
    name: 'plugin_files',
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS plugin_files (
          id         TEXT PRIMARY KEY,
          plugin_id  TEXT NOT NULL,
          note_id    TEXT,
          filename   TEXT NOT NULL,
          mime       TEXT NOT NULL,
          size       INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_plugin_files_owner ON plugin_files(plugin_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_plugin_files_note ON plugin_files(note_id);
      `)
    },
  },
  {
    // 5: 标签系统（v0.5）
    // 为什么用两张表而不是 notes.tags 存 JSON：
    //   1) 标签要能改名、能删，存 JSON 就得全表扫；
    //   2) 要按标签过滤列表，join 能走索引，比 LIKE '%"tag"%' 靠谱。
    name: 'tags + note_tags',
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS tags (
          id         TEXT PRIMARY KEY,
          name       TEXT NOT NULL,
          color      TEXT NOT NULL DEFAULT 'default',
          created_at TEXT NOT NULL
        );
        -- 名字唯一且大小写不敏感：MemoPad 和 memopad 应该是同一个标签
        CREATE UNIQUE INDEX IF NOT EXISTS idx_tags_name ON tags(name COLLATE NOCASE);
        CREATE TABLE IF NOT EXISTS note_tags (
          note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          tag_id  TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
          PRIMARY KEY (note_id, tag_id)
        );
        CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag_id, note_id);
      `)
    },
  },
  {
    // 6: 功能开关 + 标签排序（v0.7）
    // 为什么开关要落库：
    //   1) 开关是"用户的决定"，浏览器换设备还得生效；
    //   2) 插件也要能读（比如插件想知道用户有没有开撤销栈），内存变量活不过重启。
    // 为什么排序单独一列而不是 order 表：
    //   标签数量是几十级，一列整数足够，多一张表只多一次 join。
    name: 'flags + tag order',
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS app_settings (
          key        TEXT PRIMARY KEY,
          value      TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `)
      if (!hasColumn(d, 'tags', 'sort_order')) {
        d.exec(`ALTER TABLE tags ADD COLUMN sort_order INTEGER`)
      }
    },
  },
  {
    // 7: 账号与会话（v0.8）
    // 只建在主库：用户数据在各自的库里，主库只当"户口本"。
    name: 'users + sessions',
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id            TEXT PRIMARY KEY,
          username      TEXT NOT NULL,
          pass_hash     TEXT NOT NULL,   -- scrypt: salt:hash
          role          TEXT NOT NULL DEFAULT 'user',
          created_at    TEXT NOT NULL,
          last_login_at TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_name ON users(username COLLATE NOCASE);
        CREATE TABLE IF NOT EXISTS sessions (
          token      TEXT PRIMARY KEY,
          user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      `)
    },
  },
  {
    // 8: 分享链接（v0.9）
    // 为什么放主库：公开访问时没有"当前用户"，得先凭 slug 找到主人，再进他的库取内容。
    //   如果分享记录也放用户的库，就得把所有库扫一遍才能定位一条链接。
    // owner_id = '' 表示单人模式（数据在主库）。
    name: 'shares',
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS shares (
          slug       TEXT PRIMARY KEY,
          owner_id   TEXT NOT NULL DEFAULT '',
          kind       TEXT NOT NULL,            -- note | tag
          target_id  TEXT NOT NULL,            -- note.id 或标签名
          created_at TEXT NOT NULL,
          expires_at TEXT,                     -- null = 永久
          views      INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_shares_owner ON shares(owner_id, created_at);
      `)
    },
  },
  {
    // 9: 分享扩展（v0.10）：站点、附件、标题、口令
    // 这一迁移在"每个用户的库"上也会跑一遍，所以先判断 shares 表在不在——
    // 用户库里没有 shares（它只在主库），这时直接跳过，不能报错。
    name: 'shares.title/payload/口令',
    up: (d) => {
      const has = d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shares'").get()
      if (!has) return
      const cols: Array<[string, string]> = [
        ['title', 'TEXT'],
        ['payload', 'TEXT'],
        ['pass_hash', 'TEXT'],
        ['pass_salt', 'TEXT'],
      ]
      for (const [col, type] of cols) {
        if (!hasColumn(d, 'shares', col)) d.exec(`ALTER TABLE shares ADD COLUMN ${col} ${type}`)
      }
    },
  },
  {
    // 10: 双链（v0.14）：谁引用了谁。只用两个 id + 时间，不存标题——
    // 标题会改，id 不会；显示的时候 JOIN 回 notes 拿最新标题。
    name: 'note_links',
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS note_links (
          src_id     TEXT NOT NULL,
          dst_id     TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (src_id, dst_id)
        );
        CREATE INDEX IF NOT EXISTS idx_note_links_dst ON note_links(dst_id);
      `)
    },
  },
  {
    // 11: 附件缩略图（v2.0）
    // 只加一列存"缩略图文件名"，不建新表：缩略图永远依附于原图，
    // 一对一是它的全部语义，多一张表只会多一处忘记同步的地方。
    // 老数据（v2.0 之前上传的图）这一列是 NULL，由回填任务补。
    name: 'attachment_thumbs',
    up: (d) => {
      if (!hasColumn(d, 'attachments', 'thumb')) {
        d.exec('ALTER TABLE attachments ADD COLUMN thumb TEXT')
      }
    },
  },
  {
    // 12: 隐藏标记（v2.2.6）
    // 保险箱上锁后，那条便签还在库里（密文+占位正文），但主页不该再出现
    // 「🔒 保险箱 02」。以前靠占位便签当"入口"，用户看着就是一堆脏数据。
    // 现在给它一个 hidden 标记：列表/搜索/归档/回收站全部不返回，插件按 id 仍可读写。
    // 顺带把存量的占位便签一次性收进去（正文里有 data-vault-note 标记的那些）。
    name: 'note_hidden',
    up: (d) => {
      if (!hasColumn(d, 'notes', 'hidden')) {
        d.exec('ALTER TABLE notes ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0')
      }
      d.exec("UPDATE notes SET hidden = 1 WHERE content LIKE '%data-vault-note%'")
    },
  },
  // 2.2.7：迁移 12 的条件太窄，只认新版插件的 data-vault-note 标记。
  // 更早版本生成的占位便签正文是「🔒 已加密（保险箱 02）／打开「扩展 → 便签加密」查看」这种纯文字，
  // 一条都没被收进去 —— 用户升级后主页上那张卡还在，等于这个改动没生效。
  {
    name: 'vault_placeholder_hidden',
    up: (d) => {
      d.exec(
        "UPDATE notes SET hidden = 1 WHERE content LIKE '%data-vault-note%'" +
        " OR (title LIKE '%保险箱%' AND content LIKE '%已加密%')",
      )
    },
  },
]

/** 当前 schema 版本 = 迁移条数，health 接口会暴露出去便于排障 */
export const SCHEMA_VERSION = MIGRATIONS.length

function migrate(d: Database.Database) {
  const current = d.pragma('user_version', { simple: true }) as number
  if (current >= MIGRATIONS.length) return

  for (let i = current; i < MIGRATIONS.length; i++) {
    const m = MIGRATIONS[i]
    const tx = d.transaction(() => {
      m.up(d)
      d.pragma(`user_version = ${i + 1}`)
    })
    try {
      tx()
      console.log(`[db] 迁移 ${i + 1}/${MIGRATIONS.length} 完成：${m.name}`)
    } catch (err) {
      console.error(`[db] 迁移失败，已回滚：${m.name}`, (err as Error).message)
      throw err
    }
  }
}

/**
 * v1.0：优雅关闭。
 *
 * better-sqlite3 的 `close()` 会把 WAL 合回主库并 fsync，这是"容器被 docker stop
 * 之后数据一定在磁盘上"的最后一道保险。没有这一步时，进程被 SIGTERM 直接结束，
 * WAL 留在磁盘上——下次打开能重放，不算丢；但如果紧接着断电，未 fsync 的尾部就会丢。
 * 关一次的开销是毫秒级，值得。
 */
export function closeAllDbs(): { closed: number; files: string[] } {
  const files: string[] = []
  for (const [file, d] of dbCache) {
    try {
      d.pragma('wal_checkpoint(TRUNCATE)')
      d.close()
      files.push(file)
    } catch (err) {
      console.error('[db] 关闭失败', file, err)
    }
  }
  dbCache.clear()
  return { closed: files.length, files }
}

export type NoteRow = {
  id: string
  title: string
  content: string
  content_text: string
  color: string
  pinned: number
  archived: number
  /** v2.2.6：不在主列表显示（保险箱这类"内核里还存在、但用户界面里不该出现"的便签） */
  hidden: number
  deleted_at: string | null
  created_at: string
  updated_at: string
  /** 便签类型：note / bookmark / article …（插件可注册新类型） */
  type: string
  /** 插件自定义字段，JSON 字符串 */
  meta: string
}

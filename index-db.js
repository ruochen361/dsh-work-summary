/**
 * 日报的本地 SQLite 索引（R13）。
 *
 * 这个模块只碰 `<reportDir>/index.db`：Markdown 是唯一真源，索引是派生缓存，
 * 删掉库（含 -wal / -shm）应该能无损重建。解析规则由调用方通过 parsers 传进来，
 * 这里不 import index.js，避免插件入口和数据库层互相依赖。
 */

import { existsSync } from 'node:fs'
import { readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export const INDEX_SCHEMA_VERSION = 1
export const INDEX_PARSER_VERSION = '1'
export const INDEX_WINDOW = 91
export const INDEX_PERIOD_LIMIT = 40

const SCHEMA = `
CREATE TABLE IF NOT EXISTS reports (
  id             INTEGER PRIMARY KEY,
  date           TEXT NOT NULL UNIQUE,
  file           TEXT NOT NULL,
  path           TEXT NOT NULL,
  size           INTEGER NOT NULL,
  mtime_ms       REAL NOT NULL,
  file_size      INTEGER NOT NULL,
  lines          INTEGER NOT NULL,
  outputs        INTEGER NOT NULL,
  score          INTEGER NOT NULL,
  evidence_count INTEGER NOT NULL DEFAULT 0,
  headings_json  TEXT NOT NULL DEFAULT '[]',
  content        TEXT NOT NULL,
  indexed_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS periods (
  id            INTEGER PRIMARY KEY,
  file          TEXT NOT NULL UNIQUE,
  kind          TEXT NOT NULL CHECK (kind IN ('week', 'month', 'custom')),
  period        TEXT NOT NULL,
  range_from    TEXT,
  range_to      TEXT,
  size          INTEGER NOT NULL,
  mtime_ms      REAL NOT NULL,
  file_size     INTEGER NOT NULL,
  headings_json TEXT NOT NULL DEFAULT '[]',
  content       TEXT NOT NULL,
  indexed_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS report_mainlines (
  report_date  TEXT NOT NULL,
  mainline_id  TEXT NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  workspace    TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (report_date, mainline_id),
  FOREIGN KEY (report_date) REFERENCES reports(date) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_report_mainlines_id ON report_mainlines(mainline_id);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

const REPORT_COLUMNS = `date, file, path, size, mtime_ms, file_size, lines, outputs, score,
  evidence_count, headings_json, content, indexed_at`
const PERIOD_COLUMNS = `file, kind, period, range_from, range_to, size, mtime_ms, file_size,
  headings_json, content, indexed_at`
const REPORT_PLACEHOLDERS = '?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?'
const PERIOD_PLACEHOLDERS = '?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?'

const cache = new Map()
const opening = new Map()
const failedAt = new Map()

/** `node:sqlite` 的探测结果：同一个进程只 import 一次。 */
let sqliteProbe = null

/**
 * 动态探测 `node:sqlite`。Node 22.5–22.12 需要 --experimental-sqlite，
 * 所以不按版本号猜，直接 import 一次看有没有 DatabaseSync。
 * @returns {Promise<{ ok: boolean, reason?: string, DatabaseSync?: Function }>} 探测结果。
 */
export function probeSqlite() {
  if (process.env.DSH_WORK_SUMMARY_DISABLE_SQLITE === '1') {
    return Promise.resolve({ ok: false, reason: 'DSH_WORK_SUMMARY_DISABLE_SQLITE=1' })
  }
  if (!sqliteProbe) {
    sqliteProbe = import('node:sqlite')
      .then((mod) => {
        if (typeof mod.DatabaseSync !== 'function') {
          return { ok: false, reason: 'node:sqlite 没有导出 DatabaseSync' }
        }
        return { ok: true, DatabaseSync: mod.DatabaseSync }
      })
      .catch((error) => ({
        ok: false,
        reason: `无法 import node:sqlite：${error instanceof Error ? error.message : String(error)}`,
      }))
  }
  return sqliteProbe
}

/**
 * 索引相关的三个文件。损坏/重建时必须一起处理，单删 index.db 会把旧 WAL 留给新库。
 * @param {string} dir - 数据目录。
 * @returns {{ db: string, wal: string, shm: string }} 绝对路径。
 */
export function dbPaths(dir) {
  const db = join(dir, 'index.db')
  return { db, wal: `${db}-wal`, shm: `${db}-shm` }
}

/** 删除索引三件套（测试清理/版本不符重建用）。 */
export async function removeDbFiles(dir) {
  for (const path of Object.values(dbPaths(dir))) {
    await rm(path, { force: true, recursive: true }).catch(() => {})
  }
}

/**
 * 把索引三件套改名成 `.bad-<时间戳>`，保留现场又不让新库复用旧 WAL。
 * @param {string} dir - 数据目录。
 * @returns {Promise<string[]>} 改出来的路径。
 */
export async function quarantineDbFiles(dir) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const moved = []
  for (const path of Object.values(dbPaths(dir))) {
    if (!existsSync(path)) continue
    const target = `${path}.bad-${stamp}`
    try {
      await rename(path, target)
      moved.push(target)
    } catch {
      await rm(path, { force: true, recursive: true }).catch(() => {})
    }
  }
  return moved
}

/** SQLite 的“库坏了”类错误：这类才值得隔离后重建，普通 IO 错误直接降级。 */
function isCorruptError(error) {
  const text = String(error?.message ?? error)
  const code = Number(error?.errcode)
  return /not a database|malformed|corrupt|SQLITE_NOTADB|SQLITE_CORRUPT/i.test(text)
    || code === 11 || code === 26
}

function nowIso() {
  return new Date().toISOString()
}

function number(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/**
 * 对账读到的行是否值得覆盖旧行。
 * mtime 前进才算新；mtime 相同但大小变了也要更新（有些工具会保留 mtime），
 * 避免把“改了大小但 mtime 没变”的文件永远留在旧正文。
 */
function isRowNewer(row, existing) {
  const rowMtime = number(row.mtimeMs)
  const oldMtime = number(existing.mtime_ms)
  if (rowMtime < oldMtime) return false
  if (rowMtime === oldMtime && number(row.fileSize) === number(existing.file_size)) return false
  return true
}

function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key)
  return row ? String(row.value) : null
}

function setMeta(db, key, value) {
  db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value))
}

function deleteMeta(db, key) {
  db.prepare('DELETE FROM meta WHERE key = ?').run(key)
}

function tableCount(db, table) {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()
  return row ? number(row.n) : 0
}

function userVersion(db) {
  const row = db.prepare('PRAGMA user_version').get()
  return row ? number(Object.values(row)[0]) : 0
}

/**
 * 打开连接并确保 schema 是 v1。schema 版本不符直接删库重开，不做迁移。
 * @param {string} dir - 数据目录。
 * @returns {Promise<*>} DatabaseSync 连接。
 */
async function openDatabase(dir) {
  const { DatabaseSync } = await probeSqlite()
  const file = dbPaths(dir).db
  let db = new DatabaseSync(file)
  try {
    try {
      db.exec('PRAGMA journal_mode = WAL')
    } catch {
      try { db.exec('PRAGMA journal_mode = DELETE') } catch { /* WAL 不可用时继续用默认 journal */ }
    }
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec('PRAGMA busy_timeout = 2000')
    // foreign_keys 是连接级开关；不每条连接设，report_mainlines 的级联不生效。
    db.exec('PRAGMA foreign_keys = ON')
    const version = userVersion(db)
    if (version === 0) {
      db.exec(SCHEMA)
      db.exec('PRAGMA user_version = 1')
    } else if (version !== INDEX_SCHEMA_VERSION) {
      try { db.close() } catch { /* 已关闭 */ }
      await removeDbFiles(dir)
      const { DatabaseSync: Fresh } = await probeSqlite()
      db = new Fresh(file)
      db.exec('PRAGMA journal_mode = WAL')
      db.exec('PRAGMA synchronous = NORMAL')
      db.exec('PRAGMA busy_timeout = 2000')
      db.exec('PRAGMA foreign_keys = ON')
      db.exec(SCHEMA)
      db.exec('PRAGMA user_version = 1')
    }
    return db
  } catch (error) {
    try { db.close() } catch { /* 打开失败时连接可能已关 */ }
    throw error
  }
}

/** 解析器没给字段时的安全默认值。 */
function normalizeReportStats(parsed) {
  const value = parsed && typeof parsed === 'object' ? parsed : {}
  const headings = Array.isArray(value.headings) ? value.headings.map(item => String(item)) : []
  const mainlines = Array.isArray(value.mainlines) ? value.mainlines : []
  return {
    lines: number(value.lines),
    outputs: number(value.outputs),
    score: number(value.score),
    evidenceCount: number(value.evidenceCount),
    headings,
    mainlines,
  }
}

function normalizePeriodStats(parsed) {
  const value = parsed && typeof parsed === 'object' ? parsed : {}
  return {
    kind: ['week', 'month', 'custom'].includes(value.kind) ? value.kind : 'custom',
    period: String(value.period ?? ''),
    rangeFrom: value.rangeFrom == null ? null : String(value.rangeFrom),
    rangeTo: value.rangeTo == null ? null : String(value.rangeTo),
    headings: Array.isArray(value.headings) ? value.headings.map(item => String(item)) : [],
  }
}

function dedupeMainlines(list) {
  const map = new Map()
  for (const item of list ?? []) {
    const id = String(item?.id ?? '').trim()
    if (id === '') continue
    // parseReportMainlines 可能对重复 #### 标题产出重复 ID；后出现覆盖先出现，与 mergeLedger 一致。
    map.set(id, {
      id,
      title: String(item.title ?? ''),
      workspace: String(item.workspace ?? ''),
      status: String(item.status ?? ''),
    })
  }
  return [...map.values()]
}

async function scanNames(dir) {
  let names
  try {
    names = await readdir(dir)
  } catch (error) {
    // 目录不存在等于空目录；权限/IO 错误必须往外抛，否则对账会误以为文件全被删了。
    if (error?.code === 'ENOENT') return { daily: [], period: [], all: [] }
    throw error
  }
  const daily = names.filter(name => /^日报-\d{4}-\d{2}-\d{2}\.md$/.test(name)).sort()
  const period = names.filter(name => /^(?:周报|月报|周期)-.+\.md$/.test(name)).sort()
  return { daily, period, all: [...daily, ...period] }
}

function chunk(items, size) {
  const out = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const index = next
      next += 1
      out[index] = await fn(items[index], index)
    }
  }
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () => worker())
  await Promise.all(workers)
  return out
}

function yieldLoop() {
  return new Promise(resolve => setImmediate(resolve))
}

function rowToReport(row) {
  return {
    date: row.date,
    file: row.file,
    size: number(row.size),
    lines: number(row.lines),
    outputs: number(row.outputs),
    score: number(row.score),
    content: row.content,
  }
}

function rowToPeriod(row) {
  return {
    file: row.file,
    kind: row.kind,
    period: row.period,
    size: number(row.size),
    content: row.content,
  }
}

/** 单连接索引。每个 reportDir 一个实例。 */
class IndexStore {
  constructor(db, dir, parsers, options) {
    this.db = db
    this.dir = dir
    this.parsers = parsers ?? {}
    this.options = options ?? {}
    this.reconcilePromise = null
    this.closed = false
    this.rebuiltAt = null
    this.rebuildMs = null
    this.reconcileMs = 0
  }

  warn(message) {
    try {
      this.options.onWarn?.(message)
    } catch {
      // 日志失败不能影响索引本身
    }
  }

  async initialize() {
    let parserVersion = null
    try {
      parserVersion = getMeta(this.db, 'parser_version')
    } catch {
      parserVersion = null
    }
    // 旧库没有 parser_version，或解析口径变了：清表重建，不做逐条迁移。
    if (parserVersion !== INDEX_PARSER_VERSION) {
      this.db.exec('DELETE FROM reports')
      this.db.exec('DELETE FROM periods')
      setMeta(this.db, 'parser_version', INDEX_PARSER_VERSION)
      await this.rebuild()
      return
    }
    if (tableCount(this.db, 'reports') === 0 && tableCount(this.db, 'periods') === 0) {
      await this.rebuild()
      return
    }
    this.rebuiltAt = getMeta(this.db, 'rebuilt_at')
    this.rebuildMs = number(getMeta(this.db, 'rebuild_ms'), 0)
    this.reconcileMs = number(getMeta(this.db, 'reconcile_ms'), 0)
    // 对账由 /state 的 readState 显式触发：写路径（保存后 upsert）不需要先扫一遍全量。
  }

  readReportRow(file) {
    return (async () => {
      const path = join(this.dir, file)
      const info = await stat(path)
      const content = await readFile(path, 'utf8')
      const parsed = normalizeReportStats(this.parsers.report?.(content, file))
      return {
        date: file.slice(3, 13),
        file,
        path,
        size: Buffer.byteLength(content, 'utf8'),
        mtimeMs: info.mtimeMs,
        fileSize: info.size,
        ...parsed,
        content,
      }
    })()
  }

  readPeriodRow(file) {
    return (async () => {
      const path = join(this.dir, file)
      const info = await stat(path)
      const content = await readFile(path, 'utf8')
      const parsed = normalizePeriodStats(this.parsers.period?.(content, file))
      return {
        file,
        path,
        size: Buffer.byteLength(content, 'utf8'),
        mtimeMs: info.mtimeMs,
        fileSize: info.size,
        ...parsed,
        content,
      }
    })()
  }

  upsertReportInTransaction(row, force) {
    if (!force) {
      const existing = this.db.prepare('SELECT mtime_ms, file_size FROM reports WHERE date = ?').get(row.date)
      // 旧对账读到旧文件后回来覆盖新正文：mtime 与大小都没前进就不写。
      if (existing && !isRowNewer(row, existing)) return false
    }
    this.db.prepare('DELETE FROM report_mainlines WHERE report_date = ?').run(row.date)
    this.db.prepare(`
      INSERT INTO reports (${REPORT_COLUMNS}) VALUES (${REPORT_PLACEHOLDERS})
      ON CONFLICT(date) DO UPDATE SET
        file = excluded.file,
        path = excluded.path,
        size = excluded.size,
        mtime_ms = excluded.mtime_ms,
        file_size = excluded.file_size,
        lines = excluded.lines,
        outputs = excluded.outputs,
        score = excluded.score,
        evidence_count = excluded.evidence_count,
        headings_json = excluded.headings_json,
        content = excluded.content,
        indexed_at = excluded.indexed_at
    `).run(
      row.date,
      row.file,
      row.path,
      row.size,
      row.mtimeMs,
      row.fileSize,
      row.lines,
      row.outputs,
      row.score,
      row.evidenceCount ?? 0,
      JSON.stringify(row.headings ?? []),
      row.content,
      nowIso(),
    )
    const insertMainline = this.db.prepare(`
      INSERT INTO report_mainlines (report_date, mainline_id, title, workspace, status)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(report_date, mainline_id) DO UPDATE SET
        title = excluded.title,
        workspace = excluded.workspace,
        status = excluded.status
    `)
    for (const item of dedupeMainlines(row.mainlines)) {
      insertMainline.run(row.date, item.id, item.title, item.workspace, item.status)
    }
    return true
  }

  upsertPeriodInTransaction(row, force) {
    if (!force) {
      const existing = this.db.prepare('SELECT mtime_ms, file_size FROM periods WHERE file = ?').get(row.file)
      if (existing && !isRowNewer(row, existing)) return false
    }
    this.db.prepare(`
      INSERT INTO periods (${PERIOD_COLUMNS}) VALUES (${PERIOD_PLACEHOLDERS})
      ON CONFLICT(file) DO UPDATE SET
        kind = excluded.kind,
        period = excluded.period,
        range_from = excluded.range_from,
        range_to = excluded.range_to,
        size = excluded.size,
        mtime_ms = excluded.mtime_ms,
        file_size = excluded.file_size,
        headings_json = excluded.headings_json,
        content = excluded.content,
        indexed_at = excluded.indexed_at
    `).run(
      row.file,
      row.kind,
      row.period,
      row.rangeFrom,
      row.rangeTo,
      row.size,
      row.mtimeMs,
      row.fileSize,
      JSON.stringify(row.headings ?? []),
      row.content,
      nowIso(),
    )
    return true
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      fn()
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch { /* 事务可能已结束 */ }
      throw error
    }
  }

  upsertReport(row, options = {}) {
    return this.transaction(() => this.upsertReportInTransaction(row, options.force !== false))
  }

  upsertPeriod(row, options = {}) {
    return this.transaction(() => this.upsertPeriodInTransaction(row, options.force !== false))
  }

  refreshFileSet() {
    try {
      const files = [
        ...this.db.prepare('SELECT file FROM reports').all().map(row => String(row.file)),
        ...this.db.prepare('SELECT file FROM periods').all().map(row => String(row.file)),
      ].sort()
      setMeta(this.db, 'file_set', JSON.stringify(files))
    } catch {
      // 由下一次 readdir 对账兜底
    }
  }

  async rebuild() {
    const started = Date.now()
    const { daily, period } = await scanNames(this.dir)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.exec('DELETE FROM reports')
      this.db.exec('DELETE FROM periods')
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch { /* 事务可能已结束 */ }
      throw error
    }
    let failed = 0
    for (const batch of chunk(daily, 100)) {
      const rows = await mapLimit(batch, 8, async (file) => {
        try {
          return await this.readReportRow(file)
        } catch (error) {
          failed += 1
          this.warn(`索引跳过多份日报 ${file}：${error instanceof Error ? error.message : String(error)}`)
          return null
        }
      })
      this.transaction(() => {
        for (const row of rows) {
          if (row) this.upsertReportInTransaction(row, true)
        }
      })
      await yieldLoop()
    }
    for (const batch of chunk(period, 100)) {
      const rows = await mapLimit(batch, 8, async (file) => {
        try {
          return await this.readPeriodRow(file)
        } catch (error) {
          failed += 1
          this.warn(`索引跳过多份周期报告 ${file}：${error instanceof Error ? error.message : String(error)}`)
          return null
        }
      })
      this.transaction(() => {
        for (const row of rows) {
          if (row) this.upsertPeriodInTransaction(row, true)
        }
      })
      await yieldLoop()
    }
    setMeta(this.db, 'parser_version', INDEX_PARSER_VERSION)
    setMeta(this.db, 'file_set', JSON.stringify([...daily, ...period].sort()))
    this.rebuiltAt = nowIso()
    this.rebuildMs = Date.now() - started
    setMeta(this.db, 'rebuilt_at', this.rebuiltAt)
    setMeta(this.db, 'rebuild_ms', String(this.rebuildMs))
    this.reconcileMs = 0
    setMeta(this.db, 'reconcile_ms', '0')
    if (failed > 0) this.warn(`索引重建完成，但有 ${failed} 份文件读取失败，已跳过`)
  }

  async doReconcile() {
    const started = Date.now()
    const { daily, period } = await scanNames(this.dir)
    const dailySet = new Set(daily)
    const periodSet = new Set(period)
    const existingReports = new Map(
      this.db.prepare('SELECT file, mtime_ms, file_size FROM reports').all().map(row => [String(row.file), row]),
    )
    const existingPeriods = new Map(
      this.db.prepare('SELECT file, mtime_ms, file_size FROM periods').all().map(row => [String(row.file), row]),
    )
    const recentReports = this.db.prepare('SELECT file FROM reports ORDER BY date DESC LIMIT ?')
      .all(INDEX_WINDOW).map(row => String(row.file))
    const recentPeriods = this.db.prepare('SELECT file FROM periods ORDER BY file DESC LIMIT ?')
      .all(INDEX_PERIOD_LIMIT).map(row => String(row.file))

    // 文件集差集：删除只删对应行，新增只读新文件，不重读全部。
    for (const file of existingReports.keys()) {
      if (dailySet.has(file)) continue
      this.db.prepare('DELETE FROM reports WHERE file = ?').run(file)
    }
    for (const file of existingPeriods.keys()) {
      if (periodSet.has(file)) continue
      this.db.prepare('DELETE FROM periods WHERE file = ?').run(file)
    }

    const reportCandidates = new Set()
    for (const file of daily) {
      if (!existingReports.has(file)) reportCandidates.add(file)
    }
    for (const file of recentReports) {
      if (reportCandidates.has(file)) continue
      const existing = existingReports.get(file)
      if (!existing) continue
      try {
        const info = await stat(join(this.dir, file))
        if (number(info.mtimeMs) !== number(existing.mtime_ms) || number(info.size) !== number(existing.file_size)) {
          reportCandidates.add(file)
        }
      } catch {
        this.db.prepare('DELETE FROM reports WHERE file = ?').run(file)
      }
    }
    const periodCandidates = new Set()
    for (const file of period) {
      if (!existingPeriods.has(file)) periodCandidates.add(file)
    }
    for (const file of recentPeriods) {
      if (periodCandidates.has(file)) continue
      const existing = existingPeriods.get(file)
      if (!existing) continue
      try {
        const info = await stat(join(this.dir, file))
        if (number(info.mtimeMs) !== number(existing.mtime_ms) || number(info.size) !== number(existing.file_size)) {
          periodCandidates.add(file)
        }
      } catch {
        this.db.prepare('DELETE FROM periods WHERE file = ?').run(file)
      }
    }

    let failed = 0
    for (const batch of chunk([...reportCandidates], 100)) {
      const rows = await mapLimit(batch, 8, async (file) => {
        try {
          return await this.readReportRow(file)
        } catch (error) {
          failed += 1
          // 单份坏文件与重建同口径：删行、继续，不把整个 /state 打回文件路径。
          this.db.prepare('DELETE FROM reports WHERE file = ?').run(file)
          this.warn(`对账跳过多份日报 ${file}：${error instanceof Error ? error.message : String(error)}`)
          return null
        }
      })
      this.transaction(() => {
        for (const row of rows) {
          if (row) this.upsertReportInTransaction(row, false)
        }
      })
      await yieldLoop()
    }
    for (const batch of chunk([...periodCandidates], 100)) {
      const rows = await mapLimit(batch, 8, async (file) => {
        try {
          return await this.readPeriodRow(file)
        } catch (error) {
          failed += 1
          this.db.prepare('DELETE FROM periods WHERE file = ?').run(file)
          this.warn(`对账跳过多份周期报告 ${file}：${error instanceof Error ? error.message : String(error)}`)
          return null
        }
      })
      this.transaction(() => {
        for (const row of rows) {
          if (row) this.upsertPeriodInTransaction(row, false)
        }
      })
      await yieldLoop()
    }

    setMeta(this.db, 'file_set', JSON.stringify([...daily, ...period].sort()))
    setMeta(this.db, 'last_reconcile', nowIso())
    this.reconcileMs = Date.now() - started
    setMeta(this.db, 'reconcile_ms', String(this.reconcileMs))
    if (failed > 0) this.warn(`索引对账完成，但有 ${failed} 份文件读取失败，已跳过`)
  }

  reconcile() {
    if (!this.reconcilePromise) {
      this.reconcilePromise = this.doReconcile().finally(() => {
        this.reconcilePromise = null
      })
    }
    return this.reconcilePromise
  }

  recentReports(limit = INDEX_WINDOW) {
    return this.db.prepare(`
      SELECT date, file, size, lines, outputs, score, content
      FROM reports ORDER BY date DESC LIMIT ?
    `).all(limit).map(rowToReport)
  }

  recentPeriods(limit = INDEX_PERIOD_LIMIT) {
    return this.db.prepare(`
      SELECT file, kind, period, size, content
      FROM periods ORDER BY file DESC LIMIT ?
    `).all(limit).map(rowToPeriod)
  }

  summary() {
    const totals = this.db.prepare('SELECT MIN(date) AS first, MAX(date) AS last FROM reports').get()
    return {
      totalReports: tableCount(this.db, 'reports'),
      totalPeriods: tableCount(this.db, 'periods'),
      firstDate: totals?.first ? String(totals.first) : null,
      lastDate: totals?.last ? String(totals.last) : null,
      rebuiltAt: this.rebuiltAt ?? getMeta(this.db, 'rebuilt_at'),
      rebuildMs: this.rebuildMs ?? number(getMeta(this.db, 'rebuild_ms'), 0),
      reconcileMs: this.reconcileMs,
    }
  }

  async close() {
    if (this.closed) return
    this.closed = true
    try {
      this.db.close()
    } catch {
      // 已关闭或连接坏掉，忽略
    }
  }
}

function optionsOf(config) {
  const raw = config?.index && typeof config.index === 'object' ? config.index : {}
  const enabled = raw.enabled ?? config?.['index.enabled'] ?? true
  const retryMs = Number(raw.retryMs ?? config?.['index.retryMs'] ?? 30000)
  return {
    enabled: enabled !== false,
    retryMs: Number.isFinite(retryMs) && retryMs >= 0 ? retryMs : 30000,
    onWarn: typeof config?.onWarn === 'function' ? config.onWarn : null,
  }
}

async function openStore(dir, parsers, options) {
  let lastError = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let db = null
    try {
      db = await openDatabase(dir)
      const store = new IndexStore(db, dir, parsers, options)
      await store.initialize()
      return store
    } catch (error) {
      lastError = error
      try { db?.close() } catch { /* 连接可能已关 */ }
      if (attempt === 0 && isCorruptError(error)) {
        await quarantineDbFiles(dir)
        continue
      }
      throw error
    }
  }
  throw lastError ?? new Error('索引打开失败')
}

/**
 * 取（并按需建立）某个 reportDir 的索引。首次打开会同步重建，之后走缓存。
 * @param {object} config - `{ reportDir, index: { enabled, retryMs }, onWarn }`。
 * @param {{ report: Function, period: Function }} parsers - 解析回调。
 * @returns {Promise<IndexStore|null>} 索引；不可用时为 null（调用方走文件路径）。
 */
export async function ensureIndex(config, parsers) {
  const options = optionsOf(config)
  if (!options.enabled) return null
  const rawDir = String(config.reportDir ?? '')
  if (rawDir.trim() === '') return null
  const dir = resolve(rawDir)
  if (failedAt.has(dir) && Date.now() - failedAt.get(dir) < options.retryMs) return null
  if (cache.has(dir)) return cache.get(dir)
  if (opening.has(dir)) return opening.get(dir)

  const pending = (async () => {
    if (!existsSync(dir)) return null
    const probe = await probeSqlite()
    if (!probe.ok) {
      options.onWarn?.(`本地索引不可用，回退文件扫描：${probe.reason}`)
      return null
    }
    try {
      const store = await openStore(dir, parsers, options)
      cache.set(dir, store)
      failedAt.delete(dir)
      return store
    } catch (error) {
      failedAt.set(dir, Date.now())
      options.onWarn?.(`本地索引打开失败，回退文件扫描：${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  })()
  opening.set(dir, pending)
  try {
    return await pending
  } finally {
    opening.delete(dir)
  }
}

/** 写完日报后直接 upsert，force 表示“内容就是刚写的文件，不要被旧 mtime 挡住”。 */
export async function indexReport(config, parsers, input) {
  const options = optionsOf(config)
  if (!options.enabled) return false
  const store = await ensureIndex(config, parsers)
  if (!store) return false
  try {
    const path = input.path ?? join(store.dir, input.file)
    const content = typeof input.content === 'string' ? input.content : await readFile(path, 'utf8')
    const info = await stat(path)
    const parsed = normalizeReportStats(parsers.report?.(content, input.file))
    store.upsertReport({
      date: input.date ?? input.file.slice(3, 13),
      file: input.file,
      path,
      size: Buffer.byteLength(content, 'utf8'),
      mtimeMs: info.mtimeMs,
      fileSize: info.size,
      ...parsed,
      content,
    }, { force: input.force !== false })
    store.refreshFileSet()
    return true
  } catch (error) {
    options.onWarn?.(`日报已写入，但索引更新失败：${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

/** 写完周期报告后直接 upsert；周期只按文件全名做键。 */
export async function indexPeriod(config, parsers, input) {
  const options = optionsOf(config)
  if (!options.enabled) return false
  const store = await ensureIndex(config, parsers)
  if (!store) return false
  try {
    const path = input.path ?? join(store.dir, input.file)
    const content = typeof input.content === 'string' ? input.content : await readFile(path, 'utf8')
    const info = await stat(path)
    const parsed = normalizePeriodStats(parsers.period?.(content, input.file))
    store.upsertPeriod({
      file: input.file,
      path,
      size: Buffer.byteLength(content, 'utf8'),
      mtimeMs: info.mtimeMs,
      fileSize: info.size,
      ...parsed,
      content,
    }, { force: input.force !== false })
    store.refreshFileSet()
    return true
  } catch (error) {
    options.onWarn?.(`周期报告已写入，但索引更新失败：${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

/**
 * 关闭某个目录的索引。设置页切换 reportDir、测试清理前调用。
 * @param {string} dir - 数据目录。
 * @returns {Promise<void>} 完成。
 */
export async function closeIndex(dir) {
  const key = resolve(String(dir ?? ''))
  if (!key) return
  const pending = opening.get(key)
  if (pending) {
    try { await pending } catch { /* 打开失败也要继续清理 */ }
  }
  const store = cache.get(key)
  cache.delete(key)
  if (store) await store.close()
}

/** 关闭全部索引（测试/进程退出前的显式清理）。 */
export async function closeAllIndexes() {
  const keys = [...new Set([...cache.keys(), ...opening.keys()])]
  for (const key of keys) {
    await closeIndex(key)
  }
  cache.clear()
  failedAt.clear()
}

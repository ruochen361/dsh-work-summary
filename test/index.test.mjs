// R13 本地索引：重建等价、增量对账、损坏隔离、降级与写后 upsert。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const testDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(testDir, '..')
const root = join(testDir, '.tmp-index')
process.env.DSH_WORK_SUMMARY_HOME = join(root, 'home')
rmSync(root, { recursive: true, force: true })
mkdirSync(root, { recursive: true })
mkdirSync(process.env.DSH_WORK_SUMMARY_HOME, { recursive: true })

const data = join(root, 'data')
mkdirSync(data, { recursive: true })

const { apply } = await import('../index.js')
const { closeAllIndexes, probeSqlite, removeDbFiles } = await import('../index-db.js')

const probe = await probeSqlite()
if (!probe.ok) {
  console.log(`SKIP index：${probe.reason || 'node:sqlite 不可用'}`)
  process.exit(0)
}

function report(day, marker, extra = '') {
  return [
    `# 工作日报 · ${day}`,
    '',
    '## 一、今日概览',
    '',
    `今天${marker}。${'核对了页面数据与文件口径。'.repeat(4)}`,
    '',
    '## 二、做了什么',
    '',
    '- 梳理索引与文件读取的边界',
    '- 补增量对账',
    extra,
    '',
    '## 三、结果与产出',
    '',
    '| 产出物 | 路径 | 状态 | 说明 |',
    '|---|---|---|---|',
    '| 索引 | `index-db.js` | 完成 | `ensureIndex` |',
    '',
    '## 四、问题与风险',
    '',
    '- 无。',
    '',
    '## 五、后续建议',
    '',
    '- 跑 `npm test`。',
    '',
    '## 六、明日开场清单',
    '',
    '- [ ] 继续验证。',
    '',
  ].join('\n')
}

function writeDaily(day, marker, extra = '') {
  writeFileSync(join(data, `日报-${day}.md`), report(day, marker, extra), 'utf8')
}

function writePeriod(name, text) {
  writeFileSync(join(data, name), text, 'utf8')
}

function boot(config = {}) {
  const tools = []
  const routes = []
  const ctx = {
    tools: { register: (definition) => { tools.push(definition); return () => {} } },
    inject: (deps, callback) => {
      const bag = {}
      if (deps.includes('webServer')) {
        bag.webServer = { register: (route) => { routes.push(route); return () => {} } }
      }
      return callback(bag)
    },
    logger: { info: () => {}, warn: () => {} },
  }
  apply(ctx, {
    reportDir: data,
    scheduleEnabled: false,
    pushOnSave: false,
    index: { enabled: true, retryMs: 0 },
    ...config,
  })
  return { tools, routes }
}

async function state(routes) {
  const route = routes.find(item => item.path === '/dsh-work-summary/state')
  assert.ok(route, '/state 路由应已注册')
  const response = await route.resource()
  assert.equal(response.status, 200, '/state 应返回 200')
  return response.json()
}

writeDaily('2026-11-24', '整理索引方案')
writeDaily('2026-11-25', '实现索引初稿')
writeDaily('2026-11-26', '补增量对账')
writeDaily('2026-11-27', '补齐重复主线', [
  '#### M-2026-11-27-01 重复主线的交付',
  `- 工作区：${repoRoot}`,
  '- 状态：进行中',
  '- 判据：索引不因重复标题停更',
  '',
  '#### M-2026-11-27-01 重复主线的交付（重复标题）',
  `- 工作区：${repoRoot}`,
  '- 状态：进行中',
  '',
].join('\n'))
writePeriod('周报-2026-11-17_2026-11-23.md', '# 工作周报\n\n## 主线\n\n- 索引。\n')
writePeriod('月报-2026-11.md', '# 工作月报\n\n## 主线\n\n- 索引。\n')

const firstRun = boot()
const first = await state(firstRun.routes)
assert.equal(first.index.mode, 'sqlite', '默认应走 SQLite 索引')
assert.equal(first.index.totalReports, 4)
assert.equal(first.reports.length, 4)
assert.equal(first.periods.length, 2)
assert.equal(first.reports.find(item => item.date === '2026-11-25').content, report('2026-11-25', '实现索引初稿'))
assert.equal(first.periods.find(item => item.file.startsWith('周报')).period, '2026-11-17 ~ 2026-11-23')

// 新增文件：只读新文件，索引总数跟着变，不必重读全部。
writeDaily('2026-11-28', '新增的一篇')
const afterAdd = await state(firstRun.routes)
assert.equal(afterAdd.index.mode, 'sqlite')
assert.equal(afterAdd.index.totalReports, 5)
assert.ok(afterAdd.reports.some(item => item.date === '2026-11-28'))

// 改写某篇：窗口内 stat 发现 mtime/大小变化，正文跟着更新。
writeDaily('2026-11-25', '改写后的内容')
const afterEdit = await state(firstRun.routes)
assert.equal(afterEdit.index.mode, 'sqlite')
assert.match(afterEdit.reports.find(item => item.date === '2026-11-25').content, /改写后的内容/)

// 大小变了但 mtime 被工具保留：对账必须按 file_size 兜底，不能一直读旧正文。
const sameMtimeDay = '2026-11-30'
const sameMtimePath = join(data, `日报-${sameMtimeDay}.md`)
const fixedMtime = new Date('2026-11-25T12:00:00.000Z')
writeDaily(sameMtimeDay, '同 mtime 基线')
utimesSync(sameMtimePath, fixedMtime, fixedMtime)
await state(firstRun.routes)
writeDaily(sameMtimeDay, '同 mtime 但大小变了', '附注：' + '更长的内容。'.repeat(8))
utimesSync(sameMtimePath, fixedMtime, fixedMtime)
const afterSameMtime = await state(firstRun.routes)
assert.match(afterSameMtime.reports.find(item => item.date === sameMtimeDay).content, /同 mtime 但大小变了/)
rmSync(sameMtimePath, { force: true })
await state(firstRun.routes)

// 删除某篇：文件集差集删除，report_mainlines 由 FK 级联清掉，不阻断读取。
rmSync(join(data, '日报-2026-11-24.md'), { force: true })
const afterDelete = await state(firstRun.routes)
assert.equal(afterDelete.index.mode, 'sqlite')
assert.equal(afterDelete.index.totalReports, 4)
assert.ok(!afterDelete.reports.some(item => item.date === '2026-11-24'))

// 删库重建：与索引路径的窗口数据完全一致。
const beforeRebuild = await state(firstRun.routes)
await closeAllIndexes()
await removeDbFiles(data)
const rebuilt = await state(firstRun.routes)
assert.equal(rebuilt.index.mode, 'sqlite')
assert.equal(rebuilt.index.totalReports, beforeRebuild.index.totalReports)
assert.deepEqual(rebuilt.reports, beforeRebuild.reports)
assert.deepEqual(rebuilt.periods, beforeRebuild.periods)
assert.equal(rebuilt.index.totalPeriods, beforeRebuild.index.totalPeriods)

// 损坏库（连同 -wal）：隔离成 .bad-* 后重建，页面不失败。
await closeAllIndexes()
writeFileSync(join(data, 'index.db'), 'not a sqlite database', 'utf8')
writeFileSync(join(data, 'index.db-wal'), 'stale wal bytes', 'utf8')
writeFileSync(join(data, 'index.db-shm'), 'stale shm bytes', 'utf8')
const recovered = await state(firstRun.routes)
assert.equal(recovered.index.mode, 'sqlite')
assert.equal(recovered.index.totalReports, 4)
assert.ok(readdirSync(data).some(name => name.startsWith('index.db.bad-')), '损坏库应被隔离')
// 旧 WAL 可能已被 SQLite 在打开失败时清掉，也可能被一起改名；只要新库可用即可。
assert.ok(readdirSync(data).some(name => name === 'index.db'), '隔离后应重建 index.db')

// 禁用索引：完全回退文件路径，报告内容与索引路径一致。
const disabledRun = boot({ index: { enabled: false } })
const fallback = await state(disabledRun.routes)
assert.equal(fallback.index.mode, 'files')
assert.deepEqual(fallback.reports.map(item => item.date), rebuilt.reports.map(item => item.date))
assert.deepEqual(fallback.reports.map(item => item.content), rebuilt.reports.map(item => item.content))
assert.deepEqual(fallback.periods.map(item => item.file), rebuilt.periods.map(item => item.file))

// 写后 upsert：daily_report_save 写完文件后，下一次 /state 不必等对账就能看到新日报。
const save = firstRun.tools.find(item => item.name === 'daily_report_save')
assert.ok(save, 'daily_report_save 应已注册')
const date = '2026-11-29'
const saved = await save.execute({ date, content: report(date, '写后索引') }, {})
assert.equal(saved.date, date)
const afterSave = await state(firstRun.routes)
assert.equal(afterSave.index.mode, 'sqlite')
assert.ok(afterSave.reports.some(item => item.date === date), '写后 upsert 应立即可见')
assert.equal(afterSave.index.totalReports, 5)

await closeAllIndexes()
rmSync(root, { recursive: true, force: true })
console.log('R13 本地索引测试 = 通过')

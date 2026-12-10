// 主线收口：工具 close/status/list、未知 ID 建议、幂等、force 规则、原子写与并发、HTTP 路由。
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '.tmp-mainline-close')
const home = join(root, 'home')
const data = join(root, 'data')
const wsLabel = join(root, 'ws')
process.env.DSH_WORK_SUMMARY_HOME = home
rmSync(root, { recursive: true, force: true })
mkdirSync(home, { recursive: true })
mkdirSync(data, { recursive: true })

const { apply } = await import('../index.js')

const routes = []
const tools = []
const ctx = {
  tools: { register: (definition) => { tools.push(definition); return () => {} } },
  inject: (deps, callback) => {
    const bag = {}
    if (deps.includes('webServer')) bag.webServer = { register: (route) => { routes.push(route); return () => {} } }
    if (deps.includes('schedule')) {
      bag.schedule = { list: async () => ({ items: [] }), create: async () => ({}), edit: async () => ({}) }
    }
    return callback(bag)
  },
  logger: { info: () => {}, warn: (message) => console.log('WARN', message) },
}
apply(ctx, { reportDir: data, index: { enabled: false }, mainline: { stallDays: 3 } })
await new Promise(resolve => setTimeout(resolve, 80))

const tool = tools.find(item => item.name === 'daily_report_mainline')
if (!tool) throw new Error('未注册 daily_report_mainline')
const ledgerPath = `${data}\\_主线.md`

const zoneDay = (offset = 0) => {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date())
  const [year, month, day] = today.split('-').map(Number)
  const at = new Date(Date.UTC(year, month - 1, day + offset))
  return at.toISOString().slice(0, 10)
}
const today = zoneDay(0)
const id = (index) => `M-${today}-${String(index).padStart(2, '0')}`

function entryText(item) {
  const lines = [
    `## ${item.id} ${item.title}`,
    '',
    `- 工作区：${wsLabel}`,
    `- 状态：${item.status}`,
    `- 首次产出：${item.first ?? item.last}`,
    `- 最近产出：${item.last}`,
  ]
  if (item.closedAt) lines.push(`- 收口：${item.closedAt}`)
  for (const note of item.notes ?? []) lines.push(`- 备注：${note}`)
  lines.push('', '')
  return lines.join('\n')
}

function seedLedger(items) {
  writeFileSync(ledgerPath, `# 主线账本\n\n${items.map(entryText).join('')}`, 'utf8')
}

const readLedger = () => readFileSync(ledgerPath, 'utf8')
const entriesIn = (text) => (text.match(/^## M-/gm) ?? []).length
const blockOf = (text, mainlineId) => {
  const match = new RegExp(`## ${mainlineId} [\\s\\S]*?(?=\\n## M-|\\s*$)`).exec(text)
  return match ? match[0] : ''
}
function check(condition, message) {
  if (!condition) throw new Error(`主线收口断言失败：${message}`)
}
const run = (args) => tool.execute(args, { signal: undefined })

seedLedger([
  { id: id(1), title: '停在中间的老交付', status: '进行中', last: zoneDay(-10) },
  { id: id(2), title: '今天还在做', status: '进行中', last: today },
  { id: id(3), title: '早就完成的交付', status: '完成', first: zoneDay(-8), last: zoneDay(-5), closedAt: zoneDay(-5) },
  { id: id(4), title: '决定不做的交付', status: '放弃', last: zoneDay(-20) },
])

// 1. list：受阻 → 进行中 → 完成 → 放弃，挂起天数照算，且不改文件。
const ledgerBeforeList = readLedger()
const listed = await run({ action: 'list' })
check(listed.action === 'list' && listed.entries.length === 4, 'list 应返回 4 条')
check(listed.entries.map(item => item.status).join(',') === '受阻,进行中,完成,放弃', `list 排序不对：${listed.entries.map(item => item.status)}`)
check(listed.entries[0].stallDays === 10 && listed.entries[0].id === id(1), 'list 应算出挂起 10 天')
check(listed.entries[2].closedAt === zoneDay(-5), 'list 应读出已有的收口日期')
check(readLedger() === ledgerBeforeList, 'list 不应改账本')
check(listed.text.includes(id(1)), 'list 文本应列出主线 ID')

// 2. 正常收口：状态变完成、记收口日期、证据进备注，最近产出（证据日期）不动。
const closed = await run({ action: 'close', id: id(1), evidence: 'npm test 全绿，已合并' })
check(closed.changed === true, '第一次收口应 changed: true')
check(closed.previousStatus === '进行中' && closed.status === '完成', '收口应把进行中改成完成')
check(closed.closedAt === today, `收口日期应为今天 ${today}，实际 ${closed.closedAt}`)
check(closed.ledgerPath === ledgerPath, '应返回账本路径')
let ledger = readLedger()
let block = blockOf(ledger, id(1))
check(/- 状态：完成/.test(block), '账本状态应写成完成')
check((block.match(/- 收口：/g) ?? []).length === 1 && block.includes(`- 收口：${today}`), '账本应只有一行收口日期')
check(block.includes(`- 最近产出：${zoneDay(-10)}`), '收口不应改最近产出（那是证据日期）')
check(block.includes(`- 备注：${today} 收口：npm test 全绿，已合并`), '证据应写进备注')

// 3. 幂等：同一条再收一次，changed: false，文件一个字节都不变。
const snapshot = readLedger()
const again = await run({ action: 'close', id: id(1) })
check(again.changed === false, '重复收口应 changed: false')
check(again.status === '完成' && again.closedAt === today, '重复收口应返回同样的状态与收口日期')
check(readLedger() === snapshot, '重复收口不应改账本')

// 4. 未知 ID：报错并给最接近的候选，前 3 个，且不写文件。
let missing = ''
const beforeMissing = readLedger()
try {
  await run({ action: 'close', id: `M-${today}-09` })
} catch (error) {
  missing = String(error.message)
}
check(/账本里没有主线/.test(missing), `未知 ID 应报错，实际：${missing}`)
check(/最接近的是/.test(missing) && missing.includes(id(1)), `未知 ID 应给候选，实际：${missing}`)
const near = (missing.split('最接近的是')[1] ?? '').split('。')[0]
check((near.match(/M-\d{4}-\d{2}-\d{2}-\d{2}/g) ?? []).length === 3, `应给 3 个候选，实际：${near}`)
check(readLedger() === beforeMissing, '未知 ID 不应改账本')

// 5. 非法状态 / 非法动作 / 短序号：都在写盘前拒绝。
let badStatus = ''
try {
  await run({ action: 'status', id: id(2), status: '完成中' })
} catch (error) {
  badStatus = String(error.message)
}
check(/状态只能是/.test(badStatus), `非法状态应报错，实际：${badStatus}`)
let negated = ''
try {
  await run({ action: 'status', id: id(2), status: '未完成' })
} catch (error) {
  negated = String(error.message)
}
check(/状态只能是/.test(negated), `「未完成」应报错，实际：${negated}`)
let badAction = ''
try {
  await run({ action: 'closeAll' })
} catch (error) {
  badAction = String(error.message)
}
check(/close \/ status \/ list/.test(badAction), `非法动作应报错，实际：${badAction}`)
let shortId = ''
try {
  await run({ action: 'close', id: `M-${today}-1` })
} catch (error) {
  shortId = String(error.message)
}
check(/序号两位/.test(shortId), `单数字 ID 应报错，实际：${shortId}`)
check(readLedger() === beforeMissing, '所有拒绝路径都不应改账本')

// 6. force 规则：完成 → 进行中/受阻必须显式 force；重开后清掉收口日期。
await run({ action: 'close', id: id(2) })
let needsForce = ''
try {
  await run({ action: 'status', id: id(2), status: '进行中' })
} catch (error) {
  needsForce = String(error.message)
}
check(/force: true/.test(needsForce), `重开应提示 force，实际：${needsForce}`)
const reopened = await run({ action: 'status', id: id(2), status: '进行中', force: true })
check(reopened.changed === true && reopened.status === '进行中', 'force 后应能改回进行中')
check(reopened.closedAt === '', '重开后应收掉口日期')
block = blockOf(readLedger(), id(2))
check(!/- 收口：/.test(block), '重开后账本不应留着收口行')

// 7. 收口行只出现一次：反复 close 后仍只有一行，备注也不重复。
await run({ action: 'close', id: id(2), evidence: '补跑回归' })
await run({ action: 'close', id: id(2), evidence: '补跑回归' })
block = blockOf(readLedger(), id(2))
check((block.match(/- 收口：/g) ?? []).length === 1, '反复收口后应只有一行收口日期')
check((block.match(/补跑回归/g) ?? []).length === 1, '同一证据不应重复写备注')

// 8. 完成 → 放弃 不需要 force（不是回拨成「还在做」）。
const dropped = await run({ action: 'status', id: id(3), status: '放弃' })
check(dropped.changed === true && dropped.status === '放弃', '完成改放弃应直接放行')
check(dropped.closedAt === zoneDay(-5), '完成改放弃应保留原收口日期')

// 9. 并发写：同时收口 6 条，条目数不变，每条都真的落了盘。
const extra = [5, 6, 7, 8, 9, 10].map(index => ({
  id: id(index), title: `并发交付 ${index}`, status: '进行中', last: today,
}))
let text = readLedger()
for (const item of extra) text += entryText(item)
writeFileSync(ledgerPath, text, 'utf8')
const total = entriesIn(text)
const results = await Promise.all(extra.map(item => run({ action: 'close', id: item.id })))
check(results.every(result => result.changed === true && result.status === '完成'), '并发收口应全部成功')
const afterConcurrent = readLedger()
check(entriesIn(afterConcurrent) === total, `并发写后条目数应仍为 ${total}，实际 ${entriesIn(afterConcurrent)}`)
for (const item of extra) {
  const part = blockOf(afterConcurrent, item.id)
  check(/- 状态：完成/.test(part) && (part.match(/- 收口：/g) ?? []).length === 1, `并发收口漏写 ${item.id}`)
}

// 10. HTTP 路由：与工具共用同一路径；GET 405、空 id / 未知 id 400、幂等 200。
const route = routes.find(item => item.path === '/dsh-work-summary/mainline')
if (!route) throw new Error('未注册 /dsh-work-summary/mainline 路由')
async function callRoute(method, body) {
  const req = {
    method,
    [Symbol.asyncIterator]: async function* () {
      if (body !== undefined) yield Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')
    },
  }
  let status = 0
  let payload = ''
  const res = {
    writeHead(code) { status = code },
    end(chunk) { payload = chunk === undefined ? '' : String(chunk) },
  }
  await route.handler(req, res)
  return { status, json: payload ? JSON.parse(payload) : null }
}
check((await callRoute('GET')).status === 405, 'GET 应 405')
const noId = await callRoute('POST', {})
check(noId.status === 400 && /id 不能为空/.test(noId.json.error), `空 id 应 400，实际：${JSON.stringify(noId.json)}`)
const unknown = await callRoute('POST', { id: `M-${today}-99` })
check(unknown.status === 400 && /账本里没有主线/.test(unknown.json.error), '未知 id 应 400')
const idempotent = await callRoute('POST', { id: extra[0].id })
check(idempotent.status === 200 && idempotent.json.changed === false, '已收口再调路由应 200 + changed:false')
const forced = await callRoute('POST', { id: extra[1].id, status: '受阻', force: true })
check(forced.status === 200 && forced.json.status === '受阻', '路由应支持 status + force')
check(!/- 收口：/.test(blockOf(readLedger(), extra[1].id)), '路由重开后应清掉收口日期')

// 11. 日报保存与收口并发：保存必须重读账本，不能拿「开始保存时的旧快照」把收口盖回去。
const save = tools.find(item => item.name === 'daily_report_save')
if (!save) throw new Error('未注册 daily_report_save')
const raceId = id(20)
const raceOther = id(21)
seedLedger([{ id: raceId, title: '并发收口的交付', status: '进行中', last: today }])
// 撑大源数据文件，让保存停在「读源数据」那段 await 里，收口正好挤进这个窗口：
// 修复前保存会用旧账本写回，收口被静默覆盖；修复后保存进了写队列并重读，两条都在。
mkdirSync(`${data}\\_源数据`, { recursive: true })
writeFileSync(`${data}\\_源数据\\${today}.md`, `<!-- dsh-usage -->\n${'x'.repeat(12 * 1024 * 1024)}`, 'utf8')
function raceReport(date, mainlineId) {
  return [
    `# 工作日报 · ${date}`,
    '',
    '## 一、今日概览',
    '',
    '| 主线 | 工作区 | 今日产出 | 状态 | 下一步 |',
    '|---|---|---|---|---|',
    `| ${mainlineId} 并发保存 | \`${wsLabel}\` | 加并发用例 | 进行中 | 跑回归 |`,
    '',
    '并发窗口里保存日报，验证账本写在队列内重读，不会覆盖同一时刻发生的收口。',
    '',
    '## 二、做了什么',
    '',
    `### 测试工作区（\`${wsLabel}\`）`,
    '',
    `#### ${mainlineId} 并发保存`,
    '',
    `- 工作区：${wsLabel}`,
    '- 状态：进行中',
    '- 判据：npm test 通过',
    '',
    '改了 `index.js` 的写账本分支，证据见 `_源数据`。',
    '',
    '## 三、结果与产出',
    '',
    '| 产出物 | 路径 | 状态 | 说明 | 主线 |',
    '|---|---|---|---|---|',
    `| 测试文件 | \`test/mainline-close.test.mjs\` | 完成 | 并发用例 | ${mainlineId} |`,
    '',
    '## 四、问题与风险',
    '',
    '- 无。',
    '',
    '## 五、后续建议',
    '',
    '1. 跑 `npm test` | 验证并发 | 10 分钟 | 今天',
    '',
    '## 六、明日开场清单',
    '',
    `- 接着做 ${mainlineId}。`,
    '',
  ].join('\n')
}
const saving = save.execute({ date: today, content: raceReport(today, raceOther), push: false }, { signal: undefined })
await new Promise(resolve => setTimeout(resolve, 5))
const racing = await run({ action: 'close', id: raceId, evidence: '保存同时在跑' })
const saved = await saving
const afterRace = readLedger()
check(racing.changed === true, '并发收口应成功')
const raceBlock = blockOf(afterRace, raceId)
check(/- 状态：完成/.test(raceBlock), '并发保存把收口状态盖回去了')
check((raceBlock.match(/- 收口：/g) ?? []).length === 1, '并发保存把收口行冲掉了')
check(entriesIn(afterRace) === 2, `并发后条目数应为 2（收口条 + 日报新条），实际 ${entriesIn(afterRace)}`)
check(blockOf(afterRace, raceOther).includes('并发保存'), '并发保存没写进日报里的新主线')
check(saved.mainlines.some(item => item.id === raceOther), '保存应返回当天主线，且账本在队列内重读后写回')
check(existsSync(`${data}\\日报-${today}.md`), '并发保存应照常写出日报')
rmSync(`${data}\\_源数据`, { recursive: true, force: true })

console.log('主线收口 = 收口 / list 排序 / 未知 ID 建议 / 非法状态 / 幂等 / force / 单行收口 / 并发 / 路由 / 保存并发 全部通过')
console.log('账本条目 =', entriesIn(readLedger()))
if (!existsSync(ledgerPath)) throw new Error('账本不存在')

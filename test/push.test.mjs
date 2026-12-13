// R39：日报「六、明日开场清单」被写成任务清单（`- [ ] 标题`）时，勾选框不能跟着进看板。
// 同时验证 `[x]` / `✅` 仍被当成已办跳过、已污染的旧条目能按标题查重、第二次推送不重复。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(process.cwd(), 'test', '.tmp-push')
rmSync(root, { recursive: true, force: true })
mkdirSync(root, { recursive: true })

const boardPath = join(root, '看板.md')
const reportPath = join(root, '日报-2026-12-02.md')

writeFileSync(boardPath, [
  '# 工作看板',
  '',
  '## 待办',
  '',
  // 修好之前推出来的条目：勾选框进了标题与详情，查重时也得把它当同一条。
  '- [ ] 2026-12-02 ｜ [ ] 插件收尾 ｜ 来源：日报-2026-12-02.md ｜ #h34511a98',
  '  - 详情：[ ] 插件收尾：把温度/电量/表情做成状态栏',
  '',
  '## 已完成',
  '',
].join('\n'), 'utf8')

writeFileSync(reportPath, [
  '# 工作日报 · 2026-12-02',
  '',
  '## 五、后续建议',
  '',
  '1. 与开场清单无关的内容',
  '',
  '## 六、明日开场清单',
  '',
  '- [ ] 插件收尾：把温度/电量/表情做成状态栏',
  '- [ ] 清临时文件：删 `.tmp\\`，确认 `git status` 干净',
  '- [x] 已经做完的事',
  '- ✅ 也是做完了',
  '1. 数字列表也算一条',
  '',
].join('\n'), 'utf8')

function push() {
  // 和 Host 一样走 -Command：管道重定向下 pwsh 默认按系统 ANSI（中文系统 936）
  // 写 stdout，Node 按 utf8 解码会得到乱码，下面按中文断言的用例就全失效。
  const quote = value => `'${String(value).replace(/'/g, "''")}'`
  const command = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; '
    + '$OutputEncoding = [System.Text.Encoding]::UTF8; '
    + `& ${[
      quote(join(process.cwd(), 'scripts', 'push-to-board.ps1')),
      '-BoardPath', quote(boardPath),
      '-Report', quote(reportPath),
      '-Section', quote('六、明日开场清单'),
    ].join(' ')}`
  const result = spawnSync('pwsh', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command,
  ], { encoding: 'utf8' })
  assert.equal(result.status, 0, `推看板失败：${result.stderr || result.stdout}`)
  return result.stdout
}

console.log(push().trim())
const board = readFileSync(boardPath, 'utf8')

assert.equal(
  board.split('\n').filter(line => /｜ \[ \] 插件收尾 ｜/.test(line)).length,
  1,
  '旧的污染条目按剥掉勾选框后的标题查重，不应再追加副本',
)
assert.equal((board.match(/#h34511a98/g) || []).length, 1, '同一标题只应有一条旧条目')
assert.ok(board.includes('｜ 清临时文件 ｜'), '新条目标题应是「清临时文件」，不带勾选框')
assert.ok(board.includes('  - 详情：清临时文件：删'), '详情也不应带勾选框')
assert.ok(!board.includes('[x]'), '`- [x]` 条目不应进看板')
assert.ok(!board.includes('✅'), '`✅` 条目不应进看板')
assert.ok(board.includes('｜ 数字列表也算一条 ｜'), '数字列表条目仍应推进看板')

const second = push().trim()
assert.match(second, /已写入 0 条/, '第二次推送应全部跳过，不产生重复')
console.log(`push.test.mjs 通过：${second}`)

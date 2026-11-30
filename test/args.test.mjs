// 回归：Host 拼 pwsh 命令行时，脚本开关必须按裸参数传入。
// 漏登记的开关会变成普通位置参数，顶进前面的 [string] 参数：`-StallDays` 曾把 `-DshHome`
// 顶成 '-StallDays'，会话目录随之变成 `-StallDays\sessions` 这种不存在的相对路径，
// 采集静默产出 0 个会话（2026-11-27 的日报就是这么空掉的）。
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const indexSource = readFileSync(join(root, 'index.js'), 'utf8')
const block = indexSource.match(/const PS_SWITCHES = new Set\(\[([\s\S]*?)\]\)/)
assert.ok(block, 'index.js 里应有 PS_SWITCHES 清单')
const switches = new Set([...block[1].matchAll(/'(-[A-Za-z][\w-]*)'/g)].map(match => match[1]))
assert.ok(switches.has('-StallDays'), 'PS_SWITCHES 应包含 -StallDays')

const scriptDir = join(root, 'scripts')
const scripts = readdirSync(scriptDir).filter(name => name.endsWith('.ps1'))
assert.ok(scripts.length >= 3, 'scripts 下应有采集与看板脚本')

const missing = []
const declared = new Set()
for (const name of scripts) {
  const source = readFileSync(join(scriptDir, name), 'utf8')
  const paramBlock = source.match(/^param\(\s*$([\s\S]*?)^\)\s*$/m)
  assert.ok(paramBlock, `${name} 应有 param 块`)
  const params = [...paramBlock[1].matchAll(/\[[\w.]+\]\s*\$(\w+)/g)].map(match => match[1])
  assert.ok(params.length > 0, `${name} 的 param 块应能解析出参数名`)
  for (const param of params) {
    const flag = `-${param}`
    declared.add(flag)
    if (!switches.has(flag)) missing.push(`${name} 的 ${flag}`)
  }
}
assert.deepEqual(missing, [], `这些开关没登记进 PS_SWITCHES，会被当成字面值顶进位置参数：${missing.join('、')}`)

// 反向对账：清单里写了但没有任何脚本声明的开关，多半是拼错的死条目。
const orphan = [...switches].filter(flag => !declared.has(flag))
assert.deepEqual(orphan, [], `PS_SWITCHES 里这些开关没有任何脚本声明：${orphan.join('、')}`)

// 采集调用必须显式带 StallDays：漏传时脚本用默认值，配置里的 mainline.stallDays 就不生效。
assert.ok(/'\-StallDays', String\(stallDaysOf\(config\)\)/.test(indexSource), 'daily_report_collect 应把 -StallDays 传进脚本')

console.log(`args.test.mjs 通过：${scripts.length} 个脚本的 ${declared.size} 个开关与 PS_SWITCHES 一致。`)

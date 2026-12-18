// 会话文件按 frame 追加。Node 内置的 zstdDecompressSync 只解第一帧，
// 这里锁住脚本半用的逐帧解压：不能漏帧，截断或尾随垃圾必须报错。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdCompressSync } from 'node:zlib'
import { decompressZstdFrames } from '../scripts/zstd-frames.mjs'

const testDir = dirname(fileURLToPath(import.meta.url))
const root = join(testDir, '.tmp-zstd-frames')
rmSync(root, { recursive: true, force: true })
mkdirSync(root, { recursive: true })

const frames = [
  zstdCompressSync(Buffer.from('{"type":"session","cwd":"C:\\\\work"}\n')),
  zstdCompressSync(Buffer.from('{"type":"user/message","text":"第一帧"}\n')),
  zstdCompressSync(Buffer.from('{"type":"assistant/message","text":"第二帧"}\n')),
]
const packed = Buffer.concat(frames)

const decoded = await decompressZstdFrames(packed)
assert.equal(decoded.frames, 3, '应逐帧解完 3 帧，而不是只解第一帧')
assert.equal(
  decoded.buffer.toString('utf8'),
  '{"type":"session","cwd":"C:\\\\work"}\n'
    + '{"type":"user/message","text":"第一帧"}\n'
    + '{"type":"assistant/message","text":"第二帧"}\n',
  '解压结果应保留三帧的全部内容',
)

const single = await decompressZstdFrames(frames[0])
assert.equal(single.frames, 1, '单帧也要正常返回')
const empty = await decompressZstdFrames(Buffer.alloc(0))
assert.deepEqual({ frames: empty.frames, bytes: empty.buffer.length }, { frames: 0, bytes: 0 })

await assert.rejects(decompressZstdFrames(packed.subarray(0, packed.length - 3)), /zstd|帧|解压/i,
  '截断的最后一帧必须报错，不能静默少一帧')
await assert.rejects(decompressZstdFrames(Buffer.concat([packed, Buffer.from('not-zstd')])), /zstd|帧|解压/i,
  '帧尾混入垃圾必须报错')

const helper = join(testDir, '..', 'scripts', 'zstd-frames.mjs')
const input = join(root, 'session.v4.jsonl.zstd')
const output = join(root, 'session.jsonl')
writeFileSync(input, packed)
// 不用默认的 pipe 捕获：DSH 沙箱会拒绝子进程再建命名管道（EPERM），
// 这里用继承/文件句柄，成功和失败都能检查。
const ok = spawnSync(process.execPath, [helper, input, output], { stdio: 'ignore' })
assert.equal(ok.status, 0, `CLI 解压失败：${ok.error?.message ?? ok.status}`)
assert.equal(readFileSync(output, 'utf8'), decoded.buffer.toString('utf8'), 'CLI 输出应与 API 一致')

const badOut = join(root, 'bad.jsonl')
writeFileSync(input, packed.subarray(0, packed.length - 3))
const errPath = join(root, 'bad.err')
const errFd = openSync(errPath, 'w')
const bad = spawnSync(process.execPath, [helper, input, badOut], { stdio: ['ignore', 'ignore', errFd] })
closeSync(errFd)
assert.notEqual(bad.status, 0, '坏文件 CLI 应返回非 0')
assert.match(readFileSync(errPath, 'utf8'), /zstd|帧|解压/i, '坏文件应把原因写到 stderr')
assert.equal(existsSync(badOut), false, '解压失败不应留下半截输出')

rmSync(root, { recursive: true, force: true })
console.log('zstd-frames.test.mjs 通过：逐帧解压、帧数、截断/尾随垃圾报错与 CLI 原子输出。')

// 解 DSH 的 session.v4.jsonl.zstd：每次追加都是一帧，不能用 zstdDecompressSync
// 直接把整个文件当成一帧（那只会解出第一帧）。Node 24 的 zstd 解码器对截断帧
// 又不报错，所以这里先按 RFC 8878 的帧结构走到帧尾，再解这一帧。
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

const ZSTD_MAGIC = 0xfd2fb528
const SKIPPABLE_MASK = 0xfffffff0
const SKIPPABLE_MAGIC = 0x184d2a50

function parseFrame(buffer, start) {
  const length = buffer.length
  if (start + 4 > length) throw new Error(`帧头不完整（字节偏移 ${start}）`)
  const magic = buffer.readUInt32LE(start)
  if ((magic & SKIPPABLE_MASK) === SKIPPABLE_MAGIC) {
    if (start + 8 > length) throw new Error(`skippable 帧头不完整（字节偏移 ${start}）`)
    const end = start + 8 + buffer.readUInt32LE(start + 4)
    if (end > length) throw new Error(`skippable 帧不完整（字节偏移 ${start}）`)
    return { end, skippable: true }
  }
  if (magic !== ZSTD_MAGIC) throw new Error(`未知的帧魔数 0x${magic.toString(16)}（字节偏移 ${start}）`)

  let pos = start + 4
  if (pos >= length) throw new Error(`帧描述符不完整（字节偏移 ${start}）`)
  const descriptor = buffer[pos++]
  if ((descriptor & 0x08) !== 0) throw new Error(`帧描述符保留位不为 0（字节偏移 ${start}）`)
  const fcsFlag = descriptor >>> 6
  const singleSegment = (descriptor & 0x20) !== 0
  const checksum = (descriptor & 0x04) !== 0
  const dictIdSize = [0, 1, 2, 4][descriptor & 0x03]
  const headerBytes = (singleSegment ? 0 : 1) + dictIdSize
    + (fcsFlag === 0 ? (singleSegment ? 1 : 0) : fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8)
  if (pos + headerBytes > length) throw new Error(`帧头字段不完整（字节偏移 ${start}）`)

  pos += singleSegment ? 0 : 1 // Window_Descriptor
  pos += dictIdSize
  let contentSize = null
  if (fcsFlag === 0 && singleSegment) contentSize = BigInt(buffer[pos++])
  else if (fcsFlag === 1) {
    // 2 字节 FCS 的编码偏置为 256。
    contentSize = BigInt(buffer.readUInt16LE(pos) + 256)
    pos += 2
  } else if (fcsFlag === 2) {
    contentSize = BigInt(buffer.readUInt32LE(pos))
    pos += 4
  } else if (fcsFlag === 3) {
    contentSize = buffer.readBigUInt64LE(pos)
    pos += 8
  }

  let lastBlock = false
  while (!lastBlock) {
    if (pos + 3 > length) throw new Error(`块头不完整（帧内偏移 ${pos}）`)
    const blockHeader = buffer[pos] | (buffer[pos + 1] << 8) | (buffer[pos + 2] << 16)
    pos += 3
    lastBlock = (blockHeader & 1) === 1
    const blockType = (blockHeader >>> 1) & 3
    const blockSize = blockHeader >>> 3
    if (blockType === 3) throw new Error(`保留的块类型（帧内偏移 ${pos - 3}）`)
    const storedSize = blockType === 1 ? 1 : blockSize
    if (pos + storedSize > length) throw new Error(`块数据不完整（帧内偏移 ${pos}）`)
    pos += storedSize
  }
  if (checksum) {
    if (pos + 4 > length) throw new Error(`帧校验和不完整（字节偏移 ${pos}）`)
    pos += 4
  }
  return { end: pos, skippable: false, contentSize }
}

/**
 * 逐帧解压若干个拼接的 zstd frame。
 * @param {Buffer} input - 整个 .zstd 文件。
 * @returns {Promise<{ buffer: Buffer, frames: number }>} 解压后的 JSONL 与帧数。
 */
export async function decompressZstdFrames(input) {
  const source = Buffer.isBuffer(input) ? input : Buffer.from(input)
  const chunks = []
  let offset = 0
  let frames = 0
  while (offset < source.length) {
    try {
      const parsed = parseFrame(source, offset)
      if (parsed.skippable) {
        offset = parsed.end
        continue
      }
      const output = zstdDecompressSync(source.subarray(offset, parsed.end))
      if (parsed.contentSize !== null && BigInt(output.length) !== parsed.contentSize) {
        throw new Error(`解出的长度 ${output.length} 与帧头声明 ${parsed.contentSize} 不一致`)
      }
      chunks.push(output)
      frames += 1
      offset = parsed.end
    } catch (error) {
      throw new Error(`zstd 解压第 ${frames + 1} 帧失败（字节偏移 ${offset}）：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { buffer: Buffer.concat(chunks), frames }
}

async function main(argv) {
  if (argv.length !== 2) {
    process.stderr.write('用法：node zstd-frames.mjs <session.v4.jsonl.zstd> <输出.jsonl>\n')
    process.exitCode = 2
    return
  }
  const [inputPath, outputPath] = argv
  const tempPath = `${outputPath}.tmp-${process.pid}`
  try {
    const decoded = await decompressZstdFrames(readFileSync(inputPath))
    mkdirSync(dirname(outputPath), { recursive: true })
    writeFileSync(tempPath, decoded.buffer)
    renameSync(tempPath, outputPath)
  } catch (error) {
    rmSync(tempPath, { force: true })
    process.stderr.write(`会话 zstd 解压失败：${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) {
  await main(process.argv.slice(2))
}

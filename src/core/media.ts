import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fileTypeFromBuffer } from 'file-type'
import { http } from '@/utils/http'

/** 媒体解析选项 */
interface ResolveOptions {
  /** 下载超时 (ms) */
  timeoutMs?: number
  /** 大小上限 (bytes) */
  maxBytes?: number
  /** 指定文件名 */
  fileName?: string
}

/** 媒体解析结果 */
interface Resolved {
  buffer: Buffer
  fileName: string
}

/** 去除路径 保留文件名 */
const safeName = (name: string, fallback = 'file') =>
  path.basename(String(name || '').replaceAll('\\', '/')).trim() || fallback

/** 识别扩展名 优先文件头 其次文件名 */
export const detectExt = async (buffer: Buffer, fileName = ''): Promise<string> => {
  const type = await fileTypeFromBuffer(buffer)
  return type ? `.${type.ext}` : path.extname(fileName).toLowerCase()
}

/** 解码 base64 并校验大小 Buffer 自动忽略空白与缺失的填充 */
const decodeBase64 = (payload: string, maxBytes: number): Buffer => {
  const buffer = Buffer.from(payload, 'base64')
  if (buffer.length > maxBytes) throw new Error(`媒体大小超出限制 (${maxBytes})`)
  return buffer
}

/** 解析 base64 data URI */
const parseDataUri = (uri: string, maxBytes: number): Buffer => {
  const comma = uri.indexOf(',')
  if (comma < 0) throw new Error('无效的 data URI')
  if (!uri.slice(5, comma).split(';').some(flag => flag.toLowerCase() === 'base64')) throw new Error('仅支持 base64 data URI')
  return decodeBase64(uri.slice(comma + 1), maxBytes)
}

/** 从 URL 路径提取文件名 */
const nameFromUrl = (url: URL) => {
  const name = url.pathname.split('/').pop() || ''
  try {
    return safeName(decodeURIComponent(name))
  } catch {
    return safeName(name)
  }
}

/** 解析 URL 非 URL 返回 null */
const parseUrl = (value: string) => {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

/** 下载远程媒体 */
const fetchMedia = async (url: URL, timeoutMs: number, maxBytes: number): Promise<Buffer> => {
  const response = await http({
    url: url.href,
    method: 'get',
    timeout: Math.max(timeoutMs, 1),
    responseType: 'arraybuffer',
  }, '下载媒体失败')

  const buffer = Buffer.from(response.data as ArrayBuffer)
  if (buffer.length > maxBytes) throw new Error(`媒体大小超出限制 (${maxBytes})`)
  return buffer
}

/** 读取本地文件 */
const readLocalFile = async (filePath: string, maxBytes: number) => {
  const stat = await fs.stat(filePath)
  if (!stat.isFile()) throw new Error('路径不是文件')
  if (stat.size > maxBytes) throw new Error(`媒体大小超出限制 (${maxBytes})`)
  return await fs.readFile(filePath)
}

/** 解析媒体引用 支持 Buffer/base64/data:/http(s)/file/本地路径/裸 base64 */
export const resolveMedia = async (
  mediaRef: Buffer | string,
  options: ResolveOptions = {}
): Promise<Resolved> => {
  const { timeoutMs = 15000, maxBytes = 100 * 1024 * 1024, fileName: suppliedName = '' } = options
  let fileName = safeName(suppliedName)
  let buffer: Buffer

  if (Buffer.isBuffer(mediaRef)) {
    buffer = mediaRef
  } else if (mediaRef.toLowerCase().startsWith('base64://')) {
    buffer = decodeBase64(mediaRef.slice(9), maxBytes)
  } else if (mediaRef.toLowerCase().startsWith('data:')) {
    buffer = parseDataUri(mediaRef, maxBytes)
  } else {
    const url = parseUrl(mediaRef)
    if (url && (url.protocol === 'http:' || url.protocol === 'https:')) {
      buffer = await fetchMedia(url, timeoutMs, maxBytes)
      if (!suppliedName) fileName = nameFromUrl(url)
    } else {
      const filePath = url && url.protocol === 'file:' ? fileURLToPath(url) : mediaRef
      try {
        buffer = await readLocalFile(filePath, maxBytes)
        if (!suppliedName) fileName = safeName(filePath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        buffer = decodeBase64(mediaRef, maxBytes)
      }
    }
  }

  const ext = await detectExt(buffer, fileName)
  if (ext && path.extname(fileName).toLowerCase() !== ext) {
    fileName = `${path.parse(fileName).name || 'file'}${ext}`
  }

  return { buffer, fileName }
}

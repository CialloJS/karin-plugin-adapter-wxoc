import { db } from 'node-karin'

export interface ApiCall {
  /** 毫秒时间戳 */
  time: number
  method: string
  /** ilink 接口路径 */
  path: string
  /** HTTP 状态码 请求未拿到响应时为 0 */
  status: number
  /** 耗时毫秒 */
  duration: number
  /** 请求参数/请求体 已截断 */
  request: string
  /** 响应文本 已截断 */
  response?: string
  /** 失败原因 */
  error?: string
}

/** 每个账号保留条数 */
const MAX = 200

const dbKey = (botId: string) => `wxoc:calls:${botId}`

/** 写队列 串行化读改写 避免并发覆盖 */
let tail: Promise<void> = Promise.resolve()

/** 记录一次接口调用 新的在前 超出上限裁剪最旧 */
export const call = (botId: string, item: ApiCall): void => {
  if (!botId) return
  const run = async (): Promise<void> => {
    const list = (await db.get<ApiCall[]>(dbKey(botId))) || []
    list.unshift(item)
    if (list.length > MAX) list.splice(MAX)
    await db.set(dbKey(botId), list)
  }
  const next = tail.then(run)
  tail = next.catch(() => { })
}

/** 读取账号最近调用 */
export const calls = async (botId: string): Promise<ApiCall[]> => {
  if (!botId) return []
  return (await db.get<ApiCall[]>(dbKey(botId))) || []
}

/** 删除账号调用记录 */
export const clearCalls = async (botId: string): Promise<void> => {
  if (!botId) return
  await db.del(dbKey(botId))
}

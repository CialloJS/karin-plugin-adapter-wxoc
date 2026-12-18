import { logger, redis } from 'node-karin'

const hashKey = (botId: string) => `karin:wechat-oc:${botId}`

/** 读取哈希字段 失败仅记录日志 */
const hget = async (botId: string, field: string): Promise<string> => {
  try {
    return (await redis.hGet(hashKey(botId), field)) || ''
  } catch (error) {
    logger.error(`[微信Claw] 读取 ${field} 失败: ${(error as Error).message}`)
    return ''
  }
}

/** 账号状态存储 (syncBuf / contextToken) */
export const state = {
  /** 获取长轮询游标 */
  async getSyncBuf (botId: string): Promise<string> {
    return botId ? hget(botId, 'syncBuf') : ''
  },

  /** 保存长轮询游标 */
  async setSyncBuf (botId: string, syncBuf: string): Promise<void> {
    if (!botId || !syncBuf) return
    await redis.hSet(hashKey(botId), 'syncBuf', syncBuf)
  },

  /** 获取会话上下文 token */
  async getContext (botId: string, userId: string): Promise<string> {
    if (!botId || !userId) return ''
    return hget(botId, `context:${userId}`)
  },

  /** 保存会话上下文 token */
  async setContext (botId: string, userId: string, contextToken: string): Promise<void> {
    if (!botId || !userId || !contextToken) return
    await redis.hSet(hashKey(botId), `context:${userId}`, contextToken)
  },

  /** 删除会话上下文 token */
  async clearContext (botId: string, userId: string): Promise<void> {
    if (!botId || !userId) return
    await redis.hDel(hashKey(botId), `context:${userId}`)
  },

  /** 记录联系人昵称 */
  async setContact (botId: string, userId: string, name: string): Promise<void> {
    if (!botId || !userId || !name) return
    /** shortcut: 旧数据为 JSON 字符串，收到新消息后自动覆盖为新格式 */
    await redis.hSet(hashKey(botId), `contact:${userId}`, name)
  },

  /** 获取单个联系人昵称 */
  async getContact (botId: string, userId: string): Promise<string> {
    if (!botId || !userId) return ''
    return hget(botId, `contact:${userId}`)
  },

  /** 获取全部联系人 */
  async getContacts (botId: string): Promise<Array<{ userId: string; name: string }>> {
    if (!botId) return []
    try {
      const all = await redis.hGetAll(hashKey(botId))
      return Object.entries(all || {})
        .filter(([key]) => key.startsWith('contact:'))
        .map(([key, name]) => ({ userId: key.slice(8), name }))
    } catch (error) {
      logger.error(`[微信Claw] 读取联系人失败: ${(error as Error).message}`)
      return []
    }
  },

  /** 清理账号全部状态 */
  async clear (botId: string): Promise<void> {
    if (!botId) return
    await redis.del(hashKey(botId))
  },
}
